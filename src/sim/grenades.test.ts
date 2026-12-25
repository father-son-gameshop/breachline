// The player's frag grenade (BL-55) and its HUD-free sim side: press, fuse, throw, flight, blast, events. Test names follow the acceptance lines.
import { describe, expect, it } from 'vitest'
import type { MapData, Vec3 } from '../map/map'
import { actInput, createGame, DEFAULT_START, pauseGame, resumeGame, startMatch, stepTicks } from '../game'
import { saltworks } from '../map/saltworks'
import { arena, bury, sim } from '../testing/helpers'
import { blast, linkDeath } from './damage'
import { launchMissile } from './missiles'
import { fuseCountdown } from './selectors'
import { PLAYER_ID, type Actor, type Animal, type InputFrame, type SimEvent, type Team, buttonMask, createActor, createState } from './state'
import { step } from './step'
import { BODY, FRAG, GRENADES, GUNS, ticks } from './tuning'

const EYE = BODY.eyeStand
const DY = EYE - BODY.standHeight / 2 // eye height above a standing target's box centre

/** A 400 m arena with the player at (200, 0, 200) facing north (-z), so an enemy can stand 140 m away (the blast reaches 49.5 m; the arena is kept for the throws, 128 m out at most). */
function big(boxes: { min: Vec3; max: Vec3; material?: string }[] = [], extra: Partial<MapData> = {}): MapData {
  const m = arena(boxes)
  return { ...m, bounds: { min: [0, 0, 0], max: [400, 20, 400] }, spawns: [{ team: 'A', pos: [200, 0, 200], yaw: 0 }, { team: 'B', pos: [200, 0, 10], yaw: Math.PI }], ...extra }
}

const withAnimals = (animals: { x: number; z: number }[]): MapData => big([], { animalZone: { x0: 150, z0: 100, x1: 250, z1: 190 }, animals })

/** A soldier whose box centre is `d` metres (3D) due north of the player's eye. */
function foe(s: { state: { bots: Actor[] } }, d: number, id = 2, team: Team = 'B'): Actor {
  const e = createActor(id, team, [200, 0, 200 - Math.sqrt(Math.max(0, d * d - DY * DY))], 0)
  e.armour = 0
  e.helmet = false
  s.state.bots.push(e)
  return e
}

const hold = ['grenade'] as const
type Sim = ReturnType<typeof sim>
/** Presses G in one tick and returns the tick number P. */
const press = (s: Sim): number => {
  s.tick(1, { buttons: [...hold] })
  return s.state.tick
}
const explosions = (s: Sim) => s.events.filter((e) => e.type === 'explosion')
const fragsOf = (s: Sim) => s.state.projectiles.filter((p) => p.kind === 'frag')
/** Presses at P, keeps G down until tick P + n - 1 and releases in tick P + n. */
function throwAfter(s: Sim, n: number): number {
  const P = press(s)
  if (n > 1) s.tick(n - 1, { buttons: [...hold] })
  s.tick(1)
  return P
}
/** Steps the sim without a frame for the player (the dead-player rule), or with one. */
function raw(s: Sim, buttons: number | null): void {
  const frames: Record<number, InputFrame> = {}
  if (buttons !== null) frames[PLAYER_ID] = { id: PLAYER_ID, seq: s.state.tick + 1, buttons, moveX: 0, moveZ: 0, yaw: 0, pitch: 0 }
  s.events.push(...step(s.state, frames, s.map))
}
const G = buttonMask('grenade')

describe('the count and who has grenades (BL-55 rules 1, 2)', () => {
  it('the player starts with 20 grenades; a bot and the bodyguard have 0 and never throw', () => {
    const s = sim(big())
    expect(s.state.player.grenades).toBe(GRENADES.start)
    expect(GRENADES.start).toBe(20)
    const g = createState(big(), { mode: 'tdm', difficulty: 'regular', seed: 1, bodyguard: { primary: 'kestrel', secondary: 'p10' } })
    expect(g.bots.every((b) => b.grenades === 0 && b.grenadeFuse === 0)).toBe(true)
    expect(createActor(2, 'B', [0, 0, 0], 0).grenades).toBe(0)
  })

  it('a press then a release throws one grenade: the count is 19, one frag projectile exists, and it leaves at 60 m/s along the aim (Amended 2026-12-19 (grenade range): it read 15 m/s)', () => {
    const s = sim(big())
    press(s)
    expect(s.state.player.grenades).toBe(19)
    expect(s.state.player.grenadeFuse).toBe(150)
    s.tick(1)
    const f = fragsOf(s)
    expect(f).toHaveLength(1)
    expect(s.state.player.grenadeFuse).toBe(0)
    expect(f[0]!.ownerId).toBe(PLAYER_ID)
    expect(f[0]!.vel[0]).toBeCloseTo(0, 9)
    expect(f[0]!.vel[2]).toBeCloseTo(-FRAG.throwSpeed, 9) // north, along the aim
    expect(f[0]!.pos[2]).toBeCloseTo(200 - 0.5 - FRAG.throwSpeed / 60, 6) // eye plus 0.5 m, then one tick of flight (1 m at 60 m/s)
    expect(s.state.player.grenades).toBe(19)
  })

  it('the count is still 19 after a respawn, not 20 and not 0', () => {
    const s = sim(big())
    throwAfter(s, 1)
    s.state.player.alive = false
    s.state.player.deathTick = s.state.tick
    for (let i = 0; i < 600 && !s.state.player.alive; i++) s.tick(1)
    expect(s.state.player.alive).toBe(true)
    expect(s.state.player.grenades).toBe(19)
  })

  it('the count never rises above 20: a kill, a crate, a refill, a respawn and a level-up give none, and a press at 0 does nothing', () => {
    const s = sim(big())
    const e = foe(s, 5)
    throwAfter(s, 1)
    s.tick(160) // the frag explodes and kills the enemy
    expect(e.alive).toBe(false)
    expect(s.state.player.grenades).toBe(19)
    s.state.player.grenades = 0
    press(s)
    expect(s.state.player.grenadeFuse).toBe(0)
    s.tick(1)
    expect(fragsOf(s)).toHaveLength(0)
    expect(s.state.player.grenades).toBe(0)
  })
})

