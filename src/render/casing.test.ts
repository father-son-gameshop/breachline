// BL-163: the brass case of the bolt snipers: the pure flight, the pool, the wiring from the view gun and the contact handed to the sound. No browser. Every loop asserts a count.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { Vec3 } from '../map/map'
import type { SimEvent, SimState } from '../sim/state'
import { createState, equip } from '../sim/state'
import { arena, botWorld } from '../testing/helpers'
import { tally } from '../testing/scenes'
import { EJECT_PORT } from './boltcycle'
import { CASING, casingFlight, createCasings, ejectCasing, floorUnder, forwardBounces } from './casing'
import { triangles } from './geo'
import { hash } from './look'
import { createViewGun } from './viewgun'

const EYE = 1.65
const NOMINAL: Vec3 = [CASING.thrown[0], CASING.thrown[1], CASING.thrown[2]]
/** The Longwatch's port at rest, camera at the origin looking down -z, eye 1.65 m above the floor. */
function restPort(): Vec3 {
  const view = createViewGun()
  const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  equip(state.player, 'longwatch', 'p10')
  view.update(state, 0)
  const p = view.portCamera(new THREE.Vector3())
  return [p.x, p.y + EYE, p.z]
}
/** First time `f(t)` changes from a value to another, scanning at 1 ms. */
const firstChange = (from: number, f: (t: number) => number, start = 0): number => {
  for (let t = start; t < 3; t += 0.001) if (f(t) !== from) return t
  return NaN
}

