import { describe, expect, it } from 'vitest'
import { saltworks } from '../map/saltworks'
import { addEnemy, arena, botWorld, pitchAt, sim } from '../testing/helpers'
import { applyShotHit, blast, falloffDamage, gunDamage, linkDeath, regenerate, traceShot, zoneAtHeight, type Zone } from './damage'
import { respawn } from './match'
import { raycastBoxes, segmentClear } from './raycast'
import { type Actor, type SimEvent, allActors, createActor, equip } from './state'
import { ARMOUR, BODY, FRAG, GUNS, HEALTH, MISSILE, ZONE_MULTIPLIER, ticks } from './tuning'

describe('damage falloff (BL-19)', () => {
  it('Kestrel damage is 30 at 25 m, 22 at 45 m, 22 at 80 m', () => {
    const k = GUNS.kestrel!
    expect(falloffDamage('kestrel', 0)).toBe(k.damageNear)
    expect(falloffDamage('kestrel', k.rangeNear)).toBe(k.damageNear)
    expect(falloffDamage('kestrel', k.rangeFar)).toBe(k.damageFar)
    expect(falloffDamage('kestrel', 80)).toBe(k.damageFar)
  })
  it('falloff is linear and monotonic between near and far', () => {
    const k = GUNS.kestrel!
    let prev = Infinity
    for (let d = k.rangeNear; d <= k.rangeFar; d += 1) {
      const v = falloffDamage('kestrel', d)
      expect(v).toBeLessThanOrEqual(prev)
      prev = v
    }
    expect(falloffDamage('kestrel', (k.rangeNear + k.rangeFar) / 2)).toBeCloseTo((k.damageNear + k.damageFar) / 2, 12)
  })
  it('P-10 falls from 34 at 10 m to 25 at 20 m', () => {
    expect(falloffDamage('p10', 10)).toBe(GUNS.p10!.damageNear)
    expect(falloffDamage('p10', 20)).toBe(GUNS.p10!.damageFar)
  })
  it('Longwatch damage is 103 at every range (BL-176; 100 before)', () => {
    for (const d of [0, 5, 30, 100, 400]) expect(falloffDamage('longwatch', d)).toBe(103)
  })
})

describe('hit zones (BL-20)', () => {
  it('Kestrel close: head 120, body 30, limb 22.5 (BL-20)', () => {
    expect(gunDamage('kestrel', 5, 'head')).toBe(120)
    expect(gunDamage('kestrel', 5, 'body')).toBe(30)
    expect(gunDamage('kestrel', 5, 'limb')).toBeCloseTo(22.5, 12)
  })
  it("every gun's head multiplier is 4, body 1 and limb 0.75; ZONE_MULTIPLIER has no sniper entry (BL-20)", () => {
    expect(ZONE_MULTIPLIER).toEqual({ head: 4, body: 1, limb: 0.75 })
    expect('headSniper' in ZONE_MULTIPLIER).toBe(false)
    for (const id of Object.keys(GUNS)) {
      const base = falloffDamage(id, 5)
      expect(gunDamage(id, 5, 'head')).toBeCloseTo(base * 4, 9)
      expect(gunDamage(id, 5, 'body')).toBeCloseTo(base, 9)
      expect(gunDamage(id, 5, 'limb')).toBeCloseTo(base * 0.75, 9)
    }
    expect(gunDamage('longwatch', 5, 'head')).toBe(412)
    expect(gunDamage('longwatch', 5, 'limb')).toBeCloseTo(77.25, 12) // a limb hit does not kill
  })
  it('AK-47 close: head 200, body 50, limb 37.5; at 50 m and beyond head 152, body 38, limb 28.5; one head hit kills an unarmoured actor at 5 m, 50 m and 80 m (BL-20, BL-176)', () => {
    expect([gunDamage('ak47', 5, 'head'), gunDamage('ak47', 5, 'body'), gunDamage('ak47', 5, 'limb')]).toEqual([200, 50, 37.5])
    for (const d of [50, 80]) expect([gunDamage('ak47', d, 'head'), gunDamage('ak47', d, 'body'), gunDamage('ak47', d, 'limb')]).toEqual([152, 38, 28.5])
    for (const d of [5, 50, 80]) expect(gunDamage('ak47', d, 'head')).toBeGreaterThanOrEqual(HEALTH.max)
  })
  it('a close head hit with the Hornet (100), Wren (120), Harrier (192), Gannet (136), Hailstone (332), P-10 (136) and Longwatch (412) kills an unarmoured 100 HP actor in one hit (BL-20)', () => {
    const heads: Record<string, number> = { hornet: 100, wren: 120, harrier: 192, gannet: 136, hailstone: 332, p10: 136, longwatch: 412 }
    for (const [id, dmg] of Object.entries(heads)) {
      expect(gunDamage(id, 0, 'head')).toBeCloseTo(dmg, 9)
      expect(gunDamage(id, 0, 'head')).toBeGreaterThanOrEqual(HEALTH.max)
    }
  })
  it('zone boundaries: a ray at y 1.56 m is head, 1.0 m body, 0.8 m limb (standing)', () => {
    const a = { stance: 'stand' as const }
    expect(zoneAtHeight(a, 1.56)).toBe('head')
    expect(zoneAtHeight(a, 1.0)).toBe('body')
    expect(zoneAtHeight(a, 0.8)).toBe('limb')
    expect(zoneAtHeight(a, BODY.standHeight - BODY.headZone)).toBe('head')
    expect(zoneAtHeight(a, BODY.limbZoneStand)).toBe('body')
  })
  it('crouch hitbox changes zone heights', () => {
    const c = { stance: 'crouch' as const }
    expect(zoneAtHeight(c, 1.1)).toBe('head') // top 0.25 m of 1.2 m
    expect(zoneAtHeight(c, 0.8)).toBe('body') // standing, 0.8 m is a limb
    expect(zoneAtHeight(c, 0.5)).toBe('limb')
    expect(zoneAtHeight({ stance: 'slide' }, 0.5)).toBe('limb')
  })
  it('a real shot reports the zone of the height it hit, and the damage of that zone', () => {
    for (const [height, zone] of [[1.7, 'head'], [1.2, 'body'], [0.4, 'limb']] as const) {
      const s = sim(arena())
      addEnemy(s, 5)
      s.state.player.adsT = 1
      s.tick(1, { buttons: ['ads', 'fire'], pitch: pitchAt(5, height) })
      const hit = s.events.find((e) => e.type === 'hit')!
      expect(hit.zone).toBe(zone)
      expect(hit.damage).toBeCloseTo(gunDamage('kestrel', 4.7, zone), 9)
    }
  })
})

