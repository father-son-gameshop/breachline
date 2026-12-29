// Report metrics from agent logs (C12, BL-50, BL-51). Pure: takes parsed JSONL lines, returns numbers.
import { isPartial } from './endfields.js'
import { floorOf, mapIdOfLog } from './maps.js'

export const TICK_RATE = 60
export const SPAWN_DEATH_TICKS = 180 // a death within 3 s of spawning is a spawn death
export const REGEN_FULL_TICKS = 360 // 4 s to the start of regeneration plus 2 s to full health (BL-21)
export const STUCK_TICKS = 600
export const STUCK_METRES = 0.5
/** Metric-only cover radius (BL-49, C12): two bodies cannot stand closer than about 1.0 m; the bot's own "in cover" stays 1 m (C9). */
export const COVER_HOLD_RADIUS = 1.5
/** The bodyguard's leash, `BOT.guardLeash` in tuning.ts (BL-91): a bot in GUARD within it of the player is held by him, not jammed. */
export const GUARD_LEASH = 12

export const parseLog = (text) =>
  text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const ratio = (a, b) => (b === 0 ? null : a / b)

/** Team of every actor id, read from the state lines. */
function teams(lines) {
  const t = new Map()
  for (const l of lines) if (l.type === 'state') for (const a of l.actors) t.set(a.id, a.team)
  return t
}

/** Spawn deaths and all deaths: a kill event is a death; the actor spawned at its last `spawn` event, or tick 0. */
export function spawnDeaths(lines) {
  const spawnedAt = new Map()
  let deaths = 0
  let early = 0
  for (const l of lines) {
    if (l.type !== 'event') continue
    const e = l.event
    if (e.type === 'spawn') spawnedAt.set(e.actorId, e.tick)
    else if (e.type === 'kill') {
      deaths += 1
      if (e.weapon !== 'link' && e.tick - (spawnedAt.get(e.targetId) ?? 0) <= SPAWN_DEATH_TICKS) early += 1 // a link death (BL-91) is not a spawn death: the shield cannot stop it
    }
  }
  return { deaths, early }
}

/**
 * TTK per killing gun: ticks from the victim's first damage after it was last at full health to its death.
 * Full health is back once REGEN_FULL_TICKS have passed since the last damage (regeneration resets the start).
 */
export function ttkByGun(lines) {
  const start = new Map()
  const lastHit = new Map()
  const sums = {}
  for (const l of lines) {
    if (l.type !== 'event') continue
    const e = l.event
    if (e.type === 'hit' && e.targetId !== undefined) {
      if (!start.has(e.targetId) || e.tick - lastHit.get(e.targetId) >= REGEN_FULL_TICKS) start.set(e.targetId, e.tick)
      lastHit.set(e.targetId, e.tick)
    } else if (e.type === 'kill') {
      const s = start.get(e.targetId)
      if (s !== undefined && e.weapon !== 'link' && e.actorId !== undefined && e.actorId !== e.targetId) { // a scratch kill has no actorId: no gun, no row (fix-1, review 1 robot SHOULD 4)
        const g = (sums[e.weapon] ??= { ticks: 0, count: 0 })
        g.ticks += e.tick - s
        g.count += 1
      }
      start.delete(e.targetId)
    } else if (e.type === 'spawn') start.delete(e.actorId)
  }
  return Object.fromEntries(Object.entries(sums).map(([gun, g]) => [gun, { count: g.count, avgTicks: g.ticks / g.count, avgMs: (g.ticks / g.count) * (1000 / TICK_RATE) }]))
}

/**
 * Bot ids that were alive, outside a SEEK hold and within 0.5 m for 600 ticks (state lines are 60 ticks apart) (C12, BL-49).
 * "Within" is the largest distance between any two samples of the window, so a strafing bot is not stuck. The player is not
 * counted, and a bot in ENGAGE or RETREAT within COVER_HOLD_RADIUS (3D, BL-94) of a cover point at the window's last sample is holding a firing position,
 * and a bot whose state line says `hold` at any sample of the window (an upstairs bot in its 20 s window hold, BL-94) is holding too,
 * a window that touches a round's freeze (BL-215) is not counted, and a bot in GUARD (or bodyguard 5 in ENGAGE, BL-143) within GUARD_LEASH (3D) of the player at that sample is held by him (BL-91); an ORBIT bot is counted like any bot.
 */
