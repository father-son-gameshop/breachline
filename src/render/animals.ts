// The five animals of Ridgeline drawn from boxes in the figure style (BL-140 rule 11, BL-147 rule 9, BL-148 rule 11, BL-137 rule 4): the three Brindle, the
// Rover and the Raker. Each is at most THREE meshes: the body (torso, head, ears, tail, stripes or belly, the Raker's hump), the two front legs and the two hind
// legs (each pair its own mesh, pivoted at the hip so a leg swing is a rotation). Vertex colours and the figures' patched material (one shared material, the
// program the crate and the figures already compile: no new program), no new file, no shadow cast or received. Reads state and events only; the swing phase, the
// lying-down progress and the scratch time live here, never in the sim.
import * as THREE from 'three'
import type { AnimalKind, SimEvent, SimState } from '../sim/state'
import { kbox, merge } from './geo'
import { viewDistance } from './look'
import { approach, smooth } from './motion'
import { figureMaterial, MK } from './surface'
import { BRINDLE_TOKENS, RAKER_TOKENS, ROVER_TOKENS } from './tokens'
import type { FigureDetail } from './world'

/** Body size in metres per kind (BL-140 rule 11: about 1.0 x 1.6, BL-147 rule 9: about 1.1 x 1.7, BL-148 rule 11: about 1.2 x 2.0): length, height and torso width. */
export const ANIMAL_SHAPE: Record<AnimalKind, { len: number; high: number; wide: number }> = {
  brindle: { len: 1.6, high: 1.0, wide: 0.56 },
  rover: { len: 1.7, high: 1.1, wide: 0.6 },
  raker: { len: 2.0, high: 1.2, wide: 0.78 },
}
/** The triangle cap of one animal (BL-137 rule 4): a Brindle and a Rover 1,500, a Raker 2,000. */
export const ANIMAL_TRIANGLES: Record<AnimalKind, number> = { brindle: 1500, rover: 1500, raker: 2000 }
/** Render-only times (s) and angles (rad): lying down and standing up take 0.35 s (BL-140 rule 11), the leg swing, the Raker's front-leg rake while it scratches. */
export const ANIMAL_MOTION = { lieSec: 0.35, swing: 0.55, ease: 0.15, scratchSec: 0.45 } as const

const TELEPORT = 5 // a position jump of more than this many metres in one frame is a revive or a new match, not a walk
const STRIPE = 0.012 // how far the Brindle's stripes stand proud of the torso (m)

interface Built {
  body: THREE.BufferGeometry
  front: THREE.BufferGeometry
  hind: THREE.BufferGeometry
  legH: number
  zFront: number
  zHind: number
}
const built = new Map<AnimalKind, Built>()

/** The three geometries of a kind, built once, facing -z with the feet at y 0; the leg geometries are about their hip pivot (the mesh sits at `legH` and `z`). */
export function animalGeometry(kind: AnimalKind): Built {
  const hit = built.get(kind)
  if (hit) return hit
  const { len: L, high: H, wide: W } = ANIMAL_SHAPE[kind]
  const t = kind === 'brindle' ? BRINDLE_TOKENS : kind === 'rover' ? ROVER_TOKENS : RAKER_TOKENS
  const legH = 0.4 * H
  const legW = 0.14 * H
  const lx = W / 2 - legW / 2
  const zFront = -0.22 * L
  const zHind = 0.28 * L
  const top = 0.82 * H
  const box = (x: number, y0: number, y1: number, z0: number, z1: number, hex: number) => kbox([-x, x, y0, y1, z0, z1], hex, MK.poly)
  const coat = t.coat
  const parts = [
    box(W / 2, legH, top, -0.31 * L, 0.375 * L, coat), // torso
    box(0.18 * H, 0.58 * H, 0.92 * H, -0.44 * L, -0.3 * L, t.face), // head
    box(0.09 * H, 0.58 * H, 0.74 * H, -0.5 * L, -0.44 * L, t.face), // snout
    kbox([0.08 * H, 0.16 * H, 0.92 * H, H, -0.4 * L, -0.35 * L], t.face, MK.poly), // ears
    kbox([-0.16 * H, -0.08 * H, 0.92 * H, H, -0.4 * L, -0.35 * L], t.face, MK.poly),
    box(0.05 * H, 0.62 * H, 0.72 * H, 0.375 * L, 0.5 * L, t.leg), // tail
  ]
  if (kind === 'brindle') for (const z of [-0.15, 0.02, 0.19]) parts.push(box(W / 2 + STRIPE, legH, top + STRIPE, z * L - 0.03 * L, z * L + 0.03 * L, BRINDLE_TOKENS.stripe)) // the brindle stripes wrap the torso
  if (kind === 'rover') parts.push(box(W / 2 + 0.008, legH, legH + 0.12 * H, -0.31 * L, 0.375 * L, ROVER_TOKENS.belly)) // the pale belly band
  if (kind === 'raker') parts.push(box(0.4 * W, top, 0.92 * H, -0.3 * L, -0.08 * L, coat)) // the shoulder hump
  const leg = (claws: boolean): THREE.BufferGeometry => {
    const l = [-lx, lx].flatMap((x) => {
      const out = [kbox([x - legW / 2, x + legW / 2, -legH, 0, -legW / 2, legW / 2], t.leg, MK.poly)]
      if (claws) for (const dx of [-0.045, 0, 0.045]) out.push(kbox([x + dx - 0.01, x + dx + 0.01, -legH + 0.01, -legH + 0.06, -legW / 2 - 0.14, -legW / 2], RAKER_TOKENS.claw, MK.poly)) // a rake of three pale claws on each front paw
      return out
    })
    return merge(l)
  }
  const out = { body: merge(parts), front: leg(kind === 'raker'), hind: leg(false), legH, zFront, zHind }
  built.set(kind, out)
  return out
}

