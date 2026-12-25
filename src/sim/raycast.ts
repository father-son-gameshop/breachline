// Ray against boxes (slab test). M0 uses it for line-of-sight checks; BL-15 (M1) adds the shot logic on top.
// BL-135: an array that is a map's own `boxes` (registered by `boxGridOf`, grid.ts) is searched through the uniform grid; any other array by brute force. Same results.
import type { Vec3 } from '../map/map'
import { boxGridFor, gridAnyHit, gridRaycast } from './grid'
import { type RayBox, type RayMode, rayBox } from './slab'

export { type RayBox, type RayMode, rayBox, rayBoxFace } from './slab'

/** The scan of every box in index order: the fallback for an array with no grid. */
function bruteRaycast(origin: Vec3, dir: Vec3, boxes: RayBox[], maxT: number, mode: RayMode): { index: number; t: number } | null {
  let best: { index: number; t: number } | null = null
  for (let index = 0; index < boxes.length; index++) {
    const t = rayBox(origin, dir, boxes[index]!, best ? best.t : maxT, mode)
    if (t !== null && (!best || t < best.t)) best = { index, t }
  }
  return best
}

/** Nearest box hit within maxT: its index and distance (the lowest index among equal distances). */
export function raycastBoxes(origin: Vec3, dir: Vec3, boxes: RayBox[], maxT = Infinity, mode: RayMode = 'solid'): { index: number; t: number } | null {
  const grid = boxGridFor(boxes)
  return grid ? gridRaycast(grid, origin, dir, boxes, maxT, mode) : bruteRaycast(origin, dir, boxes, maxT, mode)
}

/** True when the segment a to b touches no box (used for sight and map checks). */
export function segmentClear(boxes: RayBox[], a: Vec3, b: Vec3, mode: RayMode = 'solid'): boolean {
  const dir: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const grid = boxGridFor(boxes)
  return grid ? !gridAnyHit(grid, a, dir, boxes, 1, mode) : bruteRaycast(a, dir, boxes, 1, mode) === null
}
