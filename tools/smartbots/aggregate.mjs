// Aggregates the per-match result files of one (map, policy) into the before-numbers.
// usage: node aggregate.mjs <resultsDir> <map> <policy> [minSeed maxSeed]   -> prints markdown, writes <resultsDir>/summary-<map>-<policy>.json
import fs from 'node:fs'

const [dir, map, policy, lo = '0', hi = '9999'] = process.argv.slice(2)
const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${map}-${policy}-`) && f.endsWith('.json') && !f.startsWith('summary'))
const runs = files.map((f) => JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'))).filter((r) => r.seed >= Number(lo) && r.seed <= Number(hi)).sort((a, b) => a.seed - b.seed)
const n = runs.length
const sum = (xs) => xs.reduce((s, x) => s + x, 0)
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a')
const q = (xs, p) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}
const out = []
const P = (s = '') => out.push(s)
const minutes = sum(runs.map((r) => r.ticks)) / 3600
const S = {}

P(`## ${map} / ${policy}: ${n} matches, seeds ${runs[0]?.seed}..${runs.at(-1)?.seed}, ${(runs[0]?.ticks ?? 0) / 60} s each`)
const kills = sum(runs.map((r) => r.teamKills.A + r.teamKills.B))
S.n = n
S.killsPerMinute = kills / minutes
S.kdA = sum(runs.map((r) => r.teamKills.A)) / Math.max(1, sum(runs.map((r) => r.teamDeaths.A)))
S.scoreA = sum(runs.map((r) => r.score.A)) / n
S.scoreB = sum(runs.map((r) => r.score.B)) / n
S.msPerTick = sum(runs.map((r) => r.ms.perTick)) / n
P(`- kills a minute (both teams, link kills excluded): ${S.killsPerMinute.toFixed(1)}; mean score A ${S.scoreA.toFixed(1)} B ${S.scoreB.toFixed(1)}; team A K/D ${S.kdA.toFixed(2)} (team A kills ${sum(runs.map((r) => r.teamKills.A))}, deaths ${sum(runs.map((r) => r.teamDeaths.A))}); sim+brain time ${S.msPerTick.toFixed(3)} ms a tick (instrumentation excluded)`)

// ---- accuracy by group ----
const groups = ['g1', 'g2', 'g3', 'g4', 'g5', 'ordA', 'B', 'player']
const G = {}
for (const g of groups) {
  const t = { shots: 0, shotsHit: 0, hits: 0, dmg: 0, kills: 0, deaths: 0, hitOther: 0 }
  for (const r of runs) for (const k of Object.keys(t)) t[k] += r.G[g]?.[k] ?? 0
  G[g] = t
}
const guardAll = { shots: 0, shotsHit: 0, hits: 0, dmg: 0, kills: 0, deaths: 0, hitOther: 0 }
for (const g of ['g1', 'g2', 'g3', 'g4', 'g5']) for (const k of Object.keys(guardAll)) guardAll[k] += G[g][k]
G.guards = guardAll
S.G = G
P()
P('| group | shots | shots with a hit | accuracy | hits | damage | kills | deaths |')
P('|---|---|---|---|---|---|---|---|')
for (const g of ['g1', 'g2', 'g3', 'g4', 'g5', 'guards', 'ordA', 'B', 'player']) {
  const t = G[g]
  if (!t.shots && !t.deaths) continue
  P(`| ${g} | ${t.shots} | ${t.shotsHit} | ${pct(t.shotsHit, t.shots)} | ${t.hits} | ${t.dmg.toFixed(0)} | ${t.kills} | ${t.deaths} |`)
}