describe('press, fuse and release (BL-55 rule 3)', () => {
  it('a second press while one is armed or one is in flight is ignored; a press outside live does nothing; dying with a grenade in hand loses it with no explosion', () => {
    const s = sim(big())
    throwAfter(s, 1)
    s.tick(1)
    press(s) // a frag of his flies
    expect(s.state.player.grenades).toBe(19)
    expect(s.state.player.grenadeFuse).toBe(0)
    const t = sim(big())
    t.state.phase = 'paused'
    t.tick(1, { buttons: [...hold] })
    expect(t.state.player.grenades).toBe(20)
    t.state.phase = 'live'
    t.tick(1) // G is released first: a G held through the pause is no press edge (fix-1)
    press(t)
    t.state.player.alive = false
    t.state.player.deathTick = t.state.tick
    t.tick(1, { buttons: [...hold] })
    expect(t.state.player.grenadeFuse).toBe(0)
    t.tick(200, { buttons: [...hold] })
    expect(explosions(t)).toHaveLength(0)
    expect(t.state.player.grenades).toBe(19) // the count stays spent
  })

  it('grenadeFuse: pressed at P it is 150, the first drop is in P + 1, a release at P + 149 throws a grenade with fuseTicks 1 that explodes at P + 150, a release at P + 150 finds it already exploded in the hand, and a release at P + 10 gives fuseTicks 140', () => {
    const a = sim(big())
    const P = press(a)
    expect(a.state.player.grenadeFuse).toBe(150) // not 149 at the end of the press tick (A14)
    a.tick(1, { buttons: [...hold] })
    expect(a.state.player.grenadeFuse).toBe(149)
    a.tick(147, { buttons: [...hold] }) // up to tick P + 148
    a.tick(1) // release in P + 149
    expect(a.state.tick).toBe(P + 149)
    expect(fragsOf(a)[0]!.fuseTicks).toBe(1)
    expect(explosions(a)).toHaveLength(0)
    a.tick(1)
    expect(explosions(a)).toHaveLength(1)
    expect(explosions(a)[0]!.tick).toBe(P + 150)
    expect(fragsOf(a)).toHaveLength(0)

    const b = sim(big())
    const Q = press(b)
    b.tick(148, { buttons: [...hold] })
    b.tick(1, { buttons: [...hold] }) // tick Q + 149 still held
    b.tick(1) // release in Q + 150
    expect(explosions(b)).toHaveLength(1)
    expect(explosions(b)[0]!.tick).toBe(Q + 150)
    expect(explosions(b)[0]!.pos![1]).toBeCloseTo(EYE, 6) // in the hand, at the eye
    expect(fragsOf(b)).toHaveLength(0)

    const c = sim(big())
    const R = press(c)
    c.tick(9, { buttons: [...hold] })
    c.tick(1)
    expect(c.state.tick).toBe(R + 10)
    expect(fragsOf(c)[0]!.fuseTicks).toBe(140)
  })

  it('the grenade keeps its own timer after the release: the owner grenadeFuse is 0 at once, and a new press while the frag flies is ignored until it has exploded', () => {
    const s = sim(big())
    const P = throwAfter(s, 1)
    expect(s.state.player.grenadeFuse).toBe(0)
    for (let i = 0; i < 70; i++) {
      s.tick(1, { buttons: [...hold] })
      s.tick(1)
    }
    expect(s.state.player.grenades).toBe(19)
    s.tick(60)
    expect(explosions(s).map((e) => e.tick)).toEqual([P + 150])
    press(s)
    expect(s.state.player.grenades).toBe(18)
  })

  it('explodes 150 ticks after the G press, thrown or not (in the step of tick P + 150, P the tick of the press)', () => {
    for (const release of [3, 80]) {
      const s = sim(big())
      const P = throwAfter(s, release)
      s.tick(200)
      expect(explosions(s).map((e) => e.tick)).toEqual([P + 150])
    }
  })

  it('G held through death and respawn arms nothing until it is released and pressed again', () => {
    const s = sim(big())
    press(s)
    s.state.player.alive = false
    s.state.player.deathTick = s.state.tick
    for (let i = 0; i < 600 && !s.state.player.alive; i++) s.tick(1, { buttons: [...hold] })
    expect(s.state.player.alive).toBe(true)
    s.tick(5, { buttons: [...hold] })
    expect(s.state.player.grenades).toBe(19)
    expect(s.state.player.grenadeFuse).toBe(0)
    s.tick(1)
    press(s)
    expect(s.state.player.grenades).toBe(18)
    expect(s.state.player.grenadeFuse).toBe(150)
  })

  it('a pause with a grenade ARMED in hand cancels and refunds it, through the production path (pauseGame, resumeGame, stepTicks): after the resume nothing is thrown, the count is 20 and nothing explodes (fix-2, review 2 sim SHOULD 1)', () => {
    const game = createGame(saltworks)
    startMatch(game, DEFAULT_START)
    actInput(game, { buttons: { grenade: true } })
    stepTicks(game, 5)
    expect([game.state.player.grenades, game.state.player.grenadeFuse]).toEqual([19, 146])
    pauseGame(game) // what onLockChange(false) calls, after keyboard.releaseAll()
    expect([game.state.player.grenades, game.state.player.grenadeFuse]).toEqual([20, 0])
    actInput(game, { buttons: { grenade: false } }) // the keys are released by the lock loss
    resumeGame(game)
    stepTicks(game, 200)
    expect(game.state.projectiles.filter((f) => f.kind === 'frag')).toHaveLength(0)
    expect(game.state.events.filter((e) => e.type === 'explosion')).toHaveLength(0)
    expect(game.state.player.grenades).toBe(20)
    actInput(game, { buttons: { grenade: true } }) // a fresh press after the release works again
    stepTicks(game, 1)
    expect(game.state.player.grenadeFuse).toBe(150)
  })

  it('a G held while the phase is not live (a direct `step` call, which the real game never makes: tickOnce runs only when live) gives no press edge on the first live tick (fix-1, review 1 sim SHOULD 6): nothing is armed until it is released and pressed again', () => {
    const s = sim(big())
    s.state.phase = 'paused'
    s.tick(1, { buttons: [...hold] })
    expect(s.state.player.grenadeHeld).toBe(true) // tracked outside live
    s.state.phase = 'live'
    s.tick(1, { buttons: [...hold] })
    expect([s.state.player.grenades, s.state.player.grenadeFuse]).toEqual([20, 0])
    s.tick(1)
    press(s)
    expect(s.state.player.grenadeFuse).toBe(150)
  })

  it('grenadeHeld survives respawn (it is in the keep list of respawn), is set to the current grenade bit every tick also while dead, and a press while the player is dead arms nothing, throws nothing and does not spend a grenade', () => {
    const s = sim(big())
    bury(s.state.player)
    s.tick(1, { buttons: [...hold] })
    expect(s.state.player.grenadeHeld).toBe(true)
    expect(s.state.player.grenades).toBe(20)
    expect(s.state.player.grenadeFuse).toBe(0)
    expect(fragsOf(s)).toHaveLength(0)
    s.tick(1)
    expect(s.state.player.grenadeHeld).toBe(false) // a release while dead clears it
    s.tick(1, { buttons: [...hold] })
    const w = sim(big())
    w.state.player.grenadeHeld = true
    w.state.player.alive = false
    w.state.player.deathTick = w.state.tick
    for (let i = 0; i < 600 && !w.state.player.alive; i++) w.tick(1, { buttons: [...hold] })
    expect(w.state.player.grenadeHeld).toBe(true)
  })

  it('with the player dead and no frame given, a G held before death is not read (player.input is stale): a press arms nothing; with G held in the frame given while dead, grenadeHeld follows it', () => {
    const s = sim(big())
    s.tick(1) // a live tick, nothing held
    bury(s.state.player)
    s.state.player.input = { ...s.state.player.input, buttons: G } // a stale input with G down
    raw(s, null)
    raw(s, null)
    expect(s.state.player.grenadeHeld).toBe(false)
    expect(s.state.player.grenades).toBe(20)
    raw(s, G)
    expect(s.state.player.grenadeHeld).toBe(true)
    expect(s.state.player.grenades).toBe(20)
    raw(s, null) // no frame: stays as it is
    expect(s.state.player.grenadeHeld).toBe(true)
    raw(s, 0)
    expect(s.state.player.grenadeHeld).toBe(false)
  })
})

