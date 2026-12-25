// The brass case a bolt sniper throws (BL-163): a drawn-only world object. A pure flight (`casingFlight`, no three.js), a pool of at most 24 in one InstancedMesh named
// `bolt_casings`, the wiring from the view gun's ejection to the world (`ejectCasing`) and the first floor contact handed to the sound (`drainBounces`, `forwardBounces`).
// Nothing here is in the sim: no state, no event, no random draw (the spin is a `hash` of the ejection tick).
import * as THREE from 'three'
import type { Vec3 } from '../map/map'
import { raycastBoxes, type RayBox } from '../sim/raycast'
import type { SimState } from '../sim/state'
import type { GunClass } from './guns'
import { hash } from './look'
import type { ViewGun } from './viewgun'

/** The numbers of the case (BL-163, starting values): the pool, its life, gravity, the one bounce, the throw (camera frame, +z toward the camera) and its scatter. */
export const CASING = {
  max: 24,
  life: 3,
  gravity: 9.8,
  bounce: { vy: 0.35, vh: 0.5 },
  thrown: [0.9, 1.3, 0.4] as Vec3,
  /** Each axis of the throw is scaled by `scatter.lo + scatter.span x hash(spin + k)`, k = 2, 3, 5 (k = 4 is the tink's grain). */
  scatter: { lo: 0.75, span: 0.5, k: [2, 3, 5] as [number, number, number] },
  spin: { x: 14, y: 9 },
  /** Half the case's thickness: where it lies on the floor. */
  restHeight: 0.006,
  /** The tink's position is the contact raised by this much (so a crate's top face does not occlude it). */
  tinkRaise: 0.05,
  /** The floor ray looks this far down from the port. */
  floorRange: 4,
  /** `update` ages by at most this much a call. */
  maxDt: 0.1,
  /** The player's own horizontal speed that the case carries (m/s): more than this is clamped, so a running player does not throw it through a crate or off a ledge the floor ray did not see (the ray looks under the port only). */
  carryMax: 1.5,
}

export interface Flight {
  pos: Vec3
  rot: Vec3
  /** 0 before the first floor contact, 1 between the two, 2 after the second (the end of the motion). */
  contacts: 0 | 1 | 2
  rest: boolean
}

/** The times and the first contact of a throw: `t1` the first floor contact, `t2` the second (the end of the motion), `at` the point of the first contact. */
interface Plan {
  t1: number
  t2: number
  at: Vec3
  vy1: number
}
function plan(p0: Vec3, v0: Vec3, floorY: number): Plan {
  const g = CASING.gravity
  if (p0[1] <= floorY) return { t1: 0, t2: 0, at: [p0[0], floorY, p0[2]], vy1: 0 }
  const t1 = (v0[1] + Math.sqrt(v0[1] * v0[1] + 2 * g * (p0[1] - floorY))) / g
  const vy1 = Math.abs(v0[1] - g * t1)
  return { t1, t2: t1 + (2 * CASING.bounce.vy * vy1) / g, at: [p0[0] + v0[0] * t1, floorY, p0[2] + v0[2] * t1], vy1 }
}

/**
 * Where the case is `t` seconds after the ejection (BL-163): ballistic from `p0` with `v0` to the floor, one bounce (the vertical speed 0.35, the horizontal 0.5 of what it was), ballistic again, then
 * at rest `restHeight` above the floor. The rotation is a tumble about x and y that stops with the motion. Pure: the same inputs give the same output. `p0` at or under the floor starts at rest.
 * `known` is the plan of these inputs when the caller has it already (the pool computes it once at the throw).
 */