// ---- miss classes ----
const prim = (c) => c.replace('MULTI_', '')
const missPool = (gs) => {
  const m = {}
  for (const r of runs) for (const g of gs) for (const [c, v] of Object.entries(r.MISS[g] ?? {})) m[prim(c)] = (m[prim(c)] ?? 0) + v
  return m
}
const missPoolRaw = (gs) => {
  const m = {}
  for (const r of runs) for (const g of gs) for (const [c, v] of Object.entries(r.MISS[g] ?? {})) m[c] = (m[c] ?? 0) + v
  return m
}
S.miss = {}
P()
P('### Why shots miss (a shot that hit no actor; classes by counterfactual: the single aim component whose removal would have put the shot on the target)')
P('| class | guards | share of guard misses | other team A bots | share | team B | share |')
P('|---|---|---|---|---|---|---|')
const mg = missPool(['g1', 'g2', 'g3', 'g4', 'g5'])
const ma = missPool(['ordA'])
const mb = missPool(['B'])
S.miss = { guards: mg, ordA: ma, B: mb, guardsRaw: missPoolRaw(['g1', 'g2', 'g3', 'g4', 'g5']) }
const classes = [...new Set([...Object.keys(mg), ...Object.keys(ma), ...Object.keys(mb)])].sort((a, b) => (mg[b] ?? 0) - (mg[a] ?? 0))
const tg = sum(Object.values(mg))
const ta = sum(Object.values(ma))
const tb = sum(Object.values(mb))
for (const c of classes) P(`| ${c} | ${mg[c] ?? 0} | ${pct(mg[c] ?? 0, tg)} | ${ma[c] ?? 0} | ${pct(ma[c] ?? 0, ta)} | ${mb[c] ?? 0} | ${pct(mb[c] ?? 0, tb)} |`)
P(`| total misses | ${tg} | | ${ta} | | ${tb} | |`)

// ---- accuracy by distance ----
const labels = ['0-10 m', '10-20 m', '20-30 m', '30-45 m', '45-60 m', '60+ m']
P()
P('### Accuracy by distance to the target (shots with a hit / shots)')
P('| distance | guards | other team A | team B |')
P('|---|---|---|---|')
S.accDist = {}
for (let b = 0; b < 6; b++) {
  const cell = (gs) => {
    let s = 0
    let h = 0
    for (const r of runs) for (const g of gs) {
      const v = r.ACC[g]?.[b]
      if (v) {
        s += v[0]
        h += v[1]
      }
    }
    return [s, h]
  }
  const a = cell(['g1', 'g2', 'g3', 'g4', 'g5'])
  const o = cell(['ordA'])
  const e = cell(['B'])
  S.accDist[labels[b]] = { guards: a, ordA: o, B: e }
  P(`| ${labels[b]} | ${a[1]}/${a[0]} = ${pct(a[1], a[0])} | ${o[1]}/${o[0]} = ${pct(o[1], o[0])} | ${e[1]}/${e[0]} = ${pct(e[1], e[0])} |`)
}
// guard misses by distance
P()
P('Guard misses by class and distance (counts):')
const mdist = {}
for (const r of runs) for (const [b, cl] of Object.entries(r.MISSD ?? {})) for (const [c, v] of Object.entries(cl)) ((mdist[b] ??= {})[prim(c)] = (mdist[b][prim(c)] ?? 0) + v)
S.missByDist = mdist
for (let b = 0; b < 6; b++) P(`- ${labels[b]}: ${JSON.stringify(mdist[b] ?? {})}`)

