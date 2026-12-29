import { describe, expect, it } from 'vitest'
import { addEnemy, arena, pitchAt, sim } from '../testing/helpers'
import { launchMissile } from './missiles'
import { type Actor, type SimEvent, type SimState, equip } from './state'
import { step } from './step'
import { AMMO, GUNS, PICKUPS, ticks } from './tuning'

type World = ReturnType<typeof sim>
const crate = (s: SimState, pos: [number, number, number], dropTick = s.tick): void => {
  s.pickups.push({ id: s.nextPickupId++, pos, dropTick })
}
/** Kills a bot in the next step without a shot: dead, with the death tick of that step (the step adds 1 to the tick first). */
const killNext = (s: SimState, bot: Actor): void => {
  bot.hp = 0
  bot.alive = false
  bot.deathTick = s.tick + 1
}
const pickupEvents = (w: World): SimEvent[] => w.events.filter((e) => e.type === 'pickup')
/** A world whose player stands at (50, 0, 50) with Kestrel, Hornet and P-10 and every reserve full. */
const world = (): World => sim(arena())

describe('ammo pickups: drops (BL-132 rules 1, 2, 5)', () => {
  it('an enemy-team bot killed by the player leaves one crate at its feet in the tick of its death, with a numeric id and dropTick equal to that tick', () => {
    const w = world()
    const enemy = addEnemy(w, 10)
    enemy.hp = 1
    let killTick = 0
    for (let i = 0; i < 120 && killTick === 0; i++) {
      w.tick(1, { buttons: ['fire'], pitch: pitchAt(10, 1.2) })
      killTick = w.events.find((e) => e.type === 'kill')?.tick ?? 0
    }
    expect(killTick).toBeGreaterThan(0)
    expect(w.state.pickups).toEqual([{ id: 1, pos: [50, 0, 40], dropTick: killTick }])
    expect(typeof w.state.pickups[0]!.id).toBe('number')
    expect(w.state.tick).toBe(killTick)
  })

  it("a bot of the player's team, the bodyguard (a link kill included), the player and a bot that dies by its own hand drop no crate; an enemy killed by a teammate's Petrel missile or by any other death drops one", () => {
    // a friendly bot
    let w = world()
    const mate = addEnemy(w, 10, 2, 'A')
    killNext(w.state, mate)
    w.tick(1)
    expect(w.state.pickups).toEqual([])
    // the bodyguard dies by the link when the player dies
    w = world()
    const guard = addEnemy(w, 3, 2, 'A')
    guard.guardOf = w.state.player.id
    w.state.player.hp = 0
    w.state.player.alive = false
    w.state.player.deathTick = w.state.tick + 1
    w.tick(1)
    expect(w.events.some((e) => e.type === 'kill' && e.weapon === 'link' && e.targetId === guard.id)).toBe(true)
    expect(w.state.pickups).toEqual([])
    // a bot that dies by its own hand: its own Petrel missile, fired at its feet, kills it through the real step and damage path
    w = world()
    const own = addEnemy(w, 10)
    own.hp = 1
    launchMissile(w.state, own, [own.pos[0], own.pos[1] + 1.5, own.pos[2]], [0, -1, 0])
    w.tick(30)
    expect(own.alive).toBe(false)
    expect(w.events.some((e) => e.type === 'kill' && e.actorId === own.id && e.targetId === own.id)).toBe(true)
    expect(w.state.pickups).toEqual([])
    // an enemy killed by a teammate bot's Petrel missile (the real step and damage path; the sim has no drones) drops one
    w = world()
    const owner = addEnemy(w, 30, 2, 'A')
    const victim = addEnemy(w, 10, 3)
    victim.hp = 1
    launchMissile(w.state, owner, [victim.pos[0], victim.pos[1] + 1.5, victim.pos[2]], [0, -1, 0])
    w.tick(30)
    expect(w.events.some((e) => e.type === 'kill' && e.actorId === owner.id && e.targetId === victim.id)).toBe(true)
    expect(w.state.pickups).toHaveLength(1)
    expect(w.state.pickups[0]!.pos[2]).toBe(victim.pos[2])
    // any other death of an enemy in a tick, with no shooter named, takes the same path
    w = world()
    const e2 = addEnemy(w, 10)
    killNext(w.state, e2)
    w.tick(1)
    expect(w.state.pickups).toHaveLength(1)
  })

  it('a bot that dies in the air leaves its crate there and the crate never falls', () => {
    const w = world()
    const e = addEnemy(w, 10)
    e.pos = [50, 3.0, 40]
    killNext(w.state, e)
    w.tick(1)
    expect(w.state.pickups[0]!.pos).toEqual([50, 3.0, 40])
    w.tick(300)
    expect(w.state.pickups[0]!.pos).toEqual([50, 3.0, 40])
  })

  it('several enemy bots dying in one tick drop in ascending actor id with ascending crate ids; a drop moves no projectile or drone id', () => {
    const w = world()
    const ids = [7, 4, 9]
    const bots = ids.map((id, i) => addEnemy(w, 10 + i * 3, id))
    for (const b of bots) killNext(w.state, b)
    const nextId = w.state.nextId
    w.tick(1)
    expect(w.state.pickups.map((c) => c.id)).toEqual([1, 2, 3])
    expect(w.state.pickups.map((c) => c.pos[2])).toEqual([bots[1]!, bots[0]!, bots[2]!].map((b) => b.pos[2]))
    expect(w.state.nextPickupId).toBe(4)
    expect(w.state.nextId).toBe(nextId)
  })
})

