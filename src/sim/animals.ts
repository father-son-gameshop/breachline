// The animals (BL-140, BL-147, BL-148): the three Brindle that wander in the zone, the Rover that walks the whole navigation graph and
// blocks bullets, and the Raker that hunts the closest soldier and scratches. Plain data in `state.animals`, one random stream
// (`state.animalRng`), no other source of randomness and no clock. A map without animals or roamers does nothing here and draws nothing.
import type { Box, MapData, Vec3 } from '../map/map'
import { actorBox } from './movement'
import { SAME_LEVEL, astar, lift, navOf, snap } from './nav'
import { segmentClear } from './raycast'
import { type Actor, type Animal, type SimEvent, type SimState, random } from './state'
import { BRINDLE, DT, RAKER, ROVER } from './tuning'

/** Per-kind numbers read by the shared rules: hit points, speed (m/s), hit box and the revive times. */
const SPEC = {
  brindle: BRINDLE,
  rover: ROVER,
  raker: RAKER,
} as const

const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const flat = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2])
const mid = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]
const faceOf = (dx: number, dz: number): number => Math.atan2(-dx, -dz) + 0 // C3: forward is (-sin yaw, -cos yaw); + 0 turns -0 into 0

/** The hit box of an animal: its box standing on `pos`, centred on it in x and z (BL-140 rule 3). */
export function animalBox(an: Animal): Box {
  const s = SPEC[an.kind]
  return { min: [an.pos[0] - s.boxX / 2, an.pos[1], an.pos[2] - s.boxZ / 2], max: [an.pos[0] + s.boxX / 2, an.pos[1] + s.boxY, an.pos[2] + s.boxZ / 2] }
}

const contains = (b: Box, p: Vec3): boolean => p.every((v, i) => v >= b.min[i]! && v <= b.max[i]!)

/** The animals a ray from `origin` can hit: the living ones whose box does not contain the origin (a ray from inside skips that animal, BL-140 rule 6). */
export const rayTargets = (animals: readonly Animal[], origin: Vec3): { animal: Animal; box: Box }[] =>
  animals.flatMap((animal) => {
    if (animal.hp <= 0) return []
    const box = animalBox(animal)
    return contains(box, origin) ? [] : [{ animal, box }]
  })

/**
 * Takes `damage` from an animal (BL-140 rule 6, 9): no zone, no armour. One `animal_hit` while it stands, one `animal_down` when
 * hp reaches 0 (it lies still for `reviveTicks`, drops its goal, path and lock). Never a `hit`, a `kill`, a score or a feed line.
 */
export function hurtAnimal(state: SimState, an: Animal, actorId: number, weapon: string, damage: number, pos: Vec3, events: SimEvent[]): void {
  if (an.hp <= 0) return
  an.hp -= damage
  if (an.hp > 0) {
    events.push({ type: 'animal_hit', tick: state.tick, actorId, targetId: an.id, pos, weapon, damage })
    return
  }
  an.hp = 0
  an.reviveAt = state.tick + SPEC[an.kind].reviveTicks
  dropLock(an)
  an.lockCheck = null
  events.push({ type: 'animal_down', tick: state.tick, actorId, targetId: an.id, pos, weapon })
}

function draw(state: SimState): number {
  const holder = { rng: state.animalRng }
  const r = random(holder)
  state.animalRng = holder.rng
  return r
}

const overlaps = (a: Box, b: Box): boolean => [0, 1, 2].every((i) => a.min[i]! < b.max[i]! && a.max[i]! > b.min[i]!)
const insideAnyBox = (map: MapData, p: Vec3): boolean => map.boxes.some((b) => p.every((v, i) => v > b.min[i]! && v < b.max[i]!)) // interior, strict on all three axes

/** BL-140 rule 8, BL-147 rule 6: the death spot, then 8 points (0, 45, ... 315 degrees from +x) at 1, 2, ... 6 m; the first that overlaps no living actor and, for a Brindle, lies in the zone, for a roamer, in no box interior. */
function freeSpot(an: Animal, actors: readonly Actor[], map: MapData): Vec3 | null {
  const spots: Vec3[] = [[...an.pos]]
  for (let r = 1; r <= 6; r++) for (let k = 0; k < 8; k++) spots.push([an.pos[0] + r * Math.cos((k * Math.PI) / 4), an.pos[1], an.pos[2] + r * Math.sin((k * Math.PI) / 4)])
  const zone = map.animalZone
  return (
    spots.find((p) => {
      const box = animalBox({ ...an, pos: p })
      if (actors.some((a) => a.alive && overlaps(box, actorBox(a)))) return false
      if (an.kind === 'brindle') return !!zone && p[0] >= zone.x0 && p[0] <= zone.x1 && p[2] >= zone.z0 && p[2] <= zone.z1
      return !insideAnyBox(map, p)
    }) ?? null
  )
}