// ---- episodes: an enemy that can see the player ----
// episode: [id, start, last, hit, nHits, gShot, gHit, dead, killer]
const guardIds = new Set(['ridgeline', 'foundry'].includes(map) ? [2, 3, 4, 5, 6] : [2]) // the maps with five bodyguards
const eps = []
for (const r of runs) for (const e of r.episodes) eps.push({ seed: r.seed, id: e[0], start: e[1], last: e[2], hit: e[3], nHits: e[4], gShot: e[5], gHit: e[6], dead: e[7], killer: e[8] })
const hitEps = eps.filter((e) => e.hit >= 0)
const sec = (t) => (t / 60).toFixed(2)
S.episodes = { total: eps.length, withPlayerHit: hitEps.length }
P()
P('### Enemies that can see the player ("episodes"; sees = the bot sight rule: within 60 m, 110 degree cone, clear line)')
P(`- episodes: ${eps.length}; in ${hitEps.length} the enemy also hit the player.`)
const shotAt = eps.filter((e) => e.gShot >= 0)
P(`- a guard fired at the enemy at some time in the episode: ${shotAt.length}/${eps.length} = ${pct(shotAt.length, eps.length)} of all episodes; ${hitEps.filter((e) => e.gShot >= 0).length}/${hitEps.length} = ${pct(hitEps.filter((e) => e.gShot >= 0).length, hitEps.length)} of the episodes where the enemy hit the player`)
const hitNoShot = hitEps.filter((e) => e.gShot < 0)
P(`- enemy hit the player and NO guard ever fired at him during the episode: ${hitNoShot.length}/${hitEps.length} = ${pct(hitNoShot.length, hitEps.length)} (of those, the enemy died anyway: ${hitNoShot.filter((e) => e.dead >= 0).length}; killed by a guard: ${hitNoShot.filter((e) => guardIds.has(e.killer)).length})`)
const latStart = eps.filter((e) => e.gShot >= 0).map((e) => Math.max(0, e.gShot - e.start))
const latHit = hitEps.filter((e) => e.gShot >= 0).map((e) => Math.max(0, e.gShot - e.hit))
const latHitStart = hitEps.filter((e) => e.gShot >= 0).map((e) => Math.max(0, e.gShot - e.start))
S.latency = { fromSeen: [q(latStart, 0.5), q(latStart, 0.9)], fromFirstHit: [q(latHit, 0.5), q(latHit, 0.9)], hitEpFromSeen: [q(latHitStart, 0.5), q(latHitStart, 0.9)] }
P(`- time from "enemy sees the player" to the first guard shot at him (episodes with a guard shot): median ${sec(q(latStart, 0.5))} s, p90 ${sec(q(latStart, 0.9))} s (n ${latStart.length})`)
P(`- time from the enemy's first hit on the player to the first guard shot at him: median ${sec(q(latHit, 0.5))} s, p90 ${sec(q(latHit, 0.9))} s (n ${latHit.length}; 0 = a guard was already firing at him)`)
const gHitEps = eps.filter((e) => e.gHit >= 0)
P(`- a guard HIT the enemy during the episode: ${gHitEps.length}/${eps.length} = ${pct(gHitEps.length, eps.length)} of all episodes; of the hit-the-player episodes ${hitEps.filter((e) => e.gHit >= 0).length}/${hitEps.length} = ${pct(hitEps.filter((e) => e.gHit >= 0).length, hitEps.length)}`)
const killedByGuard = eps.filter((e) => e.dead >= 0 && guardIds.has(e.killer))
const killedByOther = eps.filter((e) => e.dead >= 0 && !guardIds.has(e.killer))
P(`- the enemy died during the episode: ${eps.filter((e) => e.dead >= 0).length} (guard kill ${killedByGuard.length}, player or other bot kill ${killedByOther.length}); episodes ended with the enemy alive: ${eps.filter((e) => e.dead < 0).length}`)
const dur = eps.map((e) => e.last - e.start)
P(`- episode length (first to last tick of seeing): median ${sec(q(dur, 0.5))} s, p90 ${sec(q(dur, 0.9))} s`)

// ---- contact: could guards have engaged? ----
const contact = { n: 0, nGuardsAlive: 0, anyEngage: 0, byReason: {} }
for (const r of runs) {
  contact.n += r.contact.n
  contact.nGuardsAlive += r.contact.nGuardsAlive
  contact.anyEngage += r.contact.anyEngage
  for (const [k, v] of Object.entries(r.contact.byReason)) contact.byReason[k] = (contact.byReason[k] ?? 0) + v
}
S.contact = contact
P()
P('### The moment an enemy first hits the player: what stops each living guard from engaging him')
P(`- first hits (one per enemy and episode): ${contact.n}; guard-checks ${contact.nGuardsAlive}; at least one guard could engage (leash, 60 m sight, cone, line, reach all met): ${contact.anyEngage}/${contact.n} = ${pct(contact.anyEngage, contact.n)}`)
for (const [k, v] of Object.entries(contact.byReason).sort((a, b) => b[1] - a[1])) P(`  - ${k}: ${v} = ${pct(v, contact.nGuardsAlive)}`)

