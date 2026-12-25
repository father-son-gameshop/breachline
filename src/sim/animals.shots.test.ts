// Bullets, missiles and blasts against the animals (BL-140 rules 6, 7, 9, 10; BL-147 rule 6; BL-148 rule 8).
import { describe, expect, it } from 'vitest'
import type { MapData, Vec3 } from '../map/map'
import { addEnemy, arena, botWorld } from '../testing/helpers'
import { applyShotHit, blast, falloffDamage, traceShot } from './damage'
import { firstContact, launchMissile, stepMissiles } from './missiles'
import { firePellets, pelletDirections } from './weapons'
import { type Animal, type SimEvent, type SimState, createActor, createState } from './state'
import { step } from './step'
import { GUNS, MISSILE } from './tuning'
import { ridgeline } from '../map/ridgeline'

const zoneMap = (extra: Partial<MapData> = {}): MapData => ({
  ...arena(),
  animalZone: { x0: 10, z0: 5, x1: 90, z1: 45 },
  animals: [{ x: 50, z: 30 }],
  ...extra,
})
const NORTH: Vec3 = [0, 0, -1]
const eye = (s: SimState): Vec3 => [s.player.pos[0], s.player.pos[1] + 1.65, s.player.pos[2]]
/** A ray from the player's eye to the mid-height of the animal (so a level shot meets the box). */
function toward(s: SimState, an: Animal): Vec3 {
  const o = eye(s)
  const d: Vec3 = [an.pos[0] - o[0], an.pos[1] + 0.5 - o[1], an.pos[2] - o[2]]
  const len = Math.hypot(...d)
  return [d[0] / len, d[1] / len, d[2] / len]
}
const types = (events: SimEvent[]): string[] => events.map((e) => e.type)