describe('bullets and actors (BL-8, BL-15)', () => {
  const eye = (z: number) => [50, BODY.eyeStand, z] as [number, number, number]
  const north = [0, 0, -1] as [number, number, number]

  it('a wall between shooter and target blocks the hit', () => {
    const s = sim(arena([{ min: [45, 0, 40], max: [55, 5, 41] }]))
    const foe = addEnemy(s, 20)
    const hit = traceShot(s.state.player, eye(50), north, [s.state.player, foe], s.map)!
    expect(hit.target).toBeNull()
    expect(hit.t).toBeCloseTo(9, 9)
    expect(hit.normal).toEqual([0, 0, 1])
  })
  it("a bullet passes through a teammate's box and hits the enemy behind", () => {
    const s = sim(arena())
    const mate = addEnemy(s, 5, 2, 'A')
    const foe = addEnemy(s, 15, 3, 'B')
    const hit = traceShot(s.state.player, eye(50), north, [s.state.player, mate, foe], s.map)!
    expect(hit.target?.id).toBe(foe.id)
    expect(hit.t).toBeCloseTo(14.7, 9)
  })
  it('a dead actor does not block bullets', () => {
    const s = sim(arena())
    const corpse = addEnemy(s, 5, 2, 'B')
    const foe = addEnemy(s, 15, 3, 'B')
    corpse.alive = false
    const hit = traceShot(s.state.player, eye(50), north, [s.state.player, corpse, foe], s.map)!
    expect(hit.target?.id).toBe(foe.id)
  })
  it('an enemy in front blocks the one behind it', () => {
    const s = sim(arena())
    const near = addEnemy(s, 5, 2, 'B')
    const far = addEnemy(s, 15, 3, 'B')
    expect(traceShot(s.state.player, eye(50), north, [s.state.player, near, far], s.map)!.target?.id).toBe(near.id)
  })
  it('the shooter never hits itself', () => {
    const s = sim(arena())
    expect(traceShot(s.state.player, eye(50), north, [s.state.player], s.map)).toBeNull()
  })
  it('a shot at a wall emits a hit with pos and normal and no target or zone', () => {
    const s = sim(arena([{ min: [20, 0, 29], max: [80, 20, 30] }]))
    s.tick(1, { buttons: ['fire'] })
    const hit = s.events.find((e) => e.type === 'hit')!
    expect(hit.targetId).toBeUndefined()
    expect(hit.zone).toBeUndefined()
    expect(hit.normal).toEqual([0, 0, 1])
    expect(hit.pos![2]).toBeCloseTo(30, 9)
  })
})

describe('health and regeneration (BL-21)', () => {
  const hurt = (hp: number) => {
    const s = sim(arena())
    s.state.player.hp = hp
    s.state.player.lastDamageTick = 100
    s.state.tick = 100
    return s.state
  }
  const at = (state: ReturnType<typeof hurt>, ticksAfterHit: number) => {
    state.tick = 100 + ticksAfterHit
    regenerate(state, state.player)
  }
  it('a player has 100 HP and dies at HP <= 0', () => {
    const s = sim(arena())
    expect(s.state.player.hp).toBe(HEALTH.max)
  })
  it('no regen at 3.9 s after a hit', () => {
    const state = hurt(50)
    at(state, ticks(3.9))
    expect(state.player.hp).toBe(50)
  })
  it('regen starts at 4.0 s', () => {
    const state = hurt(50)
    at(state, ticks(4))
    expect(state.player.hp).toBeGreaterThan(50)
  })
  it('from 1 HP, health is 100 within 2.0 s of regen start', () => {
    const state = hurt(1)
    for (let t = ticks(HEALTH.regenDelay); t < ticks(HEALTH.regenDelay) + ticks(HEALTH.regenFull); t++) at(state, t)
    expect(state.player.hp).toBe(HEALTH.max)
  })
  it('a new hit during regen resets the 4 s timer', () => {
    const state = hurt(50)
    at(state, ticks(5))
    const mid = state.player.hp
    expect(mid).toBeGreaterThan(50)
    state.player.lastDamageTick = state.tick // hit again
    state.player.hp = mid - 10
    state.tick += ticks(3.9)
    regenerate(state, state.player)
    expect(state.player.hp).toBe(mid - 10)
    state.tick += ticks(0.1)
    regenerate(state, state.player)
    expect(state.player.hp).toBeGreaterThan(mid - 10)
  })
  it('a dead actor does not regenerate, and a full one stays at 100', () => {
    const state = hurt(0)
    state.player.alive = false
    at(state, 1000)
    expect(state.player.hp).toBe(0)
    const full = hurt(100)
    at(full, 1000)
    expect(full.player.hp).toBe(100)
  })
  it('regeneration runs inside step for every actor', () => {
    const s = sim(arena())
    const foe = addEnemy(s, 30)
    foe.hp = 40
    foe.lastDamageTick = 0
    s.tick(ticks(4) + 10, {})
    expect(foe.hp).toBeGreaterThan(40)
  })
})

describe('time to kill (C12) follows the gun tuning', () => {
  /** Ticks from the first hit to the kill with every shot a body hit at 5 m. */
  function ttk(gun: string): { ticks: number; hits: number } {
    const s = sim(arena())
    equip(s.state.player, gun, 'p10')
    const foe = addEnemy(s, 5)
    s.state.player.adsT = 1
    const hold = { buttons: ['ads' as const, 'fire' as const], pitch: pitchAt(5, 1.2) }
    for (let i = 0; i < 400 && foe.alive; i++) {
      // semi-auto guns need a release between presses
      if (GUNS[gun]!.rpm === 0 && i % 9 !== 0) s.tick(1, { ...hold, buttons: ['ads'] })
      else s.tick(1, hold)
    }
    const hits = s.events.filter((e) => e.type === 'hit')
    const kill = s.events.find((e) => e.type === 'kill')!
    return { ticks: kill.tick - hits[0]!.tick, hits: hits.length }
  }
  it.each([
    ['kestrel', 4, 15],
    ['hornet', 4, 12],
    ['p10', 3, 18],
  ])('%s kills in %i body hits over %i ticks (+-1)', (gun, hits, expected) => {
    const r = ttk(gun)
    expect(r.hits).toBe(hits)
    expect(Math.abs(r.ticks - expected)).toBeLessThanOrEqual(1)
  })
  it('a kill emits hit then kill, and credits the shooter', () => {
    const s = sim(arena())
    const foe = addEnemy(s, 5)
    foe.hp = 20
    s.state.player.adsT = 1
    s.tick(1, { buttons: ['ads', 'fire'], pitch: pitchAt(5, 1.2) })
    expect(s.events.map((e) => e.type)).toEqual(['shot', 'hit', 'kill'])
    expect(foe).toMatchObject({ alive: false, hp: 0, deaths: 1 })
    expect(s.state.player.kills).toBe(1)
    expect(createActor(9, 'A', [0, 0, 0], 0).kills).toBe(0)
  })
})