describe('ammo pickups: the cap per map, crateMax (BL-134 rule 6)', () => {
  /** `n` enemy bots in a row 15 m from the player (out of reach of every crate), ids 2 to n + 1. */
  const row = (w: World, n: number): Actor[] => Array.from({ length: n }, (_, i) => addEnemy(w, 15 + i * 0.001, 2 + i)).map((b, i) => ((b.pos = [2 + (i % 40) * 2.3, 0, 5 + Math.floor(i / 40) * 3]), b))
  it('a map with crateMax 16 holds 16 crates and drops the oldest at the 17th; a map without the field holds 8 (Saltworks and Longshore)', () => {
    const big = arena()
    big.crateMax = 16
    for (const [map, cap] of [[big, 16], [arena(), 8]] as const) {
      const w = sim(map)
      const bots = row(w, cap + 1)
      for (const b of bots) {
        killNext(w.state, b)
        w.tick(1)
      }
      expect(w.state.pickups).toHaveLength(cap)
      expect(w.state.pickups.map((c) => c.id)).toEqual(Array.from({ length: cap }, (_, i) => i + 2)) // crate 1, the oldest, is gone
    }
  })
  it('20 crates created in one tick at crateMax 16 leave 16 crates and the first 4 of them are the ones deleted', () => {
    const map = arena()
    map.crateMax = 16
    const w = sim(map)
    const bots = row(w, 20)
    for (const b of bots) killNext(w.state, b)
    w.tick(1)
    expect(w.state.pickups.map((c) => c.id)).toEqual(Array.from({ length: 16 }, (_, i) => i + 5))
    expect(w.state.nextPickupId).toBe(21)
  })
})