describe('bullets stop at a living animal (BL-140 rule 6)', () => {
  it('a bullet that meets a living animal first stops there: the enemy soldier on the same line takes no damage, and the animal loses the gun\'s damage with falloff (a Kestrel at about 35 m; each Breaker-12 pellet stops)', () => {
    const s = createState(zoneMap({ animals: [{ x: 50, z: 15 }] }), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const an = s.animals[0]!
    const enemy = addEnemy({ state: s }, 40)
    const events: SimEvent[] = []
    const hit = traceShot(s.player, eye(s), toward(s, an), [s.player, enemy], zoneMap(), 'sight', s.animals)!
    expect(hit.animal).toBe(an)
    expect(hit.target).toBeNull()
    applyShotHit(s, s.player, 'kestrel', hit, events)
    const dmg = falloffDamage('kestrel', hit.t)
    expect(hit.t).toBeGreaterThan(GUNS.kestrel!.rangeNear)
    expect(dmg).toBeLessThan(GUNS.kestrel!.damageNear)
    expect(an.hp).toBeCloseTo(100 - dmg, 9)
    expect(enemy.hp).toBe(100)
    // pellets: eight pellets down the same line all stop at the animal
    const before = an.hp
    const pe: SimEvent[] = []
    const origin = eye(s)
    s.player.weapon = 'breaker12' // 8 damage a pellet beyond 14 m: eight pellets leave the animal standing
    firePellets(s, s.player, origin, pelletDirections(0, 0, 0, Array(16).fill(0)).map(() => toward(s, an)), [s.player, enemy], zoneMap(), pe)
    expect(enemy.hp).toBe(100)
    expect(types(pe)).toEqual(Array(8).fill('animal_hit'))
    expect(an.hp).toBeCloseTo(before - 64, 9)
  })
  it('the animal dies when its hp reaches 0, and the soldier behind it is hit by the next bullet; once the animal has moved out of the line the soldier is hit too', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 30 }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const an = s.animals[0]!
    const enemy = addEnemy({ state: s }, 30)
    const ev: SimEvent[] = []
    an.hp = 20
    const o = eye(s)
    const dir: Vec3 = [0, (1.0 - 1.65) / 20, -1]
    const unit: Vec3 = [dir[0], dir[1] / Math.hypot(...dir), dir[2] / Math.hypot(...dir)]
    const first = traceShot(s.player, o, unit, [s.player, enemy], m, 'sight', s.animals)!
    expect(first.animal).toBe(an)
    applyShotHit(s, s.player, 'kestrel', first, ev)
    expect(an.hp).toBe(0)
    expect(types(ev)).toEqual(['animal_down'])
    const second = traceShot(s.player, o, unit, [s.player, enemy], m, 'sight', s.animals)!
    expect(second.target).toBe(enemy)
    // moved out of the line: the living animal beside the line no longer blocks
    an.hp = 100
    an.pos = [52, 0, 30]
    expect(traceShot(s.player, o, unit, [s.player, enemy], m, 'sight', s.animals)!.target).toBe(enemy)
  })
  it('a dead animal blocks nothing: bullets, missiles and blasts pass it, and a dead animal is not hit again', () => {
    const m = zoneMap()
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const an = s.animals[0]!
    an.hp = 0
    an.reviveAt = 1e9
    const enemy = addEnemy({ state: s }, 30)
    const o = eye(s)
    expect(traceShot(s.player, o, [0, 0, -1], [s.player, enemy], m, 'sight', s.animals)!.target).toBe(enemy)
    expect(firstContact(s.player, [50, 0.5, 50], [50, 0.5, 25], [s.player], m, s.animals)).toBeNull() // the animal at z 30 is in the way, but it is down
    const ev: SimEvent[] = []
    blast(s, s.player, [50, 0.5, 29], { weapon: 'petrel', damage: 200, radius: 7 }, [s.player, enemy], m, ev)
    expect(types(ev).filter((t) => t.startsWith('animal'))).toEqual([])
    expect(an.hp).toBe(0)
  })
  it('a map wall nearer than the animal stops the bullet first, and an animal nearer than a living enemy stops it before the enemy; an animal never blocks a sight ray or the blast\'s line', () => {
    const wall = { min: [49, 0, 40] as Vec3, max: [51, 3, 41] as Vec3, material: 'concrete' }
    const m = zoneMap({ boxes: [wall] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const an = s.animals[0]!
    const hit = traceShot(s.player, eye(s), toward(s, an), [s.player], m, 'sight', s.animals)!
    expect(hit.animal ?? null).toBeNull() // the wall at z 41 is nearer than the animal at z 30
    expect(hit.target).toBeNull()
    // an animal nearer than a living enemy stops the bullet before him (the ray at 0.5 m meets the animal at z 30.6 before the enemy at z 20.3)
    const open = zoneMap()
    const s2 = createState(open, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const far = addEnemy({ state: s2 }, 30)
    expect(traceShot(s2.player, [50, 0.5, 50], [0, 0, -1], [s2.player, far], open, 'sight', s2.animals)!.animal).toBe(s2.animals[0])
    // the blast's line ignores the animal: an enemy 9.8 m from the centre with the animal on the line between them is hurt
    const near = addEnemy({ state: s2 }, 12, 3)
    near.pos = [50, 0, 38]
    const ev: SimEvent[] = []
    blast(s2, s2.player, [50, 0.9, 28.2], { weapon: 'petrel', damage: 100, radius: 20 }, [s2.player, near], open, ev)
    expect(near.hp).toBeLessThan(100)
  })
  it('a bullet from the player\'s team stops at an animal as well as an enemy bullet does', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 30 }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const mate = createActor(2, 'A', [50, 0, 50], 0)
    s.bots.push(mate)
    const foe = addEnemy({ state: s }, 40, 3)
    const ev: SimEvent[] = []
    const hit = traceShot(mate, [50, 0.5, 49], NORTH, [s.player, mate, foe], m, 'sight', s.animals)!
    expect(hit.animal).toBe(s.animals[0])
    applyShotHit(s, mate, 'kestrel', hit, ev)
    expect(types(ev)).toEqual(['animal_hit'])
    const bot = createActor(4, 'B', [50, 0, 10], Math.PI)
    const back = traceShot(bot, [50, 0.5, 11], [0, 0, 1], [bot, s.player, mate], m, 'sight', s.animals)!
    expect(back.animal).toBe(s.animals[0])
  })
  it('a ray that starts inside an animal\'s box skips that animal: a soldier standing inside a Raker\'s (or a Brindle\'s) box hits the soldier behind it, a shot from outside is absorbed as before, and a missile that starts inside skips the animal in firstContact', () => {
    const m: MapData = { ...zoneMap(), roamers: [{ kind: 'raker', x: 50, z: 45 }] }
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    for (const an of s.animals) {
      const inside = createActor(2, 'A', [an.pos[0], 0, an.pos[2] + 0.2], 0)
      const behind = createActor(3, 'B', [an.pos[0], 0, an.pos[2] - 10], 0)
      const o: Vec3 = [inside.pos[0], 1.0, inside.pos[2]]
      expect(traceShot(inside, o, NORTH, [inside, behind], m, 'sight', s.animals)!.target, an.kind).toBe(behind)
      expect(traceShot(inside, [an.pos[0], 0.5, an.pos[2] + 5], NORTH, [inside, behind], m, 'sight', s.animals)!.animal, an.kind).toBe(an)
      expect(firstContact(inside, [an.pos[0], 0.5, an.pos[2] + 0.1], [an.pos[0], 0.5, an.pos[2] - 3], [inside, behind], m, s.animals), an.kind).toBeNull()
      expect(firstContact(inside, [an.pos[0], 0.5, an.pos[2] + 3], [an.pos[0], 0.5, an.pos[2] - 3], [inside, behind], m, s.animals), an.kind).not.toBeNull()
    }
  })
})

