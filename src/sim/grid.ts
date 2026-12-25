// A uniform grid over the xz plane for the map's boxes and waypoints (BL-135). It only speeds the answers up: every result equals the
// brute-force scan (bruteforce.ts), ties included. No Three.js (C2), no sim state, nothing here is part of `state()`.
import type { MapData, Vec3 } from '../map/map'
import { type RayBox, type RayMode, rayBoxT } from './slab'
import { GRID } from './tuning'

const EPS = 1e-6 // a box is listed in every cell its footprint reaches within this many metres, so a float error never loses it

let enabled = true
/** Test-only switch (BL-135 rule 3): `useGrid(false)` makes every query take the brute-force path, so a test can run one match both ways. */
export function useGrid(on: boolean): void {
  enabled = on
}
export const gridEnabled = (): boolean => enabled

/** One cell list in compressed form: the entries of cell `c` are `items[start[c] .. start[c + 1]]`, in ascending order. */
interface Cells {
  x0: number
  z0: number
  xEnd: number
  zEnd: number
  nx: number
  nz: number
  start: Int32Array
  items: Int32Array
}

export interface BoxGrid extends Cells {
  count: number // boxes.length at build time: a grown or shrunk array is not this grid's array any more
  stamp: Int32Array // the last query that tested the box, so a box listed in several cells is tested once
  stampId: number
}

export interface WaypointGrid extends Cells {
  count: number
}

/** Lists each of `n` rectangles in every cell it reaches (inclusive, within EPS), in ascending index. */
function buildCells(n: number, minX: (i: number) => number, maxX: (i: number) => number, minZ: (i: number) => number, maxZ: (i: number) => number): Cells {
  let lx = Infinity
  let hx = -Infinity
  let lz = Infinity
  let hz = -Infinity
  for (let i = 0; i < n; i++) {
    lx = Math.min(lx, minX(i))
    hx = Math.max(hx, maxX(i))
    lz = Math.min(lz, minZ(i))
    hz = Math.max(hz, maxZ(i))
  }
  const x0 = lx - EPS
  const z0 = lz - EPS
  const nx = Math.max(1, Math.ceil((hx + EPS - x0) / GRID.cell))
  const nz = Math.max(1, Math.ceil((hz + EPS - z0) / GRID.cell))
  const cellOf = (v: number, lo: number, cells: number): number => Math.min(cells - 1, Math.max(0, Math.floor((v - lo) / GRID.cell)))
  const counts = new Int32Array(nx * nz + 1)
  const span = (i: number): [number, number, number, number] => [cellOf(minX(i) - EPS, x0, nx), cellOf(maxX(i) + EPS, x0, nx), cellOf(minZ(i) - EPS, z0, nz), cellOf(maxZ(i) + EPS, z0, nz)]
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = span(i)
    for (let cz = c; cz <= d; cz++) for (let cx = a; cx <= b; cx++) counts[cz * nx + cx + 1]!++
  }
  for (let c = 0; c < nx * nz; c++) counts[c + 1]! += counts[c]!
  const start = counts.slice()
  const fill = counts.slice(0, nx * nz)
  const items = new Int32Array(counts[nx * nz]!)
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = span(i)
    for (let cz = c; cz <= d; cz++) for (let cx = a; cx <= b; cx++) items[fill[cz * nx + cx]!++] = i
  }
  return { x0, z0, xEnd: x0 + nx * GRID.cell, zEnd: z0 + nz * GRID.cell, nx, nz, start, items }
}

// Both caches notice a changed array only by its length. No production code edits a box or a waypoint in place; a feature that does (breakable glass, moving doors)
// or a test that does must build a new array (or call `useGrid(false)`), or the old grid is used silently. (fix-2, review 2 sim NIT 4: declined, documented.)
const boxGrids = new WeakMap<object, BoxGrid>()
const waypointGrids = new WeakMap<object, WaypointGrid>()

/** The grid of an array registered as a map's `boxes`, else undefined (an ad hoc array has none and is scanned by brute force). */
export function boxGridFor(boxes: RayBox[]): BoxGrid | undefined {
  if (!enabled) return undefined
  const g = boxGrids.get(boxes)
  return g && g.count === boxes.length ? g : undefined
}

/** Builds (once per map, cached by the `map.boxes` array) and returns the box grid of a map; undefined for a map with no boxes or while the grid is off. */
export function boxGridOf(map: MapData): BoxGrid | undefined {
  if (!enabled) return undefined
  const boxes = map.boxes
  const have = boxGridFor(boxes)
  if (have || boxes.length === 0) return have
  const cells = buildCells(boxes.length, (i) => boxes[i]!.min[0], (i) => boxes[i]!.max[0], (i) => boxes[i]!.min[2], (i) => boxes[i]!.max[2])
  const g: BoxGrid = { ...cells, count: boxes.length, stamp: new Int32Array(boxes.length), stampId: 0 }
  boxGrids.set(boxes, g)
  return g
}