/** First phase of the animals in a tick (BL-147 rule 4): every down animal whose `reviveAt` has come stands up, in ascending id. */
export function reviveAnimals(state: SimState, actors: readonly Actor[], map: MapData, events: SimEvent[]): void {
  for (const an of state.animals ?? []) {
    if (an.hp > 0 || an.reviveAt === 0 || state.tick < an.reviveAt) continue
    const spot = freeSpot(an, actors, map)
    if (!spot) continue // tries again next tick
    an.pos = spot
    an.hp = SPEC[an.kind].hp
    an.standUntil = state.tick + SPEC[an.kind].standTicks
    an.reviveAt = 0
    an.nextScratchTick = 0
    an.planAt = 0
    an.lockCheck = null
    an.ignoreUntil = null
    dropLock(an)
    events.push({ type: 'animal_up', tick: state.tick, targetId: an.id, pos: [...spot] })
  }
}

/** A Brindle: a goal in the zone every 4 to 8 s, a straight walk to it at 1.2 m/s (BL-140 rule 5). */
function wander(state: SimState, an: Animal, map: MapData): void {
  const z = map.animalZone!
  if (state.tick >= an.goalUntil) {
    const mx = Math.min(1, (z.x1 - z.x0) / 2) // 1 m in from the edge; a zone under 2 m wide (`validateMap` allows none) keeps the goal inside it
    const mz = Math.min(1, (z.z1 - z.z0) / 2)
    const gx = z.x0 + mx + draw(state) * (z.x1 - z.x0 - 2 * mx)
    const gz = z.z0 + mz + draw(state) * (z.z1 - z.z0 - 2 * mz)
    an.goal = [gx, gz]
    an.goalUntil = state.tick + BRINDLE.goalMinTicks + Math.floor(draw(state) * (BRINDLE.goalMaxTicks - BRINDLE.goalMinTicks + 1))
  }
  if (!an.goal) return
  const dx = an.goal[0] - an.pos[0]
  const dz = an.goal[1] - an.pos[2]
  const d = Math.hypot(dx, dz)
  if (d < 1e-9) return
  const step = BRINDLE.speed * DT
  an.yaw = faceOf(dx, dz)
  if (d <= step) (an.pos[0] = an.goal[0], an.pos[2] = an.goal[1])
  else (an.pos[0] += (dx / d) * step, an.pos[2] += (dz / d) * step)
}

/** Forgets the lock and any walk (BL-148 rule 2 c): no target, no goal, no path. */
function dropLock(an: Animal): void {
  an.targetId = null
  an.goal = null
  an.path = []
  an.straight = false
}

/** One A* plan from the animal's snapped node to `toNode` with the re-plan rule of BL-33; a Raker's plan holds `planAt` 30 ticks on (BL-148 rule 3). */
function plan(state: SimState, an: Animal, map: MapData, toNode: number): void {
  const nav = navOf(map)
  const path = astar(nav, snap(map, an.pos), toNode)
  if (an.kind === 'raker') an.planAt = state.tick + RAKER.replanTicks
  if (!path) {
    an.path = []
    an.goal = null
    return
  }
  if (path.length > 1) {
    const p0 = nav.pos[path[0]!]!
    const p1 = nav.pos[path[1]!]!
    const behind = (p0[0] - an.pos[0]) * (p1[0] - p0[0]) + (p0[2] - an.pos[2]) * (p1[2] - p0[2]) < 0
    if (behind && segmentClear(map.boxes, lift(an.pos), lift(p1))) path.shift() // a wall in the shortcut keeps the node
  }
  an.path = path
  const goal = nav.pos[toNode]!
  an.goal = [goal[0], goal[2]]
}

