// Navigation over the hand-placed waypoint graph (BL-33, C8): snap a point to a waypoint, then A*.
// Waypoints are addressed by their index in map.waypoints.
import type { MapData, Vec3 } from '../map/map'
import { boxGridOf, gridSnap, waypointGridOf } from './grid'
import { segmentClear } from './raycast'
import { BOT } from './tuning'

export interface Nav {
  pos: Vec3[]
  adj: number[][]
}

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
/** A point raised by `BOT.snapHeight`: the height of the line-of-sight tests between positions and waypoints. */
export const lift = (p: Vec3): Vec3 => [p[0], p[1] + BOT.snapHeight, p[2]]

// Per-map cache of a pure derivation; the map is static data, so this holds no game state.
const cache = new WeakMap<MapData, Nav>()

export function navOf(map: MapData): Nav {
  let nav = cache.get(map)
  if (!nav) {
    const index = new Map(map.waypoints.map((w, i) => [w.id, i]))
    const adj: number[][] = map.waypoints.map(() => [])
    for (const [a, b] of map.edges) {
      adj[index.get(a)!]!.push(index.get(b)!)
      adj[index.get(b)!]!.push(index.get(a)!)
    }
    nav = { pos: map.waypoints.map((w) => w.pos), adj }
    cache.set(map, nav)
  }
  return nav
}

/** BL-94: "same level" means a height difference under this many metres, everywhere. */
export const SAME_LEVEL = 1.0

/**
 * Nearest waypoint with a clear line of sight to the point (C8 snap rule); the nearest overall if none sees it; equal distances go to the lowest index.
 * `pool` limits the candidates (BL-94 guard spot). With no pool the waypoint grid searches outward from the point (BL-135); the result is the scan's.
 */
export function snap(map: MapData, p: Vec3, pool?: number[]): number {
  boxGridOf(map)
  const nav = navOf(map)
  const from = lift(p)
  const clear = (i: number): boolean => segmentClear(map.boxes, from, lift(nav.pos[i]!))
  const grid = pool ? undefined : waypointGridOf(map)
  if (grid) return gridSnap(grid, map.waypoints, p, clear)
  let best = -1
  let bestD = Infinity
  let fallback = 0
  let fallbackD = Infinity
  ;(pool ?? nav.pos.map((_, i) => i)).forEach((i) => {
    const w = nav.pos[i]!
    const d = dist(p, w)
    if (d < fallbackD) [fallback, fallbackD] = [i, d]
    if (d < bestD && clear(i)) [best, bestD] = [i, d]
  })
  return best >= 0 ? best : fallback
}

/** A binary min-heap of nodes keyed by (a, b): `a` first, then `b` (the tie key). Entries are never updated; a node may be pushed again with a smaller key and the stale entry skipped at pop. */
class Heap {
  private readonly a: number[] = []
  private readonly b: number[] = []
  private readonly v: number[] = []
  get size(): number {
    return this.v.length
  }
  private less(i: number, j: number): boolean {
    return this.a[i]! < this.a[j]! || (this.a[i] === this.a[j] && this.b[i]! < this.b[j]!)
  }
  private swap(i: number, j: number): void {
    ;[this.a[i], this.a[j]] = [this.a[j]!, this.a[i]!]
    ;[this.b[i], this.b[j]] = [this.b[j]!, this.b[i]!]
    ;[this.v[i], this.v[j]] = [this.v[j]!, this.v[i]!]
  }
  push(a: number, b: number, v: number): void {
    this.a.push(a)
    this.b.push(b)
    this.v.push(v)
    for (let i = this.v.length - 1; i > 0; ) {
      const p = (i - 1) >> 1
      if (!this.less(i, p)) break
      this.swap(i, p)
      i = p
    }
  }
  /** Removes the smallest entry and returns its node. */
  pop(): number {
    const top = this.v[0]!
    const last = this.v.length - 1
    this.swap(0, last)
    this.a.pop()
    this.b.pop()
    this.v.pop()
    for (let i = 0; ; ) {
      const l = 2 * i + 1
      const r = l + 1
      let m = i
      if (l < last && this.less(l, m)) m = l
      if (r < last && this.less(r, m)) m = r
      if (m === i) break
      this.swap(i, m)
      i = m
    }
    return top
  }
}

/**
 * Shortest path of waypoint indexes from `from` to `to` (both included), or null when unreachable. A binary heap; among equal f the node that
 * entered the open list first is taken, exactly as the linear scan did (a later improvement of a node's g does not change its place), so every
 * path is the one the scan found (BL-135 rule 4).
 */
export function astar(nav: Nav, from: number, to: number): number[] | null {
  if (from === to) return [from]
  const n = nav.pos.length
  const g = new Float64Array(n).fill(Infinity)
  const parent = new Int32Array(n).fill(-1)
  const closed = new Uint8Array(n)
  const entered = new Int32Array(n).fill(-1) // the order of the first add to the open list
  const goal = nav.pos[to]!
  const open = new Heap()
  let order = 0
  g[from] = 0
  entered[from] = order++
  open.push(0 + dist(nav.pos[from]!, goal), entered[from]!, from)
  while (open.size > 0) {
    const cur = open.pop()
    if (closed[cur]) continue // a stale entry: the node was taken at a smaller f
    if (cur === to) {
      const path = [to]
      while (path[path.length - 1] !== from) path.push(parent[path[path.length - 1]!]!)
      return path.reverse()
    }
    closed[cur] = 1
    for (const nb of nav.adj[cur]!) {
      if (closed[nb]) continue
      const ng = g[cur]! + dist(nav.pos[cur]!, nav.pos[nb]!)
      if (ng < g[nb]!) {
        g[nb] = ng
        parent[nb] = cur
        if (entered[nb]! < 0) entered[nb] = order++
        open.push(ng + dist(nav.pos[nb]!, goal), entered[nb]!, nb)
      }
    }
  }
  return null
}

/** Length in metres of a waypoint path. */
export const pathLength = (nav: Nav, path: number[]): number => path.slice(1).reduce((sum, n, i) => sum + dist(nav.pos[path[i]!]!, nav.pos[n]!), 0)

/** Shortest path length in metres from `from` to every waypoint (Infinity when unreachable): one Dijkstra with a heap; the same lengths as `astar` + `pathLength` and as the old linear scan. */
export function distancesFrom(nav: Nav, from: number): number[] {
  const d = nav.pos.map(() => Infinity)
  const done = new Uint8Array(d.length)
  const open = new Heap()
  d[from] = 0
  open.push(0, from, from)
  while (open.size > 0) {
    const cur = open.pop()
    if (done[cur]) continue
    done[cur] = 1
    for (const nb of nav.adj[cur]!) {
      const nd = d[cur]! + dist(nav.pos[cur]!, nav.pos[nb]!)
      if (nd < d[nb]!) {
        d[nb] = nd
        open.push(nd, nb, nb)
      }
    }
  }
  return d
}