describe('BL-163: the flight (pure)', () => {
  it('casingFlight is a pure function: the same inputs give the same output, t = 0 is p0, and the floor contact times t1 and t2 equal the closed forms for the starting values (0.715 s and 1.122 s within 0.005 s for the Longwatch port at eye height 1.65)', () => {
    const p0 = restPort()
    const a = casingFlight(0.4, p0, NOMINAL, 0, 3)
    expect(casingFlight(0.4, p0, NOMINAL, 0, 3)).toEqual(a)
    expect(casingFlight(0, p0, NOMINAL, 0, 3).pos).toEqual(p0)
    const g = CASING.gravity
    const t1 = (NOMINAL[1] + Math.sqrt(NOMINAL[1] ** 2 + 2 * g * p0[1])) / g
    const t2 = t1 + (2 * CASING.bounce.vy * Math.abs(NOMINAL[1] - g * t1)) / g
    expect(Math.abs(t1 - 0.715)).toBeLessThan(0.005)
    expect(Math.abs(t2 - 1.122)).toBeLessThan(0.005)
    expect(Math.abs(firstChange(0, (t) => casingFlight(t, p0, NOMINAL, 0, 3).contacts) - t1)).toBeLessThan(0.002)
    expect(Math.abs(firstChange(1, (t) => casingFlight(t, p0, NOMINAL, 0, 3).contacts, t1) - t2)).toBeLessThan(0.002)
  })

  it('exactly one bounce: contacts is 0 before t1, 1 from t1 to t2 and 2 after, y never falls below floorY, and after t2 the position and rotation are constant', () => {
    const p0 = restPort()
    const floor = 0.4
    const seq: number[] = []
    let n = 0
    for (let t = 0; t < 3; t += 0.002) {
      const f = casingFlight(t, p0, NOMINAL, floor, 5)
      if (seq[seq.length - 1] !== f.contacts) seq.push(f.contacts)
      expect(f.pos[1], `t ${t}`).toBeGreaterThanOrEqual(floor - 1e-12)
      expect(f.rest).toBe(f.contacts === 2)
      n++
    }
    expect(seq).toEqual([0, 1, 2])
    expect(n).toBeGreaterThan(1000)
    const late = casingFlight(2, p0, NOMINAL, floor, 5)
    expect(late.pos[1]).toBeCloseTo(floor + CASING.restHeight, 12)
    expect(casingFlight(2.9, p0, NOMINAL, floor, 5)).toEqual(late)
  })

  it('floorY: a box top under the port is found by the down ray, the ground is used when nothing is under it within 4 m and when the port is inside a box (the ray returns t 0: the casing falls to the ground and tinks, it does not hang at the port), and p0y <= floorY gives a casing at rest with no contact event', () => {
    const boxes = arena([{ min: [0, 0, 0], max: [4, 1, 4] }, { min: [10, 0, 0], max: [14, 3, 4] }]).boxes
    expect(floorUnder([2, 2.2, 2], boxes, 0)).toBeCloseTo(1, 9)
    expect(floorUnder([20, 2.2, 20], boxes, 0)).toBe(0)
    expect(floorUnder([2, 6, 2], boxes, 0), 'the box top is 5 m below: beyond 4 m').toBe(0)
    expect(floorUnder([12, 1.5, 2], boxes, 0), 'the port is inside a box').toBe(0)
    // inside a box: the thrown case falls to the ground and records its contact there
    const inside = createCasings({ boxes, groundY: 0 })
    inside.throwCasing({ p0: [12, 1.5, 2], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    for (let i = 0; i < 40; i++) inside.update(state, 0.05)
    const hit = inside.drainBounces()
    expect(hit.length).toBe(1)
    expect(hit[0]!.pos[1]).toBeCloseTo(0 + CASING.tinkRaise, 9)
    // a port at or under the floor: at rest at once, no contact event
    const low = createCasings({ boxes, groundY: 2 })
    low.throwCasing({ p0: [20, 1, 20], v0: [1, 1, 1], spin: 1, cls: 'sniper' })
    for (let i = 0; i < 40; i++) low.update(state, 0.05)
    expect(low.drainBounces()).toEqual([])
    expect(casingFlight(0, [20, 1, 20], [1, 1, 1], 2, 1)).toMatchObject({ contacts: 2, rest: true })
  })
})

describe('BL-163: the pool', () => {
  const live = (): SimState => createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  const mesh = (c: ReturnType<typeof createCasings>): THREE.InstancedMesh => c.group.getObjectByName('bolt_casings') as THREE.InstancedMesh
  const xs = (m: THREE.InstancedMesh): number[] => Array.from({ length: m.count }, (_, i) => new THREE.Matrix4().fromArray(m.instanceMatrix.array, i * 16).elements[12]!)

  it('the pool never holds more than 24: 30 throws leave 24 alive and the 6 oldest are gone (oldest first); a casing is removed at 3 s and not before; count follows', () => {
    const c = createCasings({ boxes: [], groundY: 0 })
    for (let i = 0; i < 30; i++) c.throwCasing({ p0: [i, 5, 0], v0: [0, 0, 0], spin: i, cls: 'sniper' })
    const m = mesh(c)
    expect(m.count).toBe(24)
    expect(CASING.max).toBe(24)
    expect(xs(m)).toEqual(Array.from({ length: 24 }, (_, i) => i + 6))
    const state = live()
    let steps = 0
    for (let i = 0; i < 29; i++, steps++) c.update(state, 0.1)
    expect(m.count, 'alive at 2.9 s').toBe(24)
    c.update(state, 0.1)
    expect(m.count, 'gone at 3 s').toBe(0)
    expect(m.visible).toBe(false)
    expect(steps).toBe(29)
    // a casing thrown later outlives the older ones: removal is oldest first
    c.throwCasing({ p0: [1, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    for (let i = 0; i < 15; i++) c.update(state, 0.1)
    c.throwCasing({ p0: [2, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    for (let i = 0; i < 16; i++) c.update(state, 0.1)
    expect(m.count).toBe(1)
    expect(xs(m)).toEqual([2])
    // the life is 3 s to within 0.05 s: alive at 2.95 s, gone at 3.00 s (steps of 0.1 s alone would pass a life of 2.95 s)
    const d = createCasings({ boxes: [], groundY: 0 })
    d.throwCasing({ p0: [0, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    for (let i = 0; i < 29; i++) d.update(state, 0.1)
    d.update(state, 0.05)
    expect(mesh(d).count, 'alive at 2.95 s').toBe(1)
    d.update(state, 0.05)
    expect(mesh(d).count, 'gone at 3.00 s').toBe(0)
  })

  it('update ages only while the phase is live, clamps dt to 0.1 s, and a casing flies on after its thrower died', () => {
    const c = createCasings({ boxes: [], groundY: 0 })
    c.throwCasing({ p0: [0, 5, 0], v0: [1, 0, 0], spin: 1, cls: 'sniper' })
    const state = live()
    c.update(state, -3) // the first rAF stamp before the load stamp: a negative dt ages nothing
    expect(xs(mesh(c))[0]).toBeCloseTo(0, 6)
    c.update(state, 5) // a background tab: one step of 0.1 s
    expect(xs(mesh(c))[0]).toBeCloseTo(0.1, 6)
    state.phase = 'paused'
    c.update(state, 0.1)
    expect(xs(mesh(c))[0], 'paused: frozen, still drawn').toBeCloseTo(0.1, 6)
    expect(mesh(c).count).toBe(1)
    state.phase = 'live'
    state.player.alive = false
    c.update(state, 0.1)
    expect(xs(mesh(c))[0], 'its thrower died: it flies on').toBeCloseTo(0.2, 6)
  })

  it('a new match (state.tick lower than in the last frame) clears the pool, the phases menu, loadout and ended clear it, and paused keeps it frozen and drawn', () => {
    const state = live()
    state.tick = 500
    const c = createCasings({ boxes: [], groundY: 0 })
    const throwOne = (): void => c.throwCasing({ p0: [0, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    c.update(state, 0.01)
    throwOne()
    state.tick = 10
    c.update(state, 0.01)
    expect(mesh(c).count, 'a new match').toBe(0)
    let n = 0
    for (const phase of ['menu', 'loadout', 'ended'] as const) {
      throwOne()
      state.phase = phase
      c.update(state, 0.01)
      expect(mesh(c).count, phase).toBe(0)
      n++
    }
    throwOne()
    state.phase = 'paused'
    c.update(state, 0.01)
    expect(mesh(c).count, 'paused').toBe(1)
    expect(mesh(c).visible).toBe(true)
    expect(n).toBe(3)
  })

  it('dispose removes the mesh from the group and disposes the geometry and the material (the fake spies see it once)', () => {
    const c = createCasings({ boxes: [], groundY: 0 })
    const m = mesh(c)
    const g = vi.spyOn(m.geometry, 'dispose')
    const mat = vi.spyOn(m.material as THREE.Material, 'dispose')
    c.throwCasing({ p0: [0, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    c.dispose()
    expect(c.group.children.length).toBe(0)
    expect(g).toHaveBeenCalledTimes(1)
    expect(mat).toHaveBeenCalledTimes(1)
  })

  it('one InstancedMesh named bolt_casings (the generic pool keeps casings) with 36 triangles a casing, one MeshBasicMaterial, visible false at count 0 (0 draw calls idle), 1 draw call with casings alive', () => {
    const c = createCasings({ boxes: [], groundY: 0 })
    const m = mesh(c)
    expect(c.group.children.length).toBe(1)
    expect(m.isInstancedMesh).toBe(true)
    expect(m.name).toBe('bolt_casings')
    expect(triangles(m.geometry)).toBe(36)
    expect(m.instanceMatrix.count).toBe(CASING.max)
    expect((m.material as THREE.Material).type).toBe('MeshBasicMaterial')
    expect(m.count).toBe(0)
    expect(m.visible).toBe(false)
    const scene = new THREE.Scene()
    scene.add(c.group)
    expect(tally(scene).main).toBe(0)
    c.throwCasing({ p0: [0, 5, 0], v0: [0, 0, 0], spin: 1, cls: 'sniper' })
    expect(tally(scene).main).toBe(1)
  })

  it('the sim is untouched: a seeded match with the casing system attached and not has equal states, the state line has no casing field, and the event list has no casing event', () => {
    const run = (attach: boolean): { json: string; events: SimEvent[] } => {
      const w = botWorld(arena(), { seed: 3, bots: false })
      const c = createCasings({ boxes: w.map.boxes, groundY: 0 })
      for (let i = 0; i < 120; i++) {
        w.tick(1)
        if (attach) {
          if (i === 10) c.throwCasing({ p0: [50, 2, 50], v0: [1, 1, 1], spin: 1, cls: 'sniper' })
          c.update(w.state, 1 / 60)
        }
      }
      return { json: JSON.stringify(w.state), events: w.events }
    }
    const a = run(true)
    expect(a.json).toBe(run(false).json)
    expect(a.json).not.toMatch(/casing/i)
    expect(a.events.some((e) => /casing/i.test(e.type))).toBe(false)
  })
})

describe('BL-163: the wiring (a real view gun, a stub camera)', () => {
  const shot = (tick: number, actorId = 1, gun = 'longwatch'): SimEvent => ({ type: 'shot', tick, actorId, weapon: gun, suppressed: false })
  /** The cycle of `gun` (default the Longwatch) from tick 100, with the camera yawed and the player walking; every frame calls `ejectCasing` and `update`. */
  function drive(opts: { cutAt?: number; actorId?: number; gun?: 'longwatch' | 'awp' } = {}) {
    const gun = opts.gun ?? 'longwatch'
    const cls = gun === 'awp' ? 'boltsniper' : 'sniper'
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    state.player.pos = [10, 0, 5]
    state.player.vel = [0.6, 0, -0.8] // a slow walk: under CASING.carryMax, so the whole velocity is added
    equip(state.player, gun, 'p10')
    state.tick = 100
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(10, EYE, 5)
    camera.rotation.set(0.1, 0.7, 0, 'YXZ')
    const view = createViewGun()
    camera.add(view.object)
    view.update(state, 0)
    const casings = createCasings({ boxes: [], groundY: 0 })
    const throwCasing = vi.fn(casings.throwCasing)
    const calls: { args: Parameters<typeof casings.throwCasing>[0]; tick: number; port: THREE.Vector3 }[] = []
    for (let s = 0; s <= 60; s++) {
      state.tick = 100 + s
      if (opts.cutAt === s) {
        state.player.reloading = true
        state.player.reloadTicks = 100
      }
      view.update(state, 1 / 60, s === 0 ? [shot(100, opts.actorId ?? 1, gun)] : [])
      camera.updateMatrixWorld()
      const before = throwCasing.mock.calls.length
      ejectCasing({ viewGun: view, camera, casings: { throwCasing }, state, cls })
      if (throwCasing.mock.calls.length > before) {
        view.object.updateMatrix()
        calls.push({ args: throwCasing.mock.calls[before]![0], tick: state.tick, port: new THREE.Vector3(...EJECT_PORT[cls]).applyMatrix4(view.object.matrix).applyMatrix4(camera.matrixWorld) })
      }
      casings.update(state, 1 / 60)
    }
    return { state, camera, casings, throwCasing, calls }
  }

  it('driving createCasings and a real createViewGun with a stub camera through a Longwatch cycle: one casing is thrown in the frame that crosses tick 19 and its spin and class are those of the ejection, none for a cycle cut at s = 10 and none for another actor\'s shot; ejectCasing is called with the stub camera and a spy on throwCasing: p0 is within 1 mm of the port in world space and v0 equals the scaled throw rotated by the camera plus state.player.vel; drainBounces returns the first contact once, with the class and the spin recorded at the ejection, and then nothing', () => {
    const d = drive()
    expect(d.throwCasing).toHaveBeenCalledTimes(1)
    expect(d.calls.length).toBe(1)
    const { args, tick, port } = d.calls[0]!
    expect(tick).toBe(119)
    expect(args.cls).toBe('sniper')
    const spin = 119 * 7 + 1
    expect(args.spin).toBe(spin)
    expect(new THREE.Vector3(...args.p0).distanceTo(port)).toBeLessThan(0.001)
    // v0: the throw table scaled per axis by hash(spin + 2, 3, 5), turned by the camera's world rotation, plus the player's velocity
    const scaled = new THREE.Vector3(0.9 * (0.75 + 0.5 * hash(spin + 2)), 1.3 * (0.75 + 0.5 * hash(spin + 3)), 0.4 * (0.75 + 0.5 * hash(spin + 5)))
    const want = scaled.applyQuaternion(d.camera.quaternion).add(new THREE.Vector3(...d.state.player.vel))
    expect(new THREE.Vector3(...args.v0).distanceTo(want)).toBeLessThan(1e-9)
    expect(args.v0).not.toBe(d.state.player.vel) // a copy, never the reused vector
    // the first contact once, with the class and the spin of the ejection (the gun in hand at the contact is another one)
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const c = createCasings({ boxes: [], groundY: 0 })
    c.throwCasing(args)
    for (let i = 0; i < 90; i++) c.update(state, 1 / 60)
    const first = c.drainBounces()
    expect(first.length).toBe(1)
    expect(first[0]).toMatchObject({ cls: 'sniper', spin })
    expect(first[0]!.pos[1]).toBeCloseTo(CASING.tinkRaise, 9)
    expect(c.drainBounces()).toEqual([])
    // a cycle cut at s = 10 and a shot of another actor throw nothing
    expect(drive({ cutAt: 10 }).throwCasing).toHaveBeenCalledTimes(0)
    expect(drive({ actorId: 7 }).throwCasing).toHaveBeenCalledTimes(0)
  })

  it('an AWP shot throws its casing through the same wiring: class boltsniper, the port EJECT_PORT.boltsniper, at tick 20 (spin 20 x 7 + 1 from the ejection tick) and the same throw table; a cut at s = 10 throws none', () => {
    const d = drive({ gun: 'awp' })
    expect(d.calls.length).toBe(1)
    const { args, tick, port } = d.calls[0]!
    expect(tick).toBe(120)
    expect(args.cls).toBe('boltsniper')
    const spin = 120 * 7 + 1
    expect(args.spin).toBe(spin)
    expect(new THREE.Vector3(...args.p0).distanceTo(port)).toBeLessThan(0.001)
    expect(new THREE.Vector3(...EJECT_PORT.boltsniper).distanceTo(new THREE.Vector3(...EJECT_PORT.sniper))).toBeGreaterThan(0.002) // the two ports differ, so a wrong class would fail the line above
    const scaled = new THREE.Vector3(0.9 * (0.75 + 0.5 * hash(spin + 2)), 1.3 * (0.75 + 0.5 * hash(spin + 3)), 0.4 * (0.75 + 0.5 * hash(spin + 5)))
    const want = scaled.applyQuaternion(d.camera.quaternion).add(new THREE.Vector3(...d.state.player.vel))
    expect(new THREE.Vector3(...args.v0).distanceTo(want)).toBeLessThan(1e-9)
    expect(drive({ gun: 'awp', cutAt: 10 }).throwCasing).toHaveBeenCalledTimes(0)
  })

  it('forwardBounces calls the tink callback once per bounce with its pos, cls and spin, and not at all for an empty list', () => {
    const f = vi.fn()
    forwardBounces([{ pos: [1, 2, 3], cls: 'sniper', spin: 7 }, { pos: [4, 5, 6], cls: 'boltsniper', spin: 8 }], f)
    expect(f).toHaveBeenCalledTimes(2)
    expect(f.mock.calls).toEqual([[[1, 2, 3], 'sniper', 7], [[4, 5, 6], 'boltsniper', 8]])
    const none = vi.fn()
    forwardBounces([], none)
    expect(none).not.toHaveBeenCalled()
  })
})

describe('BL-163 (review fix A2): a running player throws the case no further than the floor ray looked', () => {
  /** One case thrown from the eye at `port` (camera looking down -z, the player's velocity `vel`) over `boxes`; returns its first contact and the throw. */
  function throwAt(vel: Vec3, port: Vec3, boxes: ReturnType<typeof arena>['boxes']) {
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(...port)
    camera.updateMatrixWorld()
    const casings = createCasings({ boxes, groundY: 0 })
    const throwCasing = vi.fn(casings.throwCasing)
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const viewGun = { takeEject: () => true, portCamera: (out: THREE.Vector3) => out.set(0, 0, 0) }
    ejectCasing({ viewGun, camera, casings: { throwCasing }, state: { tick: 5, player: { id: 1, vel } }, cls: 'sniper' })
    for (let i = 0; i < 90; i++) casings.update(state, 1 / 60)
    return { bounces: casings.drainBounces(), v0: throwCasing.mock.calls[0]![0].v0 }
  }

  it('a player running at 6 m/s at a crate 2.5 m ahead: the case lands on the floor the ray found under the port, not inside the crate', () => {
    const crate = arena([{ min: [-3, 0, -8], max: [3, 1.2, -2.5] }]).boxes
    const { bounces } = throwAt([0, 0, -6], [0, EYE, 0], crate)
    expect(bounces.length).toBe(1)
    const at = bounces[0]!.pos
    expect(floorUnder([at[0], EYE, at[2]], crate, 0), 'the floor under the contact is the one under the port').toBe(0)
    expect(Math.hypot(at[0], at[2]), 'within about two metres of the port').toBeLessThan(2.2)
  })

  it('a player running off a 3 m ledge: the case lands on the ledge it was thrown over, not 3 m above the ground past the edge', () => {
    const ledge = arena([{ min: [-5, 0, -2.4], max: [5, 3, 6] }]).boxes
    const { bounces } = throwAt([0, 0, -6], [0, 3 + EYE, 0], ledge)
    expect(bounces.length).toBe(1)
    const at = bounces[0]!.pos
    expect(at[1]).toBeCloseTo(3 + CASING.tinkRaise, 9)
    expect(floorUnder([at[0], 3 + EYE, at[2]], ledge, 0)).toBeCloseTo(3, 9)
  })

  it('only the horizontal speed is clamped (to CASING.carryMax): a slow walk is added whole, a fall keeps its vertical speed', () => {
    const fast = throwAt([3, 0, -4], [0, EYE, 0], []).v0
    const slow = throwAt([0.6, 0, -0.8], [0, EYE, 0], []).v0
    const still = throwAt([0, 0, 0], [0, EYE, 0], []).v0
    expect(Math.hypot(fast[0] - still[0], fast[2] - still[2])).toBeCloseTo(CASING.carryMax, 9)
    expect(fast[0] - still[0]).toBeCloseTo(CASING.carryMax * 0.6, 9) // the direction is kept
    expect(slow[0] - still[0]).toBeCloseTo(0.6, 9)
    expect(slow[2] - still[2]).toBeCloseTo(-0.8, 9)
    expect(throwAt([0, -3, 0], [0, EYE, 0], []).v0[1] - still[1]).toBeCloseTo(-3, 9)
  })
})
