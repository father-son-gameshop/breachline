// The keep-out boxes of BL-151, shared by the reload and the shot-cycle tests (moved here from reload.test.ts: importing a .test.ts file would register its suites again).
import * as THREE from 'three'
import { partsOf } from '../render/gunparts'
import type { GunClass } from '../render/guns'

type V3 = [number, number, number]

/** The keep-out tags of each class (BL-151 table: the tags of `gunparts.ts`; the `spare` ones included, the movers' own tags left out). */
export const KEEP: Record<GunClass, string[]> = {
  rifle: ['stock', 'upper', 'lower', 'grip', 'handguard', 'barrel', 'rail', 'sights', 'mount', 'optic'],
  smg: ['stock', 'receiver', 'shroud', 'grip', 'rail', 'optic'],
  marksman: ['stock', 'receiver', 'grip', 'handguard', 'barrel', 'scope'],
  stamped: ['stock', 'receiver', 'grip', 'guard', 'handguard', 'barrel', 'sights'],
  pistol: ['frame', 'grip', 'barrel'], // the slide and its sights are the `part` mover (BL-155); `barrel` is the port block and the barrel tip left in `gun`
  heavypistol: ['frame', 'barrel', 'guard', 'grip', 'controls', 'spur', 'rail', 'sights'], // `spur` is exempt for the `part` mover (the slide passes through it, RR7); `sights` is the front sight
  sniper: ['stock', 'receiver', 'grip', 'forend', 'barrel', 'scope'],
  boltsniper: ['stock', 'receiver', 'grip', 'barrel', 'rail', 'scope'],
  launcher: ['tube', 'grip', 'sight'],
  shotgun: ['stock', 'wrist', 'receiver', 'barrel', 'forend', 'sights'],
  lmg: ['stock', 'receiver', 'grip', 'shroud', 'barrel', 'bipod', 'top'],
}
/** The keep-out boxes of a tag: BL-151 says one box per tag, the bounds of its vertices shrunk by 3 mm. One box per tag swallows a mover's path where the tag is long and uneven (the Longwatch's scope tag spans x -0.039 to 0.052 and
 *  y 0.032 to 0.122 because of its bells and turrets, and holds every position of the raised bolt handle at z -0.25), so a tag is a list of boxes: each part's triangles are grouped by the z of their centre (0.03 m buckets)
 *  and each group is boxed, shrunk by 3 mm (less for a plate thinner than 6 mm). Where a tag is compact this is the one box of the spec. */
export type Box = THREE.Box3[]
export const keepBoxes = (cls: GunClass): Map<string, Box> => {
  const boxes = new Map<string, Box>()
  for (const { g } of partsOf(cls, 'fp')) {
    const tag = String(g.userData.tag)
    if (!KEEP[cls].includes(tag)) continue
    const p = g.getAttribute('position')
    const groups = new Map<number, THREE.Box3>()
    for (let i = 0; i + 2 < p.count; i += 3) {
      const key = Math.floor((p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3 / 0.03)
      const b = groups.get(key) ?? new THREE.Box3()
      for (let k = 0; k < 3; k++) b.expandByPoint(new THREE.Vector3().fromBufferAttribute(p, i + k))
      groups.set(key, b)
    }
    for (const b of groups.values()) {
      const size = b.getSize(new THREE.Vector3())
      b.expandByScalar(-Math.min(0.003, 0.45 * Math.min(size.x, size.y, size.z)))
      boxes.set(tag, [...(boxes.get(tag) ?? []), b])
    }
  }
  return boxes
}
/** How deep a point is inside a box (positive inside, 0 outside). */
export const depthIn = (b: THREE.Box3, [x, y, z]: V3): number => Math.max(0, Math.min(x - b.min.x, b.max.x - x, y - b.min.y, b.max.y - y, z - b.min.z, b.max.z - z))
export const deepest = (b: THREE.Box3 | Box, vs: V3[]): number => (Array.isArray(b) ? Math.max(0, ...b.map((x) => deepest(x, vs))) : vs.reduce((m, v) => Math.max(m, depthIn(b, v)), 0))