/** The roam draw of BL-147 rule 5: up to 8 draws of a random waypoint at least 10 m away; the first accepted gets one A* plan. */
function roam(state: SimState, an: Animal, map: MapData): void {
  const nav = navOf(map)
  for (let i = 0; i < ROVER.maxDraws; i++) {
    const node = Math.floor(draw(state) * nav.pos.length)
    if (dist3(an.pos, nav.pos[node]!) < ROVER.minGoalDist) continue
    plan(state, an, map, node)
    return
  }
}

/** One step along `path` at the animal's speed: lands exactly on a node it reaches (the rest of the step is dropped), y follows the legs (BL-147 rule 5). */
function walk(an: Animal, map: MapData): void {
  const node = navOf(map).pos[an.path[0]!]
  if (!node) return
  const d = dist3(an.pos, node)
  const step = SPEC[an.kind].speed * DT
  if (flat(an.pos, node) > 1e-9) an.yaw = faceOf(node[0] - an.pos[0], node[2] - an.pos[2])
  if (d <= step) {
    an.pos = [...node]
    an.path.shift()
  } else an.pos = [an.pos[0] + ((node[0] - an.pos[0]) * step) / d, an.pos[1] + ((node[1] - an.pos[1]) * step) / d, an.pos[2] + ((node[2] - an.pos[2]) * step) / d]
}

const isStraight = (an: Animal): boolean => an.straight

/** After a lost target a Raker stands still until the next evaluation tick (BL-148 rule 2 c): its `planAt` is held to that tick. */
function loseTarget(state: SimState, an: Animal): void {
  dropLock(an)
  an.lockCheck = null
  an.planAt = Math.max(an.planAt, (Math.floor(state.tick / RAKER.evalTicks) + 1) * RAKER.evalTicks)
}

function takeLock(state: SimState, an: Animal, target: Actor): void {
  an.targetId = target.id
  an.lockCheck = [state.tick, flat(an.pos, target.pos)]
  an.goal = null
  an.path = []
}

/** BL-148 rule 2: at an evaluation tick, the lock timeout, then the closest candidate within 25 m, switching only for a gain of 2 m. */
function evaluateLock(state: SimState, an: Animal, actors: readonly Actor[]): void {
  const tick = state.tick
  let current = an.targetId === null ? undefined : actors.find((a) => a.id === an.targetId)
  if (current && flat(an.pos, current.pos) > RAKER.lockRange) {
    dropLock(an)
    an.lockCheck = null
    current = undefined
  }
  if (current && an.lockCheck && tick - an.lockCheck[0] >= RAKER.lockStallTicks) {
    const d = flat(an.pos, current.pos)
    if (an.lockCheck[1] - d >= RAKER.lockStallGain) an.lockCheck = [tick, d]
    else if (d <= RAKER.straightRange || (an.path.length === 0 && !isStraight(an))) {
      an.ignoreUntil = [current.id, tick + RAKER.ignoreTicks]
      dropLock(an)
      an.lockCheck = null
      current = undefined
    }
  }
  let best: Actor | undefined
  let bestD = Infinity
  for (const a of actors) {
    if (!a.alive || tick < a.protectedUntil || (an.ignoreUntil && an.ignoreUntil[0] === a.id && tick < an.ignoreUntil[1])) continue
    const d = flat(an.pos, a.pos)
    if (d > RAKER.lockRange) continue
    if (d < bestD || (d === bestD && best && a.id < best.id)) (best = a, bestD = d)
  }
  if (!best) return
  if (!current) takeLock(state, an, best)
  else if (best.id !== current.id && flat(an.pos, current.pos) - bestD >= RAKER.relockMargin) takeLock(state, an, best)
}