// ---- player deaths ----
const deaths = []
for (const r of runs) for (const d of r.playerDeaths) deaths.push(d)
S.playerDeaths = { n: deaths.length, perMatch: deaths.length / n }
P()
P('### Player deaths (killed by an enemy; link deaths of guards excluded)')
P(`- ${deaths.length} deaths in ${n} matches = ${(deaths.length / n).toFixed(2)} a match (${(deaths.length / minutes).toFixed(2)} a minute)`)
const ge = (k) => deaths.filter((d) => d.guardsAlive >= k).length
S.playerDeaths.ge3 = ge(3)
S.playerDeaths.ge1 = ge(1)
P(`- guards alive at the moment of death: 5: ${deaths.filter((d) => d.guardsAlive === 5).length}, 4: ${deaths.filter((d) => d.guardsAlive === 4).length}, 3: ${deaths.filter((d) => d.guardsAlive === 3).length}, 2: ${deaths.filter((d) => d.guardsAlive === 2).length}, 1: ${deaths.filter((d) => d.guardsAlive === 1).length}, 0: ${deaths.filter((d) => d.guardsAlive === 0).length}`)
P(`- **deaths with at least 3 guards alive: ${ge(3)}/${deaths.length} = ${pct(ge(3), deaths.length)}**; with at least 1: ${pct(ge(1), deaths.length)}`)
const wc = {}
for (const d of deaths) wc[d.weapon] = (wc[d.weapon] ?? 0) + 1
P(`- killer's weapon: ${JSON.stringify(wc)}`)
const dd = deaths.map((d) => d.dist)
P(`- killer distance: median ${q(dd, 0.5)} m, p25 ${q(dd, 0.25)}, p75 ${q(dd, 0.75)}, max ${Math.max(...dd)}; under 10 m: ${pct(dd.filter((x) => x < 10).length, dd.length)}, 10-30: ${pct(dd.filter((x) => x >= 10 && x < 30).length, dd.length)}, over 30: ${pct(dd.filter((x) => x >= 30).length, dd.length)}`)
const front = deaths.filter((d) => Math.abs(d.rel) < 60).length
const side = deaths.filter((d) => Math.abs(d.rel) >= 60 && Math.abs(d.rel) <= 120).length
const back = deaths.filter((d) => Math.abs(d.rel) > 120).length
P(`- killer bearing from the player's facing: front (under 60 deg) ${front}, side ${side}, behind (over 120 deg) ${back}`)
P(`- distinct shooters on the player in the last 3 s: median ${q(deaths.map((d) => d.shooters180), 0.5)}; damage taken in the last 3 s: median ${q(deaths.map((d) => d.dmg180), 0.5).toFixed(0)}`)
const fh = deaths.filter((d) => d.firstHitAgo >= 0).map((d) => d.firstHitAgo)
P(`- time from the killer's first hit (within 10 s) to the death: median ${sec(q(fh, 0.5))} s, p90 ${sec(q(fh, 0.9))} s`)
const ek = deaths.filter((d) => d.epStart >= 0)
P(`- killer was seeing the player for (episode start to death): median ${sec(q(ek.map((d) => d.tick - d.epStart), 0.5))} s`)
const guardsWho = { canEngage: 0, other: 0 }
let nGW = 0
const killerRs = {}
let anyCan = 0
let anyShot = 0
let anyTarget = 0
let anyHit = 0
for (const d of deaths) {
  if (d.guards.some((g) => g.why === 'canEngage')) anyCan++
  if (d.guards.some((g) => g.shotsAtKiller > 0)) anyShot++
  if (d.guards.some((g) => g.target === d.killer)) anyTarget++
  if (d.guards.some((g) => g.hitsOnKiller > 0)) anyHit++
  for (const g of d.guards) {
    killerRs[g.why] = (killerRs[g.why] ?? 0) + 1
    nGW++
  }
}
S.playerDeaths.anyGuardCanEngage = anyCan
S.playerDeaths.anyGuardShotAtKiller = anyShot
P(`- at the moment of death, at least one guard could engage the killer (leash, sight 60 m, cone, line, reach): ${anyCan}/${deaths.length} = ${pct(anyCan, deaths.length)}; at least one guard had the killer as his target: ${pct(anyTarget, deaths.length)}; at least one guard had fired at the killer in the previous 5 s: ${anyShot}/${deaths.length} = ${pct(anyShot, deaths.length)}; had HIT the killer in the previous 5 s: ${pct(anyHit, deaths.length)}`)
P(`- per living guard at death, why he could not engage the killer: ${JSON.stringify(killerRs)} (n ${nGW})`)
const stt = {}
for (const d of deaths) for (const g of d.guards) stt[g.state] = (stt[g.state] ?? 0) + 1
P(`- guard states at the moment of the player's death: ${JSON.stringify(stt)}`)
const ml = deaths.filter((d) => d.minGuardLine >= 0).map((d) => d.minGuardLine)
P(`- distance of the nearest guard to the line killer -> player: median ${q(ml, 0.5)} m (a guard within 0.5 m of the line would take the bullet)`)
S.deathsList = deaths.map((d) => ({ seed: d.seed, tick: d.tick, weapon: d.weapon, dist: d.dist, rel: d.rel, guardsAlive: d.guardsAlive, firstHitAgo: d.firstHitAgo, killer: d.killer, guards: d.guards.map((g) => `${g.slot}:${g.state}:${g.why}:${g.shotsAtKiller}`).join(' ') }))