export function casingFlight(t: number, p0: Vec3, v0: Vec3, floorY: number, spin: number, known?: Plan): Flight {
  const g = CASING.gravity
  const { t1, t2, at, vy1 } = known ?? plan(p0, v0, floorY)
  const w = Math.min(t, t2)
  const rot: Vec3 = [CASING.spin.x * (0.7 + 0.6 * hash(spin)) * w, CASING.spin.y * (0.7 + 0.6 * hash(spin + 1)) * w, 0]
  if (t >= t2) {
    const x = t2 === 0 ? p0[0] : at[0] + CASING.bounce.vh * v0[0] * (t2 - t1)
    const z = t2 === 0 ? p0[2] : at[2] + CASING.bounce.vh * v0[2] * (t2 - t1)
    return { pos: [x, floorY + CASING.restHeight, z], rot, contacts: 2, rest: true }
  }
  if (t < t1) return { pos: [p0[0] + v0[0] * t, p0[1] + v0[1] * t - (g * t * t) / 2, p0[2] + v0[2] * t], rot, contacts: 0, rest: false }
  const k = t - t1
  return { pos: [at[0] + CASING.bounce.vh * v0[0] * k, floorY + CASING.bounce.vy * vy1 * k - (g * k * k) / 2, at[2] + CASING.bounce.vh * v0[2] * k], rot, contacts: 1, rest: false }
}

/** The floor under the port, found once at the ejection: the top of the highest box under it within 4 m, else the ground (also when the port is inside a box and the ray starts at t 0). */
export function floorUnder(p0: Vec3, boxes: RayBox[], groundY: number): number {
  const hit = raycastBoxes(p0, [0, -1, 0], boxes, CASING.floorRange)
  return hit && hit.t > 0 ? p0[1] - hit.t : groundY
}

export interface Bounce {
  pos: Vec3
  cls: GunClass
  spin: number
}
export interface Casings {
  group: THREE.Group
  throwCasing(c: { p0: Vec3; v0: Vec3; spin: number; cls: GunClass }): void
  /** Ages the pool (only while the phase is `live`), writes the instances and records each case's first floor contact. */
  update(state: SimState, dt: number): void
  /** The first contacts since the last call (the sound of each), then none. */
  drainBounces(): Bounce[]
  dispose(): void
}

interface Rec {
  p0: Vec3
  v0: Vec3
  spin: number
  cls: GunClass
  floorY: number
  plan: Plan
  age: number
  bounced: boolean
}
const NO_BOUNCES: Bounce[] = []

/** The merged geometry of the case: body 12 x 12 x 50 mm, neck 8 x 8 x 12 mm on one end, rim 14 x 14 x 2 mm on the other; three boxes, 36 triangles, long axis z. */
function caseGeometry(): THREE.BufferGeometry {
  const box = (w: number, h: number, d: number, z: number): THREE.BufferGeometry => new THREE.BoxGeometry(w, h, d).translate(0, 0, z).toNonIndexed()
  const parts = [box(0.012, 0.012, 0.05, 0), box(0.008, 0.008, 0.012, -0.031), box(0.014, 0.014, 0.002, 0.026)]
  const pos = new Float32Array(parts.reduce((n, g) => n + g.getAttribute('position').array.length, 0))
  let at = 0
  for (const g of parts) {
    pos.set(g.getAttribute('position').array as Float32Array, at)
    at += g.getAttribute('position').array.length
    g.dispose()
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  return out
}

export function createCasings(deps: { boxes: RayBox[]; groundY: number }): Casings {
  const group = new THREE.Group()
  const geometry = caseGeometry()
  const material = new THREE.MeshBasicMaterial({ color: 0xc8a24a }) // the generic casing's material: its program is already compiled
  const mesh = new THREE.InstancedMesh(geometry, material, CASING.max)
  mesh.name = 'bolt_casings'
  mesh.frustumCulled = false
  mesh.count = 0
  mesh.visible = false
  group.add(mesh)
  /** The live cases, oldest first. */
  let list: Rec[] = []
  let bounces: Bounce[] = []
  let lastTick = -Infinity
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const e = new THREE.Euler()
  const one = new THREE.Vector3(1, 1, 1)
  const at = new THREE.Vector3()
  const write = (): void => {
    if (list.length === 0 && mesh.count === 0) return // nothing alive and nothing to take down
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!
      const f = casingFlight(c.age, c.p0, c.v0, c.floorY, c.spin, c.plan)
      q.setFromEuler(e.set(f.rot[0], f.rot[1], f.rot[2], 'YXZ'))
      mesh.setMatrixAt(i, m.compose(at.set(f.pos[0], f.pos[1], f.pos[2]), q, one))
    }
    mesh.count = list.length
    mesh.visible = list.length > 0
    mesh.instanceMatrix.needsUpdate = true
  }
  const clear = (): void => {
    list = []
    bounces = []
    write()
  }
  return {
    group,
    throwCasing({ p0, v0, spin, cls }) {
      if (list.length >= CASING.max) list.shift()
      const a: Vec3 = [p0[0], p0[1], p0[2]]
      const b: Vec3 = [v0[0], v0[1], v0[2]]
      const floorY = floorUnder(a, deps.boxes, deps.groundY)
      list.push({ p0: a, v0: b, spin, cls, floorY, plan: plan(a, b, floorY), age: 0, bounced: false })
      write()
    },
    update(state, dt) {
      if (state.tick < lastTick || state.phase === 'menu' || state.phase === 'loadout' || state.phase === 'ended') clear()
      lastTick = state.tick
      if (state.phase === 'live') {
        const step = Math.max(0, Math.min(dt, CASING.maxDt)) // a negative dt (the first rAF stamp before the load stamp) ages nothing
        for (const c of list) c.age += step
        while (list.length > 0 && list[0]!.age >= CASING.life) list.shift() // oldest first, so the expired ones are a prefix
        for (const c of list) {
          if (c.bounced) continue
          const p = c.plan
          if (c.age >= p.t1 && p.t1 > 0) {
            c.bounced = true
            bounces.push({ pos: [p.at[0], c.floorY + CASING.tinkRaise, p.at[2]], cls: c.cls, spin: c.spin })
          }
        }
      }
      write()
    },
    drainBounces() {
      if (bounces.length === 0) return NO_BOUNCES
      const out = bounces
      bounces = []
      return out
    },
    dispose() {
      group.remove(mesh)
      geometry.dispose()
      material.dispose()
      mesh.dispose()
      list = []
      bounces = []
    },
  }
}