export function stuckActors(lines, map) {
  const covers = map?.coverPoints ?? []
  const playerId = lines.find((l) => l.type === 'state')?.player?.id ?? 1
  const byActor = new Map()
  for (const l of lines) {
    if (l.type !== 'state') continue
    for (const a of l.actors) {
      if (!byActor.has(a.id)) byActor.set(a.id, [])
      byActor.get(a.id).push({ tick: l.tick, pos: a.pos, alive: a.alive, state: a.state, hold: a.hold, guardSlot: a.guardSlot, lead: l.player?.pos, frozen: l.round?.freeze === true })
    }
  }
  const inCover = (s) => ((s.state === 'ENGAGE' || s.state === 'RETREAT') && covers.some((c) => dist(s.pos, c.pos) <= COVER_HOLD_RADIUS))
  // BL-141, BL-143: a GUARD bot, and bodyguard 5 in ENGAGE (he fights in place), within the leash of the player is held by him; an ORBIT bot is counted like any bot
  const guarding = (s) => (s.state === 'GUARD' || (s.state === 'ENGAGE' && s.guardSlot === 5)) && s.lead && dist(s.pos, s.lead) <= GUARD_LEASH
  const extent = (w) => Math.max(...w.flatMap((p, i) => w.slice(i + 1).map((q) => dist(p.pos, q.pos))))
  const stuck = new Set()
  for (const [id, samples] of byActor) {
    if (id === playerId) continue
    for (let i = 0; i < samples.length; i++) {
      const j = samples.findIndex((s, k) => k > i && s.tick - samples[i].tick >= STUCK_TICKS)
      if (j < 0) break
      const window = samples.slice(i, j + 1)
      if (window.every((s) => s.alive && s.state !== 'SEEK' && !s.frozen) && extent(window) < STUCK_METRES && !window.some((s) => s.hold === true) && !inCover(window[window.length - 1]) && !guarding(window[window.length - 1])) stuck.add(id)
    }
  }
  return [...stuck]
}

/** Alive-bot samples (state lines) and those on floor 2 or higher, `floorOf(y)` of BL-95 (C12, BL-49). */
export function upperFloorCounts(stateLines) {
  let alive = 0
  let upper = 0
  for (const l of stateLines) {
    if (l.type !== 'state') continue
    for (const a of l.actors) {
      if (!a.alive || a.id === l.player?.id) continue
      alive += 1
      if (floorOf(a.pos[1]) >= 2) upper += 1
    }
  }
  return { upper, alive }
}

/** Share of alive-bot samples on floor 2 or higher; 0 when there are none. */
export function upperFloorShare(stateLines) {
  const { upper, alive } = upperFloorCounts(stateLines)
  return alive === 0 ? 0 : upper / alive
}

/**
 * Alive AI samples (bots and the bodyguard, never the player) of the `state` lines and those with no round in either gun (C12 "Dry AI samples",
 * BL-122 item 8): `mag` 0 and `reserve` 0 for the gun in hand (`slot`) and for the other gun (slot 0 and slot 2 of an AI loadout; index 1 is unused).
 * A sample from a log without the ammo fields is not counted.
 */
export function dryAiCounts(stateLines) {
  let alive = 0
  let dry = 0
  for (const l of stateLines) {
    if (l.type !== 'state') continue
    for (const a of l.actors) {
      if (!a.alive || a.id === l.player?.id || !a.reserve || a.slot === undefined) continue
      alive += 1
      const other = a.slot === 0 ? 2 : 0
      if (a.mag === 0 && a.reserve[a.slot] === 0 && a.mags[other] === 0 && a.reserve[other] === 0) dry += 1
    }
  }
  return { dry, alive }
}