/** The waypoint grid of a map (cached by the `map.waypoints` array); undefined for a map with no waypoints or while the grid is off. */
export function waypointGridOf(map: MapData): WaypointGrid | undefined {
  if (!enabled) return undefined
  const wps = map.waypoints
  const have = waypointGrids.get(wps)
  if (have && have.count === wps.length) return have
  if (wps.length === 0) return undefined
  const cells = buildCells(wps.length, (i) => wps[i]!.pos[0], (i) => wps[i]!.pos[0], (i) => wps[i]!.pos[2], (i) => wps[i]!.pos[2])
  const g: WaypointGrid = { ...cells, count: wps.length }
  waypointGrids.set(wps, g)
  return g
}

/** Counts the rays walked through a grid, so a test can say how many rays a function cast (BL-135: "at most 50 rays"). */
export const gridStats = { rays: 0 }

// Result of the last `walk`: module scratch, so a query allocates nothing.
let hitIndex = -1
let hitT = Infinity

/**
 * Walks the cells a ray crosses (2D DDA over xz) from where it enters the grid, testing each listed box once. Keeps the nearest hit and, for equal t,
 * the lowest index. Stops when the best t is before the exit of the current cell (a hit exactly on a cell boundary is a tie and is inclusive, so the
 * next cell is still walked) or the ray is past `maxT` or leaves the grid. With `any` it stops at the first hit of any box.
 */
function walk(g: BoxGrid, o: Vec3, d: Vec3, boxes: RayBox[], maxT: number, mode: RayMode, any: boolean): void {
  gridStats.rays++
  hitIndex = -1
  hitT = Infinity
  const ox = o[0]
  const oz = o[2]
  const dx = d[0]
  const dz = d[2]
  let t0 = 0
  let t1 = maxT
  if (dx === 0) {
    if (ox < g.x0 || ox > g.xEnd) return
  } else {
    const a = (g.x0 - ox) / dx
    const b = (g.xEnd - ox) / dx
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    if (lo > t0) t0 = lo
    if (hi < t1) t1 = hi
  }
  if (dz === 0) {
    if (oz < g.z0 || oz > g.zEnd) return
  } else {
    const a = (g.z0 - oz) / dz
    const b = (g.zEnd - oz) / dz
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    if (lo > t0) t0 = lo
    if (hi < t1) t1 = hi
  }
  if (t0 > t1) return
  if (++g.stampId === 0x7fffffff) {
    g.stamp.fill(0)
    g.stampId = 1
  }
  const id = g.stampId
  const { nx, nz, start, items, stamp } = g
  let cx = Math.floor((ox + dx * t0 - g.x0) / GRID.cell)
  cx = cx < 0 ? 0 : cx >= nx ? nx - 1 : cx
  let cz = Math.floor((oz + dz * t0 - g.z0) / GRID.cell)
  cz = cz < 0 ? 0 : cz >= nz ? nz - 1 : cz
  const flat = Math.sqrt(dx * dx + dz * dz)
  const eps = flat === 0 ? 0 : EPS / flat // the same slack as the cell lists, in units of t
  const stepX = dx > 0 ? 1 : -1
  const stepZ = dz > 0 ? 1 : -1
  let tNextX = dx === 0 ? Infinity : ((dx > 0 ? g.x0 + (cx + 1) * GRID.cell : g.x0 + cx * GRID.cell) - ox) / dx
  let tNextZ = dz === 0 ? Infinity : ((dz > 0 ? g.z0 + (cz + 1) * GRID.cell : g.z0 + cz * GRID.cell) - oz) / dz
  const tDeltaX = dx === 0 ? Infinity : GRID.cell / Math.abs(dx)
  const tDeltaZ = dz === 0 ? Infinity : GRID.cell / Math.abs(dz)
  for (;;) {
    const c = cz * nx + cx
    for (let k = start[c]!, end = start[c + 1]!; k < end; k++) {
      const index = items[k]!
      if (stamp[index] === id) continue
      stamp[index] = id
      const t = rayBoxT(o, d, boxes[index]!, hitIndex >= 0 ? hitT : maxT, mode)
      if (t < 0) continue
      if (hitIndex < 0 || t < hitT || (t === hitT && index < hitIndex)) {
        hitIndex = index
        hitT = t
        if (any) return
      }
    }
    if (flat === 0) return // a ray straight up or down stays in its one cell
    const tExit = Math.min(tNextX, tNextZ)
    if (hitIndex >= 0 && hitT < tExit - eps) return
    if (tExit > t1 + eps) return
    if (tNextX < tNextZ) {
      cx += stepX
      if (cx < 0 || cx >= nx) return
      tNextX += tDeltaX
    } else {
      cz += stepZ
      if (cz < 0 || cz >= nz) return
      tNextZ += tDeltaZ
    }
  }
}

