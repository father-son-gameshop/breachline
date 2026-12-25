// The brute-force reference of BL-135 rule 3: the ray, snap and path code as it was at 11bd040, before the grid and the heaps. Test-only: no sim code
// imports this file; `grid.test.ts` compares the real functions with it. Do not "improve" anything here: its job is to stay as it was.
import type { MapData, Vec3 } from '../map/map'
import { type Nav, lift, navOf } from './nav'
import { type RayBox, type RayMode, rayBox } from './slab'

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Nearest box hit within maxT: its index and distance. */
export function raycastBoxes(origin: Vec3, dir: Vec3, boxes: RayBox[], maxT = Infinity, mode: RayMode = 'solid'): { index: number; t: number } | null {
  let best: { index: number; t: number } | null = null
  for (let index = 0; index < boxes.length; index++) {
    const t = rayBox(origin, dir, boxes[index]!, best ? best.t : maxT, mode)
    if (t !== null && (!best || t < best.t)) best = { index, t }
  }
  return best
}

/** True when the segment a to b touches no box. */
export function segmentClear(boxes: RayBox[], a: Vec3, b: Vec3, mode: RayMode = 'solid'): boolean {
  const dir: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  return raycastBoxes(a, dir, boxes, 1, mode) === null
}

/** Nearest waypoint with a clear line of sight to the point; the nearest overall if none sees it. `pool` limits the candidates. */
export function snap(map: MapData, p: Vec3, pool?: number[]): number {
  const nav = navOf(map)
  let best = -1
  let bestD = Infinity
  let fallback = 0
  let fallbackD = Infinity
  ;(pool ?? nav.pos.map((_, i) => i)).forEach((i) => {
    const w = nav.pos[i]!
    const d = dist(p, w)
    if (d < fallbackD) [fallback, fallbackD] = [i, d]
    if (d < bestD && segmentClear(map.boxes, lift(p), lift(w))) [best, bestD] = [i, d]
  })
  return best >= 0 ? best : fallback
}

/** Shortest path of waypoint indexes from `from` to `to` (both included), or null when unreachable; the open list is scanned linearly. */
export function astar(nav: Nav, from: number, to: number): number[] | null {
  if (from === to) return [from]
  const g = new Map<number, number>([[from, 0]])
  const parent = new Map<number, number>()
  const open = new Set<number>([from])
  const closed = new Set<number>()
  while (open.size > 0) {
    let cur = -1
    let curF = Infinity
    for (const n of open) {
      const f = g.get(n)! + dist(nav.pos[n]!, nav.pos[to]!)
      if (f < curF) [cur, curF] = [n, f]
    }
    if (cur === to) {
      const path = [to]
      while (path[0] !== from) path.unshift(parent.get(path[0]!)!)
      return path
    }
    open.delete(cur)
    closed.add(cur)
    for (const nb of nav.adj[cur]!) {
      if (closed.has(nb)) continue
      const ng = g.get(cur)! + dist(nav.pos[cur]!, nav.pos[nb]!)
      if (ng < (g.get(nb) ?? Infinity)) {
        g.set(nb, ng)
        parent.set(nb, cur)
        open.add(nb)
      }
    }
  }
  return null
}

/** Shortest path length in metres from `from` to every waypoint (Infinity when unreachable): one Dijkstra with a linear scan, O(n squared). */
export function distancesFrom(nav: Nav, from: number): number[] {
  const d = nav.pos.map(() => Infinity)
  const done = nav.pos.map(() => false)
  d[from] = 0
  for (;;) {
    let cur = -1
    for (let i = 0; i < d.length; i++) if (!done[i] && d[i]! < Infinity && (cur < 0 || d[i]! < d[cur]!)) cur = i
    if (cur < 0) return d
    done[cur] = true
    for (const nb of nav.adj[cur]!) d[nb] = Math.min(d[nb]!, d[cur]! + dist(nav.pos[cur]!, nav.pos[nb]!))
  }
}