/** Share of alive-AI samples with no round in either gun; 0 when there are none (expected under 1 %, pooled per map). */
export function dryAiShare(stateLines) {
  const { dry, alive } = dryAiCounts(stateLines)
  return alive === 0 ? 0 : dry / alive
}

/** C12 "Pickups taken" (BL-132, informational, no limit): the `pickup` events of a run. */
export function pickupsTaken(lines) {
  return lines.filter((l) => l.type === 'event' && l.event.type === 'pickup').length
}

/**
 * The bodyguards of a run (C12 Bodyguard row, BL-101, BL-141 (e)): one row per bodyguard, keyed by `slot` (`guardSlot` 1 to 5; 1 for the one guard of
 * an older log). A bodyguard is an actor whose `state` line entry has `guardSlot` set or says GUARD or ORBIT at any sample. Each row has his ENGAGE
 * share of his alive samples, his kills (not link kills, not himself), the share of samples with both him and the player alive in which he is within
 * GUARD_LEASH (3D) of the player (`near` of `both`), and `maxDecisionMs`, the slowest decision step of the run (`end` line), the same on every row.
 * A run without a bodyguard gives `[]` (the report reads `n/a`).
 */
export function bodyguardMetrics(lines) {
  const states = lines.filter((l) => l.type === 'state')
  const maxDecisionMs = lines.find((l) => l.type === 'end')?.maxDecisionMs ?? null
  const slotOf = new Map() // actor id -> slot
  for (const l of states) for (const a of l.actors) if (a.guardSlot != null) slotOf.set(a.id, a.guardSlot)
  for (const l of states) for (const a of l.actors) if (!slotOf.has(a.id) && (a.state === 'GUARD' || a.state === 'ORBIT')) slotOf.set(a.id, 1)
  return [...slotOf].sort((x, y) => x[1] - y[1] || x[0] - y[0]).map(([id, slot]) => {
    let alive = 0
    let engage = 0
    let both = 0
    let near = 0
    for (const l of states) {
      const g = l.actors.find((a) => a.id === id)
      if (!g?.alive) continue
      alive += 1
      if (g.state === 'ENGAGE') engage += 1
      if (l.actors.find((a) => a.id === l.player?.id)?.alive) {
        both += 1
        if (dist(g.pos, l.player.pos) <= GUARD_LEASH) near += 1
      }
    }
    const kills = lines.filter((l) => l.type === 'event' && l.event.type === 'kill' && l.event.actorId === id && l.event.targetId !== id && l.event.weapon !== 'link').length
    return { slot, id, engageShare: ratio(engage, alive), kills, nearShare: ratio(near, both), near, both, maxDecisionMs }
  })
}

/** Actors in the first `state` line (BL-141 rule 2 (a)): the stuck limit reads it, so a log without `perSide` still works. */
export const actorCount = (lines) => lines.find((l) => l.type === 'state')?.actors.length ?? 0

/** The stuck limit of a run: 2 with more than 24 actors (Ridgeline), 1 otherwise (BL-141 rule 2 (a), C12 Ridgeline lines). */
export const stuckLimit = (lines) => (actorCount(lines) > 24 ? 2 : 1)

/** BL-139 targets (informational): first contact within 45 s and 22 kills a minute across 45 actors. */
export const FIRST_CONTACT_TARGET_TICKS = 2700
export const KILLS_PER_MINUTE_TARGET = 22

/**
 * The tick of the first `hit` event on an actor by an actor of the other team, or null (BL-139 rule 2 (a)). Events carry no team: the teams are read
 * from `actors[]` of the first `state` line; the shooter is `ownerId ?? actorId` (a drone's hit); a hit on a box, an animal or a teammate does not count.
 */
