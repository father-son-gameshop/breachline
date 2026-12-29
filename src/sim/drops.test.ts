import { describe, expect, it } from 'vitest'
import { addEnemy, arena, mask, sim } from '../testing/helpers'
import { launchMissile } from './missiles'
import { type Actor, type ButtonName, type SimEvent, type SimState, emptyFrame, equip, magFor } from './state'
import { step } from './step'
import { AMMO, GUN_DROPS, GUNS, SWITCH_TIME, fireInterval, ticks } from './tuning'

type World = ReturnType<typeof sim>
/** A world whose player stands at (50, 0, 50) with Kestrel, Hornet and P-10 and every reserve full. */
const world = (): World => sim(arena())
/** A gun on the ground `distance` m north of the player's spawn, droppable long ago. */
const gun = (s: SimState, weapon = 'ak47', distance = 1, over: Partial<SimState['guns'][number]> = {}): SimState['guns'][number] => {
  const g = { id: s.nextGunId++, weapon, mag: 11, reserve: 22, pos: [50, 0, 50 - distance] as [number, number, number], dropTick: s.tick, ...over }
  s.guns.push(g)
  return g
}
const soldier = (w: World, distance: number, id: number, primary = 'kestrel', team: 'A' | 'B' = 'B'): Actor => {
  const a = addEnemy(w, distance, id, team)
  equip(a, primary, 'p10')
  return a
}
/** Kills an actor in the next step without a shot (the step adds 1 to the tick first). */
const killNext = (s: SimState, a: Actor): void => {
  a.hp = 0
  a.alive = false
  a.deathTick = s.tick + 1
}
const takes = (w: World): SimEvent[] => w.events.filter((e) => e.type === 'gun_pickup')
/** One press of a key: one tick held, one released. */
const press = (w: World, ...buttons: ButtonName[]): void => {
  w.tick(1, { buttons })
  w.tick(1)
}