/** The camera-frame throw of one case: the table scaled per axis by `hash(spin + k)`. */
export function thrownVelocity(spin: number): Vec3 {
  const { lo, span, k } = CASING.scatter
  return [CASING.thrown[0] * (lo + span * hash(spin + k[0])), CASING.thrown[1] * (lo + span * hash(spin + k[1])), CASING.thrown[2] * (lo + span * hash(spin + k[2]))]
}

/**
 * The wiring of BL-163, called by `Renderer.render` after the camera pose is applied and `camera.updateMatrixWorld()` has run: when the view gun reports the casing instant, the port in
 * the world is `p0`, the scaled throw turned by the camera's world rotation plus the player's own velocity is `v0`, and one case is thrown. `cls` is the gun in hand at the ejection.
 */
export function ejectCasing(o: { viewGun: Pick<ViewGun, 'takeEject' | 'portCamera'>; camera: THREE.Camera; casings: Pick<Casings, 'throwCasing'>; state: Pick<SimState, 'tick'> & { player: Pick<SimState['player'], 'id' | 'vel'> }; cls: GunClass }): void {
  if (!o.viewGun.takeEject()) return
  const p0 = o.viewGun.portCamera(new THREE.Vector3()).applyMatrix4(o.camera.matrixWorld).toArray() as Vec3
  const spin = o.state.tick * 7 + o.state.player.id
  const v = new THREE.Vector3(...thrownVelocity(spin)).applyQuaternion(o.camera.getWorldQuaternion(new THREE.Quaternion()))
  const vel = o.state.player.vel
  const carry = Math.min(1, CASING.carryMax / (Math.hypot(vel[0], vel[2]) || 1)) // the horizontal part of the player's speed is clamped (BL-163)
  o.casings.throwCasing({ p0, v0: [v.x + vel[0] * carry, v.y + vel[1], v.z + vel[2] * carry], spin, cls: o.cls })
}

/** Hands each first floor contact to the sound (`main.ts` passes `audio.casingTink`). */
export function forwardBounces(bounces: Bounce[], tink: (pos: Vec3, cls: GunClass, spin: number) => void): void {
  for (const b of bounces) tink(b.pos, b.cls, b.spin)
}
