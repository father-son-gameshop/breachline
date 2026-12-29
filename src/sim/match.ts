// Match flow (BL-42 to BL-44): respawn after 3 s on a spawn chosen by the BL-44 rule, and the end of the match.
// Runs inside the sim step, so it is world state and draws no random numbers.
import type { MapData, Vec3 } from '../map/map'
import { actorBox, eyeHeight, yawVectors } from './movement'
import { guardSpot } from './bots'
import { guardPlace, inBounds, occupied, walkable } from './guards'
import { boxGridOf } from './grid'
import { buyCheck, roundWallet } from './selectors'
import { segmentClear } from './raycast'
import { type Actor, PLAYER_ID, type InputFrame, type SimEvent, type SimState, allActors, bodyguardsOf, createActor, equip, slotGun } from './state'
import { BODY, BOT, GRENADES, MATCH, PISTOLS, PRICES, ROUNDS, SMOKE, ticks } from './tuning'


/** A dead actor comes back when the respawn delay has passed. */
export const respawnDue = (state: SimState, a: Actor): boolean => !a.alive && state.tick - a.deathTick >= ticks(MATCH.respawn)

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** C8 "can see": a ray from the enemy's eye to the spawn point + 1.65 m meets no box. No view cone. */
const seesSpawn = (enemy: Actor, spawn: Vec3, map: MapData): boolean =>
  segmentClear(map.boxes, [enemy.pos[0], enemy.pos[1] + eyeHeight(enemy.stance), enemy.pos[2]], [spawn[0], spawn[1] + BODY.eyeStand, spawn[2]], 'sight')

/**
 * BL-44: index into `map.spawns` for an actor that respawns. Own-team spawns only; a spawn whose box overlaps a living
 * actor is out. Then drop spawns with a visible enemy within 15 m, take the one fewest enemies can see, then the one whose
 * nearest enemy is farthest, then the lowest index. If every spawn is unsafe, take the one whose nearest visible enemy is farthest.
 */
export function chooseSpawn(state: SimState, a: Actor, map: MapData): number {
  boxGridOf(map) // the "can see" rays go through the grid (BL-135)
  const all = allActors(state)
  const enemies = all.filter((o) => o.alive && o.team !== a.team)
  const others = all.filter((o) => o.alive && o.id !== a.id)
  const own = map.spawns.flatMap((s, index) => (s.team === a.team ? [{ index, pos: s.pos }] : []))
  const otherBoxes = others.map((o) => actorBox(o))
  const free = own.filter((s) => !occupied(s.pos, others, otherBoxes))
  const pool = free.length > 0 ? free : own
  const rated = pool.map((s) => {
    const seen = enemies.filter((e) => seesSpawn(e, s.pos, map))
    return {
      index: s.index,
      seenBy: seen.length,
      nearestSeen: seen.length === 0 ? Infinity : Math.min(...seen.map((e) => dist(e.pos, s.pos))),
      nearest: enemies.length === 0 ? Infinity : Math.min(...enemies.map((e) => dist(e.pos, s.pos))),
    }
  })
  const legal = rated.filter((r) => r.nearestSeen > MATCH.spawnSafeRange)
  // `rated` keeps spawn order, so the first of equals is the lowest index.
  const best = <T>(list: T[], better: (x: T, y: T) => boolean): T => list.reduce((m, x) => (better(x, m) ? x : m))
  if (legal.length === 0) return best(rated, (x, y) => x.nearestSeen > y.nearestSeen).index
  return best(legal, (x, y) => x.seenBy < y.seenBy || (x.seenBy === y.seenBy && x.nearest > y.nearest)).index
}

/** Raw guard spots round the player: back-right (the guard spot), then right, left, behind and in front at the same distance. */
function rawSpots(p: Actor): Vec3[] {
  const { forward, right } = yawVectors(p.yaw)
  const r = Math.hypot(BOT.guardBack, BOT.guardSide)
  const at = (f: number, s: number): Vec3 => [p.pos[0] + forward[0] * f + right[0] * s, p.pos[1], p.pos[2] + forward[1] * f + right[1] * s]
  return [at(-BOT.guardBack, BOT.guardSide), at(0, r), at(0, -r), at(-r, 0), at(r, 0)]
}

/** The 15 m rule of BL-44: an enemy within `MATCH.spawnSafeRange` that can see the spot makes it unsafe. */
const seenByEnemy = (state: SimState, a: Actor, pos: Vec3, map: MapData): boolean => allActors(state).some((o) => o.alive && o.team !== a.team && dist(o.pos, pos) <= MATCH.spawnSafeRange && seesSpawn(o, pos, map))