export function firstContactTick(lines) {
  const team = teams([lines.find((l) => l.type === 'state')].filter(Boolean))
  for (const l of lines) {
    if (l.type !== 'event' || l.event.type !== 'hit') continue
    const e = l.event
    const target = team.get(e.targetId)
    const shooter = team.get(e.ownerId ?? e.actorId)
    if (e.targetId !== undefined && target !== undefined && shooter !== undefined && target !== shooter) return e.tick
  }
  return null
}

/** Kills (not `link`, not self-kills, none for nobody) from first contact to the last tick, and the minutes of that span; null with no contact. */
export function paceOf(lines) {
  const from = firstContactTick(lines)
  if (from === null) return null
  const last = lines.find((l) => l.type === 'end')?.tick ?? lines.reduce((m, l) => Math.max(m, l.tick ?? 0), 0) // a loop, not a spread: a long crashed log would overflow the arguments
  const kills = lines.filter((l) => l.type === 'event' && l.event.type === 'kill' && l.event.tick >= from && l.event.weapon !== 'link' && l.event.actorId !== undefined && l.event.actorId !== l.event.targetId).length
  return { kills, minutes: (last - from) / TICK_RATE / 60 }
}

/** Kills a minute after first contact; null with no contact or no time after it. */
export function killsPerMinute(lines) {
  const p = paceOf(lines)
  return p === null ? null : ratio(p.kills, p.minutes)
}

/** Positions outside the map bounds, below y = -1 or NaN, counted over all state lines. */
export function outOfMap(lines, bounds) {
  let n = 0
  for (const l of lines) {
    if (l.type !== 'state') continue
    for (const a of l.actors) {
      const p = a.pos
      const bad = p.some((v) => !Number.isFinite(v)) || p[1] < -1 || p.some((v, i) => v < bounds.min[i] || v > bounds.max[i])
      if (bad) n += 1
    }
  }
  return n
}

/** Everything the report says about one run. */
export function runMetrics(lines, map) {
  const head = lines.find((l) => l.type === 'run') ?? {}
  const end = lines.find((l) => l.type === 'end') ?? {}
  const team = teams(lines)
  const kills = { A: 0, B: 0 }
  const botKD = { kills: 0, deaths: 0 }
  const player = lines.find((l) => l.type === 'state')?.player
  const playerId = player?.id ?? 1
  for (const l of lines) {
    if (l.type !== 'event' || l.event.type !== 'kill') continue
    const e = l.event
    if (e.weapon !== 'link' && e.actorId !== undefined && e.actorId !== e.targetId) kills[team.get(e.actorId)] += 1 // a link death (BL-91) or a scratch death (BL-148) credits no side
    if (e.weapon !== 'link' && e.actorId !== undefined && e.actorId !== playerId && e.actorId !== e.targetId) botKD.kills += 1
    if (e.targetId !== playerId) botKD.deaths += 1
  }
  const sd = spawnDeaths(lines)
  return {
    seed: head.seed,
    mapId: mapIdOfLog(lines),
    mode: head.mode,
    difficulty: head.difficulty,
    commit: head.commit,
    result: end.result ?? 'unfinished',
    score: end.score ?? null,
    killsBySide: kills,
    ttk: ttkByGun(lines),
    botKD,
    spawnDeaths: sd.early,
    deaths: sd.deaths,
    stuck: stuckActors(lines, map).length,
    outOfMap: outOfMap(lines, map.bounds),
    upperFloorShare: upperFloorShare(lines),
    upperFloorCounts: upperFloorCounts(lines),
    dryAiShare: dryAiShare(lines),
    dryAiCounts: dryAiCounts(lines),
    pickupsTaken: pickupsTaken(lines),
    bodyguards: bodyguardMetrics(lines),
    maxDecisionMs: end.maxDecisionMs ?? null,
    warmupMaxMs: end.warmupMaxMs ?? null,
    actorCount: actorCount(lines),
    stuckLimit: stuckLimit(lines),
    partial: end.partial === true, // a --seconds run below the full match (BL-141); a log without the field is a full run
    ended: lines.some((l) => l.type === 'end'), // false: the run crashed or was cut off before its end line
    seconds: head.seconds ?? end.seconds ?? null,
    perSide: head.perSide ?? null,
    firstContactTick: firstContactTick(lines),
    pace: paceOf(lines),
    killsPerMinute: killsPerMinute(lines),
    consoleErrors: lines.filter((l) => l.type === 'console' && l.level === 'error').length,
    consoleWarnings: lines.filter((l) => l.type === 'console' && l.level === 'warning').length,
    screens: [...new Set(lines.filter((l) => l.type === 'screen').map((l) => l.name))],
    actions: [...new Set(lines.filter((l) => l.type === 'action').map((l) => l.name))],
  }
}