describe('kill credit and assists (BL-45)', () => {
  /** A world with the player (team A, id 1), a helper (A, id 2) and a victim (B, id 3) with `hp` left. */
  const world = (hp: number) => {
    const s = sim(arena())
    const helper = addEnemy(s, 20, 2, 'A')
    const victim = addEnemy(s, 5, 3, 'B')
    victim.hp = hp
    return { s, helper, victim, state: s.state }
  }
  /** A body hit of `gun` on the victim from `shooter` at the current tick, applied directly. */
  const hit = (state: ReturnType<typeof world>['state'], shooter: Actor, victim: Actor, events: SimEvent[], gun = 'kestrel') =>
    applyShotHit(state, shooter, gun, { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone: 'body' }, events)
  /** Puts a damage record of `amount` from the helper on the victim `age` ticks before now. */
  const damaged = (w: ReturnType<typeof world>, amount: number, age: number) => w.victim.damageLog.push({ from: w.helper.id, tick: w.state.tick - age, amount })

  it('kill credit goes to the shooter of the killing hit', () => {
    const w = world(100)
    w.state.tick = 500
    const events: SimEvent[] = []
    hit(w.state, w.helper, w.victim, events) // 30 damage
    hit(w.state, w.state.player, w.victim, events) // 30
    hit(w.state, w.state.player, w.victim, events) // 30
    hit(w.state, w.state.player, w.victim, events) // 30 -> dead
    const kills = events.filter((e) => e.type === 'kill')
    expect(kills).toHaveLength(1)
    expect(kills[0]).toMatchObject({ actorId: w.state.player.id, targetId: w.victim.id })
    expect(w.state.player.kills).toBe(1)
    expect(w.helper.kills).toBe(0)
    expect(w.victim.deaths).toBe(1)
    expect(w.state.score).toEqual({ A: 1, B: 0 })
  })
  it('a player who dealt damage and did not kill gets one assist', () => {
    const w = world(100)
    w.state.tick = 500
    const events: SimEvent[] = []
    hit(w.state, w.helper, w.victim, events)
    for (let i = 0; i < 3; i++) hit(w.state, w.state.player, w.victim, events)
    expect(w.helper.assists).toBe(1)
    expect(w.state.player.assists).toBe(0) // the killer gets the kill, not an assist
  })
  it('19 damage gives no assist; 20 gives one', () => {
    const w = world(30)
    w.state.tick = 500
    damaged(w, 19, 10)
    hit(w.state, w.state.player, w.victim, [])
    expect(w.helper.assists).toBe(0)
    const v = world(30)
    v.state.tick = 500
    damaged(v, 20, 10)
    hit(v.state, v.state.player, v.victim, [])
    expect(v.helper.assists).toBe(1)
  })
  it('several small hits add up to an assist', () => {
    const w = world(30)
    w.state.tick = 500
    damaged(w, 10, 20)
    damaged(w, 10, 5)
    hit(w.state, w.state.player, w.victim, [])
    expect(w.helper.assists).toBe(1)
  })
  it('damage 300 ticks (5.0 s) before the kill counts; 301 ticks does not', () => {
    const w = world(30)
    w.state.tick = 1000
    damaged(w, 25, 300)
    hit(w.state, w.state.player, w.victim, [])
    expect(w.helper.assists).toBe(1)
    const v = world(30)
    v.state.tick = 1000
    damaged(v, 25, 301)
    hit(v.state, v.state.player, v.victim, [])
    expect(v.helper.assists).toBe(0)
  })
  it('two helpers each get an assist, once, and a kill is never an assist for the killer', () => {
    const w = world(30)
    const second = addEnemy(w.s, 25, 4, 'A')
    w.state.tick = 500
    damaged(w, 25, 30)
    w.victim.damageLog.push({ from: second.id, tick: 480, amount: 40 })
    hit(w.state, w.state.player, w.victim, [])
    expect([w.helper.assists, second.assists, w.state.player.assists]).toEqual([1, 1, 0])
  })
  it('the victim\'s own damage to itself (a blast on its owner) is never an assist for the victim', () => {
    const w = world(30)
    w.state.tick = 500
    w.victim.damageLog.push({ from: w.victim.id, tick: 490, amount: 57 })
    hit(w.state, w.state.player, w.victim, [])
    expect(w.victim.assists).toBe(0)
  })
  it('a teammate\'s shot does no damage', () => {
    const s = sim(arena())
    const mate = addEnemy(s, 5, 2, 'A')
    s.tick(30, { buttons: ['fire'] })
    expect(mate.hp).toBe(HEALTH.max)
    expect(s.events.some((e) => e.type === 'hit' && e.targetId === mate.id)).toBe(false)
  })
  it('a self-kill adds a death, no kill and no score', () => {
    const w = world(100)
    w.victim.hp = 10
    const events: SimEvent[] = []
    hit(w.state, w.victim, w.victim, events)
    expect(w.victim.deaths).toBe(1)
    expect(w.victim.kills).toBe(0)
    expect(w.state.score).toEqual({ A: 0, B: 0 })
    expect(events.find((e) => e.type === 'kill')).toMatchObject({ actorId: w.victim.id, targetId: w.victim.id })
  })
})

describe('glass and blasts (BL-86)', () => {
  const glass = { min: [48, 1, 40] as [number, number, number], max: [52, 2.4, 41] as [number, number, number], material: 'glass' }
  it('ray modes: the solid ray stops at glass, the sight ray passes it and a wall still blocks it (blast() is tested below)', () => {
    // Missiles and grenades are not in the sim yet (M5, BL-83): through the ray functions only. The missile travels the solid
    // ray and stops at the glass; the blast's line of sight to a target's box centre uses the sight ray and passes it.
    expect(raycastBoxes([50, 1.5, 50], [0, 0, -1], [glass], Infinity, 'solid')).toEqual({ index: 0, t: 9 })
    expect(segmentClear([glass], [50, 1.5, 50], [50, 0.9, 30], 'sight')).toBe(true) // seen through the glass
    expect(segmentClear([glass], [50, 1.5, 50], [50, 0.9, 30], 'solid')).toBe(false)
    expect(segmentClear([{ ...glass, material: 'concrete' }], [50, 1.5, 50], [50, 0.9, 30], 'sight')).toBe(false) // a wall blocks the blast
  })
  it('traceShot: sight mode passes glass and hits the enemy behind it, solid mode (the default) stops at the glass', () => {
    const s = sim(arena([glass]))
    const foe = addEnemy(s, 30)
    const dir: [number, number, number] = [0, 0, -1]
    const origin: [number, number, number] = [50, 1.5, 50]
    expect(traceShot(s.state.player, origin, dir, [s.state.player, foe], s.map, 'sight')!.target?.id).toBe(foe.id)
    expect(traceShot(s.state.player, origin, dir, [s.state.player, foe], s.map)!.target).toBeNull()
  })
})

