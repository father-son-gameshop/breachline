// The five bodyguards' places (BL-142, BL-143): the spots of slots 1 to 4 round the player, the orbit goal of slot 5, and the respawn and match-start candidates.
// Pure functions of the state and the map; they draw no random number. The one-guard maps use `guardSpot` in bots.ts and the old respawn code instead.
import type { Box, MapData, Vec3 } from '../map/map'
import { boxGridOf, boxesNear } from './grid'
import { actorBox, bodyHeight, yawVectors } from './movement'
import { SAME_LEVEL, lift, navOf, snap } from './nav'
import { segmentClear } from './raycast'
import { type Actor, type SimState, allActors } from './state'
import { BODY, BOT, DT, MOVE } from './tuning'

const HALF = BODY.width / 2
const flat = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2])
const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const centre = (a: Actor): Vec3 => [a.pos[0], a.pos[1] + bodyHeight(a.stance) / 2, a.pos[2]]

/** The standing box at a spawn overlaps a living actor's box. */
export function occupied(spawn: Vec3, others: Actor[], boxes?: Box[]): boolean {
  return others.some((o, i) => {
    const b = boxes ? boxes[i]! : actorBox(o) // `chooseSpawn` passes the boxes it built once for all its spawns
    return b.min[0] < spawn[0] + HALF && b.max[0] > spawn[0] - HALF && b.min[2] < spawn[2] + HALF && b.max[2] > spawn[2] - HALF && b.min[1] < spawn[1] + bodyHeight('stand') && b.max[1] > spawn[1]
  })
}

/** The boxes whose footprint reaches the body footprint at `pos` (the box grid; every box while the grid is off): the same answers as a scan of all boxes, at a few boxes' cost (fix-2). */
const near = (pos: Vec3, map: MapData): Box[] => {
  const g = boxGridOf(map)
  return g ? boxesNear(g, map.boxes, pos[0] - HALF, pos[2] - HALF, pos[0] + HALF, pos[2] + HALF) : map.boxes
}

/** BL-92, BL-94: the highest box top under the body footprint (or the ground) is at most MOVE.stepUp below the feet, so a spot beside a stairwell opening is not over the hole. */
const supported = (pos: Vec3, map: MapData): boolean => {
  let top = map.bounds.min[1]
  for (const m of near(pos, map)) {
    if (m.max[1] <= pos[1] + 1e-6 && m.min[0] < pos[0] + HALF && m.max[0] > pos[0] - HALF && m.min[2] < pos[2] + HALF && m.max[2] > pos[2] - HALF) top = Math.max(top, m.max[1])
  }
  return pos[1] - top <= MOVE.stepUp + 1e-9
}

/** The standing box at `pos` overlaps no map box (the box test the movement uses) and the spot has support below the feet. */
export const walkable = (pos: Vec3, map: MapData): boolean => {
  const b = actorBox({ pos, stance: 'stand' } as Actor)
  return !near(pos, map).some((m) => [0, 1, 2].every((i) => b.min[i]! < m.max[i]! - 1e-6 && b.max[i]! > m.min[i]! + 1e-6)) && supported(pos, map)
}

/** Inside `map.bounds` within half a body width of the edge (the invisible wall of C8). */
export const inBounds = (s: Vec3, map: MapData): boolean => {
  const { min, max } = map.bounds
  return s[0] >= min[0] + HALF && s[0] <= max[0] - HALF && s[2] >= min[2] + HALF && s[2] <= max[2] - HALF
}

/** The point `forward` metres ahead and `right` metres to the right of the player's facing, at his height. */
const offset = (p: Actor, forward: number, right: number): Vec3 => {
  const v = yawVectors(p.yaw)
  return [p.pos[0] + v.forward[0] * forward + v.right[0] * right, p.pos[1], p.pos[2] + v.forward[1] * forward + v.right[1] * right]
}

/** Level waypoints of the player: |dy| < 1.0 m (BL-94), as indexes. */
const levelOf = (map: MapData, p: Actor): number[] => navOf(map).pos.flatMap((w, i) => (Math.abs(w[1] - p.pos[1]) < SAME_LEVEL ? [i] : []))