describe('flight (BL-55 rule 4)', () => {
  it('a thrown grenade leaves at 60 m/s, falls with gravity 20 and a bounce keeps 40 % of its speed, on a box and on the ground (Amended 2026-12-19 (grenade range): it read 15 m/s)', () => {
    const s = sim(big([{ min: [195, 0, 194.7], max: [205, 8, 195] }]))
    throwAfter(s, 1)
    const g = fragsOf(s)[0]!
    expect(g.vel[1]).toBeCloseTo(-FRAG.gravity / 60, 9)
    let before = [...g.vel]
    let flips = 0
    for (let i = 0; i < 60 && flips < 1; i++) {
      s.tick(1)
      const cur = fragsOf(s)[0]!
      if (cur.vel[2] > 0) {
        const withGravity = [before[0]!, before[1]! - FRAG.gravity / 60, before[2]!]
        expect(cur.vel[2]).toBeCloseTo(-withGravity[2]! * FRAG.bounce, 6)
        expect(cur.vel[1]).toBeCloseTo(withGravity[1]! * FRAG.bounce, 6) // the whole speed is scaled
        flips++
      }
      before = [...cur.vel]
    }
    expect(flips).toBe(1) // bounced off the box 10 m away
    const t = sim(big())
    t.tick(1, { buttons: [...hold], pitch: -1.2 })
    t.tick(1, { buttons: [], pitch: -1.2 })
    let prev = fragsOf(t)[0]!.vel[1]
    let bounced = false
    for (let i = 0; i < 40 && !bounced; i++) {
      t.tick(1, { pitch: -1.2 })
      const v = fragsOf(t)[0]!.vel[1]
      if (v > 0) {
        expect(v).toBeCloseTo(-(prev - FRAG.gravity / 60) * FRAG.bounce, 6)
        bounced = true
      }
      prev = v
    }
    expect(bounced).toBe(true)
  })

  // Glass boxes (BL-55 rule 4, Amended 2026-12-24 (grenades through windows)): the frag flies through them and is stopped by solid boxes and the ground.
  // Player at (200, 0, 200), eye (200, 1.65, 200), yaw 0 (north, -z), pitch 0; `throwAfter(s, 1)` presses in P and releases in R = P + 1, so a test starts at the end of R.
  const pane = (z0: number, z1: number, material = 'glass') => ({ min: [195, 0, z0] as Vec3, max: [205, 8, z1] as Vec3, material })
  const posZ = (s: Sim) => fragsOf(s)[0]!.pos[2]
  const velZ = (s: Sim) => fragsOf(s)[0]!.vel[2]

  it('a grenade flies through a glass box and bounces off a solid one', () => {
    const s = sim(big([pane(194.8, 195.0), pane(189.8, 190.0, 'concrete')]))
    throwAfter(s, 1)
    for (let k = 0; k <= 8; k++) {
      expect(posZ(s)).toBeCloseTo(198.5 - k, 6)
      expect(velZ(s)).toBeCloseTo(-60, 9) // the pane is crossed in R + 4 with no bounce
      s.tick(1)
    }
    expect(posZ(s)).toBeCloseTo(190.0001, 4) // R + 9: the concrete wall, 40 percent of 60
    expect(velZ(s)).toBeCloseTo(24, 6)
    s.tick(1)
    expect(posZ(s)).toBeCloseTo(190.4001, 4)
  })

  it('a throw at a glass pane 1 m, 5 m and 20 m from the eye passes it, and the frag is beyond the pane and still at 60 m/s', () => {
    const cases = [{ d: 1, n: 0, z: 198.5, y: 1.6444 }, { d: 5, n: 4, z: 194.5, y: 1.5667 }, { d: 20, n: 19, z: 179.5, y: 0.4833 }]
    for (const c of cases) {
      const s = sim(big([pane(200 - c.d - 0.2, 200 - c.d)]))
      throwAfter(s, 1)
      for (let k = 0; k < c.n; k++) {
        expect(velZ(s)).toBeLessThanOrEqual(0)
        s.tick(1)
      }
      expect(posZ(s)).toBeCloseTo(c.z, 6)
      expect(velZ(s)).toBeCloseTo(-60, 9)
      expect(fragsOf(s)[0]!.pos[1]).toBeCloseTo(c.y, 3)
    }
  })

  it('a throw at a solid wall still bounces', () => {
    const s = sim(big([pane(194.8, 195.0, 'concrete')]))
    throwAfter(s, 1)
    s.tick(3)
    expect(posZ(s)).toBeCloseTo(195.5, 6)
    expect(velZ(s)).toBeCloseTo(-60, 9)
    s.tick(1)
    expect(posZ(s)).toBeCloseTo(195.0001, 4)
    expect(velZ(s)).toBeCloseTo(24, 6)
    s.tick(1)
    expect(posZ(s)).toBeCloseTo(195.4001, 4)
  })

  it('a glass pane in front of a solid wall in the same step does not hide the wall', () => {
    const s = sim(big([pane(198.9, 199.0), pane(198.6, 198.8, 'concrete')])) // both inside the segment of tick R, 199.5 to 198.5
    throwAfter(s, 1)
    expect(posZ(s)).toBeCloseTo(198.8001, 4)
    expect(velZ(s)).toBeCloseTo(24, 6)
  })

  it('a glass pane 0.02 m thick is passed at 60 m/s at every phase of the step: no stop and no skip', () => {
    for (let k = 0; k < 100; k++) {
      const s = sim(big([pane(190.0 + 0.07 * k, 190.02 + 0.07 * k)]))
      throwAfter(s, 1)
      for (let i = 0; i < 12; i++) {
        s.tick(1)
        expect(velZ(s), `pane ${k}, tick R + ${i + 1}`).toBeLessThanOrEqual(0)
      }
      expect(posZ(s)).toBeCloseTo(186.5, 6)
      expect(velZ(s)).toBeCloseTo(-60, 9)
    }
  })

  it('a glass pane nearer than 0.5 m is passed in the first segment: the frag starts at the start point at full speed, not 0.1 m back with zero velocity', () => {
    const s = sim(big([pane(199.7, 199.9)]))
    throwAfter(s, 1)
    expect(posZ(s)).toBeCloseTo(198.5, 6)
    expect(velZ(s)).toBeCloseTo(-60, 9)
    expect(fragsOf(s)[0]!.pos[1]).toBeCloseTo(1.6444, 3)
  })

  it('a glass floor and a glass ceiling do not stop a frag, a solid one does, and a frag at rest on glass falls', () => {
    const slab = (y0: number, y1: number, material: string) => ({ min: [195, y0, 195] as Vec3, max: [205, y1, 205] as Vec3, material })
    const aimed = (box: ReturnType<typeof slab>, pitch: number) => {
      const s = sim(big([box]))
      s.tick(1, { buttons: [...hold], pitch })
      s.tick(1, { pitch })
      return s
    }
    // (a) floor, thrown down at pitch -1.2
    const gf = aimed(slab(0.5, 0.6, 'glass'), -1.2)
    const g = fragsOf(gf)[0]!
    expect(g.pos[0]).toBeCloseTo(200, 3)
    expect(g.pos[1]).toBeCloseTo(0.2464, 3)
    expect(g.pos[2]).toBeCloseTo(199.4565, 3)
    expect(g.vel[1]).toBeCloseTo(-56.256, 3) // not bounced
    gf.tick(1)
    expect(fragsOf(gf)[0]!.pos[1]).toBeCloseTo(0.0001, 4)
    expect(fragsOf(gf)[0]!.vel[1]).toBeCloseTo(22.636, 3) // the ground, 40 percent of 56.589
    const cf = fragsOf(aimed(slab(0.5, 0.6, 'concrete'), -1.2))[0]!
    expect(cf.pos[1]).toBeCloseTo(0.6001, 4)
    expect(cf.vel[1]).toBeCloseTo(22.502, 3) // bounced on the slab
    // (b) ceiling, thrown up at the maximum pitch
    const gc = fragsOf(aimed(slab(3.0, 3.1, 'glass'), 1.5))[0]!
    expect(gc.pos[1]).toBeCloseTo(3.1407, 3)
    expect(gc.vel[1]).toBeCloseTo(59.516, 3)
    const cc = fragsOf(aimed(slab(3.0, 3.1, 'concrete'), 1.5))[0]!
    expect(cc.pos[1]).toBeCloseTo(2.9999, 3)
    expect(cc.vel[1]).toBeCloseTo(-23.8065, 3)
    // (c) rest: a frag put at rest by hand just above the slab
    const rest = (material: string) => {
      const s = sim(big([slab(0.5, 0.6, material)]))
      s.state.projectiles.push({ id: s.state.nextId++, kind: 'frag', ownerId: PLAYER_ID, pos: [200, 0.6001, 200], vel: [0, 0, 0], fuseTicks: 100 })
      return s
    }
    const rg = rest('glass')
    rg.tick(1)
    expect(fragsOf(rg)[0]!.pos[1]).toBeCloseTo(0.5945, 4)
    expect(fragsOf(rg)[0]!.vel[1]).toBeCloseTo(-0.3333, 4) // not at rest
    rg.tick(14)
    expect(fragsOf(rg)[0]!.pos[1]).toBeCloseTo(0.0001, 4)
    expect(fragsOf(rg)[0]!.vel[1]).toBeCloseTo(2.0, 3) // the ground bounce
    const rc = rest('concrete')
    for (let i = 0; i < 30; i++) {
      rc.tick(1)
      expect(fragsOf(rc)[0]!.pos[1]).toBeCloseTo(0.6001, 4)
      expect(fragsOf(rc)[0]!.vel).toEqual([0, 0, 0])
    }
  })

  it('on Saltworks a frag thrown from inside the warehouse through the west window (box 36) flies out and explodes outside after the 150-tick fuse', () => {
    const west = { yaw: Math.PI / 2 }
    const s = sim(saltworks)
    s.state.player.pos = [30, 0, 22]
    s.tick(1, { buttons: [...hold], ...west }) // P
    const P = s.state.tick
    s.tick(1, west) // R
    const f = () => fragsOf(s)[0]!
    expect(f().pos[0]).toBeCloseTo(28.5, 3)
    expect(f().pos[1]).toBeCloseTo(1.6444, 3)
    expect(f().pos[2]).toBeCloseTo(22, 3)
    expect(f().vel[0]).toBeCloseTo(-60, 9)
    for (const x of [27.5, 26.5, 25.5]) {
      s.tick(1, west)
      expect(f().pos[0]).toBeCloseTo(x, 3)
      expect(f().vel[0]).toBeLessThanOrEqual(-60 + 1e-9)
    }
    expect(f().pos[1]).toBeCloseTo(1.5944, 3)
    expect(f().pos[0]).toBeLessThan(26) // outside the wall
    s.tick(P + 149 - s.state.tick, west)
    expect(fragsOf(s)).toHaveLength(1)
    expect(explosions(s)).toHaveLength(0)
    s.tick(1, west) // P + 150
    expect(fragsOf(s)).toHaveLength(0)
    const e = explosions(s)
    expect(e).toHaveLength(1)
    expect(e[0]!.weapon).toBe('frag')
    expect(e[0]!.radius).toBe(50)
    const p = e[0]!.pos!
    expect(p[0]).toBeLessThan(26)
    expect(Math.abs(p[0] - 7.6625)).toBeLessThan(0.05)
    expect(Math.abs(p[1] - 0.1001)).toBeLessThan(0.05)
    expect(Math.abs(p[2] - 22)).toBeLessThan(0.05)
    expect(s.state.player.hp).toBe(100)
    // a second throw from 0.4 m behind the glass: the first segment passes it
    const t = sim(saltworks)
    t.state.player.pos = [27.4, 0, 22]
    t.tick(1, { buttons: [...hold], ...west })
    t.tick(1, west)
    expect(fragsOf(t)[0]!.pos[0]).toBeCloseTo(25.9, 3)
    expect(fragsOf(t)[0]!.pos[1]).toBeCloseTo(1.6444, 3)
    expect(fragsOf(t)[0]!.vel[0]).toBeCloseTo(-60, 9)
  })

  it('a throw at a wall 0.2 m in front of the eye starts 0.1 m back from the wall with zero velocity and never lands behind it; the blast centre of a grenade resting on a floor is 0.1 m above it', () => {
    const s = sim(big([{ min: [195, 0, 199.5], max: [205, 8, 199.8] }]))
    throwAfter(s, 1)
    const g = fragsOf(s)[0]!
    expect(g.pos[2]).toBeCloseTo(199.9, 6)
    expect(g.vel[0]).toBe(0)
    expect(g.vel[2]).toBe(0)
    for (let i = 0; i < 149; i++) {
      s.tick(1)
      if (fragsOf(s)[0]) expect(fragsOf(s)[0]!.pos[2]).toBeGreaterThan(199.8)
    }
    expect(explosions(s)[0]!.pos![2]).toBeGreaterThan(199.8)
    const f = sim(big())
    f.tick(1, { buttons: [...hold] }) // flat: a throw straight down at 60 m/s is still bouncing at the end of the fuse (grenade range)
    f.tick(200)
    expect(explosions(f)[0]!.pos![1]).toBeCloseTo(0.1, 3)
  })

  it('a thrown frag flies through an animal with no collision and its blast hurts the animal; the grenade timers run before the press, a press in tick P leaves grenadeFuse 150 at the end of P', () => {
    const s = sim(withAnimals([{ x: 200, z: 194 }]))
    const an = s.state.animals[0] as Animal
    an.standUntil = 1e9
    throwAfter(s, 1)
    s.tick(40)
    const g = fragsOf(s)[0]!
    expect(g.pos[2]).toBeLessThan(194 - 1) // it passed the animal's spot
    expect(an.hp).toBeGreaterThan(0)
    s.tick(120)
    expect(explosions(s)).toHaveLength(1)
    expect(an.hp).toBe(0)
  })
})

