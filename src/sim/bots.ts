// Bots (BL-31 to BL-39, BL-R7, C9). A bot acts only by producing an InputFrame: brain(state, brains, botId, map, heard).
// Brains are plain data outside the world state (with their own RNG number), so replaying recorded frames reproduces the
// world exactly. All logic runs inside the fixed sim step's input phase; there is no per-frame bot code.
import type { MapData, Vec3 } from '../map/map'
import { boxGridOf } from './grid'
import { guardPlace, orbitGoal, slotSpot } from './guards'
import { SAME_LEVEL, astar, distancesFrom, lift, navOf, pathLength, snap } from './nav'
import { bodyHeight, eyeHeight, yawVectors } from './movement'
import { segmentClear } from './raycast'
import { smokeBlocks } from './smoke'
import { floorOf, gunInReach } from './selectors'
import { type Actor, type InputFrame, PLAYER_ID, type SimEvent, type SimState, type Team, addedGuards, allActors, bodyguardsOf, buttonMask, createActor, equip, random, teamSize } from './state'
import { BODY, BOT, DT, GUNS, HEALTH, fireInterval, guardReach, ticks } from './tuning'

export type BotState = 'ROAM' | 'ENGAGE' | 'SEEK' | 'RETREAT' | 'GUARD' | 'ORBIT' // GUARD is the bodyguard's own state in place of ROAM (BL-91); ORBIT is bodyguard 5's (BL-143)

/** One bot's mind: state machine state, timers, target and path. Plain data (JSON round trip). */
export interface BotBrain {
  name: string
  role: 'upstairs' | null // BL-94: on a map with buildings, 2 bots per team roam and seek among upper-floor cover points
  state: BotState
  seq: number
  target: number | null
  engageStart: number // tick the current target was first seen: starts both the reaction delay and the tracking time
  retargetAt: number
  errAngle: number // direction of the starting aim error, radians (bot RNG)
  lastKnown: Vec3 | null
  seekUntil: number
  roam: Vec3 | null // ROAM's random waypoint in TDM
  dest: Vec3 | null // the goal the current path was planned for; a change of goal re-plans
  path: number[] // remaining waypoint indexes
  blocked: boolean // the goal has no path: stay put
  cover: Vec3 | null // RETREAT goal
  goalPoint: 'A' | 'B' | 'C' | null // Control: the capture point ROAM is heading for or holding
  strafe: -1 | 1
  strafeUntil: number
  fireUntil: number
  restUntil: number
  lastPos: Vec3
  moving: boolean // the last frame asked to move
  still: number // ticks asked to move without moving
  sidestepUntil: number // tick until which the walk direction is turned a quarter turn to the right (BL-33)
  holdUntil: number // BL-94: tick the upstairs bot's window hold ends (0: none)
  holdAt: Vec3 | null // BL-94: the cover point held last; no new hold starts there
  lostAt: number // BL-32: tick of the first ENGAGE tick without a visible enemy (the lose-sight grace runs from it), -1 none
  deafUntil: number // BL-181: tick until which ROAM ignores shots (set when SEEK ends); kept by setState
  stand: { x: number; z: number; since: number; until: number } | null // BL-180: the ENGAGE hold count of an ordinary bot; `until` is the end of its advance; null after every setState
}

export interface BotBrains {
  rng: number // bot RNG stream, seeded from the match seed; separate from the gun RNG (BL-R2)
  bots: Record<number, BotBrain>
}

export function createBotBrains(seed: number): BotBrains {
  return { rng: (seed ^ 0x9e3779b9) >>> 0, bots: {} }
}

const rad = (deg: number): number => (deg * Math.PI) / 180
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const flat = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2])
const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
/** BL-94 "within r on the same level": flat distance under r and a height difference under `SAME_LEVEL`. */
const near = (a: Vec3, b: Vec3, r: number): boolean => flat(a, b) < r && Math.abs(a[1] - b[1]) < SAME_LEVEL
const between = (brains: BotBrains, lo: number, hi: number): number => lo + (hi - lo) * random(brains)

const pullPools = new WeakMap<MapData, Vec3[]>()

/**
 * ROAM's goal from ONE draw `r` (BL-139 knob 1). Without `map.roamPull` it is `pos[floor(r x n)]`, as always. With it a draw below `share` picks
 * from the waypoints inside the pull zones and the rest of the draw range spreads over every waypoint: still one draw, no new stream.
 */
export function roamGoal(map: MapData, pos: Vec3[], r: number): Vec3 {
  const pull = map.roamPull
  if (!pull) return pos[Math.floor(r * pos.length)]!
  let pool = pullPools.get(map)
  if (!pool) {
    pool = pos.filter((p) => pull.zones.some((z) => p[0] >= z.x0 && p[0] <= z.x1 && p[2] >= z.z0 && p[2] <= z.z1))
    pullPools.set(map, pool)
  }
  if (r < pull.share) return pool[Math.floor((r / pull.share) * pool.length)]!
  return pos[Math.floor(((r - pull.share) / (1 - pull.share)) * pos.length)]!
}

export function newBrain(name: string, pos: Vec3, state: BotState = 'ROAM', role: BotBrain['role'] = null): BotBrain {
  return {
    name, role, state, seq: 0, target: null, engageStart: 0, retargetAt: 0, errAngle: 0, lastKnown: null, seekUntil: 0,
    roam: null, dest: null, path: [], blocked: false, cover: null, goalPoint: null, strafe: 1, strafeUntil: 0, fireUntil: 0, restUntil: 0,
    lastPos: [...pos], moving: false, still: 0, sidestepUntil: 0, holdUntil: 0, holdAt: null, lostAt: -1, deafUntil: 0, stand: null,
  }
}

/**
 * Adds teamSize(map) - 1 friendly bots (Meridian-2..N) and teamSize(map) enemy bots (Ashfall-1..N) on distinct own-team spawns with a seeded random primary (BL-31, BL-94, C9).
 * `perSide` (BL-141, BL-146 rule 3, whole number 1 to `teamSize(map)`, else ignored) replaces `teamSize(map)`; the bodyguards a map adds to team A (`addedGuards`, 5 on Ridgeline) come on
 * on top and are not counted in it: team A is `size - 1 + addedGuards(map)` bots. The first `bodyguardsOf(map)` bots of team A are the guard slots (BL-142 rule 2): with picks
 * (`state.bodyguards`) they are tagged and equipped, and on a five-guard map placed round the player after all bots exist; without picks they are ordinary roamers.
 */