describe('missile blast (BL-84, BL-86, BL-45)', () => {
  const PETREL = { weapon: 'petrel', damage: GUNS.petrel!.damageNear, radius: GUNS.petrel!.rangeFar, selfScale: MISSILE.selfScale }
  /** The blast centre is at (20, 0.9, 20); an enemy whose feet are at (20 + dx, y, 20 + dz) has its box centre dx, dz away. */
  const centre: [number, number, number] = [20, 0.9, 20]
  const world = (boxes: { min: [number, number, number]; max: [number, number, number]; material?: string }[] = []) => {
    const s = sim(arena(boxes))
    const events: SimEvent[] = []
    const enemy = (id: number, dx: number, dz = 0, y = 0, team: 'A' | 'B' = 'B'): Actor => {
      const a = createActor(id, team, [20 + dx, y, 20 + dz], 0)
      s.state.bots.push(a)
      return a
    }
    const boom = (): SimEvent[] => {
      blast(s.state, s.state.player, centre, PETREL, allActors(s.state), s.map, events)
      return events
    }
    return { s, enemy, boom, events }
  }
  const damageOf = (events: SimEvent[], id: number): number | undefined => events.find((e) => e.type === 'hit' && e.targetId === id)?.damage

  it('three enemies whose box centres are within 2 m of the blast centre (at least 142 damage each: 200 × (1 − 2/7) = 142.86 at 2 m) all die in the same tick: one explosion event, three hit and three kill events, credit to the owner', () => {
    const w = world()
    const foes = [w.enemy(2, 0), w.enemy(3, 1.5), w.enemy(4, 0, 2)]
    const ev = w.boom()
    expect(ev.filter((e) => e.type === 'explosion')).toHaveLength(1)
    expect(ev.filter((e) => e.type === 'hit')).toHaveLength(3)
    expect(ev.filter((e) => e.type === 'kill')).toHaveLength(3)
    for (const f of foes) expect(damageOf(ev, f.id)).toBeGreaterThanOrEqual(142)
    expect(foes.map((f) => f.alive)).toEqual([false, false, false])
    expect(w.s.state.player.kills).toBe(3)
  })
  it('a blast with selfScale 0 skips its owner: no hit event, no damage-log entry, lastDamageTick unchanged; with selfScale 0.5 he takes half', () => {
    const w = world()
    const me = w.s.state.player
    const near: [number, number, number] = [me.pos[0], 0.9, me.pos[2] - 1]
    const ev: SimEvent[] = []
    blast(w.s.state, me, near, { ...PETREL, selfScale: 0 }, allActors(w.s.state), w.s.map, ev)
    expect(ev.filter((e) => e.type === 'hit')).toHaveLength(0)
    expect(me.damageLog).toEqual([])
    expect(me.lastDamageTick).toBe(0)
    expect(me.hp).toBe(100)
    blast(w.s.state, me, near, PETREL, allActors(w.s.state), w.s.map, ev)
    expect(ev.filter((e) => e.type === 'hit')).toHaveLength(1)
    expect(me.hp).toBeCloseTo(100 - (200 * (1 - 1 / 7)) / 2, 6)
  })
  it('an enemy whose box centre is 8 m from the blast centre takes no damage; one whose box centre is 5 m away takes 57 (±1)', () => {
    const w = world()
    const far = w.enemy(2, 8)
    const mid = w.enemy(3, 5)
    const ev = w.boom()
    expect(far.hp).toBe(100)
    expect(damageOf(ev, far.id)).toBeUndefined()
    expect(Math.abs(damageOf(ev, mid.id)! - 57)).toBeLessThanOrEqual(1)
  })
  it('measured from the blast centre to the box centre in 3D: damage is 200 at 0 m, 100 at 3.5 m, 0 at 7 m, linear between; an actor with its box centre 3.4 m away dies from full health (103 damage) and one 3.6 m away survives with 3 hp (97 damage); the same horizontal gap with the actor 0.9 m higher or lower counts the vertical part', () => {
    const w = world()
    const at0 = w.enemy(2, 0)
    const at35 = w.enemy(3, 0, 3.5)
    const at7 = w.enemy(4, 7)
    const at34 = w.enemy(5, 3.4, 0, 0)
    const at36 = w.enemy(6, -3.6, 0, 0)
    const quarter = w.enemy(7, 0, -1.75)
    const high = w.enemy(8, 0, 0, 0.9) // box centre 0.9 m above the blast centre, same x and z
    const ev = w.boom()
    expect(damageOf(ev, at0.id)).toBeCloseTo(200, 9)
    expect(damageOf(ev, at35.id)).toBeCloseTo(100, 9)
    expect(damageOf(ev, at7.id)).toBeUndefined() // d = radius: no damage
    expect(damageOf(ev, at34.id)).toBeCloseTo(200 * (1 - 3.4 / 7), 9) // 102.86
    expect(at34.alive).toBe(false)
    expect(damageOf(ev, at36.id)).toBeCloseTo(200 * (1 - 3.6 / 7), 9) // 97.14
    expect(at36.alive).toBe(true)
    expect(Math.round(at36.hp)).toBe(3)
    expect(damageOf(ev, quarter.id)).toBeCloseTo(150, 9)
    expect(damageOf(ev, high.id)).toBeCloseTo(200 * (1 - 0.9 / 7), 9)
  })
  it('a solid wall between the blast and an actor blocks the damage; a glass pane does not', () => {
    const wall = world([{ min: [21, 0, 18], max: [22, 5, 22] }])
    const behindWall = wall.enemy(2, 4)
    const open = wall.enemy(3, -2)
    wall.boom()
    expect(behindWall.hp).toBe(100)
    expect(open.hp).toBeLessThan(100)
    const glass = world([{ min: [21, 0, 18], max: [22, 5, 22], material: 'glass' }])
    const behindGlass = glass.enemy(2, 4)
    glass.boom()
    expect(behindGlass.hp).toBeLessThan(100)
  })
  it('a teammate takes no damage; the owner takes 50%', () => {
    const w = world()
    const mate = w.enemy(2, 1, 0, 0, 'A')
    const owner = w.s.state.player
    owner.pos = [20, 0, 23] // box centre 3 m from the blast centre: 200 × 4/7 = 114.29, half of it 57.14
    const ev = w.boom()
    expect(mate.hp).toBe(100)
    expect(damageOf(ev, mate.id)).toBeUndefined()
    expect(damageOf(ev, owner.id)).toBeCloseTo((200 * (1 - 3 / 7)) / 2, 9)
    expect(owner.hp).toBeCloseTo(100 - 57.142857, 4)
  })
  it('a missile kill credits the owner (kill, XP, streak count) and the kill event has weapon petrel and no zone', () => {
    // XP and streaks are not in the code yet (M4, M5): the credit here is the kill count, the team score and the kill event.
    const w = world()
    const foe = w.enemy(2, 1)
    const ev = w.boom()
    const kill = ev.find((e) => e.type === 'kill')!
    expect(kill).toMatchObject({ actorId: w.s.state.player.id, targetId: foe.id, weapon: 'petrel' })
    expect('zone' in kill).toBe(false)
    expect(w.s.state.player.kills).toBe(1)
    expect(w.s.state.score.A).toBe(1)
    expect(ev.find((e) => e.type === 'hit' && e.targetId === foe.id)).not.toHaveProperty('zone')
  })
  it('a missile blast damages an actor seen through glass (BL-86, the blast line of sight is a sight ray)', () => {
    const w = world([{ min: [21, 0, 18], max: [22, 5, 22], material: 'glass' }])
    const foe = w.enemy(2, 3)
    w.boom()
    expect(foe.hp).toBeLessThan(100)
  })
  it('a self-kill by missile adds a death, no kill and no score (BL-45)', () => {
    const w = world()
    const owner = w.s.state.player
    owner.pos = [20, 0, 20] // box centre = blast centre: 100 damage, the owner takes 50% of 200
    const ev = w.boom()
    expect(owner.alive).toBe(false)
    expect(owner.deaths).toBe(1)
    expect(owner.kills).toBe(0)
    expect(w.s.state.score).toEqual({ A: 0, B: 0 })
    expect(ev.find((e) => e.type === 'kill')).toMatchObject({ actorId: owner.id, targetId: owner.id })
  })
})

