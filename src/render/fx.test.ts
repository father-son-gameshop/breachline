// @vitest-environment happy-dom
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGame, debugState, startMatch, stepTicks, takeEvents } from '../game'
import { saltworks } from '../map/saltworks'
import { type Animal, createActor, createState, equip, type SimEvent, type SimState } from '../sim/state'
import { BODY } from '../sim/tuning'
import { arena } from '../testing/helpers'
import { createHud } from '../ui/hud'
import { createDecals } from './decals'
import { createEffects } from './effects'
import { BOLT_FX } from './boltcycle'
import { createFx, fitPlayerFlash, FX, PALETTE, type Fx, type Particle, zoneMiddle } from './fx'
import { bloodDroplets } from './blood'
import { BLOOD } from './fxflag'
import { MOTION } from './motion'

afterEach(() => void (FX.enabled = FX.blood = BOLT_FX.enabled = MOTION.enabled = true))

const BOXES = [
  { min: [10, 0, 10] as [number, number, number], max: [12, 3, 12] as [number, number, number], material: 'concrete' },
  { min: [20, 0, 10] as [number, number, number], max: [22, 3, 12] as [number, number, number], material: 'metal' },
  { min: [30, 0, 10] as [number, number, number], max: [32, 3, 12] as [number, number, number], material: 'wood' },
]
const world = (): SimState => {
  const s = createState(arena(BOXES), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  s.player.pos = [50, 0, 50]
  const bot = createActor(2, 'B', [50, 0, 30], 0)
  equip(bot, 'kestrel', 'p10')
  bot.aimYaw = 0
  s.bots.push(bot)
  const target = createActor(3, 'B', [55, 0, 25], 0)
  s.bots.push(target)
  return s
}
const MUZZLE = [50, 1.4, 29.4] as const
const fx = (): Fx => createFx({ muzzle: (id, out) => (id === 2 ? out.set(...MUZZLE) : null), boxes: BOXES })
const shot = (o: Partial<SimEvent> = {}): SimEvent => ({ type: 'shot', tick: 1, actorId: 2, pos: [50, 1.65, 30], weapon: 'kestrel', suppressed: false, ...o })
const hit = (o: Partial<SimEvent> = {}): SimEvent => ({ type: 'hit', tick: 1, actorId: 2, pos: [11, 1, 11], normal: [0, 0, 1], weapon: 'kestrel', ...o })
const kinds = (f: Fx): string[] => [...new Set(f.stats().particles.map((p) => p.kind))].sort()

describe('shot visuals (BL-113)', () => {
  it("a shot event of a bot that is not suppressed shows one flash instance at the gun's muzzle for 40 to 60 ms; a suppressed shot, and a player shot with suppressed true, shows none; with FX.enabled true the HUD has no CSS flash element any more", () => {
    const s = world()
    const f = fx()
    f.update(s, [shot()], 0)
    const flashes = f.stats().flashes
    expect(flashes).toHaveLength(1)
    expect(flashes[0]!.pos).toEqual([...MUZZLE])
    expect(flashes[0]!.life).toBeGreaterThanOrEqual(0.04)
    expect(flashes[0]!.life).toBeLessThanOrEqual(0.06)
    f.update(s, [], 0.07)
    f.update(s, [], 0.01)
    expect(f.stats().flashes).toHaveLength(0)
    f.update(s, [shot({ suppressed: true })], 0)
    expect(f.stats().flashes).toHaveLength(0)
    // the player's own shot: the gun's flash shows for FEEDBACK.muzzleFlash, and a suppressed one shows none
    f.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50] })], 0)
    expect(f.playerFlash.visible).toBe(true)
    f.update(s, [], 0.06)
    expect(f.playerFlash.visible).toBe(false)
    f.update(s, [shot({ actorId: 1, suppressed: true })], 0)
    expect(f.playerFlash.visible).toBe(false)
    // the HUD has no CSS flash with FX on
    document.body.innerHTML = ''
    createHud(document, saltworks)
    expect(document.querySelector('[data-test="muzzle-flash"]')).toBeNull()
  })

  it("the tracer of a hit on a soldier ends at the target's x and z from state and at the height of the zone's middle (standing head 1.675, body 1.225, limb 0.45; crouched 1.075, 0.775, 0.3; an explosion hit 0.9 and 0.6) within 1e-6, and the cloth-dust puff starts there", () => {
    FX.blood = false // BL-184: its hits carry damage 20, which now makes blood; this test keeps the tracer and the puff position (the blood start is tested below)
    const want: [string, 'head' | 'body' | 'limb' | undefined, number][] = [
      ['stand', 'head', 1.675], ['stand', 'body', 1.225], ['stand', 'limb', 0.45],
      ['crouch', 'head', 1.075], ['crouch', 'body', 0.775], ['crouch', 'limb', 0.3],
      ['stand', undefined, 0.9], ['crouch', undefined, 0.6],
    ]
    for (const [stance, zone, height] of want) {
      const s = world()
      s.bots[1]!.stance = stance as 'stand' | 'crouch'
      expect(zoneMiddle(stance as 'stand' | 'crouch', zone), `${stance} ${zone}`).toBeCloseTo(height, 9)
      const f = fx()
      f.update(s, [shot(), hit({ targetId: 3, zone, pos: [0, 0, 0], damage: 20 })], 0)
      const t = f.stats().tracers[0]!
      const target = s.bots[1]!
      expect(Math.abs(t.b[0] - target.pos[0]), `${stance} ${zone} x`).toBeLessThan(1e-6)
      expect(Math.abs(t.b[2] - target.pos[2]), `${stance} ${zone} z`).toBeLessThan(1e-6)
      expect(Math.abs(t.b[1] - (target.pos[1] + height)), `${stance} ${zone} y`).toBeLessThan(1e-6)
      if (zone) {
        const puff = f.stats().particles.find((p) => p.kind === 'cloth')!
        expect(puff.pos[0]).toBeCloseTo(t.b[0], 6)
        expect(puff.pos[1]).toBeCloseTo(t.b[1], 6)
        expect(puff.pos[2]).toBeCloseTo(t.b[2], 6)
      }
    }
    expect(BODY.standHeight).toBe(1.8)
  })

  it("with FX.enabled false a player shot shows today's CSS flash (none when suppressed), the holes are the per-hole meshes capped at 64 as BL-28 says today, a Petrel blast is the one growing sphere, and the module adds no InstancedMesh, no particle pool and no tracer", () => {
    FX.enabled = false
    const s = world()
    const f = fx()
    f.update(s, [shot(), hit({ targetId: 3, zone: 'body' }), { type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' }, hit()], 0.1)
    let instanced = 0
    let points = 0
    f.group.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh) instanced++
      if ((o as THREE.Points).isPoints) points++
    })
    expect(f.group.children).toHaveLength(0)
    expect([instanced, points]).toEqual([0, 0])
    expect(f.stats().tracers).toEqual([])
    const decals = createDecals({ boxes: BOXES })
    decals.onEvents(Array.from({ length: 100 }, (_, i) => hit({ tick: i })))
    expect(decals.group.children).toHaveLength(64)
    expect(decals.group.children.every((c) => (c as THREE.Mesh).isMesh && !(c as THREE.InstancedMesh).isInstancedMesh)).toBe(true)
    const effects = createEffects()
    effects.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' }], 0)
    expect(effects.group.children).toHaveLength(1)
    expect((effects.group.children[0] as THREE.Mesh).geometry.type).toBe('SphereGeometry')
    // the CSS flash of the HUD is today's
    document.body.innerHTML = ''
    const hud = createHud(document, saltworks)
    hud.update(s, [shot({ actorId: 1, suppressed: true })], 1)
    expect(document.querySelector('[data-test="muzzle-flash"]')!.classList.contains('on')).toBe(false)
    hud.update(s, [shot({ actorId: 1, suppressed: false })], 1)
    expect(document.querySelector('[data-test="muzzle-flash"]')!.classList.contains('on')).toBe(true)
  })

  it('a shot followed by hit events of the same tick and actor gives one tracer per hit endpoint (shotgun up to 8) and a miss gives a tracer 80 m long along aimYaw and aimPitch; the cadence of SMG and LMG is every third shot, and a launcher shot shows no tracer', () => {
    const s = world()
    const f = fx()
    f.update(s, [shot({ weapon: 'breaker12' }), ...Array.from({ length: 10 }, (_, i) => hit({ pos: [11 + i * 0.01, 1, 11] }))], 0)
    expect(f.stats().tracers).toHaveLength(8) // up to 8 pellets
    const g = fx()
    g.update(s, [shot({ weapon: 'kestrel' }), hit({ pos: [21, 1, 11] })], 0)
    expect(g.stats().tracers).toHaveLength(1)
    expect(g.stats().tracers[0]!.b).toEqual([21, 1, 11])
    // a miss: 80 m along the actor's aim
    const bot = s.bots[0]!
    bot.aimYaw = 0.5
    bot.aimPitch = 0.1
    const h = fx()
    h.update(s, [shot({ weapon: 'kestrel' })], 0)
    const t = h.stats().tracers[0]!
    expect(Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1], t.b[2] - t.a[2])).toBeCloseTo(80, 6)
    const dir = [-Math.sin(0.5) * Math.cos(0.1), Math.sin(0.1), -Math.cos(0.5) * Math.cos(0.1)]
    for (let i = 0; i < 3; i++) expect((t.b[i]! - t.a[i]!) / 80).toBeCloseTo(dir[i]!, 9)
    // SMG and LMG: every third shot; the launcher none; a suppressed shot none
    for (const weapon of ['hornet', 'gannet']) {
      const k = fx()
      for (let n = 0; n < 6; n++) k.update(s, [shot({ weapon, tick: n + 1 })], 0)
      expect(k.stats().tracers, weapon).toHaveLength(2)
    }
    const l = fx()
    for (let n = 0; n < 6; n++) l.update(s, [shot({ weapon: 'petrel', tick: n + 1 })], 0)
    expect(l.stats().tracers).toHaveLength(0)
    const q = fx()
    q.update(s, [shot({ suppressed: true })], 0)
    expect(q.stats().tracers).toHaveLength(0)
  })

  it('a hit on concrete, metal, wood and ground emits the particle kinds of the table; a hit on a soldier with no hp lost (no damage field) emits only the cloth-dust kind and nothing red', () => {
    const s = world()
    const run = (pos: [number, number, number], extra: Partial<SimEvent> = {}): string[] => {
      const f = fx()
      f.update(s, [hit({ pos, ...extra })], 0)
      return kinds(f)
    }
    expect(run([11, 1, 11])).toEqual(['chip', 'dust'])
    expect(run([21, 1, 11])).toEqual(['ember', 'spark'])
    expect(run([31, 1, 11])).toEqual(['splinter'])
    expect(run([70, 0, 70], { normal: [0, 1, 0] })).toEqual(['dust'])
    const f = fx()
    f.update(s, [hit({ targetId: 3, zone: 'body', pos: [55, 1, 25] })], 0)
    expect(kinds(f)).toEqual(['cloth'])
    const [r, g, b] = PALETTE.cloth
    expect(r - g).toBeLessThan(0.2)
    expect(r - b).toBeLessThan(0.3) // tan, not red
  })

  it('the particle pool never holds more than 256 and a blast never more than BLAST.max (8)', () => {
    const s = world()
    const f = fx()
    for (let i = 0; i < 100; i++) f.update(s, [hit({ tick: i, pos: [21, 1, 11] }), { type: 'explosion', tick: i, actorId: 1, pos: [3 + i, 1, 4], weapon: 'petrel' }], 0)
    expect(f.stats().particles.length).toBeLessThanOrEqual(256)
    expect(f.stats().particles.length).toBe(256)
    expect(f.stats().blasts).toBeLessThanOrEqual(8)
    expect(f.stats().blasts).toBe(8)
    expect(FX.particles).toBe(256)
    expect(FX.blast.max).toBe(8)
  })

  it("casings are at most 16, rest within 3.5 s, and a bot's casings appear only within 15 m", () => {
    const s = world()
    const f = fx()
    for (let i = 0; i < 40; i++) f.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50], tick: i + 1 })], 0)
    expect(f.stats().casings.length).toBeLessThanOrEqual(16)
    expect(f.stats().casings.length).toBe(16)
    for (let i = 0; i < 4 * 60; i++) f.update(s, [], 1 / 60) // 4 s
    expect(f.stats().casings).toHaveLength(0) // gone by 3.5 s
    // at rest by 3 s: the position no longer changes
    const g = fx()
    g.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50] })], 0)
    for (let i = 0; i < 3.1 * 60; i++) g.update(s, [], 1 / 60)
    const before = g.stats().casings[0]!.pos.slice()
    g.update(s, [], 1 / 60)
    expect(g.stats().casings[0]!.pos).toEqual(before)
    // a bot at 14.9 m has casings, one at 15.1 m has none
    const near = world()
    near.bots[0]!.pos = [50, 0, 50 - 14.9]
    const far = world()
    far.bots[0]!.pos = [50, 0, 50 - 15.1]
    const a = fx()
    a.update(near, [shot()], 0)
    const b = fx()
    b.update(far, [shot()], 0)
    expect(a.stats().casings).toHaveLength(1)
    expect(b.stats().casings).toHaveLength(0)
  })

  it("the player's bolt-gun shot spawns no generic casing while boltFxActive() is true and does with BOLT_FX.enabled false and with MOTION.enabled false; with FX.enabled false there is no casing picture, as today (createFx is a no-op); a bot's Longwatch shot within 15 m and every other gun still do (BL-113 unchanged)", () => {
    const s = world()
    const mine = (weapon: string): SimEvent => shot({ actorId: 1, pos: [50, 1.65, 50], weapon })
    const count = (ev: SimEvent): number => {
      const f = fx()
      f.update(s, [ev], 0)
      return f.stats().casings.length
    }
    let n = 0
    for (const gun of ['longwatch', 'awp']) {
      expect(count(mine(gun)), `${gun} with the cycle on`).toBe(0)
      BOLT_FX.enabled = false
      expect(count(mine(gun)), `${gun} with BOLT_FX.enabled false`).toBe(1)
      BOLT_FX.enabled = true
      MOTION.enabled = false
      expect(count(mine(gun)), `${gun} with MOTION.enabled false`).toBe(1)
      MOTION.enabled = true
      FX.enabled = false
      expect(count(mine(gun)), `${gun} with FX.enabled false: createFx is a no-op`).toBe(0)
      FX.enabled = true
      n++
    }
    expect(n).toBe(2)
    // every other gun of the player, and a bot's Longwatch within 15 m, keep the generic casing
    for (const gun of ['kestrel', 'p10', 'ak47', 'deagle']) expect(count(mine(gun)), gun).toBe(1)
    const near = world()
    near.bots[0]!.pos = [50, 0, 50 - 14.9]
    const f = fx()
    f.update(near, [shot({ weapon: 'longwatch' })], 0)
    expect(f.stats().casings).toHaveLength(1)
  })

  it('the effects use only render-local randomness and write no state: a seeded match is equal with fx attached and not', () => {
    const run = (attach: boolean): string => {
      const game = createGame(saltworks)
      startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 9 })
      const f = createFx({ muzzle: () => new THREE.Vector3(0, 1.4, 0), boxes: saltworks.boxes })
      const decals = createDecals({ boxes: saltworks.boxes })
      for (let i = 0; i < 100; i++) {
        stepTicks(game, 6)
        const events = takeEvents(game)
        if (attach) {
          f.update(game.state, events, 0.1)
          decals.onEvents(events)
          decals.update(0.1)
        }
      }
      return JSON.stringify(debugState(game))
    }
    const a = run(false)
    expect(JSON.parse(a).tick).toBe(600)
    expect(run(true)).toBe(a)
  })

  it('a Petrel blast lasts 2 to 3 s and none of its objects is named blood, gore or limb', () => {
    const s = world()
    const f = fx()
    f.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' }], 0)
    expect(f.stats().blasts).toBe(1)
    let life = 0
    while (f.stats().blasts > 0 && life < 4) {
      f.update(s, [], 1 / 60)
      life += 1 / 60
    }
    expect(life).toBeGreaterThanOrEqual(2)
    expect(life).toBeLessThanOrEqual(3 + 1 / 60)
    f.group.traverse((o) => expect(o.name).not.toMatch(/blood|gore|limb/i))
  })

  it('on a slow frame (dt 0.1 s, slower than the flash and the tracer life) the shot frame still draws the player flash and a tracer segment of non-zero length, the next update removes them, and at dt 1/60 they last about their stated life', () => {
    const s = world()
    const f = fx()
    f.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50] })], 0.1)
    expect(f.playerFlash.visible).toBe(true)
    const tracerMesh = f.group.getObjectByName('tracers') as THREE.InstancedMesh
    expect(tracerMesh.count).toBe(1)
    const seg = tracerMesh.geometry.getAttribute('aSeg') as THREE.BufferAttribute
    expect(seg.getY(0) - seg.getX(0)).toBeGreaterThan(0)
    f.update(s, [], 0.1)
    expect(f.playerFlash.visible).toBe(false)
    expect(f.stats().tracers).toHaveLength(0)
    expect(tracerMesh.count).toBe(0)
    // at 60 fps the flash lasts FEEDBACK.muzzleFlash (0.05 s: 3 updates) and the tracer its 40 to 80 ms
    const g = fx()
    g.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50] })], 1 / 60)
    let flashFrames = 1
    let tracerFrames = 1
    for (let i = 0; i < 12; i++) {
      g.update(s, [], 1 / 60)
      if (g.playerFlash.visible) flashFrames++
      if (g.stats().tracers.length) tracerFrames++
    }
    expect(flashFrames).toBeGreaterThanOrEqual(2)
    expect(flashFrames).toBeLessThanOrEqual(4)
    expect(tracerFrames).toBeGreaterThanOrEqual(3)
    expect(tracerFrames).toBeLessThanOrEqual(6)
  })

  it('metal sparks fall: a spark\'s upward speed drops by about gravity times the time (verify round 3, BL-113)', () => {
    const s = world()
    const f = fx()
    f.update(s, [hit({ pos: [21, 1, 11] })], 0) // the metal box
    const spark = f.stats().particles.find((p) => p.kind === 'spark')!
    expect(spark).toBeDefined()
    const before = spark.vel[1]
    f.update(s, [], 0.05)
    expect(before - spark.vel[1]).toBeGreaterThan(0.5) // 12 m/s^2 over 0.05 s is 0.6
  })

  it('the player flash is divided by the ADS zoom and hidden with the gun, so a zoom-6 scope shot never fills the screen (code review 1 B1, BL-113)', () => {
    const s = world()
    const f = fx()
    f.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50] })], 0)
    const size = f.playerFlash.userData.size as number
    fitPlayerFlash(f.playerFlash, true, 1)
    expect(f.playerFlash.scale.x).toBeCloseTo(size, 9) // at the hip: its own size
    fitPlayerFlash(f.playerFlash, true, 6)
    expect(f.playerFlash.scale.x).toBeCloseTo(size / 6, 9) // zoom 6: a sixth, so the same size on the screen
    expect(f.playerFlash.visible).toBe(true)
    fitPlayerFlash(f.playerFlash, false, 6) // the gun is hidden (the scope, a dead player)
    expect(f.playerFlash.visible).toBe(false)
  })

  it('a missile leaves the same number of smoke points per second at 30, 60 and 144 fps, and the pool holds the other effects (code review 1 B3, BL-113)', () => {
    const count = (fps: number): number => {
      const s = world()
      s.projectiles.push({ id: 7, kind: 'missile', ownerId: 2, pos: [40, 2, 40], vel: [0, 0, -20], fuseTicks: 600 })
      const f = fx()
      let n = 0
      for (let i = 0; i < fps; i++) {
        const before = f.stats().particles.length
        f.update(s, [], 1 / fps)
        n += Math.max(0, f.stats().particles.length - before)
      }
      return n
    }
    for (const fps of [30, 60, 144]) expect(Math.abs(count(fps) - FX.blast.trail), `${fps} fps`).toBeLessThanOrEqual(1)
  })

  it("a crouched or sliding player's tracer starts at the crouched eye, not above the head (code review 1 F5, BL-113)", () => {
    const s = world()
    s.player.stance = 'crouch'
    const f = fx()
    f.update(s, [shot({ actorId: 1, pos: [50, 1.05, 50] })], 0)
    expect(f.stats().tracers[0]!.a[1]).toBeCloseTo(BODY.eyeCrouch - 0.1, 9)
  })
})