export function spawnBots(state: SimState, brains: BotBrains, map: MapData, perSide?: number): void {
  const size = perSide !== undefined && Number.isInteger(perSide) && perSide >= 1 && perSide <= teamSize(map) ? perSide : teamSize(map)
  coverSnapsOf(map) // filled once at match start (about 60 ms on Longshore), not at the first RETREAT
  const groups: { team: Team; name: string; count: number; first: number; spawnOffset: number }[] = [
    { team: 'A', name: BOT.nameA, count: size - 1 + addedGuards(map), first: 2, spawnOffset: 1 }, // the player is Meridian slot 1 on the first spawn
    { team: 'B', name: BOT.nameB, count: size, first: 1, spawnOffset: 0 },
  ]
  for (const g of groups) {
    const spawns = map.spawns.filter((s) => s.team === g.team)
    for (let i = 0; i < g.count; i++) {
      const spawn = spawns[(i + g.spawnOffset) % spawns.length]!
      const bot = createActor(state.nextId++, g.team, spawn.pos, spawn.yaw)
      const drawn = BOT.primaries[Math.floor(random(brains) * BOT.primaries.length)]! // drawn for the bodyguard too, so the stream is the same with and without him (BL-91)
      const guard = g.team === 'A' && i < bodyguardsOf(map) ? state.bodyguards?.[i] ?? null : null // the slot bots of team A with picks
      equip(bot, guard?.primary ?? drawn, guard?.secondary ?? BOT.secondary)
      if (guard) [bot.guardOf, bot.guardSlot] = [PLAYER_ID, i + 1]
      state.bots.push(bot)
      const upstairs = map.buildings !== undefined && !guard && i >= g.count - 2 // the two highest ids of the team, never the bodyguard (BL-94)
      brains.bots[bot.id] = newBrain(`${g.name}-${g.first + i}`, bot.pos, guard ? (bot.guardSlot === 5 ? 'ORBIT' : 'GUARD') : 'ROAM', upstairs ? 'upstairs' : null)
    }
  }
  if (bodyguardsOf(map) > 1) { // BL-142 rule 7 (match start): the five stand round the player, not on pads 1 to 5; the rest keep their pads
    for (const bot of state.bots) {
      const spot = bot.guardSlot === null ? null : guardPlace(state, bot, map)
      if (spot) [bot.pos, bot.yaw] = [spot, state.player.yaw]
    }
  }
}

const eyePos = (a: Actor): Vec3 => [a.pos[0], a.pos[1] + eyeHeight(a.stance), a.pos[2]]
const centre = (a: Actor): Vec3 => [a.pos[0], a.pos[1] + bodyHeight(a.stance) / 2, a.pos[2]]

/** Yaw and pitch that point from one position at another (C3 axes). */
function anglesTo(from: Vec3, to: Vec3): { yaw: number; pitch: number } {
  const dx = to[0] - from[0]
  const dz = to[2] - from[2]
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(to[1] - from[1], Math.hypot(dx, dz)) }
}

/** Sight (BL-34, BL-136): within the map's `botSight` (when it has one), inside the 110 degree view cone (yaw only) and no map box (glass excepted, BL-86) between the eye and the enemy's box centre. `fullWithin` (BL-179): an enemy at most this far (3D, feet to feet) is seen whatever the yaw. */
export function canSee(a: Actor, enemy: Actor, map: MapData, fullWithin?: number, clouds: SimState['clouds'] = []): boolean {
  if (map.botSight !== undefined && dist3(eyePos(a), centre(enemy)) > map.botSight) return false // BL-136: beyond the map's sight limit (3D, exactly the limit is seen), before the cone and the ray
  const toEnemy = anglesTo(a.pos, enemy.pos).yaw
  if (Math.abs(wrap(toEnemy - a.yaw)) > rad(BOT.viewCone / 2) && !(fullWithin !== undefined && dist3(a.pos, enemy.pos) <= fullWithin)) return false
  boxGridOf(map)
  return segmentClear(map.boxes, eyePos(a), centre(enemy), 'sight') && !smokeBlocks(clouds, eyePos(a), centre(enemy)) // BL-201 rule 6
}

/** Position of the nearest unsuppressed enemy shot within hearing range among the events, or null (BL-35). */
export function hearShot(state: SimState, a: Actor, events: SimEvent[]): Vec3 | null {
  let best: Vec3 | null = null
  let bestD: number = BOT.hearRange
  for (const e of events) {
    if (e.type !== 'shot' || e.suppressed || !e.pos) continue
    const shooterId = e.ownerId ?? e.actorId // a drone's shot belongs to its owner's team
    const shooter = allActors(state).find((o) => o.id === shooterId)
    if (!shooter || shooter.team === a.team) continue
    const d = dist3(a.pos, e.pos) // hearing is 3D (BL-94)
    if (d <= bestD) [best, bestD] = [e.pos, d]
  }
  return best
}

/** Aim error in radians after `trackTicks` of continuous tracking: the start value, shrinking linearly over 1.5 s (BL-36) to `shrinkTo` times it (default `BOT.aimShrinkTo`, 30%; the five Ridgeline bodyguards pass `BOT.guard.aimShrinkTo`, BL-173). */
export function aimErrorRad(difficulty: SimState['difficulty'], trackTicks: number, shrinkTo: number = BOT.aimShrinkTo): number {
  const shrink = clamp(trackTicks / ticks(BOT.aimShrinkTime), 0, 1)
  return rad(BOT.difficulty[difficulty].aimErrorDeg) * (1 - (1 - shrinkTo) * shrink)
}

/** True when a living teammate of `a` (not `a` itself) is within the cover radius of `p`: the point is held (BL-38). */
function held(state: SimState, a: Actor, p: Vec3): boolean {
  return allActors(state).some((o) => o.alive && o.team === a.team && o.id !== a.id && dist3(o.pos, p) <= BOT.coverRadius)
}