/**
 * The pace group of a run: `full`, `partial (S s)` for a --seconds run below the full match (BL-141 rule 6), or `unfinished` for a run with no `end` line (a crash:
 * its last tick is not the end of a match, so it is never pooled with the full ones; amended fix-1, review 1 robot SHOULD 5). Amended fix-2 (review 2 robot SHOULD 6):
 * when the run has an `end` line, ITS `partial` decides and the head's `seconds` is ignored (a Control run that ends at the score limit before S has `partial: false`
 * and is a full run); only a metrics object with no `ended` field at all (hand-built) falls back to the head's `seconds`.
 */
export const paceKey = (r) => {
  if (r.ended === false) return 'unfinished'
  const partial = r.ended === true ? r.partial : r.partial || (r.seconds != null && isPartial(r.seconds))
  return partial ? `partial (${r.seconds ?? '?'} s)` : 'full'
}

/** One summary row per difficulty (summed kills and deaths over its runs), the pooled spawn-death rate over all runs and, per map, the pooled upper-floor and bodyguard near-player samples (C12, "Across all matches", 2026-12-07). */
export function summarize(runs) {
  const byDifficulty = {}
  for (const r of runs) {
    const d = (byDifficulty[r.difficulty] ??= { runs: 0, kills: 0, deaths: 0 })
    d.runs += 1
    d.kills += r.botKD.kills
    d.deaths += r.botKD.deaths
  }
  for (const d of Object.values(byDifficulty)) d.kd = ratio(d.kills, d.deaths)
  const deaths = runs.reduce((s, r) => s + r.deaths, 0)
  const early = runs.reduce((s, r) => s + r.spawnDeaths, 0)
  const pooledByMap = {}
  for (const r of runs) {
    const m = (pooledByMap[r.mapId] ??= { runs: 0, upper: 0, alive: 0, near: 0, both: 0, dry: 0, aiAlive: 0, pickups: 0, slots: {}, pace: {} })
    m.runs += 1
    m.upper += r.upperFloorCounts.upper
    m.alive += r.upperFloorCounts.alive
    m.dry += r.dryAiCounts.dry
    m.aiAlive += r.dryAiCounts.alive
    m.pickups += r.pickupsTaken
    for (const g of r.bodyguards) {
      m.near += g.near
      m.both += g.both
      const sl = (m.slots[g.slot] ??= { near: 0, both: 0 }) // the 90 % target is per bodyguard (BL-141 (e))
      sl.near += g.near
      sl.both += g.both
    }
    // BL-141 rule 6: partial runs of the same S are pooled together, never with full runs or with another S
    const pc = (m.pace[paceKey(r)] ??= { runs: 0, withContact: 0, within45: 0, kills: 0, minutes: 0 })
    pc.runs += 1
    if (r.pace) [pc.withContact, pc.kills, pc.minutes] = [pc.withContact + 1, pc.kills + r.pace.kills, pc.minutes + r.pace.minutes]
    if (r.firstContactTick !== null && r.firstContactTick <= FIRST_CONTACT_TARGET_TICKS) pc.within45 += 1
  }
  for (const m of Object.values(pooledByMap)) {
    [m.upperShare, m.nearShare, m.dryShare] = [ratio(m.upper, m.alive), ratio(m.near, m.both), ratio(m.dry, m.aiAlive)]
    for (const sl of Object.values(m.slots)) sl.nearShare = ratio(sl.near, sl.both)
    for (const pc of Object.values(m.pace)) pc.killsPerMinute = ratio(pc.kills, pc.minutes)
  }
  return { byDifficulty, pooledSpawnDeaths: { early, deaths, rate: ratio(early, deaths) }, pooledByMap }
}

