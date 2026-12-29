// Smoke clouds as sight blockers (BL-201 rule 6). Sight only: blasts, bullets and hearing never read this.
import type { Vec3 } from '../map/map'
import type { SimState } from './state'
import { SMOKE } from './tuning'

/** True when the segment a to b passes through, starts in or ends in a cloud. */
export function smokeBlocks(clouds: SimState['clouds'], a: Vec3, b: Vec3): boolean {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
  return clouds.some(({ pos }) => {
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((pos[0] - a[0]) * d[0] + (pos[1] - a[1]) * d[1] + (pos[2] - a[2]) * d[2]) / len2))
    return Math.hypot(a[0] + d[0] * t - pos[0], a[1] + d[1] * t - pos[1], a[2] + d[2] * t - pos[2]) < SMOKE.radius
  })
}