/** The level waypoint nearest the player (flat, ties by lowest index): his own node, which no slot or orbit goal takes (BL-142 rule 5 a, BL-143 rule 3). */
function ownNode(map: MapData, p: Actor, level: number[]): number {
  const nav = navOf(map)
  return level.reduce((best, i) => (best < 0 || flat(nav.pos[i]!, p.pos) < flat(nav.pos[best]!, p.pos) ? i : best), -1)
}

/** The waypoint a slot's raw spot snaps to: BL-94's rule (seen by the player and clear from the raw spot, searched outward) over the pool, or -1 when the pool is empty. */
function snapped(map: MapData, p: Actor, raw: Vec3, pool: number[]): number {
  if (pool.length === 0) return -1
  const nav = navOf(map)
  boxGridOf(map)
  const chest = centre(p)
  const from = lift(raw)
  const dists = new Map(pool.map((i) => [i, dist3(nav.pos[i]!, raw)]))
  const order = [...pool].sort((i, j) => dists.get(i)! - dists.get(j)! || i - j)
  const clearFromRaw = (i: number): boolean => segmentClear(map.boxes, from, lift(nav.pos[i]!))
  let nearestSeen = -1
  for (const i of order) {
    if (!segmentClear(map.boxes, chest, lift(nav.pos[i]!))) continue
    if (nearestSeen < 0) nearestSeen = i
    if (clearFromRaw(i)) return i
  }
  return nearestSeen >= 0 ? nearestSeen : order.find(clearFromRaw) ?? order[0]!
}

/** The nearest walkable point to `raw` within the leash of the player, searched outward in steps of 0.5 m (BL-142 rule 5, review 3 A6). */
function nearestWalkable(map: MapData, p: Actor, raw: Vec3): Vec3 {
  for (let r = 0.5; r <= BOT.guardLeash; r += 0.5) {
    for (let k = 0; k < 16; k++) {
      const q: Vec3 = [raw[0] + r * Math.cos((k * Math.PI) / 8), raw[1], raw[2] + r * Math.sin((k * Math.PI) / 8)]
      if (dist3(q, p.pos) <= BOT.guardLeash && inBounds(q, map) && walkable(q, map)) return q // the cheap leash test first: `walkable` scans every box
    }
  }
  return [...p.pos]
}

/**
 * BL-142 rule 5: the guard spot of `slot` (1 to 4) of a five-guard map, the earlier slots of the same call having taken their waypoints. The raw spot is snapped as BL-94 says
 * over the level waypoints that are not the player's own node, not taken and within the leash; a node more than 2 m (flat) from the raw spot loses to the raw spot when that is
 * walkable; with no node the raw spot, else the nearest walkable point within the leash. The one-guard maps keep `guardSpot` (bots.ts).
 */
export function slotSpot(map: MapData, p: Actor, slot: number): Vec3 {
  const nav = navOf(map)
  const taken = new Set<number>()
  let spot: Vec3 = [...p.pos]
  const level = nav.pos.length > 0 ? levelOf(map, p) : []
  const own = ownNode(map, p, level)
  for (let s = 1; s <= slot; s++) {
    const f = BOT.guardSlots[s - 1]!
    const raw = offset(p, f.forward, f.right)
    const rawOk = (): boolean => inBounds(raw, map) && walkable(raw, map) // a scan of the boxes: asked only when the node cannot be used as it is
    let node = -1
    if (nav.pos.length > 0) {
      const pool = level.filter((i) => i !== own && !taken.has(i) && dist3(nav.pos[i]!, p.pos) <= BOT.guardLeash)
      node = level.length === 0 ? snap(map, raw) : snapped(map, p, raw, pool)
      if (level.length === 0 && (taken.has(node) || dist3(nav.pos[node]!, p.pos) > BOT.guardLeash)) node = -1
    }
    if (node >= 0 && !(flat(nav.pos[node]!, raw) > 2 && rawOk())) {
      taken.add(node)
      spot = [...nav.pos[node]!]
    } else spot = rawOk() ? raw : nearestWalkable(map, p, raw)
  }
  return spot
}

/** `guardSpots(map, p)` of BL-142 rule 5: the spots of slots 1 to 4 in that order. */
export const guardSpots = (map: MapData, p: Actor): Vec3[] => [1, 2, 3, 4].map((s) => slotSpot(map, p, s))