// ---- guards' place ----
P()
P('### Where the guards stand (sampled every 0.5 s while the player is alive)')
P('| slot | mean distance | within 12 m | bins 0-3 / 3-6 / 6-9 / 9-12 / 12-20 / 20+ | bearing from the player facing: front, front-right, right, back-right, back, back-left, left, front-left |')
P('|---|---|---|---|---|')
S.gd = {}
for (const slot of [1, 2, 3, 4, 5]) {
  const a = { n: 0, sum: 0, in12: 0, hist: [0, 0, 0, 0, 0, 0], rel: Array(8).fill(0) }
  for (const r of runs) {
    const s = r.gd[slot]
    if (!s) continue
    a.n += s.n
    a.sum += s.sum
    a.in12 += s.in12
    for (let i = 0; i < 6; i++) a.hist[i] += s.hist[i]
    for (let i = 0; i < 8; i++) a.rel[i] += s.rel[i]
  }
  if (!a.n) continue
  S.gd[slot] = a
  P(`| ${slot} | ${(a.sum / a.n).toFixed(1)} m | ${pct(a.in12, a.n)} | ${a.hist.map((x) => pct(x, a.n)).join(' / ')} | ${a.rel.map((x) => pct(x, a.n)).join(' / ')} |`)
}

// ---- states and targets ----
P()
P('### What the guards do (share of alive guard-ticks per state)')
P('| slot | ' + ['GUARD', 'ORBIT', 'ENGAGE', 'RETREAT', 'SEEK', 'ROAM'].join(' | ') + ' |')
P('|---|---|---|---|---|---|---|')
S.stateTicks = {}
for (const slot of [1, 2, 3, 4, 5]) {
  const a = {}
  for (const r of runs) for (const [k, v] of Object.entries(r.stateTicks[slot] ?? {})) a[k] = (a[k] ?? 0) + v
  const tot = sum(Object.values(a))
  if (!tot) continue
  S.stateTicks[slot] = a
  P(`| ${slot} | ${['GUARD', 'ORBIT', 'ENGAGE', 'RETREAT', 'SEEK', 'ROAM'].map((k) => pct(a[k] ?? 0, tot)).join(' | ')} |`)
}
const uf = { calm: {}, fire: {} }
const et = { calm: {}, fire: {} }
for (const r of runs) for (const w of ['calm', 'fire']) {
  for (const [k, v] of Object.entries(r.stateUnderFire[w])) uf[w][k] = (uf[w][k] ?? 0) + v
  for (const [k, v] of Object.entries(r.engageTargets[w])) et[w][k] = (et[w][k] ?? 0) + v
}
S.underFire = uf
S.engageTargets = et
P()
P('Guard-ticks by state, when the player was hit in the last 1 s ("fire") and when not ("calm"):')
for (const w of ['fire', 'calm']) {
  const tot = sum(Object.values(uf[w]))
  P(`- ${w} (${tot} guard-ticks): ${Object.entries(uf[w]).map(([k, v]) => `${k} ${pct(v, tot)}`).join(', ')}`)
}
P('What an ENGAGE guard aims at: threat = the shooter of the newest hit on the player, seer = another enemy that can see the player, other = anyone else, blind = no target:')
for (const w of ['fire', 'calm']) {
  const tot = sum(Object.values(et[w]))
  P(`- ${w} (${tot} engage guard-ticks): ${Object.entries(et[w]).map(([k, v]) => `${k} ${pct(v, tot)}`).join(', ')}`)
}
const fsd = runs.flatMap((r) => r.firstShotDelay)
S.firstShotDelay = [q(fsd, 0.25), q(fsd, 0.5), q(fsd, 0.75), q(fsd, 0.9)]
P(`- guard: ticks from a new ENGAGE target to the first shot at it: p25 ${q(fsd, 0.25)}, median ${q(fsd, 0.5)} (${sec(q(fsd, 0.5))} s), p75 ${q(fsd, 0.75)}, p90 ${q(fsd, 0.9)} (n ${fsd.length}; the reaction time of regular is 21 ticks)`)