describe('animal puffs and the big blast picture (BL-140 rule 11, BL-148 rule 10, BL-55 rule 7)', () => {
  it('with FX.blood false an animal_hit shows the small cloth puff at the hit position; an animal_down and an animal_up show none; a scratch shows the puff on the scratched soldier (the blood cases are the animal test of BL-184 below)', () => {
    FX.blood = false
    const s = world()
    const f = fx()
    f.update(s, [{ type: 'animal_hit', tick: 1, actorId: 1, targetId: 2, pos: [40, 0.5, 40], weapon: 'kestrel', damage: 20 }], 0)
    expect(kinds(f)).toEqual(['cloth'])
    expect(f.stats().particles).toHaveLength(1)
    expect(f.stats().particles[0]!.pos).toEqual([40, 0.5, 40])
    const g = fx()
    g.update(s, [{ type: 'animal_down', tick: 1, actorId: 1, targetId: 2, pos: [40, 0.5, 40], weapon: 'kestrel' }, { type: 'animal_up', tick: 2, targetId: 2, pos: [40, 0.5, 40] }], 0)
    expect(g.stats().particles).toHaveLength(0)
    const h = fx()
    h.update(s, [{ type: 'scratch', tick: 1, animalId: 5, targetId: 3, armourLost: 5, hpLost: 0, pos: [56, 0, 26] }], 0)
    expect(kinds(h)).toEqual(['cloth'])
    const target = s.bots[1]!
    expect(h.stats().particles[0]!.pos[0]).toBeCloseTo(target.pos[0], 6)
    expect(h.stats().particles[0]!.pos[2]).toBeCloseTo(target.pos[2], 6)
  })

  it('a big blast (radius 50, the grenade; a radius of 140 draws the same) draws the layered blast with its picture capped at 30 m and a Petrel (radius 7) and a radius of 19 stay at 4 m, the same number of sprites either way', () => {
    const s = world()
    const f = fx()
    f.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 50 }, { type: 'explosion', tick: 2, actorId: 1, pos: [30, 1, 4], weapon: 'petrel', radius: 7 }], 0)
    expect(f.stats().blastReach).toEqual([30, 4])
    const g = fx()
    g.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 140 }], 0)
    expect(g.stats().blastReach).toEqual([30]) // the same 30 m picture at 140 m as at 50 m: the picture reads the radius only for the 20 m threshold
    const h = fx()
    h.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 19 }], 0)
    expect(h.stats().blastReach).toEqual([4]) // below the 20 m threshold: not a big blast
    expect(f.stats().blasts).toBe(2)
    expect(FX.blast.max).toBe(8)
    f.update(s, Array.from({ length: 20 }, (_, i) => ({ type: 'explosion', tick: 3 + i, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 50 }) as SimEvent), 0)
    expect(f.stats().blasts).toBeLessThanOrEqual(FX.blast.max) // the pool cap holds
    expect(Math.max(...f.stats().blastReach)).toBeLessThanOrEqual(30)
  })

  it('a blast draws its flash and fireball after its dust and smoke, with the opacity floors of rule 7 (radius 50, 140 and the Petrel\'s 7)', () => {
    for (const radius of [50, 140, 7]) {
      const s = world()
      const f = fx()
      const mesh = f.group.getObjectByName('blasts') as THREE.InstancedMesh
      const color = mesh.geometry.getAttribute('aColor')
      const misc = mesh.geometry.getAttribute('aMisc')
      f.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: radius === 7 ? 'petrel' : 'frag', radius }], 0)
      let t = 0
      for (const age of [0, 0.03, 0.06, 0.2, 0.25]) {
        if (age > t) f.update(s, [], age - t)
        t = age
        const additive: number[] = []
        const blended: number[] = []
        for (let i = 0; i < mesh.count; i++) (misc.getZ(i) === 1 ? additive : blended).push(i)
        expect(Math.min(...additive), `radius ${radius} age ${age}: no blended sprite after an additive one`).toBeGreaterThan(Math.max(...blended))
        const flash = additive.filter((i) => color.getY(i) > 0.8) // white-orange (0.9) against the fireball's 0.5
        const fire = additive.filter((i) => color.getY(i) < 0.6)
        if (age <= 0.06) {
          expect(flash, `flash at ${age}`).toHaveLength(1)
          expect(color.getW(flash[0]!)).toBeGreaterThanOrEqual(0.5 - 1e-6)
        }
        expect(fire, `fireball at ${age}`).toHaveLength(1)
        expect(color.getW(fire[0]!)).toBeGreaterThanOrEqual(0.4 - 1e-6)
      }
      expect(mesh.count).toBeLessThanOrEqual(15)
    }
  })
})