const TWO_PI = Math.PI * 2
const bearing = (from: Vec3, to: Vec3): number => Math.atan2(to[0] - from[0], -(to[2] - from[2])) // 0 toward -z, increasing toward +x: clockwise seen from above (BL-143 rule 2)

/**
 * BL-143 rule 3: bodyguard 5's goal. The orbit point is on the circle of radius 6 m at his own bearing plus 30 ticks of step; the goal is the level waypoint nearest to it that is
 * at least 0.2 rad ahead clockwise, 3 to 11 m (flat) from the player, not the player's own node and not the one he stands on (ties by lowest index); with none, the orbit point when
 * it is walkable; else the nearest level waypoint to it.
 */
export function orbitGoal(map: MapData, p: Actor, a: Actor): Vec3 {
  const nav = navOf(map)
  const own = bearing(p.pos, a.pos)
  const angle = own + (BOT.orbitReplan * BOT.orbitSpeed * DT) / BOT.orbitRadius
  const point: Vec3 = [p.pos[0] + BOT.orbitRadius * Math.sin(angle), p.pos[1], p.pos[2] - BOT.orbitRadius * Math.cos(angle)]
  const level = levelOf(map, p)
  const playerNode = ownNode(map, p, level)
  let best = -1
  for (const i of level) {
    const w = nav.pos[i]!
    const f = flat(w, p.pos)
    if (i === playerNode || f < 3 || f > 11 || (flat(w, a.pos) < BOT.arriveDist && Math.abs(w[1] - a.pos[1]) < SAME_LEVEL)) continue
    const ahead = (((bearing(p.pos, w) - own) % TWO_PI) + TWO_PI) % TWO_PI
    if (ahead < 0.2 || ahead > Math.PI) continue
    if (best < 0 || flat(w, point) < flat(nav.pos[best]!, point)) best = i
  }
  if (best >= 0) return [...nav.pos[best]!]
  if (inBounds(point, map) && walkable(point, map)) return point
  const nearest = level.reduce((m, i) => (m < 0 || flat(nav.pos[i]!, point) < flat(nav.pos[m]!, point) ? i : m), -1)
  return nearest >= 0 ? [...nav.pos[nearest]!] : point
}

/**
 * BL-142 rule 7: where bodyguard `a` of a five-guard map stands beside the living player, at his own slot (match start and respawn): the waypoint nearest the raw spot among the level
 * waypoints in the ring band [d - 0.6, d + 1.4] (flat from the player), the raw spot, then the spot at distance d to the right, left, behind and in front; the first that is in bounds,
 * walkable, on the player's level, in the band and overlaps no other living actor. Null when none passes.
 */
export function guardPlace(state: SimState, a: Actor, map: MapData): Vec3 | null {
  const p = state.player
  const slot = a.guardSlot ?? 1
  const f = slot === 5 ? BOT.guardSlot5Respawn : BOT.guardSlots[slot - 1]!
  const raw = offset(p, f.forward, f.right)
  const d = Math.hypot(f.forward, f.right)
  const [lo, hi] = [d - 0.6, d + 1.4]
  const nav = navOf(map)
  const ring = levelOf(map, p).filter((i) => flat(nav.pos[i]!, p.pos) >= lo && flat(nav.pos[i]!, p.pos) <= hi)
  const node = ring.reduce((m, i) => (m < 0 || dist3(nav.pos[i]!, raw) < dist3(nav.pos[m]!, raw) ? i : m), -1)
  const spots: Vec3[] = [...(node >= 0 ? [[...nav.pos[node]!] as Vec3] : []), raw, offset(p, 0, d), offset(p, 0, -d), offset(p, -d, 0), offset(p, d, 0)]
  const others = allActors(state).filter((o) => o.alive && o.id !== a.id)
  return spots.find((s) => {
    const fd = flat(s, p.pos)
    return inBounds(s, map) && walkable(s, map) && Math.abs(s[1] - p.pos[1]) < SAME_LEVEL && fd >= lo - 1e-9 && fd <= hi + 1e-9 && !occupied(s, others)
  }) ?? null
}