/**
 * BL-91: where a bodyguard comes back while the player lives: the waypoint nearest his guard spot that is 3 to 5 m (flat) from the player; with no such
 * waypoint the raw guard spot, then the spot at the player's right, left, behind and in front, the first one that is walkable and overlaps no living actor; and no enemy within 15 m
 * of it can see it. Otherwise null and the normal BL-44 spawn is used.
 */
function guardRespawn(state: SimState, a: Actor, map: MapData): { pos: Vec3; yaw: number } | null {
  const p = state.player
  if (a.guardOf === null || !p.alive) return null
  if (bodyguardsOf(map) > 1) { // BL-142 rule 7: five bodyguards, each at his own slot
    const spot = guardPlace(state, a, map)
    return spot && !seenByEnemy(state, a, spot, map) ? { pos: spot, yaw: p.yaw } : null
  }
  const others = allActors(state).filter((o) => o.alive && o.id !== a.id)
  const waypoint = guardSpot(map, p, [3, 5])
  const d = Math.hypot(waypoint[0] - p.pos[0], waypoint[2] - p.pos[2])
  const spots = d < 3 || d > 5 ? rawSpots(p) : [waypoint, ...rawSpots(p)]
  const pos = spots.find((s) => inBounds(s, map) && walkable(s, map) && !occupied(s, others)) // as chooseSpawn: a box that overlaps a living actor is out
  return pos && !seenByEnemy(state, a, pos, map) ? { pos, yaw: p.yaw } : null
}

/** Puts a dead actor back on the spawn BL-44 picks (a bodyguard: beside the living player, BL-91), with full health and a full loadout; kills, deaths and assists stay. */
export function respawn(state: SimState, a: Actor, map: MapData, events: SimEvent[], at?: { pos: Vec3; yaw: number }): void {
  const spawn = at ?? guardRespawn(state, a, map) ?? map.spawns[chooseSpawn(state, a, map)]!
  const keep = { kills: a.kills, deaths: a.deaths, assists: a.assists, streak: a.streak, deathTick: a.deathTick, loadout: a.ownLoadout ?? a.loadout, attachment: a.attachment, guardOf: a.guardOf, guardSlot: a.guardSlot, grenades: a.grenades, grenadeHeld: a.grenadeHeld, smokes: a.smokes, smokeHeld: a.smokeHeld }
  Object.assign(a, createActor(a.id, a.team, spawn.pos, spawn.yaw), keep)
  const give = a.id === PLAYER_ID && state.respawnLoadout ? state.respawnLoadout : keep.loadout // BL-192: only the player reads respawnLoadout
  if (give) equip(a, give.primary, give.secondary, give.primary2)
  a.protectedUntil = state.tick + ticks(MATCH.spawnProtect) + 1 // BL-44: protected from this tick through tick + 180
  events.push({ type: 'spawn', tick: state.tick, actorId: a.id, pos: [...spawn.pos] })
}

/** Respawns every actor that is due. Called once per tick, before any actor acts. */
export function respawnAll(state: SimState, map: MapData, events: SimEvent[]): void {
  if (map.elimination) return // BL-213: the dead stay dead
  for (const a of allActors(state)) if (respawnDue(state, a)) respawn(state, a, map, events)
}

/**
 * BL-42: the match ends only when time runs out (owner decision 2026-12-11: no kill limit); the higher score wins and
 * equal scores are a draw. Sets phase `ended` and emits `match_end`. Called at the end of a tick.
 * BL-213: on an elimination map the match also ends when a team has no living actor, and the living, not the score, decide.
 */
export function checkMatchEnd(state: SimState, events: SimEvent[], map?: MapData): void {
  if (state.phase !== 'live') return
  if (state.round) return checkRoundEnd(state, events)
  const { A, B } = state.score
  let [a, b] = [A, B]
  if (map?.elimination) {
    const living = allActors(state).filter((o) => o.alive)
    a = living.filter((o) => o.team === 'A').length
    b = living.length - a
  }
  if (state.timeLeft > 0 && !(map?.elimination && (a === 0 || b === 0))) return
  state.phase = 'ended'
  events.push({ type: 'match_end', tick: state.tick, winner: a > b ? 'A' : b > a ? 'B' : 'draw', scores: { A, B } })
}

// ---- rounds (BL-214 to BL-216), only on a state with `round` ----------------------------------------------------------------------

/**
 * BL-216 rule 1 and BL-214 rules 2 to 4, at the end of a tick: pays the player's kills, then decides the round when a side is all dead or the
 * time is out. A side with `ROUNDS.wins` wins ends the match; otherwise the next round starts `ROUNDS.pause` seconds later.
 */