describe('the blast (BL-55 rules 5, 6)', () => {
  const hand = (s: Sim) => {
    press(s)
    s.tick(150, { buttons: [...hold] })
  }

  it('a solid wall between the grenade and the target blocks the damage; a glass pane does not', () => {
    const wall = sim(big([{ min: [190, 0, 185], max: [210, 8, 185.3] }]))
    const a = foe(wall, 30)
    hand(wall)
    expect(a.hp).toBe(100)
    const glass = sim(big([{ min: [190, 0, 185], max: [210, 8, 185.3], material: 'glass' }]))
    const b = foe(glass, 30)
    hand(glass)
    expect(b.alive).toBe(false)
  })

  it('grenade line of sight is tested to the target box centre', () => {
    const slab = { min: [190, 1.0, 175] as Vec3, max: [210, 1.3, 175.3] as Vec3 } // at the eye-to-centre height of the ray (25 m of the 30 m)
    const blocked = sim(big([slab]))
    const a = foe(blocked, 30) // the head is above the slab, the centre is not
    hand(blocked)
    expect(a.hp).toBe(100)
    const high = sim(big([{ min: [190, 3, 175], max: [210, 3.3, 175.3] }]))
    const b = foe(high, 30)
    hand(high)
    expect(b.alive).toBe(false)
  })

  it('friendly fire is off: a teammate and the bodyguard in the radius take nothing; a protected enemy takes nothing; an unprotected one in the same blast does', () => {
    const s = sim(big())
    const mate = foe(s, 10, 2, 'A')
    s.state.player.protectedUntil = 1e9 // the thrower stands in his own blast
    const guard = foe(s, 12, 3, 'A')
    guard.guardOf = PLAYER_ID
    const shielded = foe(s, 14, 4)
    shielded.protectedUntil = 1e9
    const open = foe(s, 16, 5)
    hand(s)
    expect(mate.hp).toBe(100)
    expect(guard.hp).toBe(100)
    expect(shielded.hp).toBe(100)
    expect(open.alive).toBe(false)
  })

  it('a living animal inside the radius with a clear line is hurt and a down one is not', () => {
    const s = sim(withAnimals([{ x: 200, z: 170 }, { x: 210, z: 170 }]))
    const [a, b] = s.state.animals as [Animal, Animal]
    a.standUntil = 1e9
    b.standUntil = 1e9
    b.hp = 0
    b.reviveAt = 1e9
    hand(s)
    expect(a.hp).toBe(0)
    expect(s.events.some((e) => e.type === 'animal_hit' || e.type === 'animal_down')).toBe(true)
    expect(b.hp).toBe(0)
  })

  it('a blast that kills 20 enemies gives the thrower 20 kills and the team score 20; the hit events read hit.damage 10,000 at 0 m though hp is clamped to 0', () => {
    const s = sim(big())
    s.state.player.protectedUntil = 1e9 // the thrower stands in his own blast
    for (let i = 0; i < 20; i++) foe(s, 2, 2 + i)
    hand(s)
    expect(s.state.player.kills).toBe(20)
    expect(s.state.score.A).toBe(20)
    const hits = s.events.filter((e) => e.type === 'hit')
    expect(hits).toHaveLength(20)
    expect(hits.every((h) => h.damage! > 9000 && h.weapon === 'frag' && h.zone === undefined)).toBe(true) // uncapped: far above the 100 hp
    expect(s.state.bots.every((b) => b.hp === 0)).toBe(true)
  })

  it('a grenade explosion emits one explosion event with weapon frag and radius 50 (FRAG.radius), one hit (weapon frag, no zone) per damaged actor and one kill per death (up to 20 and 20 for a team of 20, the thrower being shielded); a Petrel explosion event has radius 7', () => {
    const s = sim(big())
    s.state.player.protectedUntil = 1e9 // the thrower stands in his own blast
    for (let i = 0; i < 20; i++) foe(s, 3, 2 + i)
    hand(s)
    const ex = explosions(s)
    expect(ex).toHaveLength(1)
    expect(ex[0]).toMatchObject({ weapon: 'frag', radius: 50, actorId: PLAYER_ID })
    expect(s.events.filter((e) => e.type === 'hit')).toHaveLength(20)
    expect(s.events.filter((e) => e.type === 'kill')).toHaveLength(20)
    expect(s.events.filter((e) => e.type === 'kill').every((k) => k.weapon === 'frag' && k.zone === undefined && k.actorId === PLAYER_ID)).toBe(true)
    const p = sim(big())
    launchMissile(p.state, p.state.player, [200, 1.65, 200], [0, 0, -1])
    p.tick(310)
    expect(explosions(p)[0]).toMatchObject({ weapon: 'petrel', radius: 7 })
  })

  it('the thrower dies when the burst is under 30 m from him and takes nothing at 30 m or more, and his bodyguard link-dies with him', () => {
    const at = (d: number) => {
      const s = sim(big())
      const g = foe(s, 3, 2, 'A')
      g.guardOf = PLAYER_ID
      const p = s.state.player
      blast(s.state, p, [200, BODY.standHeight / 2, 200 - d], { weapon: 'frag', damage: FRAG.damageNear, radius: FRAG.radius, selfRadius: FRAG.selfRadius }, [p, g], s.map, s.events)
      linkDeath(s.state, s.events) // `step` runs this after the actors
      return { p, g }
    }
    const near = at(FRAG.selfRadius - 0.1)
    expect(near.p.alive).toBe(false)
    expect(near.g.alive).toBe(false)
    const far = at(FRAG.selfRadius)
    expect(far.p.hp).toBe(100)
    expect(far.p.damageLog).toEqual([])
    expect(far.g.alive).toBe(true)
  })

  it('a grenade held until the fuse ends kills the thrower and an enemy in the same blast', () => {
    const s = sim(big())
    const e = foe(s, 3)
    hand(s)
    expect(s.state.player.alive).toBe(false)
    expect(e.alive).toBe(false)
  })

  it('a respawned thrower protected by the spawn shield takes no self-damage from his own grenade, and an unprotected enemy in the same blast dies', () => {
    const s = sim(big())
    s.state.player.protectedUntil = 1e9
    const e = foe(s, 4)
    hand(s)
    expect(s.state.player.hp).toBe(100)
    expect(e.alive).toBe(false)
  })

  it('a Petrel blast still hurts its own thrower at selfScale 0.5, and the frag only under 30 m', () => {
    const s = sim(big())
    const ev: SimEvent[] = []
    blast(s.state, s.state.player, [200, 1.65, 199], { weapon: 'petrel', damage: GUNS.petrel!.damageNear, radius: GUNS.petrel!.rangeFar, selfScale: 0.5 }, [s.state.player], s.map, ev)
    expect(s.state.player.hp).toBeLessThan(100)
    const t = sim(big())
    blast(t.state, t.state.player, [200, 1.65, 169], { weapon: 'frag', damage: FRAG.damageNear, radius: FRAG.radius, selfRadius: FRAG.selfRadius }, [t.state.player], t.map, [])
    expect(t.state.player.hp).toBe(100)
  })
})