describe('ammo pickups: taking one (BL-132 rules 4, 5, 7)', () => {
  it('the player takes a crate at 1.19 m and at exactly 1.2 m ("at most 1.2") and not at 1.21 m, and the distance is 3D', () => {
    const taken = (pos: [number, number, number]): boolean => {
      const w = world()
      w.state.player.reserve = [0, 0, 0]
      crate(w.state, pos)
      w.tick(1)
      const took = w.state.pickups.length === 0
      expect(w.state.player.reserve.some((r) => r > 0), 'the reserve grew exactly when the crate went').toBe(took)
      expect(pickupEvents(w), 'one pickup event exactly when the crate went').toHaveLength(took ? 1 : 0)
      return took
    }
    expect(50 - (50 - 1.2)).toBeGreaterThan(PICKUPS.radius) // the float error that an exact comparison would trip on: 1.2000000000000028
    expect(taken([50, 0, 50 - 1.2])).toBe(true)
    expect(taken([50, 0, 50 - 1.19])).toBe(true)
    expect(taken([50, 0, 50 - 1.21])).toBe(false)
    expect(taken([50, 1.0, 50 - 1.0])).toBe(false) // 1.0 m away on the ground plane and 1.0 m above the feet: 1.41 m
    expect(taken([50, 0.5, 50 - 1.0])).toBe(true) // 1.12 m in 3D
  })

  it('a taken crate adds 500 rounds of reserve to each of the three guns, no matter what gun, also above the starting reserve (BL-132 amended 2026-12-18), and the event holds what was added', () => {
    const w = world()
    const p = w.state.player // Kestrel, Hornet, P-10
    const [g0, g1] = [GUNS.kestrel!, GUNS.hornet!]
    p.reserve = [g0.reserve - 10, g1.reserve, 0] // below the starting reserve, at it, empty
    const mags = [p.mag, p.mags[1], p.mags[2]]
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve).toEqual([g0.reserve - 10 + 500, g1.reserve + 500, 500])
    expect([p.mag, p.mags[1], p.mags[2]], 'the magazines do not change').toEqual(mags)
    expect(pickupEvents(w)).toHaveLength(1)
    expect(pickupEvents(w)[0]).toMatchObject({ type: 'pickup', actorId: 1, pos: [50, 0, 50], gained: [500, 500, 500] })
  })

  it('a reserve stops at the ceiling of 1,000 rounds: a crate that would pass it gives only the remainder, and a crate at the ceiling is not taken and stays', () => {
    const w = world()
    const p = w.state.player
    p.reserve = [AMMO.reserveCeiling - 7, AMMO.reserveCeiling - 30, AMMO.reserveCeiling]
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve).toEqual([AMMO.reserveCeiling, AMMO.reserveCeiling, AMMO.reserveCeiling])
    expect(pickupEvents(w)[0]!.gained).toEqual([7, 30, 0])
    crate(w.state, [50, 0, 50])
    w.tick(3)
    expect(w.state.pickups).toHaveLength(1) // all three at the ceiling: the crate stays
    expect(pickupEvents(w)).toHaveLength(1)
    expect(p.reserve).toEqual([1000, 1000, 1000])
  })

  it('the examples of the spec: Kestrel 90 gives 590, then 1,000 (+410); Hailstone 200 gives 700; Petrel 4 gives 504; Breaker-12 24 gives 524', () => {
    const w = world()
    const p = w.state.player
    p.reserve[0] = 90
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(590)
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(1000) // two crates from a full starting reserve reach the ceiling
    expect(pickupEvents(w)[1]!.gained![0]).toBe(410)
    equip(p, 'hailstone', 'p10', null)
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(700)
    equip(p, 'petrel', 'p10', null)
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(504)
    equip(p, 'breaker12', 'p10', null)
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(524)
  })

  it('every gun id in GUNS gets 500 from a crate on a fresh life: reserve = min(GUNS[id].reserve + 500, 1000)', () => {
    const ids = Object.keys(GUNS)
    expect(ids.length).toBeGreaterThanOrEqual(18)
    for (const id of ids) {
      const w = world()
      const p = w.state.player
      equip(p, id, 'p10', null) // the gun in slot 0, a full reserve as at a new life
      expect(p.reserve[0], id).toBe(GUNS[id]!.reserve)
      crate(w.state, [50, 0, 50])
      w.tick(1)
      expect(p.reserve[0], id).toBe(Math.min(GUNS[id]!.reserve + 500, 1000))
      expect(pickupEvents(w)[0]!.gained![0], id).toBe(p.reserve[0]! - GUNS[id]!.reserve)
    }
  })

  it('a crate is taken while at least one gun can take rounds: gained [500, 0, 0] when the other two are at 1,000', () => {
    const w = world()
    w.state.player.reserve = [0, 1000, 1000]
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(pickupEvents(w)[0]!.gained).toEqual([500, 0, 0])
    expect(w.state.pickups).toHaveLength(0)
  })

  it('a null second gun is skipped and the Extended mag does not change the amount', () => {
    const w = world()
    const p = w.state.player
    equip(p, 'kestrel', 'p10', null)
    p.attachment = 'extmag'
    p.reserve = [0, 0, 0]
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve).toEqual([500, 0, 500])
    expect(pickupEvents(w)[0]!.gained).toEqual([500, 0, 500])
  })

  it('the crate stays when every gun is at the ceiling, and is taken in the next tick after a reload has used some reserve', () => {
    const w = world()
    w.state.player.reserve = [AMMO.reserveCeiling, AMMO.reserveCeiling, AMMO.reserveCeiling]
    crate(w.state, [50, 0, 50])
    w.tick(3)
    expect(w.state.pickups).toHaveLength(1)
    expect(pickupEvents(w)).toHaveLength(0)
    w.state.player.reserve[2] -= 5
    w.tick(1)
    expect(w.state.pickups).toHaveLength(0)
    expect(pickupEvents(w)).toHaveLength(1)
    expect(pickupEvents(w)[0]!.gained).toEqual([0, 0, 5])
  })

  it('two crates in reach are taken oldest first, each only if it adds a round, one event per crate taken', () => {
    const w = world()
    const p = w.state.player
    p.reserve = [AMMO.reserveCeiling - 1, AMMO.reserveCeiling, AMMO.reserveCeiling]
    crate(w.state, [50.5, 0, 50])
    crate(w.state, [49.5, 0, 50])
    w.tick(1)
    expect(pickupEvents(w)).toHaveLength(1) // the first adds one round, then everything is at its cap
    expect(pickupEvents(w)[0]).toMatchObject({ pos: [50.5, 0, 50], gained: [1, 0, 0] })
    expect(w.state.pickups.map((c) => c.id)).toEqual([2])
    p.reserve = [0, 0, 0]
    w.tick(1)
    expect(pickupEvents(w)).toHaveLength(2)
    expect(pickupEvents(w)[1]).toMatchObject({ type: 'pickup', tick: w.state.tick, actorId: 1, pos: [49.5, 0, 50] })
    expect(pickupEvents(w)[1]!.gained).toHaveLength(3)
  })

  it('a dead player takes no crate; a player inside the spawn shield takes one', () => {
    let w = world()
    w.state.player.reserve = [0, 0, 0]
    w.state.player.hp = 0
    w.state.player.alive = false
    w.state.player.deathTick = 1e9 // died long enough ago for nothing to respawn it in the next tick
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(w.state.pickups).toHaveLength(1)
    w = world()
    w.state.player.reserve = [0, 0, 0]
    w.state.player.protectedUntil = w.state.tick + 100
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(w.state.pickups).toHaveLength(0)
  })

  it('nothing is taken outside the live phase', () => {
    const w = world()
    w.state.player.reserve = [0, 0, 0]
    w.state.phase = 'paused'
    crate(w.state, [50, 0, 50])
    w.tick(5)
    expect(w.state.pickups).toHaveLength(1)
    expect(w.state.player.reserve).toEqual([0, 0, 0])
  })

  it('a crate is never taken in its drop tick: the player standing on the dying bot takes the crate one tick later', () => {
    const w = world()
    w.state.player.reserve = [0, 0, 0]
    const e = addEnemy(w, 0.5)
    killNext(w.state, e)
    w.tick(1)
    expect(w.state.pickups).toHaveLength(1)
    expect(pickupEvents(w)).toHaveLength(0)
    w.tick(1)
    expect(w.state.pickups).toHaveLength(0)
    expect(pickupEvents(w)).toHaveLength(1)
  })
})