// Per-map cache of a pure derivation (the waypoint each cover point snaps to); the map is static data.
const coverSnaps = new WeakMap<MapData, number[]>()
function coverSnapsOf(map: MapData): number[] {
  let snaps = coverSnaps.get(map)
  if (!snaps) coverSnaps.set(map, (snaps = map.coverPoints.map((c) => snap(map, c.pos))))
  return snaps
}

/** The cover point with the shortest path from a position, or null if none is reachable; `skip` drops held points (BL-38). One Dijkstra from the bot's waypoint, cover snaps cached per map. */
export function nearestCover(map: MapData, from: Vec3, skip?: (p: Vec3) => boolean): Vec3 | null {
  const snaps = coverSnapsOf(map)
  const nav = navOf(map)
  const d = nav.pos.length > 0 ? distancesFrom(nav, snap(map, from)) : [0] // no waypoints: every cover point is "at" waypoint 0, as before
  let best: Vec3 | null = null
  let bestLen = Infinity
  map.coverPoints.forEach((c, i) => {
    if (skip?.(c.pos)) return
    if (d[snaps[i]!]! < bestLen) [best, bestLen] = [c.pos, d[snaps[i]!]!]
  })
  return best
}

/** Cover points on floor 2 and up: the goals of an upstairs bot (BL-94). Cached per map (the map is static data). */
const upperCache = new WeakMap<MapData, Vec3[]>()
const upperCovers = (map: MapData): Vec3[] => {
  let list = upperCache.get(map)
  if (!list) upperCache.set(map, (list = map.coverPoints.filter((c) => floorOf(c.pos[1]) >= 2).map((c) => c.pos)))
  return list
}
/** The ROAM pick list of an upstairs bot: the upper cover points, never the point just held (BL-94). */
const upperGoals = (map: MapData, b: BotBrain): Vec3[] => upperCovers(map).filter((c, _i, all) => !(b.holdAt && all.length > 1 && dist3(c, b.holdAt) < 1e-6))

/**
 * The bodyguard's guard spot (BL-91, BL-94): behind and to the right of the player's facing, snapped to the nearest waypoint on the player's
 * level (|dy| < 1.0 m); with none on his level, the nearest by 3D distance. With a `band` (the respawn) the waypoint must also lie that flat distance from the player.
 */
export function guardSpot(map: MapData, p: Actor, band?: [number, number]): Vec3 {
  const { forward, right } = yawVectors(p.yaw)
  const raw: Vec3 = [p.pos[0] - forward[0] * BOT.guardBack + right[0] * BOT.guardSide, p.pos[1], p.pos[2] - forward[1] * BOT.guardBack + right[1] * BOT.guardSide]
  const nav = navOf(map)
  if (nav.pos.length === 0) return raw
  const level = nav.pos.flatMap((w, i) => (Math.abs(w[1] - p.pos[1]) < SAME_LEVEL ? [i] : []))
  if (band) {
    // BL-91 respawn: the waypoint nearest the raw spot among those whose flat distance from the player lies in the band
    let best = -1
    let bestD = Infinity
    for (const i of level) {
      const w = nav.pos[i]!
      const f = Math.hypot(w[0] - p.pos[0], w[2] - p.pos[2])
      const d = dist3(w, raw)
      if (f >= band[0] && f <= band[1] && d < bestD) [best, bestD] = [i, d]
    }
    if (best >= 0) return [...nav.pos[best]!]
  }
  // 2026-12-07: only waypoints the player can see, so the spot is never behind a wall from him; none visible: the whole level.
  // BL-135: searched outward from the raw spot, stopping at the first waypoint that is both seen by the player and clear from the raw spot (the `snap` rule over
  // the seen waypoints); the answer is the one the scan of the whole level gave, found with a handful of rays instead of one for every level waypoint.
  if (level.length === 0) return [...nav.pos[snap(map, raw)]!]
  boxGridOf(map)
  const chest = centre(p)
  const from = lift(raw)
  const dists = new Map(level.map((i) => [i, dist3(nav.pos[i]!, raw)]))
  const order = [...level].sort((i, j) => dists.get(i)! - dists.get(j)! || i - j)
  const clearFromRaw = (i: number): boolean => segmentClear(map.boxes, from, lift(nav.pos[i]!))
  let nearestSeen = -1
  for (const i of order) {
    if (!segmentClear(map.boxes, chest, lift(nav.pos[i]!))) continue
    if (nearestSeen < 0) nearestSeen = i
    if (clearFromRaw(i)) return [...nav.pos[i]!]
  }
  if (nearestSeen >= 0) return [...nav.pos[nearestSeen]!] // none of the seen waypoints sees the raw spot: the nearest of them
  return [...nav.pos[order.find(clearFromRaw) ?? order[0]!]!] // none seen: the snap rule over the whole level
}

/** Clear sight from one spot to another for both edges of a body, not only its middle: a corner the body would hang on is not clear (BL-211 rule 5). */
function bodyClear(map: MapData, from: Vec3, to: Vec3): boolean {
  const d = flat(from, to)
  if (d < 1e-6) return true
  const [x, z] = [(to[0] - from[0]) / d, (to[2] - from[2]) / d]
  const half = (BODY.width / 2 - 0.01) * (Math.abs(x) + Math.abs(z)) // half the box's width across the walk; the centimetre lets a body slide along a wall it touches
  return [-half, half].every((s) => segmentClear(map.boxes, lift([from[0] - z * s, from[1], from[2] + x * s]), lift([to[0] - z * s, to[1], to[2] + x * s])))
}