/** `raycastBoxes` through the grid: the nearest box within maxT, the lowest index among equal distances. */
export function gridRaycast(g: BoxGrid, o: Vec3, d: Vec3, boxes: RayBox[], maxT: number, mode: RayMode): { index: number; t: number } | null {
  walk(g, o, d, boxes, maxT, mode, false)
  return hitIndex < 0 ? null : { index: hitIndex, t: hitT }
}

/** True when any box is hit within maxT (the first one found; the answer does not depend on which). */
export function gridAnyHit(g: BoxGrid, o: Vec3, d: Vec3, boxes: RayBox[], maxT: number, mode: RayMode): boolean {
  walk(g, o, d, boxes, maxT, mode, true)
  return hitIndex >= 0
}

/**
 * The boxes whose footprint reaches the rectangle [x0, x1] x [z0, z1] (height is ignored), in ascending box index: what `stepMovement` asks for
 * instead of copying every box of the map. A box that does not reach the rectangle cannot touch a body inside it.
 */
export function boxesNear<T extends RayBox>(g: BoxGrid, boxes: T[], x0: number, z0: number, x1: number, z1: number): T[] {
  if (++g.stampId === 0x7fffffff) {
    g.stamp.fill(0)
    g.stampId = 1
  }
  const id = g.stampId
  const cxa = Math.min(g.nx - 1, Math.max(0, Math.floor((x0 - EPS - g.x0) / GRID.cell)))
  const cxb = Math.min(g.nx - 1, Math.max(0, Math.floor((x1 + EPS - g.x0) / GRID.cell)))
  const cza = Math.min(g.nz - 1, Math.max(0, Math.floor((z0 - EPS - g.z0) / GRID.cell)))
  const czb = Math.min(g.nz - 1, Math.max(0, Math.floor((z1 + EPS - g.z0) / GRID.cell)))
  const found: number[] = []
  for (let cz = cza; cz <= czb; cz++) {
    for (let cx = cxa; cx <= cxb; cx++) {
      const c = cz * g.nx + cx
      for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
        const index = g.items[k]!
        if (g.stamp[index] === id) continue
        g.stamp[index] = id
        found.push(index)
      }
    }
  }
  found.sort((a, b) => a - b)
  return found.map((i) => boxes[i]!)
}

/**
 * The nearest waypoint to `p` for which `isClear(i)` holds (the C8 snap rule); when none is clear anywhere, the nearest overall. Equal distances go to
 * the lowest index. Searches the cell rings outward from p's cell and stops when no unseen cell can hold a nearer one; a point that no waypoint sees
 * walks every ring and so costs what the old scan cost (BL-135 rule 3, accepted).
 */
export function gridSnap(g: WaypointGrid, wps: { pos: Vec3 }[], p: Vec3, isClear: (i: number) => boolean): number {
  const pcx = Math.floor((p[0] - g.x0) / GRID.cell)
  const pcz = Math.floor((p[2] - g.z0) / GRID.cell)
  const rMin = Math.max(0, -pcx, pcx - (g.nx - 1), -pcz, pcz - (g.nz - 1))
  const rMax = Math.max(pcx, g.nx - 1 - pcx, pcz, g.nz - 1 - pcz)
  let best = -1
  let bestD = Infinity
  let fallback = 0
  let fallbackD = Infinity
  const visit = (cx: number, cz: number): void => {
    if (cx < 0 || cx >= g.nx || cz < 0 || cz >= g.nz) return
    const c = cz * g.nx + cx
    for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
      const i = g.items[k]!
      const w = wps[i]!.pos
      const d = Math.hypot(p[0] - w[0], p[1] - w[1], p[2] - w[2])
      if (d < fallbackD || (d === fallbackD && i < fallback)) [fallback, fallbackD] = [i, d]
      if ((best < 0 || d < bestD || (d === bestD && i < best)) && isClear(i)) [best, bestD] = [i, d]
    }
  }
  for (let r = rMin; r <= rMax; r++) {
    if (r === 0) visit(pcx, pcz)
    else {
      for (let cx = pcx - r; cx <= pcx + r; cx++) {
        visit(cx, pcz - r)
        visit(cx, pcz + r)
      }
      for (let cz = pcz - r + 1; cz <= pcz + r - 1; cz++) {
        visit(pcx - r, cz)
        visit(pcx + r, cz)
      }
    }
    if (best >= 0 && bestD < r * GRID.cell - 1e-9) break // every waypoint not seen yet is at least r cells away
  }
  return best >= 0 ? best : fallback
}
