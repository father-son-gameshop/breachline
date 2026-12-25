// The slab test of one ray against one box (BL-15, BL-86). The grid (grid.ts), the brute-force reference (bruteforce.ts) and raycast.ts all use it.
import type { Box, Vec3 } from '../map/map'

/** A box that may carry a material. Ray mode (BL-86): 'sight' lets rays pass glass boxes; 'solid' (default) stops at every box. */
export type RayBox = Box & { material?: string }
export type RayMode = 'sight' | 'solid'
const skipped = (box: RayBox, mode: RayMode): boolean => mode === 'sight' && box.material === 'glass'

/** Slab test: entry distance t (in units of dir) and the face normal at the entry, or null. A ray starting inside returns t 0. */
export function rayBoxFace(origin: Vec3, dir: Vec3, box: RayBox, maxT = Infinity, mode: RayMode = 'solid'): { t: number; normal: Vec3 } | null {
  if (skipped(box, mode)) return null
  let tMin = 0
  let tMax = maxT
  let normal: Vec3 = [0, 1, 0]
  for (let i = 0; i < 3; i++) {
    const o = origin[i]!
    const d = dir[i]!
    if (d === 0) {
      if (o < box.min[i]! || o > box.max[i]!) return null
    } else {
      let t1 = (box.min[i]! - o) / d
      let t2 = (box.max[i]! - o) / d
      if (t1 > t2) [t1, t2] = [t2, t1]
      if (t1 > tMin) {
        tMin = t1
        normal = [0, 0, 0]
        normal[i] = d > 0 ? -1 : 1
      }
      tMax = Math.min(tMax, t2)
      if (tMin > tMax) return null
    }
  }
  return { t: tMin, normal }
}

/** The same test as `rayBoxFace` without the normal and without allocating: the entry t, or -1 for a miss (a hit is never negative). Same arithmetic, same t. */
export function rayBoxT(origin: Vec3, dir: Vec3, box: RayBox, maxT: number, mode: RayMode): number {
  if (mode === 'sight' && box.material === 'glass') return -1
  let tMin = 0
  let tMax = maxT
  for (let i = 0; i < 3; i++) {
    const o = origin[i]!
    const d = dir[i]!
    if (d === 0) {
      if (o < box.min[i]! || o > box.max[i]!) return -1
    } else {
      let t1 = (box.min[i]! - o) / d
      let t2 = (box.max[i]! - o) / d
      if (t1 > t2) {
        const s = t1
        t1 = t2
        t2 = s
      }
      if (t1 > tMin) tMin = t1
      if (t2 < tMax) tMax = t2
      if (tMin > tMax) return -1
    }
  }
  return tMin
}

/** Distance t (in units of dir) at which the ray enters the box, or null. A ray starting inside returns 0. */
export const rayBox = (origin: Vec3, dir: Vec3, box: RayBox, maxT = Infinity, mode: RayMode = 'solid'): number | null => {
  const t = rayBoxT(origin, dir, box, maxT, mode)
  return t < 0 ? null : t
}