describe('ammo pickups: life and caps (BL-132 rules 3, 6)', () => {
  it('a crate lives 1,800 ticks: present after the step of D + 1,799 and gone after D + 1,800', () => {
    const w = world()
    const D = w.state.tick + 1
    crate(w.state, [10, 0, 10], D)
    while (w.state.tick < D + 1799) w.tick(1)
    expect(w.state.tick).toBe(D + 1799)
    expect(w.state.pickups).toHaveLength(1)
    w.tick(1)
    expect(w.state.tick).toBe(D + PICKUPS.lifeTicks)
    expect(w.state.pickups).toHaveLength(0)
  })

  it('a crate that expires at D + 1,800 cannot be taken in that tick', () => {
    const w = world()
    const D = w.state.tick + 1
    w.state.player.reserve = [AMMO.reserveCeiling, AMMO.reserveCeiling, AMMO.reserveCeiling]
    crate(w.state, [50, 0, 50], D) // under the player, who is at the ceiling
    while (w.state.tick < D + 1799) w.tick(1)
    expect(w.state.pickups).toHaveLength(1)
    w.state.player.reserve = [0, 0, 0] // lowered after tick D + 1,799
    w.tick(1)
    expect(w.state.pickups).toHaveLength(0)
    expect(pickupEvents(w)).toHaveLength(0)
    expect(w.state.player.reserve).toEqual([0, 0, 0])
  })

  it('at most 8 crates exist: the 9th drop removes the oldest and the other seven keep their order, also when several drop in one tick', () => {
    const w = world()
    for (let i = 0; i < 8; i++) crate(w.state, [10 + i, 0, 10], 1)
    const bots = [addEnemy(w, 10, 20), addEnemy(w, 12, 21)]
    for (const b of bots) killNext(w.state, b)
    w.tick(1)
    expect(w.state.pickups.map((c) => c.id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
    expect(w.state.pickups).toHaveLength(PICKUPS.max)
  })

  it('bots and the bodyguard ignore crates', () => {
    const w = world()
    const bot = addEnemy(w, 10)
    bot.reserve = [0, 0, 0]
    const guard = addEnemy(w, 12, 3, 'A')
    guard.guardOf = 1
    guard.reserve = [0, 0, 0]
    equip(bot, 'kestrel', 'p10')
    equip(guard, 'kestrel', 'p10')
    bot.reserve = [0, 0, 0]
    guard.reserve = [0, 0, 0]
    crate(w.state, [bot.pos[0], 0, bot.pos[2]])
    crate(w.state, [guard.pos[0], 0, guard.pos[2]])
    w.tick(5)
    expect(w.state.pickups).toHaveLength(2)
    expect(bot.reserve).toEqual([0, 0, 0])
    expect(guard.reserve).toEqual([0, 0, 0])
    expect(pickupEvents(w)).toEqual([])
    // the player now stands where the bot and a crate are: only the player takes it, the bot beside it does not, the guard's crate stays
    const p = w.state.player
    p.reserve = [0, 0, 0]
    p.pos = [bot.pos[0], 0, bot.pos[2]]
    w.tick(1)
    expect(w.state.pickups).toHaveLength(1)
    expect(pickupEvents(w).map((e) => e.actorId)).toEqual([p.id])
    expect(p.reserve[0]).toBeGreaterThan(0)
    expect(bot.reserve).toEqual([0, 0, 0])
    expect(guard.reserve).toEqual([0, 0, 0])
  })
})

describe('ammo pickups: determinism (BL-132 rule 2)', () => {
  it('a state with crates steps the same after a JSON round trip', () => {
    const w = world()
    crate(w.state, [10, 0, 10], 0)
    const copy: SimState = JSON.parse(JSON.stringify(w.state))
    const events = step(w.state, {}, w.map)
    expect(step(copy, {}, w.map)).toEqual(events)
    expect(copy).toEqual(w.state)
  })
})

describe('the free refill of a dry gun (BL-133)', () => {
  const refills = (w: World): SimEvent[] => w.events.filter((e) => e.type === 'refill')
  const wait = ticks(AMMO.refillSeconds)

  it('AMMO is { refillSeconds 20, reserveCeiling 1000, crateRounds 500 } and 20 s are 1,200 ticks', () => {
    expect(AMMO).toEqual({ refillSeconds: 20, reserveCeiling: 1000, crateRounds: 500 })
    expect(wait).toBe(1200)
  })

  it('a gun with magazine 0 and reserve 0 is full exactly 1,200 ticks after the tick it is first seen dry, not 1,199', () => {
    const w = world()
    const p = w.state.player
    p.mag = 0
    p.reserve[0] = 0
    w.tick(1) // the tick it is seen dry: the timer starts
    expect(p.refill[0]).toBe(wait)
    w.tick(wait - 1)
    expect(p.mag, 'not yet at 1,199 ticks').toBe(0)
    expect(refills(w)).toHaveLength(0)
    w.tick(1)
    expect(p.mag).toBe(GUNS.kestrel!.mag)
    expect(p.reserve[0]).toBe(GUNS.kestrel!.reserve)
    expect(p.refill[0]).toBe(0)
    expect(refills(w)).toEqual([{ type: 'refill', tick: w.state.tick, actorId: p.id, weapon: 'kestrel' }])
  })

  it('a crate that gives the dry gun a round before the end cancels the timer', () => {
    const w = world()
    const p = w.state.player
    p.mag = 0
    p.reserve[0] = 0
    w.tick(600)
    expect(p.refill[0]).toBeGreaterThan(0)
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve[0]).toBe(AMMO.crateRounds)
    expect(p.refill[0]).toBe(0)
    w.tick(wait + 100)
    expect(refills(w)).toHaveLength(0)
    expect(p.mag).toBe(0) // no refill came; the crate's rounds sit in the reserve
  })

  it('two guns count independently, the stowed one too, and the refill puts back its magazine and its starting reserve', () => {
    const w = world()
    const p = w.state.player // slot 0 in hand: Kestrel; slot 2: P-10
    p.mag = 0
    p.reserve[0] = 0
    w.tick(300)
    p.mags[2] = 0
    p.reserve[2] = 0
    w.tick(wait - 300 + 1) // tick 1,201: 1,200 ticks after the first gun was seen dry (tick 1); the second one was seen at tick 301
    expect(refills(w).map((e) => e.weapon)).toEqual(['kestrel'])
    expect(p.mags[2]).toBe(0)
    w.tick(300)
    expect(refills(w).map((e) => e.weapon)).toEqual(['kestrel', 'p10'])
    expect(p.mags[2]).toBe(GUNS.p10!.mag)
    expect(p.reserve[2]).toBe(GUNS.p10!.reserve)
  })

  it('a gun with magazine 0 and reserve above 0 never starts a timer', () => {
    const w = world()
    const p = w.state.player
    p.mag = 0
    p.reserve[0] = 10
    w.tick(wait + 100)
    expect(p.refill).toEqual([0, 0, 0])
    expect(refills(w)).toHaveLength(0)
    p.mag = 5 // rounds in the magazine and none in the reserve: not dry either
    p.reserve[0] = 0
    w.tick(wait + 100)
    expect(p.refill).toEqual([0, 0, 0])
    expect(refills(w)).toHaveLength(0)
  })

  it('a bot with no round has no timer and gets no refill event', () => {
    const w = world()
    const bot = addEnemy(w, 30)
    bot.mag = 0
    bot.reserve = [0, 0, 0]
    bot.mags = [0, 0, 0]
    w.tick(wait + 100)
    expect(bot.refill).toEqual([0, 0, 0])
    expect(refills(w).some((e) => e.actorId === bot.id)).toBe(false)
  })

  it('death and respawn reset the timers: the new life starts full with no timer', () => {
    const w = world()
    const p = w.state.player
    p.mag = 0
    p.reserve[0] = 0
    w.tick(100)
    expect(p.refill[0]).toBe(wait - 99)
    p.hp = 0
    p.alive = false
    p.deathTick = w.state.tick + 1
    for (let i = 0; i < 600 && !p.alive; i++) w.tick(1)
    expect(p.alive).toBe(true)
    expect(p.refill).toEqual([0, 0, 0])
    expect(p.mag).toBe(GUNS.kestrel!.mag)
    expect(p.reserve[0]).toBe(GUNS.kestrel!.reserve)
    expect(refills(w)).toHaveLength(0)
  })

  it('the timer is plain data: a state with a running timer survives a JSON round trip and steps the same', () => {
    const w = world()
    w.state.player.mag = 0
    w.state.player.reserve[0] = 0
    w.tick(10)
    const copy: SimState = JSON.parse(JSON.stringify(w.state))
    expect(copy).toEqual(w.state)
    expect(copy.player.refill[0]).toBe(wait - 9)
    const events = step(w.state, {}, w.map)
    expect(step(copy, {}, w.map)).toEqual(events)
    expect(copy).toEqual(w.state)
  })
})

describe('a pistol-only loadout (BL-192 rule 6, BL-132)', () => {
  it('a crate taken with a pistol-only loadout refills slot 0 only and gained is [n, 0, 0]', () => {
    const w = world()
    const p = w.state.player
    equip(p, 'p10', null)
    p.reserve = [10, 0, 0]
    crate(w.state, [50, 0, 50])
    w.tick(1)
    expect(p.reserve).toEqual([510, 0, 0])
    expect(pickupEvents(w)[0]!.gained).toEqual([500, 0, 0])
  })
})
