// The ammo crates on the ground (BL-132 rule 8): one mesh per crate in `state.pickups`, all sharing one merged geometry and one material of the figures' patched
// program (BL-104), so no shader compiles in play (BL-102). Render only: the bob runs on the views' own clock and nothing is written to state.
import * as THREE from 'three'
import type { SimState } from '../sim/state'
import { viewDistance } from './look'
import { kbox, merge } from './geo'
import { gunClassOf, gunGeometry } from './guns'
import { figureMaterial, MK } from './surface'
import { PICKUP_TOKENS } from './tokens'
import type { FigureDetail } from './world'

/** Size of the crate in metres (x long, y high, z wide) and the strap across its lid and sides. */
export const CRATE = { long: 0.3, high: 0.22, wide: 0.2, strap: 0.04, rest: 0.15, bob: 0.04, period: 3 } as const

let shared: THREE.BufferGeometry | null = null

/**
 * The crate, centred on its own origin: an olive block cut into two slabs by a yellow strap 0.04 m wide that runs over the lid and down both
 * sides (it stands 4 mm proud on the sides). Three boxes, 36 triangles; every vertex has the kind `poly` (`mk`) and `bao` (BL-104, BL-107).
 */
export function crateGeometry(): THREE.BufferGeometry {
  if (!shared) {
    const hx = CRATE.long / 2
    const hy = CRATE.high / 2
    const hz = CRATE.wide / 2
    const s = CRATE.strap / 2
    shared = merge([
      kbox([-hx, -s, -hy, hy, -hz, hz], PICKUP_TOKENS.crate, MK.poly),
      kbox([-s, s, -hy, hy, -hz - 0.004, hz + 0.004], PICKUP_TOKENS.stripe, MK.poly),
      kbox([s, hx, -hy, hy, -hz, hz], PICKUP_TOKENS.crate, MK.poly),
    ])
  }
  return shared
}

export interface PickupViews {
  group: THREE.Group
  /** Syncs the meshes with `state.pickups` and adds `dtSec` to the views' own clock; the crate bobs on that clock. */
  update(state: SimState, dtSec?: number): void
  /** Puts a new environment map on the crate material (after a lost WebGL context, BL-104). */
  setEnvMap(envMap: THREE.Texture | null): void
}

export function createPickupViews(envMap: THREE.Texture | null = null, detail: FigureDetail | null = null): PickupViews {
  const group = new THREE.Group()
  group.name = 'pickups'
  const material = figureMaterial('A', envMap, detail) // uDetail stays 0: no detail normal map on a crate
  const meshes = new Map<number, THREE.Mesh>()
  let t = 0
  const live = new Set<number>() // reused every frame (code review B8)
  return {
    group,
    setEnvMap(map) {
      material.envMap = map
    },
    update(state, dtSec = 0) {
      t += dtSec
      const bob = CRATE.rest + CRATE.bob * Math.sin((2 * Math.PI * t) / CRATE.period)
      live.clear()
      const far = viewDistance(state.mapId)
      for (const c of state.pickups) {
        live.add(c.id)
        let m = meshes.get(c.id)
        if (!m) {
          m = new THREE.Mesh(crateGeometry(), material)
          m.name = `pickup-${c.id}`
          meshes.set(c.id, m)
          group.add(m)
        }
        m.position.set(c.pos[0], c.pos[1] + bob, c.pos[2])
        m.visible = Math.hypot(c.pos[0] - state.player.pos[0], c.pos[1] - state.player.pos[1], c.pos[2] - state.player.pos[2]) <= far // beyond the fog far nothing is drawn (BL-137 rule 5)
      }
      for (const [id, m] of meshes) {
        if (live.has(id)) continue
        group.remove(m)
        meshes.delete(id)
      }
    },
  }
}

/** The dropped guns (BL-208 rule 1): one mesh `gun-<id>` per gun in `state.guns`, the class's near third-person geometry lying on its side on the floor. */
export function createGunViews(envMap: THREE.Texture | null = null, detail: FigureDetail | null = null): Omit<PickupViews, 'update'> & { update(state: SimState): void } {
  const group = new THREE.Group()
  group.name = 'droppedGuns'
  const material = figureMaterial('A', envMap, detail)
  const meshes = new Map<number, THREE.Mesh>() // a gun never moves or changes: a mesh is placed once
  return {
    group,
    setEnvMap(map) {
      material.envMap = map
    },
    update(state) {
      const far = viewDistance(state.mapId)
      for (const g of state.guns) {
        let m = meshes.get(g.id)
        if (!m || m.userData.gun !== g) {
          if (m) group.remove(m) // a new match reuses ids
          m = new THREE.Mesh(gunGeometry(gunClassOf(g.weapon), 'near'), material)
          m.name = `gun-${g.id}`
          m.userData.gun = g
          m.rotation.z = Math.PI / 2 // on its side: the geometry's +x points up, so its lowest x is the lowest point
          m.geometry.computeBoundingBox()
          m.position.set(g.pos[0], g.pos[1] - m.geometry.boundingBox!.min.x, g.pos[2])
          meshes.set(g.id, m)
          group.add(m)
        }
        m.visible = Math.hypot(g.pos[0] - state.player.pos[0], g.pos[1] - state.player.pos[1], g.pos[2] - state.player.pos[2]) <= far // as a crate
      }
      if (meshes.size === state.guns.length) return
      const live = new Set(state.guns.map((g) => g.id))
      for (const [id, m] of meshes) {
        if (live.has(id)) continue
        group.remove(m)
        meshes.delete(id)
      }
    },
  }
}
