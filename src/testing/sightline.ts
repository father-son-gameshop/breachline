// The sightline measurement of BL-186 on the REAL sim code: `sightline(map, { stopAbove })` and the sample set S.
// Test-only helper (not imported by the game); the tests of map.test.ts call it with `foundry` and with damaged copies.
import type { MapData, Vec3 } from '../map/map'
import { boxGridOf } from '../sim/grid'
import { segmentClear } from '../sim/raycast'
import { BODY, MOVE, WORLD } from '../sim/tuning'

const HALF = 0.3
const EPS = 1e-6
/** The highest top a player can stand on above his own floor, rounded up to be safe: the jump apex jumpSpeed^2 / 2g (1.26 m) plus the step-up (0.35 m). */
export const REACH = MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)

export interface Spot {
  p: Vec3
  kind: 'grid' | 'waypoint' | 'top' // the 2 m grid (what "walkable area" counts), a waypoint off the grid, a standable box top at most REACH above a floor
}
export interface Sightline {
  spots: Spot[]
  L: Float64Array
  far: (Vec3 | undefined)[]
  max: number
  maxFrom: Vec3
  maxTo: Vec3 | undefined
  gridCount: number
  gridLe20: number
  groundLe20: number
  groundCount: number
  over30: number
  bins: number[] // spots with L <= 10, 15, 20, 25, 30, 40 and above, one count each
}

/** The sample set S of BL-186: the 2 m grid on both floors, every waypoint, and the standable box tops up to REACH above a floor. Grid and levels come from the map. */
export function sampleSet(map: MapData): Spot[] {
  const boxes = map.boxes
  boxGridOf(map)
  const bodyFree = (x: number, y: number, z: number) => !boxes.some((b) => b.min[0] < x + HALF - EPS && b.max[0] > x - HALF + EPS && b.min[2] < z + HALF - EPS && b.max[2] > z - HALF + EPS && b.min[1] < y + BODY.standHeight - EPS && b.max[1] > y + MOVE.stepUp + 0.01 + EPS)
  const support = (x: number, y: number, z: number) => {
    let top = 0
    for (const b of boxes) if (b.min[0] < x + HALF - EPS && b.max[0] > x - HALF + EPS && b.min[2] < z + HALF - EPS && b.max[2] > z - HALF + EPS && b.max[1] <= y + MOVE.stepUp + EPS) top = Math.max(top, b.max[1])
    return top
  }
  const standable = (x: number, y: number, z: number) => bodyFree(x, y, z) && Math.abs(support(x, y, z) - y) <= 0.05
  const levels = [0, WORLD.floorHeight]
  const spots: Spot[] = []
  const same = (p: Vec3) => spots.some((s) => s.p[0] === p[0] && s.p[1] === p[1] && s.p[2] === p[2])
  for (let x = map.bounds.min[0] + 1; x < map.bounds.max[0]; x += 2)
    for (let z = map.bounds.min[2] + 1; z < map.bounds.max[2]; z += 2) for (const y of levels) if (standable(x, y, z)) spots.push({ p: [x, y, z], kind: 'grid' })
  for (const w of map.waypoints) if (!same(w.pos)) spots.push({ p: w.pos, kind: 'waypoint' })
  for (const b of boxes) {
    const top = b.max[1]
    if (!levels.some((y) => top > y + MOVE.stepUp + EPS && top <= y + REACH + EPS)) continue
    const [cx, cz] = [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2]
    const inset = 0.35
    for (const [x, z] of [[cx, cz], [b.min[0] + inset, b.min[2] + inset], [b.max[0] - inset, b.min[2] + inset], [b.min[0] + inset, b.max[2] - inset], [b.max[0] - inset, b.max[2] - inset]] as const) {
      const p: Vec3 = [x, top, z]
      if (x >= b.min[0] && x <= b.max[0] && z >= b.min[2] && z <= b.max[2] && standable(x, top, z) && !same(p)) spots.push({ p, kind: 'top' })
    }
  }
  return spots
}

const eye = (p: Vec3): Vec3 => [p[0], p[1] + BODY.eyeStand, p[2]]
const d3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const memo = new WeakMap<MapData, Sightline>()

/**
 * L(p) for every spot of S: the largest 3D eye-to-eye distance to another spot with a clear 'sight' line (descending-distance search: the first clear candidate ends it).
 * `stopAbove` (the damaged copies of BL-186 use 30): the search looks only at candidates beyond it and the whole function returns at the first spot that has a clear one, so `max` is that line
 * (or 0 when no spot has one); it answers "is there any line over `stopAbove`?" and is not for the bins or the shares. The full result of a map (no `stopAbove`) is memoised, so the tests share one run.
 */
export function sightline(map: MapData, opts: { stopAbove?: number; waypointsOnly?: boolean } = {}): Sightline {
  const cached = memo.get(map)
  if (cached && opts.stopAbove === undefined && !opts.waypointsOnly) return cached
  const boxes = map.boxes
  boxGridOf(map)
  const spots = opts.waypointsOnly ? map.waypoints.map((w): Spot => ({ p: w.pos, kind: 'waypoint' })) : sampleSet(map)
  const L = new Float64Array(spots.length)
  const far = new Array<Vec3 | undefined>(spots.length)
  for (let i = 0; i < spots.length; i++) {
    const a = spots[i]!.p
    const order = spots.map((s, k) => [k, d3(eye(a), eye(s.p))] as const).filter(([k, d]) => k !== i && d > (opts.stopAbove ?? 0)).sort((u, v) => v[1] - u[1])
    for (const [k, d] of order)
      if (segmentClear(boxes, eye(a), eye(spots[k]!.p), 'sight')) {
        L[i] = d
        far[i] = spots[k]!.p
        break
      }
    if (opts.stopAbove !== undefined && L[i]! > opts.stopAbove) break // the first spot with a line over the limit ends the search
  }
  const grid = spots.map((s, i) => [s, i] as const).filter(([s]) => s.kind === 'grid')
  const ground = grid.filter(([s]) => s.p[1] === 0)
  let maxI = 0
  for (let i = 0; i < spots.length; i++) if (L[i]! > L[maxI]!) maxI = i
  const edges = [10, 15, 20, 25, 30, 40, Infinity]
  const result: Sightline = {
    spots,
    L,
    far,
    max: L[maxI]!,
    maxFrom: spots[maxI]!.p,
    maxTo: far[maxI],
    gridCount: grid.length,
    gridLe20: grid.filter(([, i]) => L[i]! <= 20).length,
    groundCount: ground.length,
    groundLe20: ground.filter(([, i]) => L[i]! <= 20).length,
    over30: spots.filter((_, i) => L[i]! > 30).length,
    bins: edges.map((lim, k) => spots.filter((_, i) => L[i]! <= lim && (k === 0 || L[i]! > edges[k - 1]!)).length),
  }
  if (opts.stopAbove === undefined && !opts.waypointsOnly) memo.set(map, result)
  return result
}