const fmt = (v, d = 2) => (v === null || v === undefined ? 'n/a' : Number(v).toFixed(d))
const pct = (v) => (v === null ? 'n/a' : `${(v * 100).toFixed(2)}%`)

/** The markdown report. */
export function renderMarkdown(runs, title = 'Breachline playtest report') {
  const sum = summarize(runs)
  const out = [`# ${title}`, '', `${runs.length} run(s). Metrics as defined in C12.`, '']
  out.push('| Run | Mode | Difficulty | Seed | Result | Score A-B | Run kind | Kills A / B | Bot K/D | Spawn deaths | Bots stuck (limit) | Out of map | Console errors |')
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  runs.forEach((r, i) => {
    const score = r.score ? `${r.score.A}-${r.score.B}` : 'n/a'
    const sd = `${r.spawnDeaths}/${r.deaths} (${pct(ratio(r.spawnDeaths, r.deaths))})`
    out.push(`| ${i + 1} | ${r.mode} | ${r.difficulty} | ${r.seed} | ${r.result} | ${score} | ${paceKey(r)} | ${r.killsBySide.A} / ${r.killsBySide.B} | ${r.botKD.kills}/${r.botKD.deaths} = ${fmt(ratio(r.botKD.kills, r.botKD.deaths))} | ${sd} | ${r.stuck} (${r.stuckLimit}) | ${r.outOfMap} | ${r.consoleErrors} |`)
  })
  out.push('', '## Map and upper-floor share (C12: at least 5% of bot-seconds on floor 2 or up on Longshore)', '', '| Run | Map | Upper-floor share |', '|---|---|---|')
  runs.forEach((r, i) => out.push(`| ${i + 1} | ${r.mapId} | ${pct(r.upperFloorShare)} |`))
  for (const [id, m] of Object.entries(sum.pooledByMap)) out.push('', `Pooled over the ${m.runs} run(s) on ${id}: upper-floor share ${m.upper} of ${m.alive} alive-bot samples = ${pct(m.upperShare)}.`)
  out.push('', '## Bodyguards (BL-101: ENGAGE at least 10% of his alive samples, kills at least 2 per run on average, within 12 m at least 90% for each, report only)', '', '| Run | Slot | ENGAGE share | Kills | Within 12 m of the player | Slowest decision (ms) |', '|---|---|---|---|---|---|')
  runs.forEach((r, i) => {
    if (r.bodyguards.length === 0) out.push(`| ${i + 1} | n/a | n/a | n/a | n/a | ${fmt(r.maxDecisionMs ?? null, 0)} |`)
    for (const g of r.bodyguards) out.push(`| ${i + 1} | ${g.slot} | ${pct(g.engageShare)} | ${g.kills} | ${pct(g.nearShare)} | ${fmt(g.maxDecisionMs, 0)} |`)
  })
  for (const [id, m] of Object.entries(sum.pooledByMap)) {
    out.push('', `Pooled over the ${m.runs} run(s) on ${id}: bodyguard within 12 m of the player in ${m.near} of ${m.both} samples with both alive = ${pct(m.nearShare)}.`)
    const slots = Object.entries(m.slots)
    if (slots.length > 1) out.push(slots.map(([n, sl]) => `slot ${n}: ${sl.near} of ${sl.both} = ${pct(sl.nearShare)} (${sl.nearShare !== null && sl.nearShare >= 0.9 ? 'target 90% met' : 'target 90% missed'})`).join('; ') + '.')
  }
  out.push('', '## Pace (BL-139, informational: first contact within 45 s = 2,700 ticks, at least 22 kills a minute across 45 actors)', '', '| Run | Map | Run kind | First contact (tick) | Kills a minute |', '|---|---|---|---|---|')
  runs.forEach((r, i) => out.push(`| ${i + 1} | ${r.mapId} | ${paceKey(r)} | ${r.firstContactTick ?? 'n/a'} | ${fmt(r.killsPerMinute)} |`))
  for (const [id, m] of Object.entries(sum.pooledByMap)) {
    for (const [kind, pc] of Object.entries(m.pace)) out.push('', `Pooled over the ${pc.runs} ${kind} run(s) on ${id}: ${pc.kills} kills over ${fmt(pc.minutes)} minutes = ${fmt(pc.killsPerMinute)} a minute (target 22 a minute); first contact within 45 s in ${pc.within45} of ${pc.runs} run(s) (target 45 s).`)
  }
  out.push('', '## Dry AI samples (BL-122: no round in either gun, expected under 1%)', '', '| Run | Dry samples | Alive-AI samples | Share |', '|---|---|---|---|')
  runs.forEach((r, i) => out.push(`| ${i + 1} | ${r.dryAiCounts.dry} | ${r.dryAiCounts.alive} | ${r.dryAiCounts.alive === 0 ? 'n/a' : pct(r.dryAiShare)} |`))
  for (const [id, m] of Object.entries(sum.pooledByMap)) out.push('', `Pooled over the ${m.runs} run(s) on ${id}: ${m.dry} of ${m.aiAlive} alive-AI samples with no round in either gun = ${pct(m.dryShare)}.`)
  out.push('', '## Pickups taken (BL-132, informational: ammo crates the player took, no limit)', '', '| Run | Pickups taken |', '|---|---|')
  runs.forEach((r, i) => out.push(`| ${i + 1} | ${r.pickupsTaken} |`))
  for (const [id, m] of Object.entries(sum.pooledByMap)) out.push('', `Pooled over the ${m.runs} run(s) on ${id}: ${m.pickups} pickups taken = ${fmt(ratio(m.pickups, m.runs))} per run.`)
  out.push('', '## K/D per difficulty (bots, summed over the runs)', '', '| Difficulty | Runs | Kills | Deaths | K/D |', '|---|---|---|---|---|')
  for (const d of ['recruit', 'regular', 'veteran']) {
    const row = sum.byDifficulty[d]
    if (row) out.push(`| ${d} | ${row.runs} | ${row.kills} | ${row.deaths} | ${fmt(row.kd)} |`)
  }
  out.push('', '## Average time to kill per gun', '', '| Run | Gun | Kills | Average TTK (ms) | Average TTK (ticks) |', '|---|---|---|---|---|')
  runs.forEach((r, i) => {
    for (const [gun, t] of Object.entries(r.ttk)) out.push(`| ${i + 1} | ${gun} | ${t.count} | ${fmt(t.avgMs, 0)} | ${fmt(t.avgTicks, 1)} |`)
  })
  const p = sum.pooledSpawnDeaths
  out.push('', '## Spawn deaths (BL-50: under 2% in every run and pooled)', '', `Pooled over ${runs.length} run(s): ${p.early} of ${p.deaths} deaths within ${SPAWN_DEATH_TICKS} ticks of spawning = ${pct(p.rate)}.`)
  const worst = runs.reduce((m, r) => Math.max(m, ratio(r.spawnDeaths, r.deaths) ?? 0), 0)
  out.push(`Worst single run: ${pct(worst)}. ${worst < 0.02 && (p.rate ?? 0) < 0.02 ? 'PASS' : 'FAIL'}`)
  out.push('', '## Coverage seen in the logs', '')
  runs.forEach((r, i) => out.push(`- Run ${i + 1}: actions ${r.actions.join(', ') || 'none'}; screens ${r.screens.join(', ') || 'none'}${r.partial ? ' (partial run: exempt from the six-screen coverage, BL-141)' : ''}`))
  out.push('- grenade: not used by the robot (player feature, BL-55)')
  return out.join('\n') + '\n'
}