describe('spawn shield in damage (BL-44, BL-45, BL-84)', () => {
  it('a protected actor gets no hit event, no kill event and no damage-log entry', () => {
    const s = sim(arena())
    const helper = addEnemy(s, 20, 2, 'A')
    const victim = addEnemy(s, 5, 3, 'B')
    victim.hp = 10 // a hit would kill
    victim.protectedUntil = 500
    s.state.tick = 499
    const events: SimEvent[] = []
    applyShotHit(s.state, helper, 'kestrel', { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone: 'body' }, events)
    blast(s.state, helper, [50, 0.9, 45], { weapon: 'petrel', damage: 200, radius: 7 }, allActors(s.state), s.map, [])
    expect(events).toEqual([])
    expect(victim.hp).toBe(10)
    expect(victim.alive).toBe(true)
    expect(victim.damageLog).toEqual([])
    expect(helper.kills).toBe(0)
    // From the tick protectedUntil on, the same hit lands and kills.
    s.state.tick = 500
    applyShotHit(s.state, helper, 'kestrel', { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone: 'body' }, events)
    expect(events.map((e) => e.type)).toEqual(['hit', 'kill'])
    expect(victim.alive).toBe(false)
  })
  it('a blast skips a protected actor and damages an unprotected one in the same blast', () => {
    const s = sim(arena())
    const protectedFoe = createActor(2, 'B', [21, 0, 20], 0)
    const openFoe = createActor(3, 'B', [19, 0, 20], 0)
    protectedFoe.protectedUntil = 100
    s.state.bots.push(protectedFoe, openFoe)
    s.state.tick = 99
    const events: SimEvent[] = []
    blast(s.state, s.state.player, [20, 0.9, 20], { weapon: 'petrel', damage: 200, radius: 7 }, allActors(s.state), s.map, events)
    expect(protectedFoe.hp).toBe(100)
    expect(events.filter((e) => e.type === 'hit').map((e) => e.targetId)).toEqual([3])
    expect(events.filter((e) => e.type === 'explosion')).toHaveLength(1)
    expect(openFoe.alive).toBe(false)
  })
})

describe('bodyguard link death (BL-91)', () => {
  /** The player (A, id 1), the bodyguard (A, id 2, guards the player) and an enemy (B, id 3), 5 m north. */
  const world = () => {
    const s = sim(arena())
    const guard = createActor(2, 'A', [52, 0, 52], 0)
    equip(guard, 'kestrel', 'p10')
    guard.guardOf = s.state.player.id
    s.state.bots.push(guard)
    const enemy = addEnemy(s, 5, 3, 'B')
    return { s, guard, enemy, state: s.state }
  }
  const body = (state: ReturnType<typeof world>['state'], shooter: Actor, victim: Actor, events: SimEvent[]) =>
    applyShotHit(state, shooter, 'kestrel', { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone: 'body' }, events)

  it("the player's death kills the bodyguard the same tick with no credit, no score, a kill event with no killer and weapon link", () => {
    const w = world()
    w.state.tick = 500
    w.state.player.hp = 10
    const events: SimEvent[] = []
    body(w.state, w.enemy, w.state.player, events) // the enemy kills the player: that is the only score
    linkDeath(w.state, events)
    expect(w.guard).toMatchObject({ alive: false, hp: 0, deathTick: 500, deaths: 1, kills: 0, assists: 0, damageLog: [] })
    expect(w.state.score).toEqual({ A: 0, B: 1 })
    expect([w.enemy.kills, w.enemy.assists, w.state.player.kills]).toEqual([1, 0, 0])
    const link = events.filter((e) => e.type === 'kill' && e.weapon === 'link')
    expect(link).toEqual([{ type: 'kill', tick: 500, targetId: 2, weapon: 'link' }])
    expect(events.filter((e) => e.type === 'hit' && e.targetId === 2)).toEqual([])
    linkDeath(w.state, events) // nothing more happens a second time
    expect(events.filter((e) => e.weapon === 'link')).toHaveLength(1)
  })
  it('a shielded bodyguard dies with the player too, and a dead one is left alone', () => {
    const w = world()
    w.state.tick = 500
    w.guard.protectedUntil = 900
    w.state.player.hp = 10
    const events: SimEvent[] = []
    body(w.state, w.enemy, w.state.player, events)
    linkDeath(w.state, events)
    expect(w.guard.alive).toBe(false)
    const w2 = world()
    w2.state.tick = 500
    w2.guard.alive = false
    w2.guard.deathTick = 100
    w2.state.player.hp = 10
    const e2: SimEvent[] = []
    body(w2.state, w2.enemy, w2.state.player, e2)
    linkDeath(w2.state, e2)
    expect([w2.guard.deathTick, w2.guard.deaths, e2.filter((e) => e.weapon === 'link')]).toEqual([100, 0, []])
  })
  it('only the bodyguard dies with the player: a living teammate who guards nobody survives (BL-91)', () => {
    const w = world()
    const mate = createActor(4, 'A', [60, 0, 52], 0)
    w.state.bots.push(mate)
    w.state.tick = 500
    w.state.player.hp = 10
    const events: SimEvent[] = []
    body(w.state, w.enemy, w.state.player, events)
    linkDeath(w.state, events)
    expect([w.guard.alive, mate.alive, mate.deaths]).toEqual([false, true, 0])
    expect(events.filter((e) => e.weapon === 'link').map((e) => e.targetId)).toEqual([2])
  })
  it('a bodyguard who is alive while the player died on an earlier tick is not killed again (BL-91)', () => {
    const w = world()
    w.state.player.alive = false
    w.state.player.deathTick = 300
    w.state.tick = 500
    const events: SimEvent[] = []
    linkDeath(w.state, events)
    expect([w.guard.alive, events]).toEqual([true, []])
  })
  it("the bodyguard's own death does not kill the player and counts as a normal kill", () => {
    const w = world()
    w.state.tick = 500
    w.guard.hp = 10
    const events: SimEvent[] = []
    body(w.state, w.enemy, w.guard, events)
    linkDeath(w.state, events)
    expect(w.guard.alive).toBe(false)
    expect(w.state.player.alive).toBe(true)
    expect(events.filter((e) => e.type === 'kill')).toEqual([{ type: 'kill', tick: 500, actorId: 3, targetId: 2, weapon: 'kestrel', zone: 'body' }])
    expect([w.enemy.kills, w.state.score]).toEqual([1, { A: 0, B: 1 }])
  })
})