// ---- engagements (one guard against one acquired target) ----
const engs = runs.flatMap((r) => r.engs ?? [])
if (engs.length) {
  const big = engs.filter((e) => e[1] >= 5)
  const zero = big.filter((e) => e[2] === 0)
  const shots = sum(big.map((e) => e[1]))
  const far = big.filter((e) => e[3] / e[1] >= 30)
  S.engagements = { all: engs.length, big: big.length, zero: zero.length, shotsInZero: sum(zero.map((e) => e[1])), shots }
  P()
  P('### Guard engagements (one guard against one acquired target)')
  P(`- ${engs.length} engagements; ${big.length} with at least 5 shots; of those ${zero.length} = ${pct(zero.length, big.length)} never scored a single hit; ${pct(sum(zero.map((e) => e[1])), shots)} of the shots went into engagements with no hit at all; mean ${(shots / Math.max(1, big.length)).toFixed(1)} shots per engagement`)
  P(`- of the engagements at a mean distance of 30 m or more (${far.length}): ${pct(far.filter((e) => e[2] === 0).length, far.length)} never hit`)
}
const cd = runs.flatMap((r) => r.contact.dists ?? [])
if (cd.length) {
  P()
  P('### Distances at the moment an enemy first hits the player')
  P(`- enemy to player: median ${q(cd.map((x) => x[0]), 0.5)} m, p25 ${q(cd.map((x) => x[0]), 0.25)}, p75 ${q(cd.map((x) => x[0]), 0.75)}`)
  const ng = cd.filter((x) => x[1] >= 0)
  P(`- nearest living guard to that enemy: median ${q(ng.map((x) => x[1]), 0.5)} m, p25 ${q(ng.map((x) => x[1]), 0.25)}, p75 ${q(ng.map((x) => x[1]), 0.75)}; the Kestrel's reach is 45 m: nearest guard beyond 45 m in ${pct(ng.filter((x) => x[1] > 45).length, ng.length)} of the cases`)
}
{
  const cat = { noneCouldEngage: 0, couldEngageNoShot: 0, triedAndMissed: 0, hitButLate: 0 }
  for (const d of deaths) {
    const shot = d.guards.some((g) => g.shotsAtKiller > 0)
    const hit = d.guards.some((g) => g.hitsOnKiller > 0)
    const can = d.guards.some((g) => g.why === 'canEngage')
    if (hit) cat.hitButLate++
    else if (shot) cat.triedAndMissed++
    else if (can) cat.couldEngageNoShot++
    else cat.noneCouldEngage++
  }
  S.deathCategories = cat
  P()
  P('### How the player died, by what his guards did in the 5 s before (each death in exactly one class)')
  P(`- no guard could engage the killer and none fired at him: ${cat.noneCouldEngage} = ${pct(cat.noneCouldEngage, deaths.length)}`)
  P(`- a guard could engage him but none fired at him: ${cat.couldEngageNoShot} = ${pct(cat.couldEngageNoShot, deaths.length)}`)
  P(`- a guard fired at him and never hit him ("tried and missed"): ${cat.triedAndMissed} = ${pct(cat.triedAndMissed, deaths.length)}`)
  P(`- a guard hit him but he still killed the player: ${cat.hitButLate} = ${pct(cat.hitButLate, deaths.length)}`)
  P(`- the player lost ${(sum(runs.map((r) => r.playerDmg ?? 0)) / minutes).toFixed(0)} HP a minute to enemy fire (after armour)`)
}

fs.writeFileSync(`${dir}/summary-${map}-${policy}.json`, JSON.stringify(S))
console.log(out.join('\n'))