describe('blood on a hit (BL-184)', () => {
  const AWAY: [number, number] = [Math.SQRT1_2, -Math.SQRT1_2] // shooter bot 2 at (50, 30) to target bot 3 at (55, 25)
  const bodyHit = (o: Partial<SimEvent> = {}): SimEvent => hit({ targetId: 3, zone: 'body', pos: [55, 1.2, 25], damage: 20, ...o })
  const killEv = (o: Partial<SimEvent> = {}): SimEvent => ({ type: 'kill', tick: 1, actorId: 2, targetId: 3, weapon: 'kestrel', zone: 'body', ...o })
  const animalEv = (type: 'animal_hit' | 'animal_down', o: Partial<SimEvent> = {}): SimEvent => ({ type, tick: 1, actorId: 1, targetId: 7, pos: [40, 0.5, 40], weapon: 'kestrel', ...(type === 'animal_hit' ? { damage: 20 } : {}), ...o })
  const only = (f: Fx, kind: string): Particle[] => f.stats().particles.filter((p) => p.kind === kind)
  const hspeed = (p: Particle): number => Math.hypot(p.vel[0], p.vel[2])
  const angle = (p: Particle, d: [number, number]): number => (Math.acos(Math.max(-1, Math.min(1, (p.vel[0] * d[0] + p.vel[2] * d[1]) / hspeed(p)))) * 180) / Math.PI
  const points = (f: Fx): THREE.Points => f.group.getObjectByName('particles') as THREE.Points
  const aColor = (f: Fx): THREE.BufferAttribute => points(f).geometry.getAttribute('aColor') as THREE.BufferAttribute
  const addBots = (s: SimState, n: number, first: number, z: number): void => {
    for (let i = 0; i < n; i++) s.bots.push(createActor(first + i, 'B', [30 + i, 0, z], 0))
  }
  const volley = (shooter: number, n: number, tick: number, first: number): SimEvent[] => Array.from({ length: n }, (_, i) => bodyHit({ tick, actorId: shooter, targetId: first + i, pos: [0, 1.2, 0] }))
  const counts = (f: Fx): [number, number] => [only(f, 'blood').length, only(f, 'mist').length]

  it("a body hit that took health (damage 20) on a soldier gives 18 blood droplets and one mist puff, no cloth puff, starting at the zone's middle moved 0.25 m toward the shooter; 9 of them (every second) fly toward the shooter within 70 degrees and the other 9 within 55 degrees of the direction away from him; after the update, the `aColor` attribute of the `particles` Points holds r, g, b of 204/255, 26/255, 34/255 (0xcc1a22) in a droplet slot and in the mist slot", () => {
    const cases = [['stand', 'body', 18, 1.225], ['stand', 'head', 30, 1.675], ['stand', 'limb', 12, 0.45], ['crouch', 'body', 18, 0.775]] as const
    for (const [stance, zone, n, y] of cases) {
      const s = world()
      s.bots[1]!.stance = stance
      const f = fx()
      f.update(s, [bodyHit({ zone })], 0)
      const drops = only(f, 'blood')
      const label = `${stance} ${zone}`
      expect(drops, label).toHaveLength(n)
      expect(only(f, 'mist'), label).toHaveLength(1)
      expect(only(f, 'cloth'), label).toHaveLength(0)
      for (const p of [...drops, ...only(f, 'mist')]) {
        expect(p.pos[0], label).toBeCloseTo(54.8232, 4)
        expect(p.pos[1], label).toBeCloseTo(y, 4)
        expect(p.pos[2], label).toBeCloseTo(25.1768, 4)
      }
      expect(drops.filter((_, i) => i % 2 === 1), label).toHaveLength(n / 2)
      drops.forEach((p, i) => {
        if (i % 2 === 1) expect(angle(p, [-AWAY[0], -AWAY[1]]), `${label} back ${i}`).toBeLessThanOrEqual(70 + 1e-6)
        else expect(angle(p, AWAY), `${label} away ${i}`).toBeLessThanOrEqual(55 + 1e-6)
      })
    }
    const f = fx()
    f.update(world(), [bodyHit()], 0)
    const c = aColor(f)
    for (const slot of [0, 18]) {
      expect(c.getX(slot)).toBeCloseTo(204 / 255, 6) // Float32 storage: 1e-6, not the 1e-9 of the spec
      expect(c.getY(slot)).toBeCloseTo(26 / 255, 6)
      expect(c.getZ(slot)).toBeCloseTo(34 / 255, 6)
    }
    expect(f.stats().particles[0]!.kind).toBe('blood')
    expect(f.stats().particles[18]!.kind).toBe('mist')
  })

  it('the killing hit gives one larger burst: a kill event of the same tick, actor and target makes the body hit 32 droplets, the head hit 44 and the limb hit 26, and the first 14 droplets have exactly 1.3 times the horizontal speed and the same vertical speed of the burst without the kill; a kill event of another tick, another target, with no actorId (scratch, link) or with no zone does not', () => {
    for (const [zone, plain, killed] of [['body', 18, 32], ['head', 30, 44], ['limb', 12, 26]] as const) {
      const a = fx()
      a.update(world(), [bodyHit({ zone })], 0)
      const b = fx()
      b.update(world(), [bodyHit({ zone }), killEv({ zone })], 0)
      expect(only(a, 'blood'), zone).toHaveLength(plain)
      expect(only(b, 'blood'), zone).toHaveLength(killed)
      const [pa, pb] = [only(a, 'blood'), only(b, 'blood')]
      for (let i = 0; i < Math.min(14, plain); i++) {
        expect(hspeed(pb[i]!), `${zone} ${i}`).toBeCloseTo(1.3 * hspeed(pa[i]!), 9)
        expect(pb[i]!.vel[1], `${zone} ${i}`).toBeCloseTo(pa[i]!.vel[1], 9)
      }
    }
    for (const other of [killEv({ tick: 2 }), killEv({ targetId: 2 }), killEv({ actorId: undefined, weapon: 'scratch' }), killEv({ zone: undefined })]) {
      const f = fx()
      f.update(world(), [bodyHit(), other], 0)
      expect(only(f, 'blood'), JSON.stringify(other)).toHaveLength(18)
    }
  })

  it('8 pellet hits of one shot on one target, the last one killing, give ONE burst, not 8: a Breaker 12 shot (8 hit events of the same tick, actor and target, six on the body, one on the head, one on the limb, followed by the kill) gives 44 droplets and 1 mist puff, at least 30 of the droplets have distinct velocities; the same pellets with no kill give 30 and 1 mist; hits on two targets in one tick, or from two shooters on one target, give two bursts', () => {
    const pellets = (target: number, actor = 2): SimEvent[] => [...Array.from({ length: 6 }, () => bodyHit({ targetId: target, actorId: actor })), bodyHit({ targetId: target, actorId: actor, zone: 'head' }), bodyHit({ targetId: target, actorId: actor, zone: 'limb' })]
    const f = fx()
    f.update(world(), [...pellets(3), killEv({ zone: 'head' })], 0)
    expect(counts(f)).toEqual([44, 1])
    expect(new Set(only(f, 'blood').map((p) => p.vel.join())).size).toBeGreaterThanOrEqual(30)
    const g = fx()
    g.update(world(), pellets(3), 0)
    expect(counts(g)).toEqual([30, 1])
    const s = world()
    addBots(s, 1, 4, 25)
    const two = fx()
    two.update(s, [...pellets(3).slice(0, 4), ...pellets(4).slice(0, 4)], 0)
    expect(counts(two)).toEqual([36, 2]) // two bursts: 18 + 18
    const shooters = fx()
    shooters.update(world(), [...pellets(3).slice(0, 4), ...pellets(3, 1).slice(0, 4)], 0)
    expect(counts(shooters)).toEqual([36, 2])
  })

  it('a standing body hit that does not kill has, for every droplet, a horizontal speed of 2.0 to 5.0 m/s (an odd one, the back-spatter, 1.0 to 2.5), an upward speed of 0.5 to 3.0 m/s, a life of 0.5 to 0.8 s and a size of 0.22 to 0.34, and after the spawning update (dt 0) and a second update of 0.1 s its vertical speed has fallen by 0.98 within 1e-9 (gravity 9.8)', () => {
    const s = world()
    const f = fx()
    f.update(s, [bodyHit()], 0)
    const before = only(f, 'blood').map((p) => p.vel[1])
    only(f, 'blood').forEach((p, i) => {
      const [lo, hi] = i % 2 === 1 ? [1.0, 2.5] : [2.0, 5.0]
      expect(hspeed(p), `speed ${i}`).toBeGreaterThanOrEqual(lo - 1e-9)
      expect(hspeed(p), `speed ${i}`).toBeLessThanOrEqual(hi + 1e-9)
      expect(p.vel[1], `up ${i}`).toBeGreaterThanOrEqual(0.5)
      expect(p.vel[1], `up ${i}`).toBeLessThanOrEqual(3.0)
      expect(p.life, `life ${i}`).toBeGreaterThanOrEqual(0.5)
      expect(p.life, `life ${i}`).toBeLessThanOrEqual(0.8)
      expect(p.size, `size ${i}`).toBeGreaterThanOrEqual(0.22)
      expect(p.size, `size ${i}`).toBeLessThanOrEqual(0.34)
    })
    f.update(s, [], 0.1)
    only(f, 'blood').forEach((p, i) => expect(p.vel[1], `gravity ${i}`).toBeCloseTo(before[i]! - 0.98, 9))
  })

  it('an armour-only hit (damage 0, armourAbsorbed 30) and a hit with no damage field give the cloth puff, one per event, and no blood; a hit that took 3 hp through armour (damage 3, armourAbsorbed 17) gives blood; a hit whose target is not in state gives nothing', () => {
    const f = fx()
    f.update(world(), [bodyHit({ damage: 0, armourAbsorbed: 30 }), bodyHit({ damage: undefined, tick: 2 })], 0)
    expect(kinds(f)).toEqual(['cloth'])
    expect(only(f, 'cloth')).toHaveLength(2)
    const g = fx()
    g.update(world(), [bodyHit({ damage: 3, armourAbsorbed: 17 })], 0)
    expect(counts(g)).toEqual([18, 1])
    expect(only(g, 'cloth')).toHaveLength(0)
    const h = fx()
    h.update(world(), [bodyHit({ targetId: 99 })], 0)
    expect(h.stats().particles).toHaveLength(0)
  })

  it("with FX.blood false the same body hit gives today's one cloth puff, the 8-pellet group of the Breaker 12 test gives 8 puffs (one per pellet, as today), an animal_hit gives the puff and an animal_down gives nothing; with FX.blood true the defaults are true and the numbers of BLOOD are pinned", async () => {
    expect(FX.blood).toBe(true)
    vi.resetModules()
    expect((await import('./fxflag')).FX.blood, 'the default of the module (the afterEach above resets the live object)').toBe(true)
    expect(BLOOD).toEqual({
      count: { body: 18, head: 30, limb: 12 }, killBonus: 14, animalCount: { hit: 10, down: 16 },
      colour: 0xcc1a22,
      coneDeg: 55, backConeDeg: 70, backEvery: 2, backSpeed: 0.5,
      speed: [2.0, 5.0], up: [0.5, 3.0], killSpeed: 1.3,
      size: [0.22, 0.34], animalFactor: 0.75, shrink: 0.4, alpha: 0.9,
      lifeRange: [0.5, 0.8], lifeMin: 0.05, floorGap: 0.07, gravity: 9.8, originShift: 0.25,
      mist: { size: 0.55, grow: 1, life: 0.5, alpha: 0.55, liveMax: 24, maxPx: 40 },
      minPx: 3, maxPx: 14,
      nearFade: { from: 0.3, to: 1.0 }, edge: { drop: [0.5, 0.35], other: [0.5, 0.2] },
      perFrame: 64, liveMax: 160, priorityReserve: 48, cullM: 60,
      dropInk: 0.571, mistInk: 0.399,
    })
    FX.blood = false
    const a = fx()
    a.update(world(), [bodyHit()], 0)
    expect(kinds(a)).toEqual(['cloth'])
    expect(a.stats().particles).toHaveLength(1)
    const b = fx()
    b.update(world(), [...Array.from({ length: 8 }, () => bodyHit()), killEv()], 0)
    expect(only(b, 'cloth')).toHaveLength(8)
    expect(b.stats().particles).toHaveLength(8)
    const c = fx()
    c.update(world(), [animalEv('animal_hit')], 0)
    expect(kinds(c)).toEqual(['cloth'])
    const d = fx()
    d.update(world(), [animalEv('animal_down')], 0)
    expect(d.stats().particles).toHaveLength(0)
  })

  it('the pool cannot be exhausted by blood: 20 body hits by the player on 20 targets in one frame at dt 0 give 64 droplets after the first update, 128 after the second, 160 after the third and 160 after the fourth (and 4, 8, 10 and 10 mist puffs); the same 20 hits by an enemy bot give 64, 112, 112 and 112, and a hit by the player in the next frame still gets its 18; a non-priority hit 61 m from the player gives nothing and a priority hit at 61 m gives blood; with a metal hit each frame for at least 17 more frames at dt 0 the pool holds exactly 256 and at least one spark', () => {
    const s = world()
    addBots(s, 20, 10, 20)
    const player = fx()
    const got: [number, number][] = []
    for (let frame = 1; frame <= 4; frame++) {
      player.update(s, volley(1, 20, frame, 10), 0)
      got.push(counts(player))
    }
    expect(got).toEqual([[64, 4], [128, 8], [160, 10], [160, 10]])
    for (let i = 0; i < 20; i++) player.update(s, [hit({ tick: 100 + i, pos: [21, 1, 11] })], 0) // a metal hit each frame
    expect(player.stats().particles).toHaveLength(256)
    expect(only(player, 'spark').length).toBeGreaterThanOrEqual(1)
    const bot = fx()
    const bgot: number[] = []
    for (let frame = 1; frame <= 4; frame++) {
      bot.update(s, volley(2, 20, frame, 10), 0)
      bgot.push(only(bot, 'blood').length)
    }
    expect(bgot).toEqual([64, 112, 112, 112])
    bot.update(s, [bodyHit({ tick: 9, actorId: 1, targetId: 10, pos: [0, 1.2, 0] })], 0)
    expect(only(bot, 'blood')).toHaveLength(130)
    // 61 m from the player: culled for a bot's hit, never for the player's
    const far = world()
    far.bots.push(createActor(50, 'B', [50, 0, -11.25], 0))
    const farBot = fx()
    farBot.update(far, [bodyHit({ targetId: 50, actorId: 2, pos: [0, 1, 0] })], 0)
    expect(farBot.stats().particles).toHaveLength(0)
    const farMe = fx()
    farMe.update(far, [bodyHit({ targetId: 50, actorId: 1, pos: [0, 1, 0] })], 0)
    expect(counts(farMe)).toEqual([18, 1])
  })

  it("priority in a MIXED frame: one frame holds 20 body hits by an enemy bot first and then 20 by the player, at dt 0 (and the same with the player's bodyguard, a bot whose `guardOf` equals the player's id, as the shooter): the 64 droplets of the frame cap are the player's, 3 whole bursts of 18 and a cut one of 10 (his bursts are made first whatever the event order) and the bot bursts get nothing in that frame; a following frame of 20 bot hits only fills the pool up to 112 droplets, never beyond", () => {
    for (const guard of [false, true]) {
      const s = world()
      addBots(s, 20, 10, 20) // the enemy bot's targets, z 20
      addBots(s, 20, 30, 70) // the player's (or the bodyguard's) targets, z 70
      const shooter = guard ? 4 : 1
      if (guard) {
        const g = createActor(4, 'A', [50, 0, 48], 0)
        g.guardOf = 1
        s.bots.push(g)
      }
      const f = fx()
      f.update(s, [...volley(2, 20, 1, 10), ...volley(shooter, 20, 1, 30)], 0)
      const drops = only(f, 'blood')
      expect(drops, `guard ${guard}`).toHaveLength(64)
      expect(drops.every((p) => p.pos[2] > 50), `guard ${guard}: every droplet is on the priority side`).toBe(true)
      const per = new Map<string, number>()
      for (const p of drops) per.set(p.pos.map((x) => x.toFixed(4)).join(), (per.get(p.pos.map((x) => x.toFixed(4)).join()) ?? 0) + 1)
      expect([...per.values()].sort((a, b) => b - a), `guard ${guard}`).toEqual([18, 18, 18, 10])
      f.update(s, volley(2, 20, 2, 10), 0)
      expect(only(f, 'blood'), `guard ${guard}`).toHaveLength(112)
      f.update(s, volley(2, 20, 3, 10), 0)
      expect(only(f, 'blood'), `guard ${guard}`).toHaveLength(112)
    }
  })

  it('the mist cap: one animal_hit per frame by the player (a different targetId each, a hitscan weapon) at dt 0 gives 10 droplets and 1 mist puff a frame, and the droplet cap of 160 binds first (16 mist puffs at frame 16, nothing more after, 24 x 10 is above 160); with BLOOD.mist.liveMax set to 8 (restored) the mist stops at 8 puffs at frame 8 while the droplets go on to 160', () => {
    const run = (frames: number): [number, number][] => {
      const f = fx()
      const s = world()
      const got: [number, number][] = []
      for (let frame = 1; frame <= frames; frame++) {
        f.update(s, [animalEv('animal_hit', { tick: frame, targetId: 100 + frame })], 0)
        got.push(counts(f))
      }
      return got
    }
    const got = run(20)
    expect(got[0]).toEqual([10, 1])
    expect(got[15]).toEqual([160, 16])
    expect(got[19]).toEqual([160, 16])
    const keep = BLOOD.mist.liveMax
    BLOOD.mist.liveMax = 8
    try {
      const capped = run(20)
      expect(capped[7]).toEqual([80, 8])
      expect(capped[8]).toEqual([90, 8])
      expect(capped[19]).toEqual([160, 8])
    } finally {
      BLOOD.mist.liveMax = keep
    }
  })

  it('an animal_hit with a hitscan weapon gives 10 droplets and 1 mist and an animal_down 16 and 1 of the same colour and 0.75 of the size (a size range of 0.165 to 0.255), none for an animal_up, and none for a scratch beyond today\'s cloth puff; 8 pellets on one animal in one tick (7 animal_hit and the last an animal_down, as `hurtAnimal` emits them) give ONE burst of 16 droplets and 1 mist puff, the same 8 pellets with no animal_down give 10 and 1, and pellets on two animals give two bursts; an animal_hit with weapon petrel or frag (a blast) gives today\'s cloth puff and no blood, an animal_down with such a weapon gives nothing', () => {
    const s = world()
    const hitF = fx()
    hitF.update(s, [animalEv('animal_hit')], 0)
    expect(counts(hitF)).toEqual([10, 1])
    expect(hitF.stats().particles[10]!.pos).toEqual([40, 0.5, 40])
    const downF = fx()
    downF.update(s, [animalEv('animal_down')], 0)
    expect(counts(downF)).toEqual([16, 1])
    for (const p of [...only(hitF, 'blood'), ...only(downF, 'blood')]) {
      expect(p.size).toBeGreaterThanOrEqual(0.165 - 1e-9)
      expect(p.size).toBeLessThanOrEqual(0.255 + 1e-9)
    }
    const soldier = fx()
    soldier.update(s, [bodyHit()], 0)
    for (const [a, b] of [[aColor(hitF), aColor(soldier)], [aColor(downF), aColor(soldier)]] as const) expect([a.getX(0), a.getY(0), a.getZ(0)]).toEqual([b.getX(0), b.getY(0), b.getZ(0)])
    const quiet = fx()
    quiet.update(s, [{ type: 'animal_up', tick: 2, targetId: 7, pos: [40, 0.5, 40] }, { type: 'scratch', tick: 1, animalId: 5, targetId: 3, armourLost: 5, hpLost: 0, pos: [56, 0, 26] }], 0)
    expect(kinds(quiet)).toEqual(['cloth'])
    expect(quiet.stats().particles).toHaveLength(1)
    const pellets = (down: boolean, target = 7): SimEvent[] => Array.from({ length: 8 }, (_, i) => animalEv(down && i === 7 ? 'animal_down' : 'animal_hit', { targetId: target }))
    const eight = fx()
    eight.update(s, pellets(true), 0)
    expect(counts(eight)).toEqual([16, 1])
    const plain = fx()
    plain.update(s, pellets(false), 0)
    expect(counts(plain)).toEqual([10, 1])
    const two = fx()
    two.update(s, [...pellets(false).slice(0, 4), ...pellets(false, 8).slice(0, 4)], 0)
    expect(counts(two)).toEqual([20, 2])
    for (const weapon of ['petrel', 'frag']) {
      const blast = fx()
      blast.update(s, [animalEv('animal_hit', { weapon }), animalEv('animal_down', { weapon, targetId: 8 })], 0)
      expect(kinds(blast), weapon).toEqual(['cloth'])
      expect(blast.stats().particles, weapon).toHaveLength(1)
    }
  })

  it("an animal burst starts where the bullet entered the animal (the event pos: the face of its box toward the shooter, 0.6 m in front of its centre), not at the animal's centre, and the animal's mist puff is 0.75 times the size of a soldier's (0.4125 against 0.55) (BL-184, tuning round 1)", () => {
    const s = world()
    const brindle: Animal = { id: 7, kind: 'brindle', pos: [40, 0, 40], yaw: 0, hp: 50, goal: null, goalUntil: 0, standUntil: 0, reviveAt: 0, targetId: null, nextScratchTick: 0, path: [], planAt: 0, lockCheck: null, ignoreUntil: null, straight: false }
    s.animals.push(brindle)
    const f = fx()
    f.update(s, [animalEv('animal_hit', { pos: [40, 0.55, 40.6] })], 0)
    for (const p of [...only(f, 'blood'), ...only(f, 'mist')]) expect(p.pos).toEqual([40, 0.55, 40.6])
    f.update(s, [], 0) // draws the pool at age 0
    const misc = points(f).geometry.getAttribute('aMisc') as THREE.BufferAttribute
    const mist = f.stats().particles.findIndex((p) => p.kind === 'mist')
    expect(misc.getX(mist)).toBeCloseTo(0.55 * 0.75, 5)
    const soldier = fx()
    soldier.update(world(), [bodyHit()], 0)
    soldier.update(world(), [], 0)
    const sm = points(soldier).geometry.getAttribute('aMisc') as THREE.BufferAttribute
    expect(sm.getX(soldier.stats().particles.findIndex((p) => p.kind === 'mist'))).toBeCloseTo(0.55, 5)
  })

  it("a hit on the player himself (targetId the player's id, damage 20) gives today's cloth puff and no blood", () => {
    const f = fx()
    f.update(world(), [bodyHit({ targetId: 1 })], 0)
    expect(kinds(f)).toEqual(['cloth'])
    expect(f.stats().particles).toHaveLength(1)
  })

  it('a Petrel hit (no zone) and a blast kill give no blood', () => {
    const f = fx()
    f.update(world(), [hit({ targetId: 3, zone: undefined, damage: 50, weapon: 'petrel', pos: [55, 1, 25] }), { type: 'kill', tick: 1, targetId: 3, weapon: 'petrel' }], 0)
    expect(f.stats().particles.filter((p) => p.kind === 'blood' || p.kind === 'mist')).toHaveLength(0)
    expect(f.stats().particles).toHaveLength(0)
  })

  it('blood adds no draw call and no object to the scene: the children of fx.group are exactly the objects named flashes, blasts, tracers, particles and casings before and after a blood hit, exactly one of them is a THREE.Points, no object is named blood, gore or limb, and the Points\' material is the same object before and after', () => {
    const f = fx()
    const names = (): string[] => f.group.children.map((c) => c.name)
    const material = points(f).material
    expect(names()).toEqual(['flashes', 'blasts', 'tracers', 'particles', 'casings'])
    f.update(world(), [bodyHit(), killEv()], 0)
    expect(counts(f)).toEqual([32, 1])
    expect(names()).toEqual(['flashes', 'blasts', 'tracers', 'particles', 'casings'])
    expect(f.group.children.filter((c) => (c as THREE.Points).isPoints)).toHaveLength(1)
    f.group.traverse((o) => expect(['blood', 'gore', 'limb']).not.toContain(o.name))
    expect(points(f).material).toBe(material)
  })

  it('the blood path counts device pixels: after resize(540, 2) the blood size uniform `uPxBlood` (read by that name from the material of the `particles` Points) is 540, the same as after resize(1080, 1), while the existing uPx uniform is 270 after resize(540, 2) and 540 after resize(1080, 1)', () => {
    const f = fx()
    const u = (points(f).material as THREE.ShaderMaterial).uniforms
    f.resize(540, 2)
    expect([u.uPxBlood!.value, u.uPx!.value]).toEqual([540, 270])
    f.resize(1080, 1)
    expect([u.uPxBlood!.value, u.uPx!.value]).toEqual([540, 540])
    f.resize(1080)
    expect(u.uPxBlood!.value).toBe(540) // the ratio defaults to 1
  })

  it('the blood shader carries the numbers of BLOOD: the vertex shader source of the `particles` Points material contains `uPxBlood` and the GLSL literals of `BLOOD.minPx` (3.0), `BLOOD.maxPx` (14.0), `BLOOD.mist.maxPx` (40.0) and `BLOOD.nearFade` (0.3 and 1.0), and the fragment shader source the edges 0.35, 0.5 and 0.2', () => {
    const m = points(fx()).material as THREE.ShaderMaterial
    expect(m.vertexShader).toContain('attribute vec3 aMisc')
    expect(m.vertexShader).toContain('float cap = aMisc.z > 1.5 ? 40.0 : 14.0;')
    expect(m.vertexShader).toContain('clamp(aMisc.x * uPxBlood / max(-mv.z, 0.2), 3.0, cap)')
    expect(m.vertexShader).toContain('smoothstep(0.3, 1.0, -mv.z)')
    expect(m.vertexShader).toContain('clamp(aMisc.x * uPx / max(-mv.z, 0.2), 1.0, 160.0)') // the other kinds keep their line
    expect(m.fragmentShader).toContain('smoothstep(0.5, 0.35, r)')
    expect(m.fragmentShader).toContain('smoothstep(0.5, 0.2, r)')
  })

  it('a burst is bloodDroplets of the seed tick x 977 + actor x 31 + target x 131 + 13 x the index of its group in the frame, at the start, away direction and floor of rules 4 and 5, for a soldier and for an animal', () => {
    const s = world()
    addBots(s, 1, 4, 25)
    const f = fx()
    f.update(s, [bodyHit(), bodyHit({ targetId: 4, pos: [30, 1, 25] }), animalEv('animal_down')], 0)
    const drops = only(f, 'blood')
    const first = bloodDroplets({ kind: 'soldier', zone: 'body', killing: false, seed: 977 + 2 * 31 + 3 * 131, origin: [55 - 0.25 * AWAY[0], 1.225, 25 - 0.25 * AWAY[1]], away: AWAY, floorY: 0 })
    const second = bloodDroplets({ kind: 'soldier', zone: 'body', killing: false, seed: 977 + 2 * 31 + 4 * 131 + 13, origin: [30 - 0.25 * (-20 / Math.hypot(20, 5)), 1.225, 25 - 0.25 * (-5 / Math.hypot(20, 5))], away: [-20 / Math.hypot(20, 5), -5 / Math.hypot(20, 5)], floorY: 0 })
    const animal = bloodDroplets({ kind: 'animal', zone: 'body', killing: true, seed: 977 + 31 + 7 * 131 + 26, origin: [40, 0.5, 40], away: [-Math.SQRT1_2, -Math.SQRT1_2], floorY: 0 }) // the player at (50, 50) shot it at (40, 40)
    const want = [...animal, ...first, ...second] // the player's burst is made first (priority)
    expect(drops).toHaveLength(want.length)
    drops.forEach((p, i) => {
      expect(p.pos, `${i}`).toEqual(want[i]!.pos)
      expect(p.vel, `${i}`).toEqual(want[i]!.vel)
      expect([p.life, p.size], `${i}`).toEqual([want[i]!.life, want[i]!.size])
    })
  })

  it('the attributes of the pool: a droplet is kind 1 with size x (1 - 0.4 k) and alpha 0.9 until k 0.5 then falling to 0, the mist is kind 2 with size 0.55 x (1 + k) and alpha 0.55 x (1 - k), the cloth puff stays kind 0', () => {
    const f = fx()
    const s = world()
    f.update(s, [bodyHit(), bodyHit({ tick: 2, damage: 0, targetId: 2 })], 0)
    const misc = points(f).geometry.getAttribute('aMisc') as THREE.BufferAttribute
    expect(misc.itemSize).toBe(3)
    const col = aColor(f)
    for (const [age, step] of [[0, 0], [0.3, 0.3], [0.4, 0.1]] as const) {
      if (step > 0) f.update(s, [], step)
      f.update(s, [], 0) // draws the pool at this age
      f.stats().particles.forEach((p, i) => {
        const k = p.age / p.life
        expect(p.age, 'age').toBeCloseTo(age, 9)
        if (p.kind === 'blood') {
          expect([misc.getZ(i), misc.getY(i)], `droplet ${i}`).toEqual([1, 0])
          expect(misc.getX(i), `droplet ${i} size at ${age}`).toBeCloseTo(p.size * (1 - 0.4 * k), 5)
          expect(col.getW(i), `droplet ${i} alpha at ${age}`).toBeCloseTo(0.9 * (k < 0.5 ? 1 : 2 * (1 - k)), 5)
        } else if (p.kind === 'mist') {
          expect([misc.getZ(i), misc.getY(i)], 'mist').toEqual([2, 0])
          expect(misc.getX(i), `mist size at ${age}`).toBeCloseTo(0.55 * (1 + k), 5)
          expect(col.getW(i), `mist alpha at ${age}`).toBeCloseTo(0.55 * (1 - k), 5)
        } else expect(misc.getZ(i), 'cloth').toBe(0)
      })
    }
    expect(kinds(f)).toEqual(['blood', 'cloth', 'mist'])
  })
})