/** BL-148 rule 3: with a target, close in straight within 8 m on a clear line at its level, otherwise walk an A* path planned at most once in 30 ticks. */
function chase(state: SimState, an: Animal, target: Actor, map: MapData): void {
  const from: Vec3 = [an.pos[0], an.pos[1] + SPEC.raker.boxY / 2, an.pos[2]]
  const to = mid(actorBox(target))
  const straight = flat(an.pos, target.pos) <= RAKER.straightRange && Math.abs(target.pos[1] - an.pos[1]) < SAME_LEVEL && segmentClear(map.boxes, from, to)
  if (straight) {
    an.path = []
    an.goal = null
    an.straight = true
    const d = dist3(an.pos, target.pos)
    an.yaw = faceOf(target.pos[0] - an.pos[0], target.pos[2] - an.pos[2])
    if (dist3(from, to) <= RAKER.reach) return // within reach with a clear line it does not move
    const step = Math.min(d, RAKER.speed * DT)
    an.pos = [an.pos[0] + ((target.pos[0] - an.pos[0]) * step) / d, an.pos[1] + ((target.pos[1] - an.pos[1]) * step) / d, an.pos[2] + ((target.pos[2] - an.pos[2]) * step) / d]
    return
  }
  an.straight = false
  if (state.tick >= an.planAt) plan(state, an, map, snap(map, target.pos))
  if (an.path.length > 0) walk(an, map)
}

/** The movement phase of the animals (BL-147 rule 4), ascending id: Brindle wander, Rover roam, Raker lock, chase and roam. */
export function moveAnimals(state: SimState, actors: readonly Actor[], map: MapData): void {
  for (const an of state.animals ?? []) {
    if (an.hp <= 0 || state.tick < an.standUntil) continue
    if (an.kind === 'brindle') wander(state, an, map)
    else if (an.kind === 'rover') {
      if (an.goal === null && an.path.length === 0) roam(state, an, map)
      if (an.path.length > 0) walk(an, map)
      if (an.path.length === 0) an.goal = null // cleared in the tick the last node is reached, so the next tick draws (BL-147 rule 5)
    } else hunt(state, an, actors, map)
  }
}

function hunt(state: SimState, an: Animal, actors: readonly Actor[], map: MapData): void {
  if (an.targetId !== null) {
    const t = actors.find((a) => a.id === an.targetId)
    if (!t || !t.alive || state.tick < t.protectedUntil) return loseTarget(state, an) // dropped at once, in any tick
  }
  if (state.tick % RAKER.evalTicks === 0) evaluateLock(state, an, actors)
  const target = an.targetId === null ? undefined : actors.find((a) => a.id === an.targetId)
  if (target) return chase(state, an, target, map)
  if (an.goal === null && an.path.length === 0 && state.tick >= an.planAt) roam(state, an, map)
  if (an.path.length > 0) walk(an, map)
  if (an.path.length === 0) an.goal = null
}

/**
 * BL-148 rules 4 to 6: after the actors moved and before `linkDeath`, every living Raker with a target within 1.5 m (3D, centre to centre) on a clear
 * solid line scratches once every 180 ticks: armour first, then HP, no zone and no pen. A kill has no `actorId` and no credit.
 */
export function scratchAll(state: SimState, actors: readonly Actor[], map: MapData, events: SimEvent[]): void {
  for (const an of state.animals ?? []) {
    if (an.kind !== 'raker' || an.hp <= 0 || state.tick < an.standUntil || an.targetId === null) continue
    const t = actors.find((a) => a.id === an.targetId)
    if (!t || !t.alive || state.tick < t.protectedUntil) {
      loseTarget(state, an)
      continue
    }
    if (state.tick < an.nextScratchTick) continue
    const from: Vec3 = [an.pos[0], an.pos[1] + SPEC.raker.boxY / 2, an.pos[2]]
    const to = mid(actorBox(t))
    if (dist3(from, to) > RAKER.reach || !segmentClear(map.boxes, from, to)) continue
    const armourLost = Math.min(RAKER.scratchArmour, t.armour)
    const hpLost = armourLost > 0 ? 0 : RAKER.scratchHp
    t.armour -= armourLost
    t.hp -= hpLost
    t.lastDamageTick = state.tick
    an.nextScratchTick = state.tick + RAKER.scratchTicks
    an.lockCheck = [state.tick, flat(an.pos, t.pos)]
    an.yaw = faceOf(t.pos[0] - an.pos[0], t.pos[2] - an.pos[2])
    events.push({ type: 'scratch', tick: state.tick, animalId: an.id, targetId: t.id, armourLost, hpLost, pos: [...an.pos] })
    if (t.hp > 0) continue
    t.hp = 0
    t.alive = false
    t.deathTick = state.tick
    t.vel = [0, 0, 0]
    t.deaths += 1
    t.damageLog = []
    events.push({ type: 'kill', tick: state.tick, targetId: t.id, weapon: 'scratch' })
  }
}