describe('armour and helmet (BL-119)', () => {
  const near = (actual: number, expected: number): void => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThan(1e-9)
  /** An armoured victim (armour 100, helmet true unless stated) 5 m from the player, who is the shooter. */
  const world = (opts: { armour?: number; helmet?: boolean; hp?: number } = {}) => {
    const s = sim(arena())
    const victim = addEnemy(s, 5)
    victim.armour = opts.armour ?? 100
    victim.helmet = opts.helmet ?? true
    victim.hp = opts.hp ?? 100
    const events: SimEvent[] = []
    /** One bullet or pellet of `gun` that lands in `zone` at `t` metres. */
    const shoot = (gun: string, zone: Zone, t = 5): void =>
      applyShotHit(s.state, s.state.player, gun, { t, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone }, events)
    const hits = (): SimEvent[] => events.filter((e) => e.type === 'hit')
    return { s, victim, events, shoot, hits }
  }
  /** Hits of `gun` in `zone` that kill a 100 HP target, at 1 m (no falloff): armoured means armour 100 and a helmet. */
  const hitsToKill = (gun: string, zone: Zone, armoured: boolean): number => {
    const w = world({ armour: armoured ? 100 : 0, helmet: armoured })
    let n = 0
    while (w.victim.alive && n < 50) {
      w.shoot(gun, zone, 1)
      n++
    }
    return n
  }

  it('armour: every actor starts with armour 100 and helmet true: the player, the bodyguard and every bot, at match start and after each respawn', () => {
    const w = botWorld(saltworks, { seed: 2, bodyguard: { primary: 'kestrel', secondary: 'p10' } })
    const everyone = allActors(w.state)
    expect(everyone.length).toBeGreaterThan(10)
    expect(everyone.some((a) => a.guardOf !== null)).toBe(true)
    for (const a of everyone) expect([a.id, a.armour, a.helmet]).toEqual([a.id, ARMOUR.start, true])
    for (const a of everyone) {
      a.armour = 3
      a.helmet = false
      a.alive = false
      a.deathTick = w.state.tick
      respawn(w.state, a, w.map, [])
      expect([a.id, a.armour, a.helmet]).toEqual([a.id, 100, true])
    }
  })
  it('armour: an AK-47 body hit at 5 m on 100 HP with armour 100 takes 38.75 HP and 5.625 armour; the hit event has damage 38.75 and armourAbsorbed 11.25', () => {
    const w = world()
    w.shoot('ak47', 'body')
    near(w.victim.hp, 100 - 38.75)
    near(w.victim.armour, 100 - 5.625)
    const hit = w.hits()[0]!
    near(hit.damage!, 38.75)
    near(hit.armourAbsorbed!, 11.25)
  })
  it('armour: three AK-47 body hits at 5 m kill an armoured actor and two do not (HP 22.5 left); one AK-47 head hit kills an armoured actor with a helmet, at 5 m and at 50 m (152 gives 117.8)', () => {
    const w = world()
    w.shoot('ak47', 'body')
    w.shoot('ak47', 'body')
    near(w.victim.hp, 22.5)
    expect(w.victim.alive).toBe(true)
    w.shoot('ak47', 'body')
    expect(w.victim.alive).toBe(false)
    for (const t of [5, 50]) {
      const h = world()
      h.shoot('ak47', 'head', t)
      expect(h.victim.alive, `${t} m`).toBe(false)
    }
    const far = world()
    far.shoot('ak47', 'head', 50)
    near(far.hits()[0]!.damage!, 117.8) // 152 less the 34.2 the armour takes
  })
  it('armour: a Kestrel head hit at 5 m on an armoured actor with a helmet takes 84 HP and 18 armour, the second kills; five body hits kill, four do not', () => {
    const w = world()
    w.shoot('kestrel', 'head')
    near(w.victim.hp, 16)
    near(w.victim.armour, 82)
    w.shoot('kestrel', 'head')
    expect(w.victim.alive).toBe(false)
    expect(hitsToKill('kestrel', 'body', true)).toBe(5)
    const four = world()
    for (let i = 0; i < 4; i++) four.shoot('kestrel', 'body')
    expect(four.victim.alive).toBe(true)
  })
  it('armour: a head hit on an actor with helmet false takes the full damage (armourAbsorbed 0, armour unchanged); with helmet true and armour 0 it takes the full damage too', () => {
    const noHelmet = world({ helmet: false })
    noHelmet.shoot('kestrel', 'head')
    expect(noHelmet.hits()[0]).toMatchObject({ damage: 120, armourAbsorbed: 0 })
    expect(noHelmet.victim.armour).toBe(100)
    const noArmour = world({ armour: 0, helmet: true })
    noArmour.shoot('kestrel', 'head')
    expect(noArmour.hits()[0]).toMatchObject({ damage: 120, armourAbsorbed: 0 })
    expect(noArmour.victim.armour).toBe(0)
  })
  it('armour: a limb hit takes the full damage and does not wear the armour, whatever the armour', () => {
    for (const armour of [0, 40, 100]) {
      const w = world({ armour })
      w.shoot('kestrel', 'limb')
      expect(w.hits()[0], `armour ${armour}`).toMatchObject({ damage: 22.5, armourAbsorbed: 0 })
      expect(w.victim.armour).toBe(armour)
      near(w.victim.hp, 77.5)
    }
  })
  it('armour: absorbed is capped at twice the armour left: armour 5 and an AK-47 body hit (11.25 would be absorbed) absorb 10, take 40 HP and leave armour 0; with armour 0 the full damage is taken', () => {
    const w = world({ armour: 5 })
    w.shoot('ak47', 'body')
    expect(w.hits()[0]).toMatchObject({ damage: 40, armourAbsorbed: 10 })
    near(w.victim.hp, 60)
    near(w.victim.armour, 0)
    const bare = world({ armour: 0 })
    bare.shoot('ak47', 'body')
    expect(bare.hits()[0]).toMatchObject({ damage: 50, armourAbsorbed: 0 })
  })
  it('armour does not regenerate: 10 s after a hit the armour is unchanged while the health has come back (BL-21); a respawn sets it to 100', () => {
    const w = world()
    w.s.state.tick = 100
    w.shoot('kestrel', 'body')
    const armourAfter = w.victim.armour
    near(armourAfter, 100 - 4.5)
    for (let i = 0; i < ticks(10); i++) {
      w.s.state.tick++
      regenerate(w.s.state, w.victim)
    }
    expect(w.victim.hp).toBe(HEALTH.max)
    expect(w.victim.armour).toBe(armourAfter)
    w.victim.alive = false
    w.victim.deathTick = w.s.state.tick
    respawn(w.s.state, w.victim, w.s.map, [])
    expect(w.victim.armour).toBe(100)
  })
  it('armour: a protected actor (BL-44) takes no HP damage and no armour wear from a bullet or a blast', () => {
    const w = world()
    w.victim.protectedUntil = 500
    w.s.state.tick = 499
    w.shoot('kestrel', 'body')
    w.shoot('kestrel', 'head')
    blast(w.s.state, w.s.state.player, [50, 0.9, 45], { weapon: 'petrel', damage: 200, radius: 7 }, allActors(w.s.state), w.s.map, w.events)
    expect(w.hits().filter((e) => e.targetId === w.victim.id)).toEqual([])
    expect([w.victim.hp, w.victim.armour]).toEqual([100, 100])
  })
  it('armour: a blast (Petrel, frag grenade, Barrage shell) and a Wasp drone hit ignore armour: armourAbsorbed 0 and the armour unchanged', () => {
    // A drone hit has no zone and weapon wasp; the sim has no drone code yet, so the rule is checked on the blast path, which also has no zone.
    for (const weapon of ['petrel', 'frag', 'barrage', 'wasp']) {
      const w = world()
      blast(w.s.state, w.s.state.player, [50, 0.9, 45], { weapon, damage: 60, radius: 7 }, allActors(w.s.state), w.s.map, w.events)
      const hit = w.hits().find((e) => e.targetId === w.victim.id)!
      expect(hit, weapon).toMatchObject({ armourAbsorbed: 0 })
      near(hit.damage!, 60) // the blast centre is the victim's box centre: no falloff
      expect(w.victim.armour, weapon).toBe(100)
    }
  })
  it('armour: each pellet of a Breaker-12 shot applies the rule on its own: six body pellets at 6 m kill an armoured actor and five do not (5 x 16.8 = 84; BL-176, it was seven and six of 14.4)', () => {
    const five = world()
    for (let i = 0; i < 5; i++) five.shoot('breaker12', 'body', 6)
    expect(five.victim.alive).toBe(true)
    near(five.victim.hp, 100 - 5 * 16.8)
    five.shoot('breaker12', 'body', 6)
    expect(five.victim.alive).toBe(false)
  })
  it('armour: the hits-to-kill table of BL-119 holds for every row', () => {
    // [gun, head un, head armoured, body un, body armoured, limb] for the guns that exist; the Breaker-12 is counted in pellets.
    const rows: [string, number, number, number, number, number][] = [
      ['kestrel', 1, 2, 4, 5, 5],
      ['hornet', 1, 2, 4, 7, 6],
      ['wren', 1, 2, 4, 6, 5],
      ['harrier', 1, 1, 3, 3, 3],
      ['gannet', 1, 1, 3, 4, 4],
      ['hailstone', 1, 1, 2, 2, 2],
      ['longwatch', 1, 1, 1, 1, 2],
      ['ak47', 1, 1, 2, 3, 3], // the AK-47
      ['p10', 1, 2, 3, 6, 4],
      ['breaker12', 2, 2, 5, 6, 7],
      // the deferred rows of the seven new guns (BL-125 to BL-128); the XM1014 is counted in pellets
      ['m249', 1, 2, 4, 5, 5],
      ['aug', 1, 2, 4, 5, 5],
      ['p90', 2, 2, 5, 7, 6],
      ['awp', 1, 1, 1, 1, 2],
      ['glock18', 1, 2, 4, 8, 5],
      ['deagle', 1, 1, 2, 2, 2], // P9: 75 at 1 m, 2 hits through armour too (69.75), limb 56.25 (2 hits up to about 18.7 m)
      ['xm1014', 2, 2, 6, 7, 8],
    ]
    expect(rows.map((r) => r[0]).sort()).toEqual(Object.keys(GUNS).filter((id) => id !== 'petrel').sort()) // every hitscan gun has its row (17 + the Petrel's blast = the 18 of the table)
    for (const [gun, headUn, headArm, bodyUn, bodyArm, limb] of rows) {
      expect(hitsToKill(gun, 'head', false), `${gun} head un`).toBe(headUn)
      expect(hitsToKill(gun, 'head', true), `${gun} head armoured`).toBe(headArm)
      expect(hitsToKill(gun, 'body', false), `${gun} body un`).toBe(bodyUn)
      expect(hitsToKill(gun, 'body', true), `${gun} body armoured`).toBe(bodyArm)
      expect(hitsToKill(gun, 'limb', false), `${gun} limb un`).toBe(limb)
      expect(hitsToKill(gun, 'limb', true), `${gun} limb armoured`).toBe(limb)
    }
    // Values inside the table: the AK-47 and the P-10.
    const ak = world()
    ak.shoot('ak47', 'head')
    near(ak.hits()[0]!.damage!, 155)
    const p10 = world()
    p10.shoot('p10', 'body', 1)
    near(p10.hits()[0]!.damage!, 17)
  })
  it('armour: the worked numbers of BL-125 to BL-128: Glock-18 14.1 per body hit and 56.4 per head hit (BL-176; 11.75 and 47 before), Desert Eagle 69.75 and 279, AWP 112.125 per body hit, P90 66.24 per head hit', () => {
    const glock = world()
    glock.shoot('glock18', 'body', 5)
    near(glock.hits()[0]!.damage!, 14.1)
    near(glock.hits()[0]!.armourAbsorbed!, 15.9)
    for (let i = 0; i < 6; i++) glock.shoot('glock18', 'body', 5)
    near(glock.victim.hp, 100 - 7 * 14.1) // seven hits leave 1.3 HP and armour 44.35, the eighth kills
    near(glock.victim.armour, 100 - 7 * 7.95)
    expect(glock.victim.alive).toBe(true)
    glock.shoot('glock18', 'body', 5)
    expect(glock.victim.alive).toBe(false)
    const glockHead = world()
    glockHead.shoot('glock18', 'head', 5)
    near(glockHead.hits()[0]!.damage!, 56.4)
    const deagle = world()
    deagle.shoot('deagle', 'body', 5)
    near(deagle.hits()[0]!.damage!, 69.75)
    const deagleHead = world()
    deagleHead.shoot('deagle', 'head', 5)
    near(deagleHead.hits()[0]!.damage!, 279)
    expect(deagleHead.victim.alive).toBe(false)
    const awp = world()
    awp.shoot('awp', 'body', 5)
    near(awp.hits()[0]!.damage!, 112.125)
    expect(awp.victim.alive).toBe(false)
    const p90 = world()
    p90.shoot('p90', 'head', 5)
    near(p90.hits()[0]!.damage!, 66.24)
    expect(p90.victim.alive).toBe(true)
  })
  it('armoured Desert Eagle (P9): 2 body hits at 5 m kill an actor with armour 100 and a helmet (69.75 each, the first leaves 30.25 HP and armour 97.375) and 1 does not; the same at 28 m (51.15 each); 1 head hit kills at 5 m (279) and at 28 m (204.6); a limb hit takes 56.25 with no wear', () => {
    for (const [t, body, head] of [[5, 69.75, 279], [28, 51.15, 204.6]] as const) {
      const w = world()
      w.shoot('deagle', 'body', t)
      near(w.hits()[0]!.damage!, body)
      expect(w.victim.alive, `${t} m one hit`).toBe(true)
      if (t === 5) {
        near(w.victim.hp, 30.25)
        near(w.victim.armour, 97.375)
      }
      w.shoot('deagle', 'body', t)
      expect(w.victim.alive, `${t} m two hits`).toBe(false)
      const h = world()
      h.shoot('deagle', 'head', t)
      near(h.hits()[0]!.damage!, head)
      expect(h.victim.alive, `${t} m head`).toBe(false)
    }
    const limb = world()
    limb.shoot('deagle', 'limb', 5)
    near(limb.hits()[0]!.damage!, 56.25)
    near(limb.victim.armour, 100)
  })
  it('P90 head hit (96) does not kill an unarmoured 100 HP actor and a second one does (BL-119 consequence 3, BL-127)', () => {
    expect(gunDamage('p90', 5, 'head')).toBeCloseTo(96, 9)
    const w = world({ armour: 0, helmet: false })
    w.shoot('p90', 'head', 5)
    near(w.victim.hp, 4)
    expect(w.victim.alive).toBe(true)
    w.shoot('p90', 'head', 5)
    expect(w.victim.alive).toBe(false)
  })
  it('armour: the damage log records the HP loss, and an assist counts HP lost after armour (BL-45)', () => {
    const w = world()
    w.shoot('kestrel', 'body')
    near(w.victim.damageLog[0]!.amount, 21)
    // Two Hornet body hits cost 15 HP each against armour: 30 HP lost, an assist; one costs 15, below the 20 needed.
    const run = (hornetHits: number) => {
      const x = world()
      const helper = addEnemy(x.s, 20, 4, 'A')
      helper.armour = 0
      x.s.state.tick = 500
      for (let i = 0; i < hornetHits; i++) applyShotHit(x.s.state, helper, 'hornet', { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: x.victim, zone: 'body' }, x.events)
      for (let i = 0; i < 6 && x.victim.alive; i++) x.shoot('kestrel', 'body')
      expect(x.victim.alive).toBe(false)
      return helper.assists
    }
    expect(run(1)).toBe(0)
    expect(run(2)).toBe(1)
  })
  it('armour and helmet are on every actor and survive a JSON round trip; the Hailstone and Longwatch consequences hold: one Hailstone body hit leaves an armoured actor at 33.6 HP, one Longwatch body hit kills him (100.425; BL-176)', () => {
    const s = sim(arena())
    const copy = JSON.parse(JSON.stringify(s.state)) as typeof s.state
    expect(copy.player).toMatchObject({ armour: 100, helmet: true })
    expect(copy).toEqual(s.state)
    const hailstone = world()
    hailstone.shoot('hailstone', 'body')
    near(hailstone.victim.hp, 33.6)
    const longwatch = world()
    longwatch.shoot('longwatch', 'body')
    expect(longwatch.victim.alive).toBe(false)
  })
})