describe('state and determinism (BL-55 rule 9, BL-R6)', () => {
  const script = (s: Sim): void => {
    s.tick(599)
    throwAfter(s, 40)
    s.tick(120)
  }

  it('grenades, grenadeFuse and a frag projectile survive a JSON round trip, and the match with a grenade thrown at tick 600 replays equal', () => {
    const a = sim(big())
    const b = sim(big())
    script(a)
    script(b)
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state))
    const mid = sim(big())
    mid.tick(10)
    press(mid)
    expect(JSON.parse(JSON.stringify(mid.state))).toEqual(mid.state)
    mid.tick(1) // thrown: a frag in flight
    expect(mid.state.projectiles).toHaveLength(1)
    expect(JSON.parse(JSON.stringify(mid.state))).toEqual(mid.state)
    expect(ticks(FRAG.fuse)).toBe(150)
  })
})

describe('grenade range (BL-55 rules 4, 5, 10; Amended 2026-12-19 (grenade range))', () => {
  const FEET: Vec3 = [200, 0, 200]
  const horizontal = (p: Vec3): number => Math.hypot(p[0] - FEET[0], p[2] - FEET[2])
  /** A standing soldier with his feet `h` metres due north of the thrower. */
  function man(s: Sim, h: number, id: number, team: Team = 'B'): Actor {
    const a = createActor(id, team, [200, 0, 200 - h], 0)
    a.armour = 0
    a.helmet = false
    s.state.bots.push(a)
    return a
  }
  /** Presses G and releases it in the next tick with the same aim, then steps until the frag has exploded; returns the explosion and the frag's positions, one per tick of flight. */
  function lob(s: Sim, pitch: number, yaw = 0, held = 1): { P: number; ex: SimEvent; path: Vec3[] } {
    const P = s.state.tick + 1
    s.tick(1, { buttons: [...hold], pitch, yaw })
    if (held > 1) s.tick(held - 1, { buttons: [...hold], pitch, yaw }) // G kept down: the fuse ends `held` ticks later than a release at once would leave
    s.tick(1, { pitch, yaw })
    const path: Vec3[] = []
    for (let i = 0; i < 160 && explosions(s).length === 0; i++) {
      const f = fragsOf(s)[0]
      if (f) path.push([...f.pos] as Vec3)
      s.tick(1, { pitch, yaw })
    }
    return { P, ex: explosions(s)[0]!, path }
  }
  const DEG45 = Math.PI / 4
  /** Where a throw bursts (open ground, nobody about): the probe that lets a test stand targets relative to the burst. */
  const burst = (pitch: number, held = 1): Vec3 => lob(sim(big()), pitch, 0, held).ex.pos as Vec3
  /** A standing soldier with his feet at (x, z). */
  function manAt(s: Sim, x: number, z: number, id: number, team: Team = 'B'): Actor {
    const a = createActor(id, team, [x, 0, z], 0)
    a.armour = 0
    a.helmet = false
    s.state.bots.push(a)
    return a
  }
  const hitOf = (s: Sim, id: number) => s.events.find((e) => e.type === 'hit' && e.targetId === id)
  const spec = { weapon: 'frag', damage: FRAG.damageNear, radius: FRAG.radius, selfRadius: FRAG.selfRadius }

  it('at 60 m/s a flat throw (pitch 0) from the standing eye on open flat ground bursts at least 30 m from the thrower\'s feet and rests 0.1 m above the floor (32.8 m measured; first bounce 24.4 m)', () => {
    const s = sim(big())
    const { P, ex } = lob(s, 0)
    expect(ex.tick).toBe(P + 150)
    expect(horizontal(ex.pos!)).toBeGreaterThanOrEqual(30)
    expect(horizontal(ex.pos!)).toBeLessThan(40)
    expect(ex.pos![1]).toBeCloseTo(0.1, 3)
  })

  it('at 60 m/s a throw at 45 degrees from the standing eye is at least 90 m from the thrower and at least 40 m above the floor when the fuse ends in tick P + 150, still in the air, with no bounce (105.7 m out and 45.3 m up measured)', () => {
    const s = sim(big())
    const { P, ex, path } = lob(s, DEG45)
    expect(ex.tick).toBe(P + 150)
    expect(horizontal(ex.pos!)).toBeGreaterThanOrEqual(90)
    expect(ex.pos![1]).toBeGreaterThanOrEqual(40)
    expect(path.every((p) => p[1] > 1)).toBe(true) // never near the floor
    for (let i = 1; i < path.length; i++) expect(Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![2] - path[i - 1]![2])).toBeGreaterThan(0.5) // the horizontal speed is never lost to a bounce
  })

  it('enemies in line of sight within 49.5 m of the burst die from a ground burst and from an air burst: from a flat throw at 60 m/s (burst 32.8 m out, 0.1 m up) four enemies standing in line at 8, 20, 30 and 49 m from the burst all die, and one at 51 m takes nothing; the same five around an air burst about 25 m up die and live the same way by their 3D distance (the 8 and 20 m cannot stand on the ground under a burst 25 m up, so the air line is 25, 30, 40 and 49 m)', () => {
    const flat = burst(0)
    expect(horizontal(flat)).toBeCloseTo(32.8, 0)
    expect(flat[1]).toBeCloseTo(0.1, 3)
    const s = sim(big())
    const line = [8, 20, 30, 49].map((h, i) => manAt(s, flat[0], flat[2] - h, 2 + i))
    const edge = manAt(s, flat[0], flat[2] - 51, 6)
    lob(s, 0)
    expect(line.map((a) => a.alive)).toEqual([false, false, false, false])
    expect(hitOf(s, 6)).toBeUndefined()
    expect(edge.hp).toBe(100)
    // an air centre 25 m up, by blast() at that point
    const t = sim(big())
    const centre: Vec3 = [200, 25, 120]
    const dy = centre[1] - BODY.standHeight / 2
    const at = (d: number, id: number): Actor => manAt(t, 200, centre[2] + Math.sqrt(d * d - dy * dy), id)
    const air = [25, 30, 40, 49].map((d, i) => at(d, 2 + i))
    const out = at(51, 6)
    const ev: SimEvent[] = []
    blast(t.state, t.state.player, centre, spec, t.state.bots, t.map, ev)
    expect(air.map((a) => a.alive)).toEqual([false, false, false, false])
    expect(out.hp).toBe(100)
    expect(ev.some((e) => e.type === 'hit' && e.targetId === 6)).toBe(false)
  })

  it('a 45 degree throw at 60 m/s bursts 45.3 m up and reaches the ground only under it: a target 15 m horizontally from the point below the burst dies (46.9 m away, damage 631) and a target 25 m from it takes nothing (51.0 m away); the kill circle on the ground is 21.9 m (= sqrt(49.5^2 - 44.4^2), box centre 0.9 m up)', () => {
    const b = burst(DEG45)
    expect(b[1]).toBeCloseTo(45.3, 0)
    const reach = Math.sqrt((FRAG.radius * (1 - 100 / FRAG.damageNear)) ** 2 - (b[1] - BODY.standHeight / 2) ** 2)
    expect(reach).toBeCloseTo(21.9, 0)
    const s = sim(big())
    const near = manAt(s, b[0] + 15, b[2], 2)
    const far = manAt(s, b[0] + 25, b[2], 3)
    const inside = manAt(s, b[0] - (reach - 0.3), b[2], 4)
    const outside = manAt(s, b[0] - (reach + 0.3), b[2], 5)
    lob(s, DEG45)
    expect(near.alive).toBe(false)
    expect(hitOf(s, 2)!.damage).toBeCloseTo(630.9, 0)
    expect(far.hp).toBe(100)
    expect(hitOf(s, 3)).toBeUndefined()
    expect(inside.alive).toBe(false)
    expect(outside.hp).toBeGreaterThan(0)
    expect(outside.alive).toBe(true)
  })

  it('at 60 m/s a throw at 20 degrees bursts 128.0 m out and 1.8 m up', () => {
    const b = burst((20 * Math.PI) / 180)
    expect(horizontal(b)).toBeCloseTo(128.0, 0)
    expect(b[1]).toBeCloseTo(1.8, 1)
  })

  it('on a map with walls the air burst from about 25 m up (within the 50 m radius) still kills a target within 49.5 m whose line from the burst is clear over a low wall and spares one hidden behind a tall building (production flight)', () => {
    const HELD = 112 // a 45 degree throw released late: the fuse ends while the grenade is still low
    const [bx, by, bz] = burst(DEG45, HELD)
    expect(by).toBeGreaterThan(20)
    expect(by).toBeLessThan(30)
    const s = sim(big([
      { min: [bx - 20, 0, bz - 70], max: [bx - 19.7, 3, bz + 70] }, // low wall, 3 m high: the burst sees over it
      { min: [bx + 20, 0, bz - 70], max: [bx + 20.3, 60, bz + 70] }, // tall building wall, 60 m high: it hides the target behind it
    ]))
    const overLow = manAt(s, bx - 40, bz, 2)
    const behindTall = manAt(s, bx + 40, bz, 3)
    const { ex } = lob(s, DEG45, 0, HELD)
    expect(ex.pos![1]).toBeCloseTo(by, 6)
    expect(overLow.alive).toBe(false)
    expect(behindTall.hp).toBe(100)
  })

  it('a solid wall blocks the blast of an air burst about 25 m up (a target in the shadow of a building wall takes nothing, a control in the open dies) and glass does not', () => {
    const HELD = 112
    const [bx, by, bz] = burst(DEG45, HELD)
    const run = (material?: string) => {
      const s = sim(big([{ min: [bx - 10, 0, bz - 12], max: [bx + 10, 30, bz - 11.7], ...(material ? { material } : {}) }]))
      const shadow = manAt(s, bx, bz - 30, 2) // the wall is between it and the burst
      const open = manAt(s, bx, bz + 25, 3)
      const { ex } = lob(s, DEG45, 0, HELD)
      expect(ex.pos![1]).toBeCloseTo(by, 6)
      return { shadow, open }
    }
    const solid = run()
    expect(solid.shadow.hp).toBe(100)
    expect(solid.open.alive).toBe(false)
    const glass = run('glass')
    expect(glass.shadow.alive).toBe(false)
    expect(glass.open.alive).toBe(false)
  })

  it('at 60 m/s the thrower, his teammates and his five bodyguards take nothing from a flat throw and from a 45 degree throw, no hit event is made for them, and the enemies in the same blast die (from the 45 degree throw those within 21.9 m horizontally of the point below the burst; the thrower\'s health stays 100 in both)', () => {
    for (const pitch of [0, DEG45]) {
      const [bx, , bz] = burst(pitch)
      const s = sim(big())
      const friends = [0, 4, 8, 12, 16].map((o, i) => {
        const g = manAt(s, bx, bz + o, 2 + i, 'A') // under the burst, inside its reach
        g.guardOf = PLAYER_ID
        return g
      })
      const mate = manAt(s, bx + 3, bz - 5, 7, 'A')
      const foes = [manAt(s, bx, bz - 10, 8), manAt(s, bx, bz + 18, 9)]
      lob(s, pitch)
      expect([...friends, mate].every((a) => a.hp === 100 && a.alive)).toBe(true)
      expect(s.state.player.hp).toBe(100)
      const ids = [PLAYER_ID, 2, 3, 4, 5, 6, 7]
      expect(s.events.some((e) => e.type === 'hit' && ids.includes(e.targetId!))).toBe(false)
      expect(foes.every((a) => !a.alive)).toBe(true)
    }
  })

  it('at 60 m/s no thin wall can be crossed between two ticks: a wall 0.02 m, 0.05 m and 0.3 m thick, at 100 positions 0.07 m apart across one 1 m step, thrown flat and 12 degrees up and at two yaws, never lets the grenade or its blast centre past the wall\'s near face, and a 0.05 m ceiling slab is never passed by a throw straight up (0 crossings in 1,200 throws at 60 m/s and 67 slab heights)', () => {
    let throws = 0
    for (const thick of [0.02, 0.05, 0.3]) {
      for (const pitch of [0, (12 * Math.PI) / 180]) {
        for (const yaw of [0, Math.PI / 2]) {
          for (let k = 0; k < 100; k++) {
            const edge = 188 - k * 0.07 // the near (eye side) face of the wall, 11.5 m out
            const wall =
              yaw === 0
                ? { min: [170, 0, edge - thick] as Vec3, max: [230, 40, edge] as Vec3 }
                : { min: [edge - thick, 0, 170] as Vec3, max: [edge, 40, 230] as Vec3 }
            const s = sim(big([wall]))
            const { ex, path } = lob(s, pitch, yaw)
            const along = (p: Vec3): number => (yaw === 0 ? p[2] : p[0]) // falls as the grenade flies on; the near face is `edge`
            for (const p of [...path, ex.pos!]) expect(along(p)).toBeGreaterThan(edge)
            throws++
          }
        }
      }
    }
    expect(throws).toBe(1200)
    for (let k = 0; k < 67; k++) {
      const h = 6 + k * 0.07 // the slab's underside
      const s = sim(big([{ min: [170, h, 170], max: [230, h + 0.05, 230] }]))
      const { ex, path } = lob(s, Math.PI / 2)
      for (const p of [...path, ex.pos!]) expect(p[1]).toBeLessThan(h)
    }
  }, 60000)

  it('at 60 m/s an oblique hit (45 degrees yaw) never crosses a wall 0.02 m, 0.05 m or 0.3 m thick, at 100 positions 0.07 m apart, thrown flat and 12 degrees up (600 throws)', () => {
    let throws = 0
    for (const thick of [0.02, 0.05, 0.3]) {
      for (const pitch of [0, (12 * Math.PI) / 180]) {
        for (let k = 0; k < 100; k++) {
          const edge = 188 - k * 0.07 // the near face of the wall (along z); the throw leaves toward -x and -z
          const s = sim(big([{ min: [100, 0, edge - thick], max: [300, 40, edge] }]))
          const { ex, path } = lob(s, pitch, Math.PI / 4)
          for (const p of [...path, ex.pos!]) expect(p[2]).toBeGreaterThan(edge)
          throws++
        }
      }
    }
    expect(throws).toBe(600)
  }, 60000)

  it('at 60 m/s a throw at the outer corner edge of two boxes never ends up inside either box, at 100 corner positions 0.04 m apart, thrown flat and 12 degrees up (200 throws)', () => {
    let throws = 0
    for (const pitch of [0, (12 * Math.PI) / 180]) {
      for (let k = 0; k < 100; k++) {
        const cx = 198 + k * 0.04 // the vertical corner edge sweeps across the throw line x = 200
        const boxes = [
          { min: [100, 0, 150] as Vec3, max: [cx, 40, 188] as Vec3 }, // reaches out to z 188
          { min: [cx, 0, 150] as Vec3, max: [300, 40, 170] as Vec3 }, // set back to z 170: the corner at (cx, 188) is the outer edge
        ]
        const s = sim(big(boxes))
        const { ex, path } = lob(s, pitch)
        for (const p of [...path, ex.pos!]) {
          for (const b of boxes) expect(p[0] > b.min[0] && p[0] < b.max[0] && p[1] > b.min[1] && p[1] < b.max[1] && p[2] > b.min[2] && p[2] < b.max[2]).toBe(false)
        }
        throws++
      }
    }
    expect(throws).toBe(200)
  }, 60000)

  it('a straight-up and a straight-down throw at 60 m/s: a teammate takes nothing; the thrower and his bodyguard survive the straight-up throw and die from the straight-down one, while an enemy 40 m away dies after the straight-down throw and takes nothing after the straight-up throw (that burst is above the 50 m radius)', () => {
    for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
      const s = sim(big())
      const mate = man(s, 2, 2, 'A')
      const guard = man(s, 4, 3, 'A')
      guard.guardOf = PLAYER_ID
      const foe1 = man(s, 40, 4)
      const { ex } = lob(s, pitch)
      if (pitch > 0) expect(ex.pos![1]).toBeGreaterThan(FRAG.radius) // the burst is high above them, out of reach of everyone on the ground
      expect(mate.hp).toBe(100)
      expect(s.state.player.alive).toBe(pitch > 0)
      expect(guard.alive).toBe(pitch > 0)
      if (pitch > 0) {
        expect(foe1.hp).toBe(100)
        expect(hitOf(s, 4)).toBeUndefined()
      } else expect(foe1.alive).toBe(false)
    }
  })

  it('one tick of a frag in flight at 60 m/s moves it 1.1 m at most (1.002 m measured), and a frag whose segment ends past a 0.3 m wall is stopped by the wall', () => {
    const free = sim(big())
    const { path } = lob(free, 0)
    let longest = 0
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!
      const b = path[i]!
      if (b[2] > a[2]) break // the first bounce
      longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))
    }
    expect(longest).toBeLessThanOrEqual(1.1)
    expect(longest).toBeGreaterThan(0.99)
    const n = 5
    const from = path[n]![2]
    const near = from - 0.5 // inside the next step (about 1 m)
    const s = sim(big([{ min: [170, 0, near - 0.3], max: [230, 40, near] }]))
    const w = lob(s, 0)
    expect(path[n + 1]![2]).toBeLessThan(near - 0.3) // without the wall the next end point is past it
    expect(w.path.every((p) => p[2] > near)).toBe(true)
  })
})