describe('events, score and the kill feed stay out of it (BL-140 rule 9)', () => {
  it('an animal hit makes one animal_hit event and no hit event; the killing hit makes animal_down and no kill event; the shooter\'s kills, score, XP, streak and assists are unchanged', () => {
    const m = zoneMap()
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const an = s.animals[0]!
    an.hp = 40
    const ev: SimEvent[] = []
    const shoot = () => applyShotHit(s, s.player, 'kestrel', traceShot(s.player, [50, 0.5, 50], NORTH, [s.player], m, 'sight', s.animals)!, ev)
    shoot()
    expect(ev).toEqual([{ type: 'animal_hit', tick: 0, actorId: 1, targetId: 1, pos: expect.any(Array), weapon: 'kestrel', damage: 30 }])
    shoot()
    expect(ev.slice(1)).toEqual([{ type: 'animal_down', tick: 0, actorId: 1, targetId: 1, pos: expect.any(Array), weapon: 'kestrel' }])
    expect(ev.some((e) => e.type === 'hit' || e.type === 'kill')).toBe(false)
    expect([s.player.kills, s.player.assists, s.player.streak, s.score]).toEqual([0, 0, 0, { A: 0, B: 0 }])
    expect(s.player.damageLog).toEqual([])
    expect(an.reviveAt).toBe(1800)
  })
  it('a full match step: the player fires at an animal with an enemy behind it, and only an animal_hit comes out', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 40 }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const enemy = addEnemy({ state: s }, 30)
    s.player.adsT = 1
    const frame = { id: 1, seq: 1, buttons: 1 | 2, moveX: 0, moveZ: 0, yaw: 0, pitch: Math.atan2(0.5 - 1.65, 9.4) }
    const ev = step(s, { 1: frame }, m)
    expect(types(ev).filter((t) => t === 'animal_hit')).toHaveLength(1)
    expect(types(ev)).not.toContain('hit')
    expect(enemy.hp).toBe(100)
  })
})