describe('frag grenade blast radius (BL-55 rules 5, 10)', () => {
  const FRAG_SPEC = { weapon: 'frag', damage: FRAG.damageNear, radius: FRAG.radius, selfRadius: FRAG.selfRadius }
  /** The blast centre is at (20, 0.9, 20); an enemy is stood `d` m from it along +x, box centre level with it, in an empty arena (a clear line). */
  const blastAt = (ds: number[]) => {
    const s = sim(arena())
    const foes = ds.map((d, i) => {
      const a = createActor(2 + i, 'B', [20 + d, 0, 20], 0)
      s.state.bots.push(a)
      return a
    })
    const events: SimEvent[] = []
    blast(s.state, s.state.player, [20, 0.9, 20], FRAG_SPEC, allActors(s.state), s.map, events)
    return { foes, events }
  }
  const damageOf = (events: SimEvent[], id: number): number | undefined => events.find((e) => e.type === 'hit' && e.targetId === id)?.damage

  it('grenade damage is 10,000 at 0 m, 6,000 at 20 m, 5,000 at 25 m, 200 at 49 m, 100 (within 0.1) at 49.5 m, and nothing at 51 m and at exactly 50 m; an enemy at 49.4 m dies from 100 hp (damage 120) and one at 49.9 m lives with 80', () => {
    const { foes, events } = blastAt([0, 20, 25, 49, 49.5, 51, 50, 49.4, 49.9])
    expect(damageOf(events, 2)).toBe(10000)
    expect(damageOf(events, 3)).toBeCloseTo(6000, 6)
    expect(damageOf(events, 4)).toBeCloseTo(5000, 6)
    expect(damageOf(events, 5)).toBeCloseTo(200, 6)
    expect(damageOf(events, 6)).toBeCloseTo(100, 1)
    expect(damageOf(events, 7)).toBeUndefined() // 51 m
    expect(damageOf(events, 8)).toBeUndefined() // exactly 50 m
    expect(foes[7]!.alive).toBe(false)
    expect(damageOf(events, 9)).toBeCloseTo(120, 6)
    expect(damageOf(events, 10)).toBeCloseTo(20, 6)
    expect(foes[8]!.alive).toBe(true)
    expect(foes[8]!.hp).toBeCloseTo(80, 6)
  })

  it('a target at radius - 1 m (49 m) with a clear line dies (damage 200), a target at radius + 1 m (51 m) takes 0 damage and gets no hit event, and a target at 25 m is killed too (damage 5,000), all read from `FRAG.radius`, not from the number 50', () => {
    const { foes, events } = blastAt([FRAG.radius - 1, FRAG.radius + 1, 25])
    expect(foes[0]!.alive).toBe(false)
    expect(damageOf(events, 2)).toBeCloseTo(200, 6)
    expect(foes[1]!.hp).toBe(100)
    expect(events.some((e) => e.type === 'hit' && e.targetId === 3)).toBe(false)
    expect(foes[2]!.alive).toBe(false)
    expect(damageOf(events, 4)).toBeCloseTo(5000, 6)
  })
})