describe('the grenade countdown through the sim (BL-55 rule 11 (b), (c))', () => {
  const read = (s: Sim) => fuseCountdown(s.state)
  it('the countdown through step(), a press in tick P on Saltworks with the player alive and live: the end of P reads 2.5, P + 6 reads 2.4, P + 60 reads 1.5, P + 90 reads 1.0 not red, P + 91 reads 1.0 red, P + 149 reads 0.0 red, and the end of P + 150 gives null (the grenade exploded in the hand, rule 3), with grenadeFuse falling by exactly 1 per tick throughout', () => {
    const s = sim(saltworks)
    expect(s.state.phase).toBe('live')
    const P = press(s)
    const seen = new Map<number, ReturnType<typeof read>>([[0, read(s)]])
    expect(s.state.player.grenadeFuse).toBe(150)
    for (let k = 1; k < 150; k++) {
      s.tick(1, { buttons: [...hold] })
      expect(s.state.tick).toBe(P + k)
      expect(s.state.player.grenadeFuse).toBe(150 - k)
      seen.set(k, read(s))
    }
    expect(seen.get(0)).toEqual({ left: 150, text: '2.5', red: false })
    expect(seen.get(6)).toEqual({ left: 144, text: '2.4', red: false })
    expect(seen.get(60)).toEqual({ left: 90, text: '1.5', red: false })
    expect(seen.get(90)).toEqual({ left: 60, text: '1.0', red: false })
    expect(seen.get(91)).toEqual({ left: 59, text: '1.0', red: true })
    expect(seen.get(149)).toEqual({ left: 1, text: '0.0', red: true })
    s.tick(1, { buttons: [...hold] })
    expect(s.state.tick).toBe(P + 150)
    expect(explosions(s).map((e) => e.tick)).toEqual([P + 150])
    expect(read(s)).toBeNull()
  })

  it('the countdown through the throw: a press in P and a release in P + 40 leaves grenadeFuse 0 and one frag with fuseTicks 110 and the countdown reads left 110, text 1.8, red false in the same step (one number, no gap); the end of P + 41 reads left 109, text 1.8; the end of P + 90 reads left 60, text 1.0, not red; P + 91 reads left 59, text 1.0, red; P + 100 reads 0.8 red; the end of P + 149 reads 0.0 red; the end of P + 150 gives null (the frag exploded and was removed); a second press while the frag is in the air changes nothing and the number stays that of the one frag', () => {
    const s = sim(saltworks)
    const P = press(s)
    s.tick(39, { buttons: [...hold] })
    expect(read(s)?.left).toBe(111) // P + 39, still in the hand
    s.tick(1) // the release in P + 40
    expect(s.state.tick).toBe(P + 40)
    expect(s.state.player.grenadeFuse).toBe(0)
    expect(fragsOf(s).map((f) => f.fuseTicks)).toEqual([110])
    expect(read(s)).toEqual({ left: 110, text: '1.8', red: false })
    s.tick(1)
    expect(read(s)).toEqual({ left: 109, text: '1.8', red: false })
    s.tick(9, { buttons: [...hold] }) // P + 50: a second press while the frag flies
    s.tick(1)
    expect(s.state.player.grenadeFuse).toBe(0)
    expect(fragsOf(s)).toHaveLength(1)
    expect(read(s)?.left).toBe(99) // P + 51 is the frag's number (the text of 99 is a half-way case, not pinned)
    const at = (k: number) => {
      s.tick(P + k - s.state.tick)
      return read(s)
    }
    expect(at(90)).toEqual({ left: 60, text: '1.0', red: false })
    expect(at(91)).toEqual({ left: 59, text: '1.0', red: true })
    expect(at(100)).toEqual({ left: 50, text: '0.8', red: true })
    expect(at(149)).toEqual({ left: 1, text: '0.0', red: true })
    expect(at(150)).toBeNull()
    expect(fragsOf(s)).toHaveLength(0)
  })

  it('the countdown is null at the end of the tick in which the player dies with a grenade ARMED (grenadeFuse 100 at the death, rule 3: lost, no explosion), and after a pause with a grenade ARMED in hand through the production path (pauseGame cancels it: null at once, after resumeGame and 5 ticks still null, the count back at 20); a frag in the air through pauseGame and resumeGame keeps its number, frozen while paused (left 100 before and during the pause) and left 99 one tick after the resume', () => {
    const s = sim(saltworks)
    press(s)
    s.tick(49, { buttons: [...hold] })
    expect(s.state.player.grenadeFuse).toBe(101)
    s.tick(1, { buttons: [...hold] })
    expect(s.state.player.grenadeFuse).toBe(100)
    expect(read(s)?.left).toBe(100)
    s.state.player.alive = false
    s.state.player.deathTick = s.state.tick
    s.tick(1, { buttons: [...hold] })
    expect(s.state.player.grenadeFuse).toBe(0)
    expect(read(s)).toBeNull()

    const game = createGame(saltworks)
    startMatch(game, DEFAULT_START)
    actInput(game, { buttons: { grenade: true } })
    stepTicks(game, 5)
    expect(fuseCountdown(game.state)?.left).toBe(146)
    pauseGame(game)
    expect(fuseCountdown(game.state)).toBeNull()
    actInput(game, { buttons: { grenade: false } })
    resumeGame(game)
    stepTicks(game, 5)
    expect(fuseCountdown(game.state)).toBeNull()
    expect(game.state.player.grenades).toBe(20)

    const g2 = createGame(saltworks)
    startMatch(g2, DEFAULT_START)
    actInput(g2, { buttons: { grenade: true } })
    stepTicks(g2, 40)
    actInput(g2, { buttons: { grenade: false } })
    stepTicks(g2, 1)
    const frag = () => g2.state.projectiles.find((p) => p.kind === 'frag')!
    while (frag().fuseTicks > 100) stepTicks(g2, 1)
    expect(fuseCountdown(g2.state)).toEqual({ left: 100, text: '1.7', red: false })
    pauseGame(g2)
    expect(g2.state.phase).toBe('paused')
    expect(fuseCountdown(g2.state)).toEqual({ left: 100, text: '1.7', red: false })
    stepTicks(g2, 3)
    expect(fuseCountdown(g2.state)?.left).toBe(100)
    resumeGame(g2)
    stepTicks(g2, 1)
    expect(fuseCountdown(g2.state)?.left).toBe(99)
  })
})