describe('blasts and missiles (BL-140 rules 6, 7)', () => {
  it('a blast hurts an animal inside its radius with a clear line: a Petrel 3.5 m away takes 100 and goes down, one 5 m away takes 57 (+-1); an animal behind a wall is not hurt; a blast makes at most one animal event per animal, five animals give at most 5', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 30 }, { x: 50, z: 30 }, { x: 50, z: 30 }, { x: 50, z: 30 }, { x: 50, z: 30 }], boxes: [{ min: [53, 0, 20], max: [53.5, 4, 40], material: 'concrete' }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const [a, b, c, d, e] = s.animals as [Animal, Animal, Animal, Animal, Animal]
    a.pos = [50, 0, 30] // 3.5 m from the centre (50, 0.5, 33.5)
    b.pos = [50, 0, 38.5] // 5 m
    c.pos = [55.5, 0, 33.5] // 5.5 m, but behind the wall at x 53
    d.pos = [48, 0, 31]
    e.pos = [50, 0, 30]
    const ev: SimEvent[] = []
    blast(s, s.player, [50, 0.5, 33.5], { weapon: 'petrel', damage: 200, radius: 7 }, [s.player], m, ev)
    expect(a.hp).toBe(0) // 3.5 m: 100
    expect(b.hp).toBeCloseTo(100 - 200 * (1 - 5 / 7), 6)
    expect(100 - 200 * (1 - 5 / 7)).toBeCloseTo(100 - 57.1, 0)
    expect(c.hp).toBe(100) // behind the wall: not hurt
    const animalEvents = ev.filter((x) => x.type === 'animal_hit' || x.type === 'animal_down')
    expect(animalEvents.filter((x) => x.targetId === 1)).toHaveLength(1)
    expect(animalEvents.length).toBeLessThanOrEqual(5)
    expect(animalEvents.map((x) => [x.targetId, x.type])).toEqual([[1, 'animal_down'], [2, 'animal_hit'], [4, 'animal_down'], [5, 'animal_down']])
    expect(d.hp).toBe(0)
    expect(e.hp).toBe(0)
    expect(ev.some((x) => x.type === 'hit' || x.type === 'kill')).toBe(false)
    // 5 m away: 200 x (1 - 5 / 7) = 57.1
    const s2 = createState(zoneMap(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    s2.animals[0]!.pos = [50, 0, 30]
    blast(s2, s2.player, [50, 0.5, 35], { weapon: 'petrel', damage: 200, radius: 7 }, [s2.player], zoneMap(), [])
    expect(100 - s2.animals[0]!.hp).toBeCloseTo(57.1, 0)
  })
  it('a 50 m grenade blast hurts a living animal and not a down one', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 30 }, { x: 55, z: 30 }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    s.animals[1]!.hp = 0
    s.animals[1]!.reviveAt = 1e9
    const ev: SimEvent[] = []
    blast(s, s.player, [50, 1, 60], { weapon: 'frag', damage: 10_000, radius: 50 }, [s.player], m, ev)
    expect(s.animals[0]!.hp).toBe(0)
    expect(ev.filter((e) => e.type === 'animal_down')).toHaveLength(1)
    expect(ev.filter((e) => e.targetId === 2)).toHaveLength(0)
  })
  it('firstContact with the animals parameter explodes at the first living animal and without it ignores animals; a missile that meets a living animal explodes there', () => {
    const m = zoneMap({ animals: [{ x: 50, z: 30 }] })
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const a: Vec3 = [50, 0.5, 40]
    const b: Vec3 = [50, 0.5, 20]
    expect(firstContact(s.player, a, b, [s.player], m)).toBeNull()
    const t = firstContact(s.player, a, b, [s.player], m, s.animals)!
    expect(t).toBeCloseTo((40 - 30.6) / 20, 9)
    // a launched Petrel flies north and blows up at the animal
    launchMissile(s, s.player, [50, 0.5, 50], NORTH)
    const ev: SimEvent[] = []
    for (let i = 0; i < 80 && !ev.some((e) => e.type === 'explosion'); i++) stepMissiles(s, [s.player], m, ev)
    const boom = ev.find((e) => e.type === 'explosion')!
    expect(boom.pos![2]).toBeGreaterThan(30)
    expect(boom.pos![2]).toBeLessThan(31.1)
    expect(types(ev)).toContain('animal_down')
    expect(MISSILE.speed).toBe(30)
  })
})

describe('bots ignore the animals (BL-140 rule 10)', () => {
  it('no bot picks an animal as a target, brains hold no animal data, and a bot\'s bullet that meets an animal is stopped and nothing else happens', () => {
    const w = botWorld(ridgeline)
    w.tick(600)
    expect(JSON.stringify(w.brains)).not.toMatch(/animal|rover|raker|brindle/i)
    for (const b of Object.values(w.brains.bots)) expect(b.target === null || typeof b.target === 'number' || typeof b.target === 'object').toBe(true)
    const enemy = w.state.bots.find((b) => b.team === 'B')!
    const m = zoneMap()
    const s = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const bot = createActor(7, 'B', [50, 0, 10], Math.PI)
    const ev: SimEvent[] = []
    const hit = traceShot(bot, [50, 1, 11], [0, 0, 1], [bot, s.player], m, 'sight', s.animals)!
    applyShotHit(s, bot, 'kestrel', hit, ev)
    expect(types(ev)).toEqual(['animal_hit'])
    expect(s.player.hp).toBe(100)
    expect(enemy).toBeDefined()
  })
})