describe('dropped guns (BL-207)', () => {
  it('a dying bot drops the gun in hand with its mag and reserve at its feet, dropTick that tick; the player, a bodyguard by a link death and a self-kill drop too; a bot holding its pistol drops the pistol; a dry gun drops; several deaths in one tick drop in ascending actor id', () => {
    let w = world()
    const late = soldier(w, 20, 9)
    const pistol = soldier(w, 10, 5)
    pistol.slot = 2
    pistol.weapon = 'p10'
    pistol.mag = 4
    pistol.reserve = [0, 0, 7]
    const dry = soldier(w, 15, 3, 'hornet')
    dry.mag = 0
    dry.reserve = [0, 0, 0]
    for (const a of [late, pistol, dry]) killNext(w.state, a)
    w.tick(1)
    const dropTick = w.state.tick
    expect(w.state.guns).toEqual([
      { id: 1, weapon: 'hornet', mag: 0, reserve: 0, pos: [50, 0, 35], dropTick },
      { id: 2, weapon: 'p10', mag: 4, reserve: 7, pos: [50, 0, 40], dropTick },
      { id: 3, weapon: 'kestrel', mag: 30, reserve: 90, pos: [50, 0, 30], dropTick },
    ])
    // the player and, by the link, his bodyguard
    w = world()
    const guard = soldier(w, 3, 2, 'harrier', 'A')
    guard.guardOf = w.state.player.id
    killNext(w.state, w.state.player)
    w.tick(1)
    expect(w.state.guns.map((g) => g.weapon)).toEqual(['kestrel', 'harrier'])
    // a bot killed by its own Petrel missile
    w = world()
    const own = soldier(w, 10, 2)
    own.hp = 1
    launchMissile(w.state, own, [own.pos[0], own.pos[1] + 1.5, own.pos[2]], [0, -1, 0])
    w.tick(30)
    expect(own.alive).toBe(false)
    expect(w.state.guns.map((g) => g.weapon)).toEqual(['kestrel'])
  })

  it('a gun dropped in tick D cannot be taken in D, can in D + 1,799, cannot in D + 1,800 and is then gone; the 17th drop removes the oldest', () => {
    let w = world()
    killNext(w.state, soldier(w, 1, 2))
    w.tick(1, { buttons: ['interact'] })
    expect(takes(w)).toEqual([])
    w.tick(1)
    press(w, 'interact')
    expect(takes(w)).toHaveLength(1)

    for (const [age, taken] of [[GUN_DROPS.lifeTicks - 1, true], [GUN_DROPS.lifeTicks, false]] as const) {
      w = world()
      w.tick(2000)
      gun(w.state, 'ak47', 1, { dropTick: w.state.tick + 1 - age })
      w.tick(1, { buttons: ['interact'] })
      expect(takes(w), `age ${age}`).toHaveLength(taken ? 1 : 0)
      if (!taken) expect(w.state.guns).toEqual([])
    }

    w = world()
    for (let i = 0; i < GUN_DROPS.max; i++) gun(w.state, 'ak47', 20)
    killNext(w.state, soldier(w, 10, 2))
    w.tick(1)
    expect(w.state.guns.map((g) => g.id)).toEqual(Array.from({ length: 16 }, (_, i) => i + 2))
  })

  it('E takes a gun at 1.19 m and not at 1.21 m; of two in reach the nearer, at equal distance the lower id; holding E takes once; dead, outside live or in the switch lock it takes nothing; a protected player takes and stays protected', () => {
    for (const [d, n] of [[1.19, 1], [1.21, 0]] as const) {
      const w = world()
      gun(w.state, 'ak47', d)
      press(w, 'interact')
      expect(takes(w), `${d} m`).toHaveLength(n)
    }
    let w = world()
    gun(w.state, 'harrier', 1.1)
    gun(w.state, 'ak47', 0.5)
    press(w, 'interact')
    expect(w.state.player.weapon).toBe('ak47')
    w = world()
    gun(w.state, 'harrier', 1)
    gun(w.state, 'ak47', -1)
    press(w, 'interact')
    expect(w.state.player.weapon).toBe('harrier')

    w = world()
    gun(w.state)
    w.tick(90, { buttons: ['interact'] })
    expect(takes(w)).toHaveLength(1)

    w = world()
    gun(w.state)
    w.state.player.alive = false
    w.state.player.deathTick = 1e9
    press(w, 'interact')
    w.state.player.alive = true
    w.state.phase = 'paused'
    press(w, 'interact')
    w.state.phase = 'live'
    w.state.player.switchLock = 10
    press(w, 'interact')
    expect(takes(w)).toEqual([])

    w = world()
    gun(w.state)
    w.state.player.protectedUntil = 1000
    press(w, 'interact')
    expect(takes(w)).toHaveLength(1)
    expect(w.state.player.protectedUntil).toBe(1000)
  })

  it("the taken gun goes into the slot in hand (slot 1, 2 and 3 each) with its mag and reserve; the old gun lies at the taken gun's place with its own rounds, a new id and a new 30 s; a second press swaps back", () => {
    const keys = ['weapon1', 'weapon2', 'weapon3'] as const
    const ids = ['primary', 'primary2', 'secondary'] as const
    for (const slot of [0, 1, 2]) {
      const w = world()
      const p = w.state.player
      w.tick(1, { buttons: [keys[slot]!] })
      w.tick(30)
      const [old, mag, reserve] = [p.weapon!, p.mag, p.reserve[slot]]
      const lying = gun(w.state, 'ak47', 1)
      w.tick(1, { buttons: ['interact'] })
      expect([p.slot, p.weapon, p.loadout![ids[slot]!], p.mag, p.reserve[slot]]).toEqual([slot, 'ak47', 'ak47', 11, 22])
      expect(w.state.guns).toEqual([{ id: lying.id + 1, weapon: old, mag, reserve, pos: lying.pos, dropTick: w.state.tick }])
      w.tick(30)
      press(w, 'interact')
      expect([p.weapon, p.mag, p.reserve[slot]]).toEqual([old, mag, reserve])
      expect(w.state.guns.map((g) => [g.weapon, g.mag, g.reserve])).toEqual([['ak47', 11, 22]])
    }
  })

  it('a take during a reload cancels it with no rounds moved, locks fire for 24 ticks and clears the refill timer of the slot; 2 with E in one tick switches and takes nothing', () => {
    let w = world()
    let p = w.state.player
    p.mag = 5
    press(w, 'reload')
    expect(p.reloading).toBe(true)
    gun(w.state)
    w.tick(1, { buttons: ['interact'] })
    expect(p.reloading).toBe(false)
    expect(w.state.guns.map((g) => [g.mag, g.reserve])).toEqual([[5, 90]])
    expect([p.switchLock, p.fireLock]).toEqual([ticks(SWITCH_TIME), ticks(SWITCH_TIME)])
    w.tick(23, { buttons: ['fire'] })
    expect(p.mag).toBe(11)
    w.tick(1, { buttons: ['fire'] })
    expect(p.mag).toBe(10)

    w = world()
    p = w.state.player
    p.mag = 0
    p.reserve[0] = 0
    w.tick(1)
    expect(p.refill[0]).toBeGreaterThan(0)
    gun(w.state)
    w.tick(1, { buttons: ['interact'] })
    expect(p.refill[0]).toBe(0)

    w = world()
    gun(w.state)
    w.tick(1, { buttons: ['weapon2', 'interact'] })
    expect([w.state.player.weapon, takes(w).length]).toEqual(['hornet', 0])
  })

  it('an actor with an attachment has none on a taken gun of another id and has it again on its own gun; a taken mag above the normal size is kept and R starts no reload', () => {
    let w = world()
    let p = w.state.player
    p.attachment = 'extmag'
    p.mag = magFor(p, 'kestrel')
    expect(p.mag).toBe(45)
    gun(w.state, 'ak47', 1, { mag: 30 })
    press(w, 'interact')
    expect(magFor(p, 'ak47')).toBe(GUNS.ak47!.mag)
    w.tick(30)
    press(w, 'interact')
    expect([p.weapon, p.mag, magFor(p, 'kestrel')]).toEqual(['kestrel', 45, 45])

    // a taken Hornet in slot 1 lends the player's own slot 2 Hornet no Extended mag
    w = world()
    w.state.player.attachment = 'extmag'
    gun(w.state, 'hornet')
    press(w, 'interact')
    expect(magFor(w.state.player, 'hornet', 1)).toBe(GUNS.hornet!.mag)

    w = world()
    p = w.state.player
    p.attachment = 'suppressor'
    gun(w.state)
    press(w, 'interact')
    w.tick(30)
    w.tick(1, { buttons: ['fire'] })
    expect(p.lastShotSuppressed).toBe(false)
    w.tick(30)
    press(w, 'interact')
    w.tick(30)
    w.tick(1, { buttons: ['fire'] })
    expect([p.weapon, p.lastShotSuppressed]).toEqual(['kestrel', true])

    w = world()
    p = w.state.player
    gun(w.state, 'p10', 1, { mag: 20, reserve: 36 })
    press(w, 'interact')
    w.tick(30)
    press(w, 'reload')
    expect([p.weapon, p.mag, p.reloading]).toEqual(['p10', 20, false])
  })

  it('a gun dropped by a death is made after linkDeath in the same step, and an expired gun is gone before the actor loop of its last step', () => {
    let w = world()
    const guard = soldier(w, 3, 2, 'harrier', 'A')
    guard.guardOf = w.state.player.id
    killNext(w.state, w.state.player)
    w.tick(1)
    expect(guard.alive).toBe(false)
    expect(w.state.guns.map((g) => g.dropTick)).toEqual([w.state.tick, w.state.tick])

    w = world()
    w.tick(2000)
    gun(w.state, 'ak47', 1, { dropTick: w.state.tick + 1 - GUN_DROPS.lifeTicks })
    w.tick(1, { buttons: ['interact'] })
    expect([w.state.guns, takes(w)]).toEqual([[], []])
  })

  it("a bot acting after the player's take cannot take the put-down gun in that tick; with no other gun in reach its press does nothing", () => {
    const w = world()
    const bot = soldier(w, 0, 2)
    gun(w.state)
    const frame = (id: number) => ({ ...emptyFrame(id), buttons: mask('interact') })
    const events = step(w.state, { 1: frame(1), 2: frame(2) }, w.map)
    expect(events.filter((e) => e.type === 'gun_pickup').map((e) => e.actorId)).toEqual([1])
    expect([bot.weapon, bot.ownLoadout]).toEqual(['kestrel', null])
    expect(w.state.guns.map((g) => g.weapon)).toEqual(['kestrel'])
  })

  it("a take inside a bolt gun's fire interval leaves lastShotWeapon null: the taken gun of the same id starts no cycle and no reload by itself", () => {
    const w = world()
    const p = w.state.player
    equip(p, 'awp', 'p10')
    press(w, 'fire')
    expect(p.lastShotWeapon).toBe('awp')
    gun(w.state, 'awp', 1, { mag: 0, reserve: 10 })
    press(w, 'interact')
    expect(p.lastShotWeapon).toBeNull()
    w.tick(fireInterval(GUNS.awp!) * 2)
    expect([p.mag, p.reloading, w.events.filter((e) => e.type === 'reload')]).toEqual([0, false, []])
  })

  it("the free refill of a stowed own primary fills its Extended mag while a taken gun is in hand", () => {
    const w = world()
    const p = w.state.player
    p.attachment = 'extmag'
    w.tick(1, { buttons: ['weapon2'] })
    w.tick(30)
    gun(w.state)
    press(w, 'interact')
    p.mags[0] = 0
    p.reserve[0] = 0
    w.tick(ticks(AMMO.refillSeconds) + 1)
    expect([p.weapon, p.mags[0]]).toEqual(['ak47', 45])
  })

  it.todo("with rules.playerEndlessAmmo the player's taken gun has the starting reserve") // BL-205 is not built

  it('a player and a bot pressing for one gun in one tick: the player gets it; a gun and a crate in reach: the crate fills the taken gun', () => {
    let w = world()
    const bot = soldier(w, 0, 2)
    gun(w.state)
    const frame = (id: number) => ({ ...emptyFrame(id), buttons: mask('interact') })
    step(w.state, { 1: frame(1), 2: frame(2) }, w.map)
    expect([w.state.player.weapon, bot.weapon]).toEqual(['ak47', 'kestrel'])

    w = world()
    gun(w.state, 'ak47', 1, { mag: 0, reserve: 0 })
    w.state.pickups.push({ id: w.state.nextPickupId++, pos: [50, 0, 50], dropTick: w.state.tick })
    w.state.player.reserve = [1000, 1000, 1000] // the crate has nothing for the old guns: it waits for the take
    w.tick(1, { buttons: ['interact'] })
    expect([w.state.player.weapon, w.state.player.reserve[0], w.state.pickups]).toEqual(['ak47', 500, []])
  })

  it('one gun_pickup event per take, with actorId, weapon and pos; none for a drop, an expiry or the gun put down', () => {
    const w = world()
    killNext(w.state, soldier(w, 20, 2))
    w.tick(1)
    w.tick(GUN_DROPS.lifeTicks)
    expect([w.state.guns, takes(w)]).toEqual([[], []])
    const g = gun(w.state)
    w.tick(1, { buttons: ['interact'] })
    expect(takes(w)).toEqual([{ type: 'gun_pickup', tick: w.state.tick, actorId: 1, weapon: 'ak47', pos: g.pos }])
  })
})