/** Moves one step toward a goal along the waypoint path; returns a unit world direction, or null when arrived or unreachable. */
function steer(map: MapData, a: Actor, b: BotBrain, goal: Vec3, stopDist: number): [number, number] | null {
  const nav = navOf(map)
  if (!b.dest || !near(b.dest, goal, 1 + 1e-9)) { // re-plan when the goal moved more than 1 m flat or to another level (BL-94)
    // BL-211 rule 5 (maps with rounds): a goal that moves is planned on from the waypoint being walked to, not from the nearest one, which can lie the other way at every re-plan
    const ahead = map.rounds && b.dest ? b.path[0] : undefined
    const start = ahead !== undefined && bodyClear(map, a.pos, nav.pos[ahead]!) ? ahead : undefined
    b.dest = [...goal]
    const path = nav.pos.length > 0 ? astar(nav, start ?? snap(map, a.pos), snap(map, goal)) : [] // no waypoints: walk straight
    b.path = path ?? []
    if (b.path.length > 1) { // BL-33 (2026-12-07): drop a first node that lies behind the bot along the leg, so he does not walk back to it
      const p0 = nav.pos[b.path[0]!]!
      const p1 = nav.pos[b.path[1]!]!
      const behind = (p0[0] - a.pos[0]) * (p1[0] - p0[0]) + (p0[2] - a.pos[2]) * (p1[2] - p0[2]) < 0
      if (behind && (map.rounds ? bodyClear(map, a.pos, p1) : segmentClear(map.boxes, lift(a.pos), lift(p1)))) b.path.shift() // a wall in the shortcut (a hairpin) keeps the node
    }
    b.blocked = path === null // unreachable: the bot stays put (BL-33)
  }
  if (b.blocked) return null
  // BL-211 rule 5: on a map with rounds a waypoint at a corner is reached only when the body can walk on to the next one
  const reached = (): boolean => !map.rounds || b.path.length < 2 || near(a.pos, nav.pos[b.path[0]!]!, 0.1) || bodyClear(map, a.pos, nav.pos[b.path[1]!]!)
  while (b.path.length > 0 && near(a.pos, nav.pos[b.path[0]!]!, BOT.arriveDist) && reached()) b.path.shift()
  if (b.path.length === 0 && near(a.pos, goal, stopDist)) return null
  const to = b.path.length > 0 ? nav.pos[b.path[0]!]! : goal
  const d = flat(a.pos, to)
  return d < 1e-6 ? null : [(to[0] - a.pos[0]) / d, (to[2] - a.pos[2]) / d]
}

function setState(b: BotBrain, s: BotState): void {
  const keepTrip = s === 'ENGAGE' && b.role === 'upstairs' && b.roam !== null && floorOf(b.roam[1]) >= 2 // BL-94: the trip to the upper-floor goal goes on in ENGAGE
  b.state = s
  b.target = null // a new state starts a fresh sighting: reaction and tracking restart
  b.lostAt = -1
  b.stand = null // BL-180: every change of state starts a new hold count
  if (!keepTrip) {
    b.roam = null
    b.dest = null
    b.path = []
    b.blocked = false
  }
  b.goalPoint = null
  if (s !== 'RETREAT') b.cover = null
}

/** The nearest capture point the team does not own (all owned: the nearest owned one), kept until captured (BL-32, C9). */
function chooseGoalPoint(state: SimState, map: MapData, a: Actor, b: BotBrain): Vec3 | null {
  const notOwned = state.points.filter((p) => p.owner !== a.team)
  const cur = state.points.find((p) => p.id === b.goalPoint)
  if (!cur || (notOwned.length > 0 && cur.owner === a.team)) {
    const nav = navOf(map)
    const from = snap(map, a.pos)
    let bestLen = Infinity
    b.goalPoint = null
    for (const p of notOwned.length > 0 ? notOwned : state.points) {
      const cp = map.capturePoints.find((c) => c.id === p.id)
      const path = cp && astar(nav, from, snap(map, cp.pos))
      const len = path ? pathLength(nav, path) : Infinity
      if (len < bestLen) [b.goalPoint, bestLen] = [p.id, len]
    }
  }
  return map.capturePoints.find((c) => c.id === b.goalPoint)?.pos ?? null
}

/**
 * One bot's InputFrame for the next tick (BL-R7). `heard` are the events of the previous tick (hearing, BL-35).
 * Reads the state, changes only the bot's brain and the bot RNG; never the world state or the gun RNG.
 */