interface View {
  root: THREE.Group // position and yaw
  tilt: THREE.Group // lies on its side about its bottom edge
  front: THREE.Mesh
  hind: THREE.Mesh
  meshes: THREE.Mesh[]
  kind: AnimalKind
  mem: { prev: [number, number] | null; phase: number; amp: number; lie: number; scratch: number }
}

export interface AnimalViews {
  group: THREE.Group
  /** Syncs one view with each `state.animals` entry (created, posed, hidden beyond the view distance, removed with the animal) and ages the render memory by `dtSec`. */
  update(state: SimState, dtSec?: number, events?: SimEvent[]): void
  /** Puts a new environment map on the animal material (after a lost WebGL context, BL-104). */
  setEnvMap(envMap: THREE.Texture | null): void
}

export function createAnimalViews(envMap: THREE.Texture | null = null, detail: FigureDetail | null = null): AnimalViews {
  const group = new THREE.Group()
  group.name = 'animals'
  const material = figureMaterial('A', envMap, detail) // uDetail stays 0: no detail normal map on an animal
  const views = new Map<number, View>()
  const live = new Set<number>()
  let lastTick = 0

  const create = (id: number, kind: AnimalKind, down: boolean): View => {
    const g = animalGeometry(kind)
    const mesh = (geometry: THREE.BufferGeometry, name: string): THREE.Mesh => Object.assign(new THREE.Mesh(geometry, material), { name })
    const body = mesh(g.body, 'animalBody')
    const front = mesh(g.front, 'animalFront')
    const hind = mesh(g.hind, 'animalHind')
    front.position.set(0, g.legH, g.zFront)
    hind.position.set(0, g.legH, g.zHind)
    const tilt = new THREE.Group()
    tilt.add(body, front, hind)
    const root = new THREE.Group()
    root.name = `animal-${id}`
    root.userData.animalId = id
    root.userData.kind = kind
    root.add(tilt)
    group.add(root)
    return { root, tilt, front, hind, meshes: [body, front, hind], kind, mem: { prev: null, phase: 0, amp: 0, lie: down ? 1 : 0, scratch: 0 } }
  }

  return {
    group,
    setEnvMap(map) {
      material.envMap = map
    },
    update(state, dtSec = 0, events = []) {
      for (const ev of events) if (ev.type === 'scratch' && ev.animalId !== undefined) {
        const v = views.get(ev.animalId)
        if (v) v.mem.scratch = ANIMAL_MOTION.scratchSec
      }
      if (state.tick < lastTick) {
        // a new match on the same renderer: every view and its whole memory (lie, scratch, phase, amp) goes; the ids 1 to 5 come back and are made again from the new state (fix-2, review 2 render SHOULD 1)
        for (const v of views.values()) group.remove(v.root)
        views.clear()
      }
      lastTick = state.tick
      live.clear()
      const far = viewDistance(state.mapId)
      const p = state.player.pos
      for (const a of state.animals) {
        live.add(a.id)
        const v = views.get(a.id) ?? create(a.id, a.kind, a.hp <= 0)
        views.set(a.id, v)
        const m = v.mem
        const { len, wide } = ANIMAL_SHAPE[v.kind]
        let moved = 0
        if (m.prev) {
          moved = Math.hypot(a.pos[0] - m.prev[0], a.pos[2] - m.prev[1])
          if (moved > TELEPORT) moved = 0 // a revive or a new match put it elsewhere: no one-frame leg swing (fix-1, review 1 render NIT 8)
          ;[m.prev[0], m.prev[1]] = [a.pos[0], a.pos[2]]
        } else m.prev = [a.pos[0], a.pos[2]]
        m.phase += moved / len // one swing cycle per body length walked: the phase follows the distance, never the clock
        m.amp = approach(m.amp, a.hp > 0 && moved > 1e-4, dtSec, ANIMAL_MOTION.ease)
        m.lie = approach(m.lie, a.hp <= 0, dtSec, ANIMAL_MOTION.lieSec)
        m.scratch = Math.max(0, m.scratch - dtSec)
        v.root.visible = Math.hypot(a.pos[0] - p[0], a.pos[1] - p[1], a.pos[2] - p[2]) <= far // beyond the fog far nothing is drawn (BL-137 rule 5)
        v.root.position.set(a.pos[0], a.pos[1], a.pos[2])
        v.root.rotation.y = a.yaw // yaw 0 faces -z and positive turns left, as for the figures
        const th = smooth(m.lie) * (Math.PI / 2) // on its side: about the bottom edge of the torso (its stripes stand 0.012 m proud), so it lies on the ground, not in it
        const edge = wide / 2 + STRIPE
        v.tilt.rotation.z = th
        v.tilt.position.set(-edge * (1 - Math.cos(th)), edge * Math.sin(th), 0)
        const swing = Math.sin(2 * Math.PI * m.phase) * ANIMAL_MOTION.swing * m.amp * (1 - smooth(m.lie))
        v.front.rotation.x = m.scratch > 0 ? Math.abs(Math.sin(m.scratch * 20)) : swing // the Raker rakes the air with its front legs while it scratches: the paws swing forward and down again, about six times a second
        v.hind.rotation.x = -swing
      }
      for (const [id, v] of views) {
        if (live.has(id)) continue
        group.remove(v.root)
        views.delete(id)
      }
    },
  }
}