function checkRoundEnd(state: SimState, events: SimEvent[]): void {
  const r = state.round!
  const me = state.player
  const pay = (n: number): void => void (r.money = Math.min(ROUNDS.max, r.money + n))
  for (const ev of events) if (ev.type === 'kill' && ev.actorId === me.id && state.bots.some((b) => b.id === ev.targetId && b.team !== me.team)) pay(ROUNDS.kill)
  if (r.over > 0) return
  const living = allActors(state).filter((o) => o.alive)
  const a = living.filter((o) => o.team === 'A').length
  const b = living.length - a
  if (state.timeLeft > 0 && a > 0 && b > 0) return
  const winner = a > b ? 'A' : b > a ? 'B' : 'draw'
  if (winner !== 'draw') r.wins[winner] += 1
  if (winner === me.team) {
    pay(ROUNDS.win)
    r.losses = 0
  } else {
    pay(Math.min(ROUNDS.lossMax, ROUNDS.loss + ROUNDS.lossStep * r.losses))
    r.losses += 1
  }
  if (r.wins.A < ROUNDS.wins && r.wins.B < ROUNDS.wins) {
    r.over = ticks(ROUNDS.pause)
    return
  }
  state.phase = 'ended'
  events.push({ type: 'match_end', tick: state.tick, winner, scores: { ...r.wins } })
}

/** BL-214 rules 4 and 5: everyone alive on a pad of his team (the order of the match start), survivors with the guns held, the dead with the start loadout. */
function startRound(state: SimState, map: MapData, events: SimEvent[]): void {
  const r = state.round!
  r.n += 1
  r.freeze = ticks(ROUNDS.freeze)
  state.timeLeft = ticks(ROUNDS.time)
  state.guns = []
  state.pickups = []
  state.projectiles = []
  state.clouds = []
  const placed = { A: 0, B: 0 }
  for (const a of allActors(state)) {
    const pads = map.spawns.filter((s) => s.team === a.team)
    const botOwn = a.alive && a.id !== PLAYER_ID ? a.ownLoadout : null // a surviving bot keeps a taken gun, but still dies back to its own (BL-214 rule 5)
    if (a.alive) a.ownLoadout = null // the guns in hand are his own from now
    else if (a.id === PLAYER_ID) [a.loadout, a.ownLoadout] = [{ primary: 'p10', primary2: null, secondary: null }, null]
    respawn(state, a, map, events, pads[placed[a.team]++ % pads.length]!)
    a.ownLoadout = botOwn
    a.protectedUntil = 0 // the freeze replaces the spawn protection
    a.grenades = a.id === PLAYER_ID ? GRENADES.start : 0
    a.smokes = a.id === PLAYER_ID ? SMOKE.start : 0
  }
}

/** BL-215 rule 2: buys a gun and puts it in hand; the other gun keeps its ammunition. Does nothing when `buyCheck` refuses. */
export function buyGun(state: SimState, map: MapData, id: string): void {
  if (!buyCheck(state, map, id).ok) return
  const p = state.player
  const { main, side } = roundWallet(state)
  state.round!.money -= PRICES[id]!
  const pistol = PISTOLS.includes(id)
  const m = pistol ? main : id
  const s = pistol ? id : side
  const kept = [0, 1, 2].flatMap((i) => (slotGun(p, i) ? [{ gun: slotGun(p, i)!, mag: i === p.slot ? p.mag : p.mags[i]!, reserve: p.reserve[i]! }] : []))
  equip(p, m ?? s ?? 'p10', m ? (s ?? 'p10') : null)
  p.mags[0] = p.mag
  for (const k of kept) {
    const i = [0, 1, 2].find((j) => slotGun(p, j) === k.gun)
    if (i !== undefined) [p.mags[i], p.reserve[i]] = [k.mag, k.reserve]
  }
  p.slot = slotGun(p, 0) === id ? 0 : 2
  p.weapon = id
  p.mag = p.mags[p.slot]!
  p.ownLoadout = null
  p.reloading = false
  p.reloadTicks = 0
}

/**
 * The start of a tick of a round match: starts the next round when the pause is over, takes the player's buy order, holds everyone during the
 * freeze (looking only, BL-215 rule 1) and otherwise runs the round clock. Returns the frames the tick uses.
 */
export function roundTick(state: SimState, frames: Record<number, InputFrame>, map: MapData, events: SimEvent[]): Record<number, InputFrame> {
  const r = state.round!
  if (r.over > 0 && --r.over === 0) {
    startRound(state, map, events)
    r.freeze -= 1
    return {} // the frames of this tick were made for the old round; each actor's fresh `input` faces the way of his pad
  }
  const order = frames[PLAYER_ID]?.buy
  if (order) buyGun(state, map, order)
  if (r.freeze === 0) {
    if (r.over === 0 && state.timeLeft > 0) state.timeLeft -= 1
    return frames
  }
  r.freeze -= 1
  return Object.fromEntries(allActors(state).map((a) => [a.id, { ...(frames[a.id] ?? a.input), buttons: 0, moveX: 0, moveZ: 0 }]))
}