export function brain(state: SimState, brains: BotBrains, botId: number, map: MapData, heard: SimEvent[] = []): InputFrame {
  const a = state.bots.find((o) => o.id === botId)
  const b = brains.bots[botId]
  if (!a || !b) throw new Error(`no bot ${botId}`)
  const t = state.tick
  const diff = BOT.difficulty[state.difficulty]
  const frame = (buttons: number, moveX: number, moveZ: number, yaw: number, pitch: number): InputFrame => ({ id: botId, seq: ++b.seq, buttons, moveX, moveZ, yaw, pitch })

  // The bodyguard (BL-91) has GUARD where others have ROAM and never SEEKs; `anchor` is the player, or himself while the player is dead.
  const orbit = a.guardSlot === 5 // bodyguard 5 circles the player (BL-143) and, in ENGAGE, never moves
  const home: BotState = a.guardOf === null ? 'ROAM' : orbit ? 'ORBIT' : 'GUARD'
  const guarded = a.guardOf === null ? undefined : allActors(state).find((o) => o.id === a.guardOf && o.alive)
  const anchor: Vec3 = guarded?.pos ?? a.pos

  if (!a.alive) {
    setState(b, home)
    b.target = null
    b.holdUntil = 0
    b.holdAt = null
    return frame(0, 0, 0, a.yaw, a.pitch)
  }

  if (state.round?.freeze) { // BL-215: nothing to do but wait; the old round's target, path and hold are dropped
    setState(b, home)
    b.holdUntil = 0
    b.holdAt = null
    b.moving = false
    b.still = 0
    return frame(0, 0, 0, a.yaw, a.pitch)
  }

  // stuck detection: asked to move last frame but did not move
  b.still = b.moving && flat(a.pos, b.lastPos) < 0.01 ? b.still + 1 : 0
  b.lastPos = [...a.pos]
  let jump = false
  // BL-211 rule 5: on a map with rounds a bot does not hop at a teammate in its way: of two walking ones the lower id walks on and the other gives way, and one that stands is walked round
  const mates = map.rounds ? allActors(state).filter((o) => o.alive && o.team === a.team && o.id !== a.id && dist3(o.pos, a.pos) < BOT.giveWayDist) : []
  const walks = (o: Actor): boolean => brains.bots[o.id]?.moving === true
  if (b.still > BOT.stuckTicks) {
    const { forward, right } = yawVectors(a.yaw) // the last frame's walk direction in the world
    const [x, z] = [forward[0] * a.input.moveZ + right[0] * a.input.moveX, forward[1] * a.input.moveZ + right[1] * a.input.moveX]
    const facing = mates.filter((o) => (o.pos[0] - a.pos[0]) * x + (o.pos[2] - a.pos[2]) * z > 0)
    jump = facing.length === 0 && t % 2 === 0
    b.dest = null
    b.strafe = b.strafe === 1 ? -1 : 1
    b.still = 0
    if (facing.length === 0 || facing.some((o) => o.id < a.id || !walks(o))) b.sidestepUntil = t + BOT.sidestepTicks
  }

  const enemies = allActors(state).filter((o) => o.alive && o.team !== a.team)
  const ord = a.guardOf === null // BL-177: the ordinary bots, on every map; BL-178 to BL-181 are for them only
  const seen = enemies.filter((e) => canSee(a, e, map, ord ? BOT.nearView : undefined, state.clouds))
  // the bodyguard fights what he sees within his gun's reach (3D, from himself), and nothing while he is beyond the leash of the player (BL-91, BL-101)
  const reach = guardReach(a.weapon)
  const visible = a.guardOf === null ? seen : dist3(a.pos, anchor) > BOT.guardLeash ? [] : seen.filter((e) => dist3(a.pos, e.pos) <= reach)
  // BL-101 threat: the shooter of the NEWEST damageLog entry of the player inside the threat time, if he is an enemy alive now who has not died since the entry
  let threat: Actor | null = null
  if (guarded) {
    let newest: { from: number; tick: number } | undefined
    for (const d of guarded.damageLog) if (t - d.tick < ticks(BOT.guardThreatTime) && (!newest || d.tick >= newest.tick)) newest = d
    const shooter = newest && enemies.find((e) => e.id === newest!.from)
    if (newest && shooter && shooter.deathTick < newest.tick) threat = shooter
  }

  // BL-94 window hold: an upstairs bot within the cover radius of an upper-floor cover point holds it for BOT.upstairsHold; leaving it ends the hold
  if (b.holdAt && t < b.holdUntil && dist3(a.pos, b.holdAt) > BOT.coverRadius) b.holdUntil = 0
  if (b.role === 'upstairs' && t >= b.holdUntil) {
    const p = upperCovers(map).find((c) => dist3(a.pos, c) <= BOT.coverRadius && !(b.holdAt && dist3(c, b.holdAt) < 1e-6))
    if (p) [b.holdUntil, b.holdAt] = [t + ticks(BOT.upstairsHold), [...p]]
  }
  const holding = t < b.holdUntil
  // facing out: away from the centre of the building the held point lies in
  const faceOut = (): { yaw: number; pitch: number } | null => {
    const bd = map.buildings?.find((q) => b.holdAt![0] >= q.x0 && b.holdAt![0] <= q.x1 && b.holdAt![2] >= q.z0 && b.holdAt![2] <= q.z1)
    return bd ? { yaw: anglesTo([(bd.x0 + bd.x1) / 2, 0, (bd.z0 + bd.z1) / 2], b.holdAt!).yaw, pitch: 0 } : null
  }
  const skipCover = (p: Vec3): boolean => held(state, a, p) || (b.role === 'upstairs' && Math.abs(p[1] - a.pos[1]) >= SAME_LEVEL) // an upstairs bot retreats on its own level (BL-94)
  const topUp = a.mag < GUNS[a.weapon ?? 'p10']!.mag / 2 && !a.reloading && t % 2 === 0 // reload a half-empty magazine when no target

  // HP < 35 in any state goes to RETREAT (BL-32)
  const cornered = ord && seen.some((e) => dist3(a.pos, e.pos) <= BOT.cornerRange) // BL-179 (e): an enemy in sight this close and the bot fights at any HP
  if (cornered && b.state === 'RETREAT') setState(b, 'ROAM')
  if (a.hp < BOT.retreatHp && b.state !== 'RETREAT' && !cornered) {
    setState(b, 'RETREAT')
    b.target = null
    b.cover = nearestCover(map, a.pos, skipCover)
  }

  let buttons = 0
  let want: { yaw: number; pitch: number } | null = null // where to look
  let dir: [number, number] | null = null // where to walk (world)
  let turnScale = 1
  const nearest = (list: Actor[]): Actor => list.reduce((p, q) => (dist3(a.pos, q.pos) < dist3(a.pos, p.pos) ? q : p))

  if (b.state === 'ROAM') {
    const sound = ord && t < b.deafUntil ? null : hearShot(state, a, heard) // BL-181: deaf for a while after SEEK
    if (visible.length > 0) setState(b, 'ENGAGE')
    else if (sound) {
      setState(b, 'SEEK')
      b.lastKnown = [...sound]
      b.seekUntil = t + ticks(BOT.seekTime)
    }
  }
  // BL-101 leash: on GUARD <-> ENGAGE the bodyguard keeps `target` while that enemy is alive and t < seekUntil; setState clears it otherwise
  const flip = (s: BotState): void => {
    const keep = a.guardOf !== null && (s === 'ENGAGE' || s === home) && (b.state === 'ENGAGE' || b.state === home) && t < b.seekUntil && enemies.some((e) => e.id === b.target)
    const target = b.target
    setState(b, s)
    if (keep) b.target = target
  }
  if ((b.state === 'SEEK' || b.state === 'GUARD' || b.state === 'ORBIT') && visible.length > 0) flip('ENGAGE')
  // BL-32 grace: with no visible enemy ENGAGE goes on for BOT.loseSightTicks (at once when the target is dead); the ENGAGE case below is blind meanwhile
  if (b.state === 'ENGAGE' && visible.length === 0) {
    if (b.lostAt < 0) b.lostAt = t
    // the bodyguard beyond his leash (BL-91, BL-101) leaves at once: the grace is for lost sight, not for the leash rule
    const beyondLeash = a.guardOf !== null && dist3(a.pos, anchor) > BOT.guardLeash
    if (beyondLeash || t - b.lostAt >= BOT.loseSightTicks || !enemies.some((e) => e.id === b.target)) {
      b.seekUntil = t + ticks(BOT.seekTime)
      flip(home === 'ROAM' ? 'SEEK' : home)
    }
  } else b.lostAt = -1
  if (b.state === 'RETREAT' && a.hp >= HEALTH.max) setState(b, home)

  switch (b.state) {
    case 'ROAM': {
      const control = state.mode === 'control' && state.points.length > 0
      if (holding) {
        b.roam = null
        want = faceOut()
        if (topUp) buttons |= buttonMask('reload')
        break
      }
      let goal: Vec3 | null
      let stop: number = BOT.holdDist
      if (control) {
        goal = chooseGoalPoint(state, map, a, b)
        stop = (map.capturePoints.find((c) => c.id === b.goalPoint)?.radius ?? stop) - 0.5 // hold inside the radius
      } else {
        const nav = navOf(map)
        const upper = b.role === 'upstairs' ? upperGoals(map, b) : []
        if (!b.roam && upper.length > 0) b.roam = [...upper[Math.floor(random(brains) * upper.length)]!]
        else if (!b.roam && nav.pos.length > 0) b.roam = [...roamGoal(map, nav.pos, random(brains))]
        goal = b.roam
        if (upper.length > 0) stop = BOT.coverRadius / 2 // close enough to start the hold (within coverRadius, BL-94)
      }
      dir = goal ? steer(map, a, b, goal, stop) : null
      if (!dir && !control) b.roam = null // arrived or unreachable: pick the next waypoint
      if (topUp) buttons |= buttonMask('reload')
      break
    }
    case 'GUARD': {
      let sprintWanted = false
      let toggle = false // catch-up sprint (BL-91): one sprintToggle edge when he wants the other sprint state
      if (guarded) {
        if (!b.roam || t >= b.retargetAt) {
          b.roam = bodyguardsOf(map) > 1 ? slotSpot(map, guarded, a.guardSlot!) : guardSpot(map, guarded)
          b.retargetAt = t + BOT.guardReplan
        }
        dir = steer(map, a, b, b.roam, BOT.holdDist)
        const toSpot = flat(a.pos, b.roam)
        const hurt = t - a.lastDamageTick < ticks(BOT.guardSprintHurt)
        // beyond the leash the after-hit pause does not apply (BL-101, owner 2026-12-06: "Sprint back even when hit")
        const wantSprint = a.sprinting ? toSpot >= BOT.guardSprintStop : dist3(a.pos, anchor) > BOT.guardLeash || (!hurt && toSpot > BOT.guardSprintDist)
        toggle = wantSprint !== a.sprinting && (a.input.buttons & buttonMask('sprintToggle')) === 0
        sprintWanted = wantSprint
        // facing (BL-101): fight set (ENGAGE), then the threat, then the back-watch, then the walk direction, else keep the yaw
        if (!sprintWanted && threat && dist3(a.pos, anchor) <= BOT.guardLeash) want = anglesTo(eyePos(a), centre(threat))
        else if (!sprintWanted && !threat && Math.hypot(guarded.vel[0], guarded.vel[2]) < 0.5 && near(a.pos, b.roam, BOT.holdDist)) {
          const { right } = yawVectors(guarded.yaw)
          const onRight = (a.pos[0] - guarded.pos[0]) * right[0] + (a.pos[2] - guarded.pos[2]) * right[1] >= 0
          if (bodyguardsOf(map) === 1) want = { yaw: guarded.yaw + rad(onRight ? -BOT.guardWatchDeg : BOT.guardWatchDeg), pitch: 0 }
          else if (a.guardSlot === 1) want = { yaw: guarded.yaw + Math.PI, pitch: 0 } // BL-142 rule 6: only bodyguard 1 watches, straight behind the player
        }
      } // the player is dead: wait where he is
      if (toggle) buttons |= buttonMask('sprintToggle')
      if (!sprintWanted && a.mag < GUNS[a.weapon ?? 'p10']!.mag / 2 && !a.reloading && t % 2 === 0) buttons |= buttonMask('reload')
      break
    }
    case 'ORBIT': {
      let sprintWanted = false
      let toggle = false
      if (guarded) {
        const toPlayer = flat(a.pos, guarded.pos)
        // beyond the leash (3D) he sprints to the player until within `orbitSprintStop` (flat), whatever the after-hit pause (BL-143 rule 6)
        sprintWanted = a.sprinting ? toPlayer >= BOT.orbitSprintStop : dist3(a.pos, anchor) > BOT.guardLeash
        toggle = sprintWanted !== a.sprinting && (a.input.buttons & buttonMask('sprintToggle')) === 0
        if (sprintWanted) {
          b.roam = navOf(map).pos.length > 0 ? [...navOf(map).pos[snap(map, guarded.pos)]!] : [...guarded.pos] // the nearest waypoint to the player (C8 snap rule)
          b.retargetAt = 0 // the circle is planned again the tick he stops chasing
        } else if (!b.roam || t >= b.retargetAt || near(a.pos, b.roam, BOT.arriveDist)) {
          b.roam = orbitGoal(map, guarded, a)
          b.retargetAt = t + BOT.orbitReplan
        }
        dir = steer(map, a, b, b.roam, BOT.arriveDist)
      } // the player is dead: wait where he is
      if (toggle) buttons |= buttonMask('sprintToggle')
      if (!sprintWanted && a.mag < GUNS[a.weapon ?? 'p10']!.mag / 2 && !a.reloading && t % 2 === 0) buttons |= buttonMask('reload')
      break
    }
    case 'SEEK': {
      if (holding) {
        want = faceOut()
        if (topUp) buttons |= buttonMask('reload')
        if (t >= b.seekUntil) setState(b, 'ROAM')
        break
      }
      const upper = b.role === 'upstairs' && b.lastKnown ? upperCovers(map) : []
      const seekGoal = upper.length > 0 ? upper.reduce((p, q) => (dist3(q, b.lastKnown!) < dist3(p, b.lastKnown!) ? q : p)) : b.lastKnown
      if (upper.length > 0) b.roam ??= [...seekGoal!] // kept into ENGAGE (BL-94 trip rule)
      dir = seekGoal ? steer(map, a, b, seekGoal, upper.length > 0 ? BOT.coverRadius / 2 : BOT.holdDist) : null
      if (!dir) want = { yaw: a.yaw + 1, pitch: 0 } // arrived: look around slowly
      if (!dir) turnScale = 0.25
      if (ord && !dir) b.seekUntil = Math.min(b.seekUntil, t + ticks(BOT.seekArrive)) // BL-181: SEEK ends a while after arrival
      if (t >= b.seekUntil) {
        setState(b, 'ROAM')
        if (ord) b.deafUntil = t + ticks(BOT.seekDeaf)
      }
      break
    }
    case 'RETREAT': {
      if (b.cover && held(state, a, b.cover) && dist3(a.pos, b.cover) > BOT.coverRadius) b.cover = null // a teammate took it first
      b.cover ??= nearestCover(map, a.pos, skipCover)
      dir = b.cover ? steer(map, a, b, b.cover, BOT.coverRadius / 2) : null
      if (!dir) buttons |= buttonMask('crouch') // in cover
      break
    }
    case 'ENGAGE': {
      let target = enemies.find((e) => e.id === b.target)
      const blind = visible.length === 0 // inside the lose-sight grace (BL-32): the target is alive; no pick, aim at lastKnown, no fire
      const closeOnes = ord ? visible.filter((e) => dist3(a.pos, e.pos) < BOT.nearPrefer) : [] // BL-179 (d)
      if (!blind && (!target || !visible.includes(target) || t >= b.retargetAt || (closeOnes.length > 0 && !closeOnes.includes(target)))) {
        const pick = closeOnes.length > 0 ? nearest(closeOnes) : threat && visible.includes(threat) ? threat : nearest(visible) // BL-179 (d): the nearest close one first; BL-101: the shooter of the player
        if (!target || !visible.includes(target) || pick.id !== target.id) {
          target = pick
          b.target = pick.id
          b.engageStart = t
          b.errAngle = random(brains) * 2 * Math.PI
        }
        b.retargetAt = t + BOT.retargetTicks
      }
      if (!blind) b.lastKnown = [...target!.pos]
      const eye = eyePos(a)
      const aim = anglesTo(eye, blind ? [b.lastKnown![0], b.lastKnown![1] + 0.9, b.lastKnown![2]] : centre(target!))
      const smart = a.guardOf !== null // BL-172, BL-182: the aim levers of every bodyguard on every map
      const err = aimErrorRad(state.difficulty, t - b.engageStart, smart ? BOT.guard.aimShrinkTo : BOT.aimShrinkTo)
      want = { yaw: aim.yaw + err * Math.cos(b.errAngle), pitch: aim.pitch + err * Math.sin(b.errAngle) }
      if (smart) want = { yaw: want.yaw - a.recoil.yaw, pitch: want.pitch - a.recoil.pitch } // BL-174: command the look so that look plus recoil falls on the aim point (the `aligned` gate and the turn clamp read it)
      const distance = dist3(a.pos, blind ? b.lastKnown! : target!.pos)
      if (distance > BOT.adsDistance) buttons |= buttonMask('ads')
      const closeIn = ord && distance < BOT.nearReactRange // BL-179 (b), (c): a short reaction and a fast turn this close
      if (closeIn) turnScale = BOT.nearTurn

      // bodyguard 5 stands where he is in ENGAGE: no cover, no strafe, no sprint and so no draw (BL-143 rule 4)
      if (!orbit) {
        // movement: to a cover point within 8 m if not in cover, else (no cover near) strafe
        const covers = map.coverPoints.filter((c) => dist3(a.pos, c.pos) <= BOT.coverRange && Math.abs(a.pos[1] - c.pos[1]) < SAME_LEVEL && (a.guardOf === null || dist3(anchor, c.pos) <= BOT.guardLeash)) // 3D range on the bot's own level; the bodyguard fights only from spots within the leash (BL-91, BL-94)
        const inCover = covers.some((c) => dist3(a.pos, c.pos) <= BOT.coverRadius)
        const enemyAt = blind ? b.lastKnown! : target!.pos
        // a point a living teammate holds is skipped (BL-38); on a map with rounds also one so far from the enemy that the walk-in below would lead straight out of it again (BL-211 rule 5)
        const free = covers.filter((c) => !held(state, a, c.pos) && !(map.rounds && dist3(c.pos, enemyAt) > BOT.fireRange - BOT.closeMargin))
        // BL-94: the hold has ended while it still fights at the held point: the point is spent, the next upper-floor goal is picked as ROAM does (finding 4)
        if (b.role === 'upstairs' && !holding && b.holdAt && dist3(a.pos, b.holdAt) <= BOT.coverRadius && (!b.roam || dist3(b.roam, b.holdAt) < 1e-6)) {
          const next = upperGoals(map, b)
          if (next.length > 0) b.roam = [...next[Math.floor(random(brains) * next.length)]!]
        }
        // BL-94 trip rule: an upstairs bot with an upper-floor goal that is not holding walks on to it while it fights; at the goal the hold starts
        const trip = !holding && b.role === 'upstairs' && b.roam && floorOf(b.roam[1]) >= 2 && !(b.holdAt && dist3(b.roam, b.holdAt) < 1e-6) ? b.roam : null
        const onTrip = trip ? steer(map, a, b, trip, BOT.coverRadius / 2) : null
        if (onTrip) dir = onTrip
        else if (inCover || holding) buttons |= buttonMask('crouch') // a holding bot fires from where it stands
        else if (free.length > 0) {
          const c = free.reduce((p, q) => (dist3(a.pos, q.pos) < dist3(a.pos, p.pos) ? q : p))
          dir = steer(map, a, b, c.pos, BOT.coverRadius / 2)
        }
        // no free cover, or its cover goal has no path (BL-33, 2026-12-18): strafe; arrived at cover (not blocked) stays put
        if (!onTrip && !inCover && !holding && (free.length === 0 || (!dir && b.blocked))) {
          if (t >= b.strafeUntil) {
            b.strafe = random(brains) < 0.5 ? -1 : 1
            b.strafeUntil = t + ticks(between(brains, BOT.strafeMin, BOT.strafeMax))
          }
          const { right } = yawVectors(a.yaw)
          dir = [right[0] * b.strafe, right[1] * b.strafe]
        }
        if (ord) {
          // BL-180: the hold count; a holder or tripper (BL-94) is never counted nor moved
          if (holding || onTrip) b.stand = null
          else {
            const s = (b.stand ??= { x: a.pos[0], z: a.pos[2], since: t, until: 0 })
            if (Math.hypot(a.pos[0] - s.x, a.pos[2] - s.z) > BOT.standRadius) [s.x, s.z, s.since] = [a.pos[0], a.pos[2], t]
            if (t - s.since >= ticks(BOT.holdCap)) [s.until, s.since] = [t + ticks(BOT.advanceTime), t + ticks(BOT.advanceTime)]
          }
          // BL-178 (b) and BL-180: walk in beyond fireRange - closeMargin, and advance after the hold cap; a null steer keeps the cover or strafe move
          const advancing = b.stand !== null && t < b.stand.until
          const closing = !blind && distance > BOT.fireRange - BOT.closeMargin
          if (!holding && !onTrip && (advancing || closing)) {
            const stop = closing ? BOT.engageStop : BOT.advanceStop
            if (distance > stop) {
              const mv = steer(map, a, b, blind ? b.lastKnown! : target!.pos, stop)
              if (mv) {
                dir = mv
                buttons &= ~buttonMask('crouch')
              }
            }
          }
        }
      }

      // fire: after the reaction delay, aligned with the (error-shifted) target direction, in bursts
      const reacted = t - b.engageStart >= ticks(closeIn ? BOT.nearReact : diff.reaction)
      const farGate = ord && distance > BOT.fireRange // BL-178 (a): no fire beyond the fire range
      const aligned = Math.abs(wrap(want.yaw - a.yaw)) < rad(BOT.fireAlignDeg) && Math.abs(want.pitch - a.pitch) < rad(BOT.fireAlignDeg)
      if (!blind && !farGate && reacted && aligned && t >= b.restUntil && t >= b.fireUntil && a.mag > 0) {
        b.fireUntil = t + Math.round(between(brains, BOT.burstMin, BOT.burstMax)) * fireInterval(GUNS[a.weapon!]!)
        b.restUntil = b.fireUntil + ticks(between(brains, BOT.burstPauseMin, BOT.burstPauseMax))
        // BL-173: a new error direction per burst. `want` above used the old angle, so the first shot of the burst keeps the old offset and the step first shows in the next tick's look.
        if (smart) b.errAngle = (b.errAngle + BOT.guard.errStep) % (2 * Math.PI)
      }
      // a semi-auto gun (rpm 0) needs a press edge for every shot: the trigger is let go for one tick of every interval (BL-122 item 8)
      const gunInHand = GUNS[a.weapon!]!
      const letGo = gunInHand.rpm === 0 && t % fireInterval(gunInHand) === 0
      if (!blind && !farGate && t < b.fireUntil && a.mag > 0 && !letGo) buttons |= buttonMask('fire')
      const swapTo = a.slot === 0 ? 2 : 0 // BL-179 (f): an empty gun with an enemy this close is swapped, not reloaded
      if (ord && !blind && distance < BOT.swapRange && a.mag === 0 && a.switchLock === 0 && a.mags[swapTo]! > 0) buttons |= buttonMask(swapTo === 0 ? 'weapon1' : 'weapon3')
      else if (a.mag === 0 && !a.reloading && t % 2 === 0) buttons |= buttonMask('reload')
      break
    }
  }

  // sidestep after an unstick: a quarter turn to the right of dir, so a head-on pair passes and a queue walks round (BL-33)
  // On a map with rounds the side changes at every unstick, and giving way to a walking teammate is also a step back, so it works where there is no room beside him (BL-211 rule 5)
  if (dir && t < b.sidestepUntil) {
    const side = map.rounds ? b.strafe : 1
    const turned: [number, number] = [-dir[1] * side, dir[0] * side]
    dir = mates.some((o) => o.id < a.id && walks(o)) ? [(turned[0] - dir[0]) * Math.SQRT1_2, (turned[1] - dir[1]) * Math.SQRT1_2] : turned
  }

  // look: toward the goal of the look, else along the walk direction; limited to the difficulty's turn rate (BL-36)
  if (!want && dir) want = { yaw: Math.atan2(-dir[0], -dir[1]), pitch: 0 }
  const maxTurn = rad(diff.turnRateDeg) * DT * turnScale
  const yaw = want ? a.yaw + clamp(wrap(want.yaw - a.yaw), -maxTurn, maxTurn) : a.yaw
  const pitch = want ? a.pitch + clamp(want.pitch - a.pitch, -maxTurn, maxTurn) : a.pitch
  if (jump) buttons |= buttonMask('jump')
  // BL-122 item 8a, the only reason a bot or the bodyguard switches: no round in the gun in hand, a round in the other one
  const other = a.slot === 0 ? 2 : 0
  const dry = a.mag === 0 && a.reserve[a.slot] === 0
  // BL-207 rule 8: a dry bot takes the gun E would give it when it can use it (rounds, not a missile launcher); a press that failed is made again. No weapon key then.
  const gun = dry && (a.input.buttons & buttonMask('interact')) === 0 ? gunInReach(state, a) : null
  if (gun && gun.mag + gun.reserve > 0 && !GUNS[gun.weapon]!.missile) buttons = (buttons & ~(buttonMask('weapon1') | buttonMask('weapon3'))) | buttonMask('interact')
  else if (dry && (a.mags[other] > 0 || a.reserve[other] > 0)) buttons |= buttonMask(other === 0 ? 'weapon1' : 'weapon3')

  b.moving = dir !== null
  if (!dir) return frame(buttons, 0, 0, yaw, pitch)
  const { forward, right } = yawVectors(yaw)
  return frame(buttons, dir[0] * right[0] + dir[1] * right[1], dir[0] * forward[0] + dir[1] * forward[1], yaw, pitch)
}

/** One frame per bot, from the events of the previous tick. */
export function thinkAll(state: SimState, brains: BotBrains, map: MapData, heard: SimEvent[] = []): Record<number, InputFrame> {
  const frames: Record<number, InputFrame> = {}
  for (const bot of state.bots) frames[bot.id] = brain(state, brains, bot.id, map, heard)
  return frames
}
