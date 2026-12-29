import { describe, expect, it } from 'vitest'
import { saltworks } from '../map/saltworks'
import { addEnemy, arena, bury, mask, pitchAt, sim } from '../testing/helpers'
import { adsZoom, spread } from './selectors'
import { type SimEvent, emptyFrame, equip } from './state'
import { actorBox } from './movement'
import { raycastBoxes } from './raycast'
import { applyShotHit, falloffDamage, zoneMultiplier } from './damage'
import { step } from './step'
import { aimLineAngles, firePellets, magSize, patternKick, pelletDirections, recoilGate, recoilKick, zoomOf } from './weapons'
import { random } from './state'
import type { Vec3 } from '../map/map'
import { ADS_ZOOM, DT, GUNS, MOVE, RECOIL, SPREAD, SWITCH_TIME, fireInterval, ticks } from './tuning'

type Sim = ReturnType<typeof sim>
const shotTicks = (s: Sim): number[] => s.events.filter((e) => e.type === 'shot').map((e) => e.tick)
const shotCount = (s: Sim): number => shotTicks(s).length
const rad = (deg: number): number => (deg * Math.PI) / 180
/** A small seeded stream of numbers in [0, 1) for the pure seam tests. */
const lcg = (seed: number) => {
  let x = seed
  return (): number => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296
}
const lineDir = (yaw: number, pitch: number): Vec3 => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]
const angleBetween = (a: Vec3, b: Vec3): number => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))

/** A duel set-up: an enemy `distance` m away, the player fully aimed at its body centre, so every bullet is a body hit. */
function duel(distance: number, primary = 'kestrel', secondary = 'p10') {
  const s = sim(arena())
  equip(s.state.player, primary, secondary)
  const enemy = addEnemy(s, distance)
  s.state.player.adsT = 1
  return { s, enemy, hold: { buttons: ['ads' as const], pitch: pitchAt(distance, 1.2) } }
}

/** Holds fire until `n` shots have been fired (automatic guns), then lets go. */
function fireShots(d: ReturnType<typeof duel>, n: number): void {
  while (shotCount(d.s) < n) d.s.tick(1, { ...d.hold, buttons: ['ads', 'fire'] })
  d.s.tick(1, d.hold)
}

/** Taps fire n times, 9 ticks apart (semi-auto guns). */
function tapShots(d: ReturnType<typeof duel>, n: number): void {
  for (let i = 0; i < n; i++) {
    d.s.tick(1, { ...d.hold, buttons: ['ads', 'fire'] })
    d.s.tick(8, d.hold)
  }
}

describe('fire rate, magazine and reload (BL-16)', () => {
  it('Kestrel fires 750 RPM: 5 ticks between shots', () => {
    const s = sim(arena())
    s.tick(60, { buttons: ['fire'] })
    const t = shotTicks(s)
    expect(fireInterval(GUNS.kestrel!)).toBe(5)
    expect(t.length).toBe(12)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(fireInterval(GUNS.kestrel!))
  })
  it('the magazine holds the gun size and counts down', () => {
    const s = sim(arena())
    expect(s.state.player.mag).toBe(GUNS.kestrel!.mag)
    s.tick(5, { buttons: ['fire'] })
    expect(s.state.player.mag).toBe(GUNS.kestrel!.mag - 1)
    while (shotCount(s) < GUNS.kestrel!.mag) s.tick(1, { buttons: ['fire'] })
    expect(s.state.player.mag).toBe(0) // the 30th shot empties it
    s.tick(fireInterval(GUNS.kestrel!), { buttons: ['fire'] }) // the fire lock ends, and the held button reloads instead of shooting (BL-122)
    expect(s.state.player.reloading).toBe(true)
    expect(shotCount(s)).toBe(GUNS.kestrel!.mag)
  })
  it('firing the last round does not refill the magazine for the human player or a bot: mag is 0, reloading is false in that tick and no reload event is emitted (BL-122 item 3)', () => {
    const s = sim(arena())
    s.state.player.mag = 1
    s.tick(1, { buttons: ['fire'] })
    expect(shotCount(s)).toBe(1)
    expect(s.state.player.mag).toBe(0)
    expect(s.state.player.reloading).toBe(false)
    expect(s.events.filter((e) => e.type === 'reload')).toEqual([])

    const b = sim(arena())
    const bot = addEnemy(b, 20)
    equip(bot, 'kestrel', 'p10')
    bot.mag = 1
    step(b.state, { [bot.id]: { ...emptyFrame(bot.id, bot.yaw), buttons: mask('fire') } }, b.map)
    expect(bot.mag).toBe(0)
    expect(bot.reloading).toBe(false)
    expect(b.state.events.filter((e) => e.type === 'reload')).toEqual([])
  })
  it('an empty magazine does not fire; with reserve 0 the trigger does nothing at all (BL-16, BL-122)', () => {
    const s = sim(arena())
    s.state.player.mag = 0
    s.state.player.reserve[0] = 0
    s.tick(30, { buttons: ['fire'] })
    expect(shotCount(s)).toBe(0)
    expect(s.state.player.mag).toBe(0)
    expect(s.state.player.reloading).toBe(false)
    expect(s.events.filter((e) => e.type === 'reload')).toEqual([])
  })
  it('a semi-auto gun whose trigger was pressed on an empty magazine with no reserve does not fire by itself after a resupply: it needs a new press (review A5)', () => {
    const s = sim(arena())
    equip(s.state.player, 'kestrel', 'p10')
    s.tick(1, { buttons: ['weapon3'] })
    s.tick(SWITCH_TIME * 60 + 2)
    s.state.player.mag = 0
    s.state.player.reserve[2] = 0
    s.tick(10, { buttons: ['fire'] }) // pressed and held with nothing to shoot
    s.state.player.reserve[2] = 12 // a crate
    s.tick(120, { buttons: ['fire'] }) // reload and then the button is still held
    expect(s.state.player.mag).toBe(12)
    expect(shotCount(s)).toBe(0)
    s.tick(1) // let go
    s.tick(1, { buttons: ['fire'] }) // a new press
    expect(shotCount(s)).toBe(1)
  })
  it('the fire button held or pressed on an empty magazine with reserve above 0 starts a reload that tick (not while sprinting, switching or in the fire lock); with reserve 0 it starts nothing (BL-122 item 3)', () => {
    const start = (setup: (s: Sim) => void, buttons: ('fire' | 'weapon2')[] = ['fire']): Sim => {
      const s = sim(arena())
      s.state.player.mag = 0
      setup(s)
      s.tick(1, { buttons })
      return s
    }
    const s = start(() => {})
    expect(s.state.player.reloading).toBe(true)
    expect(s.events.filter((e) => e.type === 'reload').map((e) => e.done)).toEqual([false])
    expect(shotCount(s)).toBe(0)
    expect(start((x) => (x.state.player.sprinting = true)).state.player.reloading).toBe(false)
    expect(start((x) => (x.state.player.fireLock = 5)).state.player.reloading).toBe(false)
    expect(start((x) => (x.state.player.reserve[0] = 0)).state.player.reloading).toBe(false)
    const sw = sim(arena()) // a switch in progress: the new gun (slot 2, Hornet) is empty and fire is held right after the key
    sw.state.player.mags[1] = 0
    sw.tick(1, { buttons: ['weapon2'] })
    sw.tick(5, { buttons: ['fire'] })
    expect(sw.state.player.switchLock).toBeGreaterThan(0)
    expect(sw.state.player.reloading).toBe(false)
    const held = sim(arena()) // held fire from before the last round: the reload starts when the fire lock of that shot ends
    held.state.player.mag = 1
    held.tick(20, { buttons: ['fire'] })
    expect(shotCount(held)).toBe(1)
    expect(held.state.player.reloading).toBe(true)
    expect(held.events.filter((e) => e.type === 'reload').map((e) => e.tick)).toEqual([1 + fireInterval(GUNS.kestrel!)])
  })
  it('R pressed during the 24-tick switch lock is ignored (a press edge that falls inside the lock starts no reload, and a held R gives no new edge); a press after the lock starts it (BL-122 item 2, C4)', () => {
    const s = sim(arena())
    s.tick(1, { buttons: ['weapon2'] })
    s.state.player.mag = 5 // the gun now in hand has room for a reload
    expect(s.state.player.switchLock).toBeGreaterThan(0)
    s.tick(1, { buttons: ['reload'] })
    expect(s.state.player.reloading, 'inside the lock').toBe(false)
    expect(s.events.filter((e) => e.type === 'reload')).toEqual([])
    s.tick(ticks(SWITCH_TIME), { buttons: ['reload'] }) // held through the lock: no new edge
    expect(s.state.player.switchLock).toBe(0)
    expect(s.state.player.reloading, 'held R is no new press').toBe(false)
    s.tick(1, {})
    s.tick(1, { buttons: ['reload'] })
    expect(s.state.player.reloading, 'a fresh press after the lock').toBe(true)
  })
  it('reload tops the magazine up from the reserve: Kestrel mag 10 reserve 90, after 2.2 s (132 ticks, +-1) mag 30 reserve 70, one reload event done false at the start and one done true at the end', () => {
    const s = sim(arena())
    s.state.player.mag = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(131, {})
    expect(s.state.player.reloading).toBe(true)
    s.tick(2, {})
    expect(s.state.player).toMatchObject({ mag: 30, reloading: false })
    expect(s.state.player.reserve[0]).toBe(70)
    expect(s.events.filter((e) => e.type === 'reload').map((e) => e.done)).toEqual([false, true])
  })
  it('reload keeps the leftover rounds: mag 29 of 30 reserve 90 gives mag 30 reserve 89', () => {
    const s = sim(arena())
    s.state.player.mag = 29
    s.tick(1, { buttons: ['reload'] })
    s.tick(140, {})
    expect([s.state.player.mag, s.state.player.reserve[0]]).toEqual([30, 89])
  })
  it('reload with less reserve than missing rounds takes what is left: mag 5 reserve 10 gives mag 15 reserve 0', () => {
    const s = sim(arena())
    s.state.player.mag = 5
    s.state.player.reserve[0] = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(140, {})
    expect([s.state.player.mag, s.state.player.reserve[0]]).toEqual([15, 0])
    expect(s.events.filter((e) => e.type === 'reload').map((e) => e.done)).toEqual([false, true])
  })
  it('an empty-magazine reload takes the same time as a reload from a part-full magazine', () => {
    const times = [0, 17].map((mag) => {
      const s = sim(arena())
      s.state.player.mag = mag
      s.tick(1, { buttons: ['reload'] })
      s.tick(200, {})
      const r = s.events.filter((e) => e.type === 'reload')
      return r[1]!.tick - r[0]!.tick
    })
    expect(times).toEqual([ticks(GUNS.kestrel!.reload), ticks(GUNS.kestrel!.reload)])
  })
  it('R with reserve 0 or a full magazine does nothing: reloading stays false and no event is emitted', () => {
    const noReserve = sim(arena())
    noReserve.state.player.mag = 10
    noReserve.state.player.reserve[0] = 0
    noReserve.tick(5, { buttons: ['reload'] })
    expect(noReserve.state.player.reloading).toBe(false)
    expect(noReserve.events.filter((e) => e.type === 'reload')).toEqual([])
    const full = sim(arena())
    full.tick(5, { buttons: ['reload'] })
    expect(full.state.player.reloading).toBe(false)
    expect(full.events.filter((e) => e.type === 'reload')).toEqual([])
  })
  it('the Extended mag raises the magazine to 45 on the Kestrel and leaves the reserve at 90 (BL-122, C11)', () => {
    const s = sim(arena())
    equip(s.state.player, 'kestrel', 'p10')
    s.state.player.attachment = 'extmag'
    equip(s.state.player, 'kestrel', 'p10')
    expect([s.state.player.mag, s.state.player.reserve[0]]).toEqual([45, 90])
    s.state.player.mag = 5
    s.tick(1, { buttons: ['reload'] })
    s.tick(140, {})
    expect([s.state.player.mag, s.state.player.reserve[0]]).toEqual([45, 50]) // 40 rounds taken, the reserve is not enlarged
  })
  it('the reserve of the slot in hand is used and kept per slot across switches: after a trip to slot 2 and back each slot has its own reserve', () => {
    const s = sim(arena())
    s.state.player.mag = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(140, {}) // slot 1: 90 - 20
    s.tick(1, { buttons: ['weapon3'] })
    s.state.player.mag = 2
    s.tick(30, {})
    s.tick(1, { buttons: ['reload'] })
    s.tick(100, {}) // slot 3: the P-10 takes 10 of its 36
    s.tick(1, { buttons: ['weapon1'] })
    expect(s.state.player.slot).toBe(0)
    expect(s.state.player.reserve).toEqual([70, GUNS.hornet!.reserve, 26])
    expect(s.state.player.mag).toBe(30)
  })
  it('a Breaker-12 reload takes one shell from the reserve every 30 ticks and stops at reserve 0: mag 0 reserve 24 after 90 ticks is mag 3 reserve 21; mag 0 reserve 1 ends after one shell with a done event', () => {
    const s = sim(arena())
    equip(s.state.player, 'breaker12', 'p10')
    s.state.player.mag = 0
    s.tick(1, { buttons: ['reload'] })
    s.tick(90, {}) // 90 ticks after the start tick: shells land at 30, 60 and 90 ticks after it
    expect([s.state.player.mag, s.state.player.reserve[0], s.state.player.reloading]).toEqual([3, 21, true])
    const one = sim(arena())
    equip(one.state.player, 'breaker12', 'p10')
    one.state.player.mag = 0
    one.state.player.reserve[0] = 1
    one.tick(1, { buttons: ['reload'] })
    one.tick(60, {})
    expect([one.state.player.mag, one.state.player.reserve[0], one.state.player.reloading]).toEqual([1, 0, false])
    expect(one.events.filter((e) => e.type === 'reload').map((e) => e.done)).toEqual([false, true])
  })
  it('a weapon switch during a reload leaves the magazine and the reserve unchanged since the last landing (a per-shell gun keeps the shells that landed) and ends the reload (BL-122 item 5)', () => {
    const s = sim(arena())
    s.state.player.mag = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(60, {})
    s.tick(1, { buttons: ['weapon3'] })
    s.tick(200, {})
    expect(s.state.player.mags[0]).toBe(10)
    expect(s.state.player.reserve[0]).toBe(90)
    const b = sim(arena())
    equip(b.state.player, 'breaker12', 'p10')
    b.state.player.mag = 0
    b.tick(1, { buttons: ['reload'] })
    b.tick(70, {}) // two shells landed (at ticks 30 and 60)
    b.tick(1, { buttons: ['weapon3'] })
    b.tick(100, {})
    expect([b.state.player.mags[0], b.state.player.reserve[0], b.state.player.reloading]).toEqual([2, 22, false])
  })
  it('Kestrel reload takes 2.2 s (132 ticks), emits reload start and done, and refills the magazine', () => {
    const s = sim(arena())
    s.state.player.mag = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(200, {})
    const reloads = s.events.filter((e) => e.type === 'reload')
    expect(reloads.map((e) => e.done)).toEqual([false, true])
    expect(reloads[1]!.tick - reloads[0]!.tick).toBe(ticks(GUNS.kestrel!.reload))
    expect(ticks(GUNS.kestrel!.reload)).toBe(132)
    expect(s.state.player.mag).toBe(GUNS.kestrel!.mag)
    expect(s.state.player.reloading).toBe(false)
  })
  it('a full magazine does not start a reload', () => {
    const s = sim(arena())
    s.tick(5, { buttons: ['reload'] })
    expect(s.events.filter((e) => e.type === 'reload')).toEqual([])
  })
  it('switching weapon cancels the reload and keeps each gun its own magazine', () => {
    const s = sim(arena())
    s.state.player.mag = 10
    s.tick(1, { buttons: ['reload'] })
    s.tick(10, {})
    expect(s.state.player.reloading).toBe(true)
    s.tick(1, { buttons: ['weapon3'] })
    expect(s.state.player).toMatchObject({ weapon: 'p10', reloading: false, mag: GUNS.p10!.mag })
    expect(s.state.player.mags[0]).toBe(10)
    s.tick(200, {})
    expect(s.events.filter((e) => e.type === 'reload' && e.done)).toEqual([])
    expect(s.state.player.mags[0]).toBe(10)
  })
  it('a reload can be started while ADS; it ends ADS, and ADS resumes after the reload if the button is still held', () => {
    const s = sim(arena())
    s.tick(20, { buttons: ['ads'] })
    expect(s.state.player.ads).toBe(true)
    s.state.player.mag = 10
    s.tick(1, { buttons: ['ads', 'reload'] })
    expect(s.state.player.reloading).toBe(true)
    expect(s.state.player.ads).toBe(false)
    s.tick(100, { buttons: ['ads'] })
    expect(s.state.player.ads).toBe(false)
    s.tick(40, { buttons: ['ads'] })
    expect(s.state.player.reloading).toBe(false)
    expect(s.state.player.ads).toBe(true)
  })
  it.each(['kestrel', 'hornet', 'p10', 'longwatch'])('a fire press during a reload does nothing (%s)', (gun) => {
    const s = sim(arena())
    equip(s.state.player, gun, 'p10')
    s.state.player.mag = GUNS[gun]!.mag - 1
    s.tick(1, { buttons: ['reload'] })
    s.tick(1, { buttons: ['fire'] })
    s.tick(ticks(GUNS[gun]!.reload) - 3, {})
    expect(shotCount(s)).toBe(0)
    expect(s.state.player.mag).toBe(GUNS[gun]!.mag - 1)
    s.tick(5, {})
    expect(s.state.player.mag).toBe(GUNS[gun]!.mag)
  })
})

describe('Kestrel (BL-17)', () => {
  it('4 body hits at 5 m kill in 15 ticks (+-1)', () => {
    const d = duel(5)
    fireShots(d, 4)
    const hits = d.s.events.filter((e) => e.type === 'hit')
    const kill = d.s.events.find((e) => e.type === 'kill')!
    expect(hits.length).toBe(4)
    expect(hits.every((h) => h.zone === 'body')).toBe(true)
    expect(Math.abs(kill.tick - hits[0]!.tick - 15)).toBeLessThanOrEqual(1)
    expect(d.enemy.alive).toBe(false)
  })
  it('3 body hits do not kill', () => {
    const d = duel(5)
    fireShots(d, 3)
    expect(d.s.events.filter((e) => e.type === 'hit').length).toBe(3)
    expect(d.enemy.alive).toBe(true)
    expect(d.enemy.hp).toBe(10)
  })
  it('ADS time is 250 ms (15 ticks)', () => {
    expect(ticks(GUNS.kestrel!.ads)).toBe(15)
  })
})

describe('P-10 (BL-18)', () => {
  it('3 body hits at 5 m kill; 2 do not', () => {
    const two = duel(5, 'p10', 'kestrel')
    tapShots(two, 2)
    expect(two.enemy.alive).toBe(true)
    const three = duel(5, 'p10', 'kestrel')
    tapShots(three, 3)
    expect(three.enemy.alive).toBe(false)
  })
  it('holding the trigger fires one shot', () => {
    const d = duel(5, 'p10', 'kestrel')
    d.s.tick(60, { ...d.hold, buttons: ['ads', 'fire'] })
    expect(shotCount(d.s)).toBe(1)
  })
  it('shot presses 8 ticks apart fire once; 9 ticks apart fire twice', () => {
    const eight = sim(arena())
    equip(eight.state.player, 'p10', 'kestrel')
    eight.tick(1, { buttons: ['fire'] })
    eight.tick(7, {})
    eight.tick(1, { buttons: ['fire'] })
    eight.tick(20, {})
    expect(shotCount(eight)).toBe(1)
    const nine = sim(arena())
    equip(nine.state.player, 'p10', 'kestrel')
    nine.tick(1, { buttons: ['fire'] })
    nine.tick(8, {})
    nine.tick(1, { buttons: ['fire'] })
    nine.tick(20, {})
    expect(shotCount(nine)).toBe(2)
  })
  it('mag 12, reload 1.4 s, ADS 150 ms', () => {
    expect(GUNS.p10).toMatchObject({ mag: 12 })
    expect(ticks(GUNS.p10!.reload)).toBe(84)
    expect(ticks(GUNS.p10!.ads)).toBe(9)
    const s = sim(arena())
    equip(s.state.player, 'p10', 'kestrel')
    expect(s.state.player.mag).toBe(GUNS.p10!.mag)
  })
})

describe('other guns (BL-16: the rate follows the tuning)', () => {
  it.each(['hornet', 'longwatch'])('%s fires at fireInterval ticks', (gun) => {
    const s = sim(arena())
    equip(s.state.player, gun, 'p10')
    s.tick(200, { buttons: ['fire'] })
    const t = shotTicks(s)
    expect(t.length).toBeGreaterThan(1)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(fireInterval(GUNS[gun]!))
  })
})

describe('recoil (BL-22)', () => {
  /** Recoil after each of the first n Kestrel shots. */
  function burst(seed: number, n: number): { yaw: number; pitch: number }[] {
    const s = sim(arena(), seed)
    const after: { yaw: number; pitch: number }[] = []
    while (after.length < n) {
      const before = shotCount(s)
      s.tick(1, { buttons: ['fire'] })
      if (shotCount(s) > before) after.push({ ...s.state.player.recoil })
    }
    return after
  }
  it('the first 10 Kestrel shots follow the pattern within the wobble limit', () => {
    const path = burst(1, 10)
    const r = RECOIL.guns.kestrel!
    let prev = { yaw: 0, pitch: 0 }
    path.forEach((p, i) => {
      const [kickYaw, kickPitch] = r.pattern[i]!
      expect(Math.abs(p.yaw - prev.yaw - rad(kickYaw))).toBeLessThanOrEqual(rad(r.wobbleDeg) + 1e-12)
      expect(Math.abs(p.pitch - prev.pitch - rad(kickPitch))).toBeLessThanOrEqual(rad(r.wobbleDeg) + 1e-12)
      prev = p
    })
    expect(path[9]!.pitch).toBeGreaterThan(path[0]!.pitch) // it climbs
  })
  it('the same seed and inputs give the same recoil path; another seed gives another wobble', () => {
    expect(burst(7, 10)).toEqual(burst(7, 10))
    expect(burst(7, 10)).not.toEqual(burst(8, 10))
  })
  it('Kestrel first-shot recoil pitch is at most 0.3 degrees and the pattern is the 30-entry spray table of BL-121 (replaces the 10-entry 0.7 x old pattern of BL-80)', () => {
    const now = RECOIL.guns.kestrel!.pattern
    expect(now[0]![1]).toBeLessThanOrEqual(0.3)
    expect(now).toHaveLength(30)
  })
  it('the pattern index resets after 0.3 s without a shot and not before: a shot 17 ticks after the last uses the next entry, a shot 19 ticks after uses entry 0 (BL-121)', () => {
    for (const [gap, burst] of [[17, 2], [19, 1]] as const) {
      const s = sim(arena())
      s.tick(1, { buttons: ['fire'] })
      s.tick(gap - 1, {})
      s.tick(1, { buttons: ['fire'] })
      expect(s.state.player.burst, `${gap} ticks`).toBe(burst)
    }
  })
  it('recoilKick adds the wobble to the pattern kick, yaw draw first; wobbleScale 0 gives the bare pattern in radians (BL-121)', () => {
    expect(recoilKick([0.3, 0.4], 0.05, [0.5, 0.5], 0)).toEqual([rad(0.3), rad(0.4)])
    const [yaw, pitch] = recoilKick([0.3, 0.4], 0.05, [1, 0])
    expect(yaw).toBeCloseTo(rad(0.3 + 0.05), 12)
    expect(pitch).toBeCloseTo(rad(0.4 - 0.05), 12)
    expect(recoilKick([0.3, 0.4], 0.05, [0.5, 0.5])).toEqual([rad(0.3), rad(0.4)]) // draw 0.5 is no wobble, scale defaults to 1
  })
  it('30 AK-47 shots in a row with wobbleScale 0 add up to a pitch of 9.95 degrees (within 5 percent; 11.06 before BL-176), and 30 real shots from the same seed and inputs give the same recoil path (BL-121)', () => {
    const draw = lcg(5)
    let pitch = 0
    for (const kick of RECOIL.guns.ak47!.pattern) pitch += recoilKick(kick, RECOIL.guns.ak47!.wobbleDeg, [draw(), draw()], 0)[1]
    expect(Math.abs(pitch - rad(9.95)) / rad(9.95)).toBeLessThanOrEqual(0.05)
    const held = (seed: number): { yaw: number; pitch: number } => {
      const s = sim(arena(), seed)
      equip(s.state.player, 'ak47', 'p10')
      while (shotCount(s) < 30) s.tick(1, { buttons: ['fire'] })
      return { ...s.state.player.recoil }
    }
    expect(held(3)).toEqual(held(3))
  })
  it('30 held AK-47 shots through shoot() keep the full climb of 9.95 degrees within 5 percent (the recoil gate does not reset inside a burst)', () => {
    const s = sim(arena(), 3)
    equip(s.state.player, 'ak47', 'p10')
    while (shotCount(s) < 30) s.tick(1, { buttons: ['fire'] })
    const climb = s.state.player.recoil.pitch
    expect(Math.abs(climb - rad(9.95)) / rad(9.95)).toBeLessThanOrEqual(0.05)
    expect(s.state.player.burst).toBe(30)
  })
  it('a burst longer than the pattern ends with the kick [yaw 0, pitch 0.05 x s]: an Extended-mag Kestrel 31st shot kicks [0, 0.05], not like its 30th; 100 held Hailstone shots drift no more than the wobble past the table (BL-121)', () => {
    const k = sim(arena(), 2)
    k.state.player.attachment = 'extmag'
    equip(k.state.player, 'kestrel', 'p10')
    k.state.player.mag = magSize(k.state.player)
    const recoils: { yaw: number; pitch: number }[] = []
    while (recoils.length < 31) {
      const before = shotCount(k)
      k.tick(1, { buttons: ['fire'] })
      if (shotCount(k) > before) recoils.push({ ...k.state.player.recoil })
    }
    const wobble = rad(RECOIL.guns.kestrel!.wobbleDeg)
    expect(Math.abs(recoils[30]!.yaw - recoils[29]!.yaw)).toBeLessThanOrEqual(wobble + 1e-12)
    expect(Math.abs(recoils[30]!.pitch - recoils[29]!.pitch - rad(0.05))).toBeLessThanOrEqual(wobble + 1e-12)

    const h = sim(arena(), 2)
    equip(h.state.player, 'hailstone', 'p10')
    const yaws: number[] = []
    while (yaws.length < 100) {
      const before = shotCount(h)
      h.tick(1, { buttons: ['fire'] })
      if (shotCount(h) > before) yaws.push(h.state.player.recoil.yaw)
    }
    expect(Math.abs(yaws[99]! - yaws[29]!)).toBeLessThan(rad(1)) // the old repeat-the-last-entry rule drifted about 37 degrees
  })
  it('recoil offset recovers toward 0 at the tuning rate when not firing; player.recoil shows it', () => {
    const s = sim(arena())
    s.tick(45, { buttons: ['fire'] })
    s.tick(10, {}) // past the fire interval: recovery has begun
    const a = s.state.player.recoil.pitch
    s.tick(1, {})
    const b = s.state.player.recoil.pitch
    expect(a).toBeGreaterThan(rad(0.5))
    expect(a - b).toBeCloseTo(rad(RECOIL.recoverDegPerSec) * DT, 12)
    s.tick(400, {})
    expect(s.state.player.recoil).toEqual({ yaw: 0, pitch: 0 })
  })
  it('recoil does not recover while firing, and the aim angles include it while the input angles do not', () => {
    const s = sim(arena())
    s.tick(20, { buttons: ['fire'], pitch: 0.1 })
    const p = s.state.player
    expect(p.pitch).toBe(0.1)
    expect(p.aimPitch).toBeCloseTo(0.1 + p.recoil.pitch, 12)
    expect(p.recoil.pitch).toBeGreaterThan(rad(1))
  })
  it('the pattern restarts after a pause', () => {
    const s = sim(arena())
    s.tick(25, { buttons: ['fire'] })
    expect(s.state.player.burst).toBe(5)
    s.tick(30, {})
    expect(s.state.player.burst).toBe(0)
  })
})

describe('spread (BL-23)', () => {
  it('ADS spread is under 10% of hip spread', () => {
    const s = sim(arena())
    const hip = spread(s.state, 1)
    s.state.player.adsT = 1
    expect(hip).toBeCloseTo(rad(SPREAD.hipDeg.kestrel!), 12)
    expect(spread(s.state, 1)).toBeLessThan(hip * 0.1)
  })
  it('the hip spread half-angle of each gun equals the BL-80 table (fails on the old 2.5 for the Kestrel)', () => {
    const table: Record<string, number> = { kestrel: 1.5, hornet: 1.8, breaker12: 2.4, longwatch: 3.0, p10: 1.1 }
    for (const [gun, deg] of Object.entries(table)) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      expect(spread(s.state, 1), gun).toBeCloseTo(rad(deg), 12)
    }
  })
  it('ADS spread is 3% of hip spread', () => {
    for (const gun of ['kestrel', 'hornet', 'breaker12', 'longwatch', 'p10']) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      const hip = spread(s.state, 1)
      s.state.player.adsT = 1
      expect(spread(s.state, 1) / hip, gun).toBeCloseTo(0.03, 12)
    }
  })
  it('on ADS release the zoom and the spread blend back over the ADS time: between hip and ADS after 5 ticks, at the hip after 15 (BL-76, BL-23)', () => {
    const s = sim(arena())
    const hip = spread(s.state, 1)
    s.state.player.adsT = 1
    s.tick(5, {})
    const mid = s.state.player.adsT
    expect(mid).toBeGreaterThan(0.5)
    expect(mid).toBeLessThan(1)
    expect(adsZoom(s.state, 1)).toBeGreaterThan(1)
    expect(adsZoom(s.state, 1)).toBeLessThan(ADS_ZOOM.kestrel!)
    expect(spread(s.state, 1)).toBeGreaterThan(hip * 0.03)
    expect(spread(s.state, 1)).toBeLessThan(hip)
    s.tick(ticks(GUNS.kestrel!.ads) - 5, {})
    expect(s.state.player.adsT).toBeCloseTo(0, 9)
    expect(adsZoom(s.state, 1)).toBeCloseTo(1, 9)
    expect(spread(s.state, 1)).toBeCloseTo(hip, 12)
  })
  it('Breaker-12 aim-line offset is within 2.4 degrees hip and 0.072 degrees ADS when the pellet cone is zero', () => {
    const worst = (adsT: number): number => {
      const a = sim(arena()).state.player
      equip(a, 'breaker12', 'p10')
      a.adsT = adsT
      a.aimYaw = 0.3
      a.aimPitch = -0.1
      const line = lineDir(a.aimYaw, a.aimPitch)
      const next = lcg(11)
      let max = 0
      for (let i = 0; i < 2000; i++) {
        const { yaw, pitch } = aimLineAngles(a, [next(), next()])
        for (const d of pelletDirections(yaw, pitch, 0, Array.from({ length: 16 }, next))) max = Math.max(max, angleBetween(d, line))
      }
      return (max * 180) / Math.PI
    }
    expect(worst(0)).toBeLessThanOrEqual(2.4 + 1e-9)
    expect(worst(0)).toBeGreaterThan(2.0) // it does use the spread
    expect(worst(1)).toBeLessThanOrEqual(0.072 + 1e-9)
  })
  it('Breaker-12 pellets lie within 2.4 + 2.5 degrees of the crosshair hip and 0.072 + 2.5 degrees ADS (cone 5, BL-176)', () => {
    const worst = (adsT: number): number => {
      const a = sim(arena()).state.player
      equip(a, 'breaker12', 'p10')
      a.adsT = adsT
      a.aimYaw = -0.5
      a.aimPitch = 0.2
      const line = lineDir(a.aimYaw, a.aimPitch)
      const next = lcg(5)
      let max = 0
      for (let i = 0; i < 2000; i++) {
        const { yaw, pitch } = aimLineAngles(a, [next(), next()])
        for (const d of pelletDirections(yaw, pitch, rad(GUNS.breaker12!.coneDeg! / 2), Array.from({ length: 16 }, next))) max = Math.max(max, angleBetween(d, line))
      }
      return (max * 180) / Math.PI
    }
    expect(worst(0)).toBeLessThanOrEqual(4.9 + 1e-9)
    expect(worst(0)).toBeGreaterThan(4.5)
    expect(worst(1)).toBeLessThanOrEqual(2.572 + 1e-9)
  })
  it('airborne spread is 3.0 x grounded spread', () => {
    const s = sim(arena())
    const grounded = spread(s.state, 1)
    s.state.player.grounded = false
    expect(spread(s.state, 1) / grounded).toBeCloseTo(3, 12)
  })
  it('a shot in the air really lands wider: the same gun RNG draws give a 3x larger offset on a wall', () => {
    const offset = (airborne: boolean): number => {
      const s = sim(arena([{ min: [20, 0, 29], max: [80, 20, 30] }]), 5)
      if (airborne) {
        s.state.player.grounded = false
        s.state.player.pos[1] = 10
      }
      s.tick(1, { buttons: ['fire'] })
      const from = s.events.find((e) => e.type === 'shot')!.pos!
      const at = s.events.find((e) => e.type === 'hit')!.pos!
      return Math.hypot(at[0] - from[0], at[1] - from[1])
    }
    expect(offset(true) / offset(false)).toBeGreaterThan(2.9)
    expect(offset(true) / offset(false)).toBeLessThan(3.2)
  })
  it('spread is 0 for an unknown actor id', () => {
    expect(spread(sim(arena()).state, 99)).toBe(0)
  })
})

describe('weapon switch (BL-24)', () => {
  it('keys 1, 2 and 3 select slot 1, slot 2 and slot 3; the key of the gun in hand does nothing (BL-90)', () => {
    const s = sim(arena())
    const p = s.state.player
    expect([p.slot, p.weapon]).toEqual([0, 'kestrel'])
    s.tick(1, { buttons: ['weapon2'] })
    expect([p.slot, p.weapon]).toEqual([1, 'hornet'])
    s.tick(1, {})
    s.tick(1, { buttons: ['weapon3'] })
    expect([p.slot, p.weapon]).toEqual([2, 'p10'])
    s.tick(1, {})
    s.tick(1, { buttons: ['weapon1'] })
    expect([p.slot, p.weapon]).toEqual([0, 'kestrel'])
    s.tick(1, {})
    const lock = p.switchLock
    s.tick(1, { buttons: ['weapon1'] })
    expect(p.switchLock).toBe(Math.max(0, lock - 1))
    expect(p.weapon).toBe('kestrel')
  })
  it('each gun keeps its own magazine while stowed; slots 2 and 3 are full at match start (BL-90)', () => {
    const s = sim(arena())
    const p = s.state.player
    expect([p.mag, p.mags[1], p.mags[2]]).toEqual([GUNS.kestrel!.mag, GUNS.hornet!.mag, GUNS.p10!.mag])
    p.mag = GUNS.kestrel!.mag - 5 // five rounds fired, set directly so the test does not depend on the fire rate
    s.tick(1, {})
    s.tick(1, { buttons: ['weapon2'] })
    expect(p.mag).toBe(GUNS.hornet!.mag)
    s.tick(40, {})
    s.tick(1, { buttons: ['weapon1'] })
    expect(p.weapon).toBe('kestrel')
    expect(p.mag).toBe(GUNS.kestrel!.mag - 5)
    expect(p.mags[1]).toBe(GUNS.hornet!.mag)
  })
  it('the switch time, fire lock, reload cancel and ADS end hold for every pair of slots (BL-90)', () => {
    const keys = ['weapon1', 'weapon2', 'weapon3'] as const
    for (let from = 0; from < 3; from++)
      for (let to = 0; to < 3; to++) {
        if (from === to) continue
        const s = sim(arena())
        const p = s.state.player
        s.tick(1, { buttons: [keys[from]!] })
        s.tick(30, {})
        expect(p.slot).toBe(from)
        p.mag = 1
        s.tick(1, { buttons: ['reload'] })
        s.tick(3, {})
        expect(p.reloading).toBe(true)
        s.tick(1, { buttons: [keys[to]!, 'ads'] })
        const press = s.state.tick
        expect([p.slot, p.reloading, p.switchLock, p.ads], `${from}->${to}`).toEqual([to, false, 24, false])
        s.tick(40, { buttons: ['fire'] })
        expect(shotTicks(s)[0]! - press, `${from}->${to}`).toBe(24)
      }
  })
  it('a switch starts the new gun from the hip: no leftover ADS blend zooms the Longwatch (BL-24, BL-76)', () => {
    const s = sim(arena())
    const p = s.state.player
    equip(p, 'kestrel', 'p10', 'longwatch')
    p.adsT = 1
    s.tick(1, { buttons: ['weapon2', 'ads'] })
    expect([p.weapon, p.adsT, zoomOf(p)]).toEqual(['longwatch', 0, 1])
    s.tick(5, { buttons: ['ads'] }) // ADS is blocked for the switch time
    expect(zoomOf(p)).toBe(1)
  })
  it('the key of an empty slot does nothing (BL-90)', () => {
    const s = sim(arena())
    equip(s.state.player, 'kestrel', 'p10')
    s.tick(1, { buttons: ['weapon2'] })
    expect([s.state.player.slot, s.state.player.weapon, s.state.player.switchLock]).toEqual([0, 'kestrel', 0])
  })
  it('every slot keeps its magazine across a trip to each other slot and back, slot 3 included (BL-90)', () => {
    const keys = ['weapon1', 'weapon2', 'weapon3'] as const
    for (let from = 0; from < 3; from++)
      for (let to = 0; to < 3; to++) {
        if (from === to) continue
        const s = sim(arena())
        const p = s.state.player
        s.tick(1, { buttons: [keys[from]!] })
        s.tick(30, {})
        p.mag = 7 // distinct from every full magazine
        s.tick(1, { buttons: [keys[to]!] })
        s.tick(30, {})
        expect(p.mags[from], `${from}->${to} stowed`).toBe(7)
        expect(p.mag, `${from}->${to} new`).toBe(GUNS[p.weapon!]!.mag)
        s.tick(1, { buttons: [keys[from]!] })
        expect([p.slot, p.mag], `${from}->${to}->${from}`).toEqual([from, 7])
      }
  })
  it('firing the last round leaves the gun in hand empty in every slot, and the next fire press reloads from that slot\'s reserve (BL-90, BL-122)', () => {
    for (const slot of [0, 1, 2] as const) {
      const s = sim(arena())
      const p = s.state.player
      s.tick(1, { buttons: [(['weapon1', 'weapon2', 'weapon3'] as const)[slot]] })
      s.tick(30, {})
      p.mag = 1
      s.tick(1, { buttons: ['fire'] })
      expect(p.slot).toBe(slot)
      expect(p.mag, `slot ${slot + 1}`).toBe(0)
      expect(p.reloading).toBe(false)
      s.tick(20, { buttons: ['fire'] })
      expect(p.reloading, `slot ${slot + 1} reload`).toBe(true)
      s.tick(ticks(GUNS[p.weapon!]!.reload) + 1, {})
      expect([p.mag, p.reserve[slot]], `slot ${slot + 1} topped up`).toEqual([GUNS[p.weapon!]!.mag, GUNS[p.weapon!]!.reserve - GUNS[p.weapon!]!.mag])
    }
  })
  it('player.weapon changes at the key press and fire is locked for 24 ticks', () => {
    const s = sim(arena())
    s.tick(1, { buttons: ['weapon3'] })
    const press = s.state.tick
    expect(s.state.player.weapon).toBe('p10')
    s.tick(40, { buttons: ['fire'] })
    expect(ticks(SWITCH_TIME)).toBe(24)
    expect(shotTicks(s)[0]! - press).toBe(24)
  })
  it('pressing the key of the gun in hand does nothing', () => {
    const s = sim(arena())
    s.tick(1, { buttons: ['weapon1'] })
    expect(s.state.player.switchLock).toBe(0)
  })
})

describe('aim down sights (BL-76)', () => {
  it('ADS zoom of every gun equals the BL-78 table (fails on the old 1.25 and 3 values)', () => {
    const table: Record<string, number> = { kestrel: 2, hornet: 1.8, breaker12: 1.5, longwatch: 6, p10: 1.5 }
    for (const [gun, zoom] of Object.entries(table)) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      s.state.player.adsT = 1
      expect(adsZoom(s.state, 1), gun).toBe(zoom)
      expect(ADS_ZOOM[gun], gun).toBe(zoom)
      s.state.player.adsT = 0
      expect(adsZoom(s.state, 1), gun).toBe(1)
    }
  })
  it('a dead actor has no zoom: the camera does not stay scoped while the player waits to respawn', () => {
    const s = sim(arena())
    equip(s.state.player, 'longwatch', 'p10')
    s.state.player.adsT = 1
    expect(adsZoom(s.state, 1)).toBe(6)
    s.state.player.alive = false
    expect(adsZoom(s.state, 1)).toBe(1)
  })
  it("ADS reaches full zoom after the gun's ADS time (+-1 tick)", () => {
    for (const gun of ['kestrel', 'p10', 'longwatch']) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      const n = ticks(GUNS[gun]!.ads)
      s.tick(n - 2, { buttons: ['ads'] })
      expect(adsZoom(s.state, 1), gun).toBeLessThan(ADS_ZOOM[gun]!)
      s.tick(2, { buttons: ['ads'] })
      expect(adsZoom(s.state, 1), gun).toBeCloseTo(ADS_ZOOM[gun]!, 9)
      s.tick(n, {}) // and back on release
      expect(adsZoom(s.state, 1), gun).toBeCloseTo(1, 9)
    }
  })
  it('sprint cannot coexist with ADS; reload start ends ADS; a fire or ADS press edge ends sprint', () => {
    const s = sim(arena())
    s.state.player.sprinting = true
    s.tick(1, { buttons: ['ads'], moveZ: 1 }) // the ADS press edge ends sprint, so ADS is active at once
    expect(s.state.player.sprinting).toBe(false)
    expect(s.state.player.ads).toBe(true)
    const forced = sim(arena())
    forced.state.player.sprinting = true
    forced.state.player.input = { ...forced.state.player.input, buttons: 2 } // ADS already held: no press edge
    forced.tick(1, { buttons: ['ads'], moveZ: 1 })
    expect(forced.state.player.sprinting).toBe(true)
    expect(forced.state.player.ads).toBe(false) // ADS active = held && !sprinting
    const fire = sim(arena())
    fire.state.player.sprinting = true
    fire.tick(1, { buttons: ['fire'], moveZ: 1 })
    expect(fire.state.player.sprinting).toBe(false)
    const reload = sim(arena())
    reload.state.player.sprinting = true
    reload.state.player.mag = 5
    reload.tick(1, { buttons: ['reload'], moveZ: 1 })
    expect(reload.state.player.sprinting).toBe(false)
  })
  it('player.ads is true on the press when the conditions hold; spread and move speed interpolate over the ADS time', () => {
    const s = sim(arena())
    const hip = spread(s.state, 1)
    s.tick(1, { buttons: ['ads'] })
    expect(s.state.player.ads).toBe(true)
    const spreads = [spread(s.state, 1)]
    for (let i = 0; i < 14; i++) {
      s.tick(1, { buttons: ['ads'] })
      spreads.push(spread(s.state, 1))
    }
    expect(spreads[0]).toBeLessThan(hip)
    for (let i = 1; i < spreads.length; i++) expect(spreads[i]!).toBeLessThan(spreads[i - 1]!)
    expect(spreads.at(-1)).toBeCloseTo(hip * SPREAD.adsFactor, 12)
    const walk = sim(arena())
    const speeds = walk.tick(30, { buttons: ['ads'], moveZ: 1 })
    expect(speeds[7]!).toBeGreaterThan(MOVE.adsWalk) // still on the way down at tick 8
    expect(speeds.at(-1)).toBeCloseTo(MOVE.adsWalk, 6)
  })
})

describe('glass (BL-86)', () => {
  const window = { min: [48, 1, 40] as [number, number, number], max: [52, 2.4, 41] as [number, number, number], material: 'glass' }
  /** One Kestrel shot at an enemy 30 m away, the map having the glass box in between or not. */
  function oneShot(boxes: (typeof window)[]) {
    const s = sim(arena(boxes))
    equip(s.state.player, 'kestrel', 'p10')
    const enemy = addEnemy(s, 30)
    s.state.player.adsT = 1
    const hold = { buttons: ['ads' as const, 'fire' as const], pitch: pitchAt(30, 1.2) }
    while (!s.events.some((e) => e.type === 'shot')) s.tick(1, hold)
    return { s, enemy }
  }
  it('a bullet fired through a window damages the enemy behind it, with falloff from the full distance and no hit event or hole on the glass', () => {
    const through = oneShot([window])
    const open = oneShot([])
    const hits = through.s.events.filter((e) => e.type === 'hit')
    expect(hits).toHaveLength(1) // only the enemy: no hit event (so no bullet hole) on the glass
    expect(hits[0]!.targetId).toBe(through.enemy.id)
    expect(hits[0]!.damage).toBeGreaterThan(0)
    expect(hits[0]!.damage).toBe(open.s.events.find((e) => e.type === 'hit')!.damage) // same falloff as with no glass: the full 30 m counts
    expect(through.enemy.hp).toBe(open.enemy.hp)
  })
  it('a solid wall of the same size still stops the bullet and makes a hole', () => {
    const wall = oneShot([{ ...window, material: 'concrete' }])
    const hits = wall.s.events.filter((e) => e.type === 'hit')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.targetId).toBeUndefined()
    expect(wall.enemy.hp).toBe(100)
  })
  it('ray modes: the solid ray stops at a glass box, the sight ray passes it', () => {
    // A missile travels the solid ray, which stops at the glass; a bullet and, since 2026-12-24, a frag grenade travel the sight ray, which does not.
    const boxes = [window]
    expect(raycastBoxes([50, 1.5, 50], [0, 0, -1], boxes, Infinity, 'solid')).toEqual({ index: 0, t: 9 })
    expect(raycastBoxes([50, 1.5, 50], [0, 0, -1], boxes, Infinity, 'sight')).toBeNull()
  })
})

describe('Hailstone: machine gun (BL-89, BL-176)', () => {
  /** One shot at `distance` m, ADS fully raised, aimed `aimY` m above the target's feet. */
  const oneShot = (distance: number, aimY: number) => {
    const d = duel(distance, 'hailstone')
    d.hold.pitch = pitchAt(distance, aimY)
    d.s.tick(1, { ...d.hold, buttons: ['ads', 'fire'] })
    const hit = d.s.events.find((e) => e.type === 'hit')
    const kill = d.s.events.find((e) => e.type === 'kill')
    return { d, hit, kill }
  }

  it('Hailstone: one head hit (332) kills in the same tick; one body hit (83) leaves 17 HP and two kill (166); a limb hit (62.25) leaves 37.75 HP (BL-20); the same at 5 m and at the far range (80 m)', () => {
    for (const [aimY, zone, damage] of [[1.2, 'body', 83], [1.7, 'head', 332], [0.5, 'limb', 62.25]] as const) {
      for (const distance of [5, 80]) {
        const { d, hit, kill } = oneShot(distance, aimY)
        const label = `${zone} at ${distance} m`
        expect(hit, label).toMatchObject({ zone, damage })
        if (zone === 'head') {
          expect(kill, label).toBeDefined()
          expect(kill!.tick, label).toBe(hit!.tick)
          expect(d.enemy.alive, label).toBe(false)
          continue
        }
        expect(kill, label).toBeUndefined()
        expect(d.enemy.hp, label).toBe(zone === 'body' ? 17 : 37.75)
      }
    }
    for (const distance of [5, 80]) {
      const two = duel(distance, 'hailstone')
      fireShots(two, 2)
      expect(two.enemy.alive, `two body hits at ${distance} m`).toBe(false)
    }
    expect(falloffDamage('hailstone', 0)).toBe(83)
    expect(falloffDamage('hailstone', 60)).toBe(83)
    expect(falloffDamage('hailstone', 200)).toBe(83)
  })
  it('holding fire with the Hailstone fires every 4 ticks (900 RPM), mag 100, ADS 0.25 s; the 100th round leaves the magazine empty and the next fire press reloads from the reserve of 200 (BL-122)', () => {
    const s = sim(arena())
    equip(s.state.player, 'hailstone', 'p10')
    expect(s.state.player.mag).toBe(100)
    s.tick(100, { buttons: ['fire'] })
    const t = shotTicks(s)
    expect(t.length).toBeGreaterThan(20)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(4)
    expect(ticks(GUNS.hailstone!.ads)).toBe(15)

    // The 100th round: the magazine stays empty; the held fire button starts the 3.0 s reload when the 4-tick lock ends and the next shot follows its end.
    const x = sim(arena())
    equip(x.state.player, 'hailstone', 'p10')
    x.state.player.mag = 1
    x.tick(1, { buttons: ['fire'] })
    expect(x.state.player.mag).toBe(0)
    expect(x.state.player.reloading).toBe(false)
    x.tick(8, { buttons: ['fire'] })
    expect(shotCount(x)).toBe(1)
    expect(x.state.player.reloading).toBe(true)
    x.tick(ticks(GUNS.hailstone!.reload), { buttons: ['fire'] })
    expect(x.state.player.reserve[0]).toBe(100) // 100 rounds taken from the 200
    expect(x.state.player.mag).toBe(100 - (shotCount(x) - 1)) // and the held fire button shoots as soon as the reload is over
    expect(shotCount(x)).toBeGreaterThanOrEqual(2)

    // Extended mag 150; the R key on a part-full magazine still takes the 3.0 s reload.
    const e = sim(arena())
    equip(e.state.player, 'hailstone', 'p10')
    e.state.player.attachment = 'extmag'
    expect(magSize(e.state.player)).toBe(150)
    e.state.player.mag = 1
    e.tick(1, { buttons: ['reload'] })
    e.tick(ticks(GUNS.hailstone!.reload) + 2, {})
    expect(e.state.player.mag).toBe(150)
  })
})

describe('AK-47: a stamped rifle (BL-118)', () => {
  /** The kill-time setup of BL-81: ADS fully raised before the first shot, aim line at `aimY` m above the target's feet, 5 m away. */
  const killRun = (aimY: number, n: number) => {
    const d = duel(5, 'ak47')
    d.hold.pitch = pitchAt(5, aimY)
    fireShots(d, n)
    return { d, hits: d.s.events.filter((e) => e.type === 'hit'), kill: d.s.events.find((e) => e.type === 'kill') }
  }

  it('AK-47: 2 body hits at 5 m kill (50 x 2 = 100 in 6 ticks, +-1), 1 does not (50); 2 head hits kill (75 x 2 = 150), 1 does not; 6 ticks between shots; mag 50, reserve 150, reload 2.5 s, ADS 0.28 s (mag and reserve 30 and 90 before BL-176)', () => {
    const two = killRun(1.2, 2)
    expect(two.hits.map((h) => [h.zone, h.damage])).toEqual([['body', 50], ['body', 50]])
    expect(Math.abs(two.kill!.tick - two.hits[0]!.tick - 6)).toBeLessThanOrEqual(1)
    expect(two.d.enemy.alive).toBe(false)
    const one = killRun(1.2, 1)
    expect(one.d.enemy.alive).toBe(true)
    expect(one.d.enemy.hp).toBe(50) // 100 - 50
    const oneHead = killRun(1.7, 1) // BL-20: head x4, so one head hit (200) kills
    expect(oneHead.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 200]])
    expect(oneHead.d.enemy.alive).toBe(false)
    expect(fireInterval(GUNS.ak47!)).toBe(6)
    expect(GUNS.ak47).toMatchObject({ mag: 50, reserve: 150, reload: 2.5, ads: 0.28 })
    expect(ticks(GUNS.ak47!.reload)).toBe(150)
  })
  it('damage falloff of the AK-47 is 50 at 25 m and nearer, 38 at 50 m and beyond, linear between (BL-176)', () => {
    expect(falloffDamage('ak47', 0)).toBe(50)
    expect(falloffDamage('ak47', 25)).toBe(50)
    expect(falloffDamage('ak47', 37.5)).toBeCloseTo(44, 9)
    expect(falloffDamage('ak47', 50)).toBe(38)
    expect(falloffDamage('ak47', 90)).toBe(38)
  })
  it('Extended mag gives the AK-47 75 (50 x 1.5, BL-176)', () => {
    const x = sim(arena())
    equip(x.state.player, 'ak47', 'p10')
    x.state.player.attachment = 'extmag'
    expect(magSize(x.state.player)).toBe(75)
  })
})

describe('new guns: Harrier, Gannet, Wren (BL-81)', () => {
  /** Kill-time setup of BL-81: ADS fully raised before the first shot, aim line at `aimY` m above the target's feet, 5 m away. */
  const killRun = (gun: string, aimY: number, n: number) => {
    const d = duel(5, gun)
    d.hold.pitch = pitchAt(5, aimY)
    fireShots(d, n)
    const hits = d.s.events.filter((e) => e.type === 'hit')
    const kill = d.s.events.find((e) => e.type === 'kill')
    return { d, hits, kill }
  }

  it('Harrier: 3 body hits at 5 m kill (48 x 3 = 144 in 24 ticks, +-1), 2 do not (96); 2 head hits kill (72 x 2 = 144); body shots aim at y 1.2 m, head shots at y 1.7 m, ADS fully raised on the first shot; 12 ticks between shots; mag 15, reload 2.4 s, ADS 0.30 s', () => {
    const three = killRun('harrier', 1.2, 3)
    expect(three.hits.map((h) => [h.zone, h.damage])).toEqual([['body', 48], ['body', 48], ['body', 48]])
    expect(Math.abs(three.kill!.tick - three.hits[0]!.tick - 24)).toBeLessThanOrEqual(1)
    expect(three.d.enemy.alive).toBe(false)
    const two = killRun('harrier', 1.2, 2)
    expect(two.d.enemy.alive).toBe(true)
    expect(two.d.enemy.hp).toBe(4) // 100 - 96
    const head = killRun('harrier', 1.7, 1) // BL-20: one head hit (192) kills
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 192]])
    expect(head.d.enemy.alive).toBe(false)
    expect(fireInterval(GUNS.harrier!)).toBe(12)
    expect(GUNS.harrier).toMatchObject({ mag: 15, reload: 2.4, ads: 0.3 })
    expect(ticks(GUNS.harrier!.reload)).toBe(144)
    expect(ticks(GUNS.harrier!.ads)).toBe(18)
  })
  it('Gannet: 3 body hits at 5 m (aim y 1.2 m, ADS fully raised on the first shot) kill (34 x 3 = 102) in 14 ticks (+-1), 2 do not (68); mag 60, reload 4.2 s, ADS 0.35 s (BL-176: it was 4 hits, 28 x 4, 21 ticks)', () => {
    const three = killRun('gannet', 1.2, 3)
    expect(three.hits.map((h) => h.damage)).toEqual([34, 34, 34])
    expect(Math.abs(three.kill!.tick - three.hits[0]!.tick - 14)).toBeLessThanOrEqual(1)
    const two = killRun('gannet', 1.2, 2)
    expect(two.d.enemy.alive).toBe(true)
    expect(two.d.enemy.hp).toBe(32) // 100 - 68
    expect(GUNS.gannet).toMatchObject({ mag: 60, reload: 4.2, ads: 0.35 })
    expect(ticks(GUNS.gannet!.reload)).toBe(252)
  })
  it('Wren: 4 body hits at 5 m (aim y 1.2 m, ADS fully raised on the first shot) kill (30 x 4 = 120) in 18 ticks (+-1), 3 do not (90); mag 20, reload 1.6 s, ADS 0.12 s (BL-176: the damage was 26)', () => {
    const four = killRun('wren', 1.2, 4)
    expect(four.hits.map((h) => h.damage)).toEqual([30, 30, 30, 30])
    expect(Math.abs(four.kill!.tick - four.hits[0]!.tick - 18)).toBeLessThanOrEqual(1)
    const three = killRun('wren', 1.2, 3)
    expect(three.d.enemy.alive).toBe(true)
    expect(three.d.enemy.hp).toBe(10) // 100 - 90
    expect(GUNS.wren).toMatchObject({ mag: 20, reload: 1.6, ads: 0.12 })
    expect(ticks(GUNS.wren!.reload)).toBe(96)
    expect(ticks(GUNS.wren!.ads)).toBe(7)
  })
  it('damage falloff of Harrier, Gannet and Wren is 48/40, 34/26 and 30/18 at the near and far ranges and flat beyond (BL-176)', () => {
    for (const [gun, near, far, rNear, rFar] of [['harrier', 48, 40, 30, 60], ['gannet', 34, 26, 20, 40], ['wren', 30, 18, 15, 30]] as const) {
      expect(falloffDamage(gun, 0), gun).toBe(near)
      expect(falloffDamage(gun, rNear), gun).toBe(near)
      expect(falloffDamage(gun, (rNear + rFar) / 2), gun).toBeCloseTo((near + far) / 2, 9)
      expect(falloffDamage(gun, rFar), gun).toBe(far)
      expect(falloffDamage(gun, rFar + 50), gun).toBe(far)
    }
  })
  it('holding fire with the Harrier fires every 12 ticks; Extended mag gives Harrier 22, Gannet 90, Wren 30', () => {
    const s = sim(arena())
    equip(s.state.player, 'harrier', 'p10')
    s.tick(100, { buttons: ['fire'] })
    const t = shotTicks(s)
    expect(t.length).toBeGreaterThan(5)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(12)
    for (const [gun, mag] of [['harrier', 22], ['gannet', 90], ['wren', 30]] as const) {
      const x = sim(arena())
      equip(x.state.player, gun, 'p10')
      x.state.player.attachment = 'extmag'
      expect(magSize(x.state.player), gun).toBe(mag)
      x.state.player.mag = 1
      x.tick(1, { buttons: ['reload'] }) // a part-full magazine: the R key reloads (instant refill only applies to firing the last round)
      x.tick(ticks(GUNS[gun]!.reload) + 2, {})
      expect(x.state.player.mag, gun).toBe(mag)
    }
  })
  it('Extended mag belongs to the primary: the P-10 in hand keeps 12, and equip fills the primary to the extended size', () => {
    const s = sim(arena())
    const p = s.state.player
    p.attachment = 'extmag'
    equip(p, 'kestrel', 'p10')
    expect(p.mag).toBe(45)
    expect(p.mags[2]).toBe(GUNS.p10!.mag)
    p.weapon = 'p10'
    expect(magSize(p)).toBe(GUNS.p10!.mag)
    p.weapon = 'kestrel'
    expect(magSize(p)).toBe(45)
  })
  it('Extended mag applies to slot 1 only: a slot-2 gun keeps its base size, also across a real switch and after a reload (BL-90, BL-122)', () => {
    const s = sim(arena())
    const p = s.state.player
    p.attachment = 'extmag'
    equip(p, 'kestrel', 'p10', 'hornet')
    expect([p.mag, p.mags[1], p.mags[2]]).toEqual([45, GUNS.hornet!.mag, GUNS.p10!.mag])
    s.tick(1, { buttons: ['weapon2'] })
    s.tick(30, {})
    expect([p.weapon, magSize(p)]).toEqual(['hornet', GUNS.hornet!.mag])
    p.mag = 1
    s.tick(1, { buttons: ['fire'] }) // the last round leaves the gun empty; the next fire press reloads to the base size
    expect(p.mag).toBe(0)
    s.tick(20, { buttons: ['fire'] })
    s.tick(ticks(GUNS.hornet!.reload) + 1, {})
    expect(p.mag).toBe(GUNS.hornet!.mag)
    s.tick(1, { buttons: ['weapon1'] })
    s.tick(30, {})
    expect([p.weapon, p.mag, magSize(p)]).toEqual(['kestrel', 45, 45])
    p.mag = 1
    s.tick(1, { buttons: ['reload'] })
    s.tick(ticks(GUNS.kestrel!.reload) + 2, {})
    expect(p.mag).toBe(45)
  })
  it('a reload started with the R key on a part-full magazine takes the table time for each new gun', () => {
    for (const gun of ['harrier', 'gannet', 'wren']) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      s.state.player.mag = 1
      s.tick(1, { buttons: ['reload'] })
      s.tick(400, {})
      const r = s.events.filter((e) => e.type === 'reload')
      expect(r.map((e) => e.done), gun).toEqual([false, true])
      expect(r[1]!.tick - r[0]!.tick, gun).toBe(ticks(GUNS[gun]!.reload))
    }
  })
})

describe('Petrel missile launcher (BL-83)', () => {
  type V = [number, number, number]
  const EYE: V = [50, 1.65, 50]
  const near = (a: V, b: V, tol = 1e-6): void => a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(tol))
  /** A player with the Petrel, fully aimed (spread about 0.03°), in the given map. */
  const launcher = (map = arena()) => {
    const s = sim(map)
    equip(s.state.player, 'petrel', 'p10')
    s.state.player.adsT = 1
    return s
  }
  /** Taps fire for one tick (the launch tick L); returns L. */
  const launch = (s: ReturnType<typeof launcher>, pitch = 0, yaw?: number): number => {
    s.tick(1, { buttons: ['ads', 'fire'], pitch, yaw })
    return s.state.tick
  }
  const explosions = (s: ReturnType<typeof launcher>) => s.events.filter((e) => e.type === 'explosion')
  const hold = (pitch = 0) => ({ buttons: ['ads' as const], pitch })
  const dirOf = (s: ReturnType<typeof launcher>): V => {
    const v = s.state.projectiles[0]!.vel
    return [v[0] / 30, v[1] / 30, v[2] / 30]
  }

  it('a Petrel shot adds one projectile of kind missile with a numeric id, ownerId and fuseTicks 300 to state in the launch tick, at the muzzle point', () => {
    const s = launcher()
    launch(s)
    expect(s.state.projectiles).toHaveLength(1)
    const m = s.state.projectiles[0]!
    expect(m).toMatchObject({ kind: 'missile', ownerId: s.state.player.id, fuseTicks: 300 })
    expect(typeof m.id).toBe('number')
    const d = dirOf(s)
    near(m.pos, [EYE[0] + d[0] * 0.5, EYE[1] + d[1] * 0.5, EYE[2] + d[2] * 0.5])
    expect(Math.hypot(...m.vel)).toBeCloseTo(30, 9)
    expect(s.events.filter((e) => e.type === 'shot' && e.weapon === 'petrel')).toHaveLength(1)
  })
  it('the missile first moves in the tick after the launch: 0.5 m per tick along the aim line, fuseTicks 299 after tick L + 1', () => {
    const s = launcher()
    launch(s)
    const start = [...s.state.projectiles[0]!.pos] as V
    s.tick(1, hold())
    const m = s.state.projectiles[0]!
    expect(s.state.tick).toBe(2)
    near(m.pos, [start[0] + m.vel[0] / 60, start[1] + m.vel[1] / 60, start[2] + m.vel[2] / 60])
    expect(Math.hypot(m.pos[0] - start[0], m.pos[1] - start[1], m.pos[2] - start[2])).toBeCloseTo(0.5, 9)
    expect(m.fuseTicks).toBe(299)
    s.tick(1, hold())
    expect(s.state.projectiles[0]!.fuseTicks).toBe(298)
  })
  it('a missile explodes on a wall, on the ground and on glass at the first contact, and not before', () => {
    const wallAt = (material: string) => {
      const s = launcher(arena([{ min: [45, 0, 40], max: [55, 5, 41], material }]))
      const L = launch(s)
      s.tick(16, hold()) // after tick L + 16 the head is 8 m out: z 41.5 or more, no contact yet
      expect(s.state.projectiles).toHaveLength(1)
      expect(explosions(s)).toHaveLength(0)
      s.tick(3, hold())
      const e = explosions(s)
      expect(e).toHaveLength(1)
      expect(e[0]!.tick).toBeGreaterThanOrEqual(L + 17)
      expect(e[0]!.tick).toBeLessThanOrEqual(L + 18)
      expect(Math.abs(e[0]!.pos![2] - 41.1)).toBeLessThan(0.02) // the wall face z 41 plus the 0.1 m back-off
      expect(s.state.projectiles).toHaveLength(0)
    }
    wallAt('concrete')
    wallAt('glass')
    const g = launcher()
    const L = launch(g, -0.5) // 0.5 rad down: the head reaches y 0 after 3.44 m from the eye, 6 moves
    g.tick(5, hold(-0.5))
    expect(explosions(g)).toHaveLength(0)
    g.tick(1, hold(-0.5))
    const e = explosions(g)
    expect(e).toHaveLength(1)
    expect(e[0]!.tick).toBe(L + 6)
    expect(e[0]!.pos![1]).toBeGreaterThanOrEqual(0)
    expect(e[0]!.pos![1]).toBeLessThan(0.2)
  })
  it("a missile explodes on a living enemy actor's box, and passes through a teammate and through a dead enemy's box", () => {
    const s = launcher()
    const mate = addEnemy(s, 6, 3, 'A')
    const corpse = addEnemy(s, 10, 4, 'B')
    bury(corpse)
    const foe = addEnemy(s, 20, 5, 'B')
    launch(s)
    s.tick(60, hold())
    const e = explosions(s)
    expect(e).toHaveLength(1)
    expect(Math.abs(e[0]!.pos![2] - 30.4)).toBeLessThan(0.02) // the foe's near face z 30.3 plus the back-off
    expect(foe.hp).toBeLessThan(100)
    expect(mate.hp).toBe(100)
    expect(corpse.hp).toBe(100)
  })
  it('a missile at 30 m/s does not pass through a 0.3 m glass or wall box', () => {
    for (const material of ['glass', 'concrete']) {
      const s = launcher(arena([{ min: [40, 0, 39.7], max: [60, 5, 40], material }]))
      launch(s)
      s.tick(60, hold())
      const e = explosions(s)
      expect(e, material).toHaveLength(1)
      expect(Math.abs(e[0]!.pos![2] - 40.1), material).toBeLessThan(0.02)
    }
  })
  it('a Petrel fired with a wall 0.3 m in front of the eye explodes at that wall in tick L + 1 (the first segment is tested from the eye); one fired from inside a box explodes in tick L + 1 at the eye', () => {
    const s = launcher(arena([{ min: [40, 0, 49.6], max: [60, 5, 49.7] }])) // face 0.3 m in front of the eye (z 50), closer than the 0.5 m muzzle
    const L = launch(s)
    s.tick(1, hold())
    const e = explosions(s)
    expect(e).toHaveLength(1)
    expect(e[0]!.tick).toBe(L + 1)
    expect(Math.abs(e[0]!.pos![2] - 49.8)).toBeLessThan(0.02)
    const t = launcher()
    const L2 = launch(t)
    t.map.boxes.push({ min: [49.9, 1.5, 49.9], max: [50.1, 1.8, 50.1], material: 'concrete' }) // a box round the eye
    t.tick(1, hold())
    const e2 = explosions(t)
    expect(e2).toHaveLength(1)
    expect(e2[0]!.tick).toBe(L2 + 1)
    near(e2[0]!.pos! as V, EYE, 1e-3)
  })
  it('a Petrel that explodes beside its owner through the sim hurts the owner for 50% of the full-damage figure at that distance (BL-84)', () => {
    const s = launcher(arena([{ min: [40, 0, 49.6], max: [60, 5, 49.7] }])) // the wall 0.3 m in front of the eye: the blast is a metre from the owner
    launch(s)
    s.tick(1, hold())
    const centre = explosions(s)[0]!.pos!
    const b = actorBox(s.state.player)
    const d = Math.hypot(centre[0] - (b.min[0] + b.max[0]) / 2, centre[1] - (b.min[1] + b.max[1]) / 2, centre[2] - (b.min[2] + b.max[2]) / 2)
    const full = GUNS.petrel!.damageNear * (1 - d / GUNS.petrel!.rangeFar)
    const hit = s.events.find((e) => e.type === 'hit' && e.targetId === s.state.player.id)!
    expect(d).toBeLessThan(GUNS.petrel!.rangeFar)
    expect(hit.damage).toBeCloseTo(full / 2, 9)
  })
  it('on a synthetic test map with no boxes and bounds larger than 150 m (for example 400 × 12 × 60), a missile is still in state after tick L + 299 (fuseTicks 1) and explodes in tick L + 300 (explosion event with tick L + 300)', () => {
    const big = { ...arena(), bounds: { min: [0, 0, 0] as V, max: [400, 12, 60] as V } }
    const s = launcher(big)
    const L = launch(s, 0, -Math.PI / 2) // yaw -90°: along +x
    expect(dirOf(s)[0]).toBeGreaterThan(0.999)
    s.tick(298, hold())
    s.tick(1, hold())
    expect(s.state.tick).toBe(L + 299)
    expect(s.state.projectiles).toHaveLength(1)
    expect(s.state.projectiles[0]!.fuseTicks).toBe(1)
    expect(explosions(s)).toHaveLength(0)
    s.tick(1, hold())
    const e = explosions(s)
    expect(e).toHaveLength(1)
    expect(e[0]!.tick).toBe(L + 300)
    expect(e[0]!.pos![0]).toBeGreaterThan(50 + 149) // 300 moves of 0.5 m from the muzzle, no back-off at fuse expiry
    expect(s.state.projectiles).toHaveLength(0)
  })
  it('on Saltworks a missile that leaves the map bounds explodes at the last position inside them', () => {
    const s = launcher(saltworks)
    launch(s, 1.2) // steep up, out of the 12 m high bounds
    let last = [...s.state.projectiles[0]!.pos] as V
    for (let i = 0; i < 60 && explosions(s).length === 0; i++) {
      s.tick(1, hold(1.2))
      if (s.state.projectiles[0]) last = [...s.state.projectiles[0].pos] as V
    }
    const e = explosions(s)
    expect(e).toHaveLength(1)
    expect(e[0]!.pos![1]).toBeLessThanOrEqual(12)
    expect(e[0]!.pos![1]).toBeGreaterThan(11)
    near(e[0]!.pos! as V, last, 1e-9)
  })
  it('the missile never reaches tick 300 on Saltworks: every free line there is under 150 m (the longest is 100.7 m, 201 ticks)', () => {
    const [min, max] = [saltworks.bounds.min, saltworks.bounds.max]
    expect(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])).toBeLessThan(150)
    for (const dir of [0, 0.5, 1, 1.6, 2.4, 3.1, 4, 5]) {
      const s = launcher(saltworks)
      const L = launch(s, 0.05, dir)
      s.tick(299, hold(0.05))
      const e = explosions(s)
      expect(e, `yaw ${dir}`).toHaveLength(1)
      expect(e[0]!.tick, `yaw ${dir}`).toBeLessThan(L + 300)
    }
  })
  it('Petrel fire interval is 200 ticks; the second missile empties the magazine and the held fire button reloads it (3.0 s, 4 reserve) before the third; mag 2, reload 3.0 s (the R key on a part-full magazine takes 3.0 s, BL-16, BL-122)', () => {
    expect(fireInterval(GUNS.petrel!)).toBe(200)
    expect(GUNS.petrel).toMatchObject({ mag: 2, reload: 3.0 })
    const s = launcher()
    s.tick(650, { buttons: ['ads', 'fire'] })
    const t = shotTicks(s)
    expect(t).toHaveLength(3)
    expect(t[1]! - t[0]!).toBe(200)
    expect(t[2]! - t[1]!).toBe(200 + ticks(GUNS.petrel!.reload)) // the 200-tick lock ends, then the reload runs
    expect(s.state.player.reserve[0]).toBe(GUNS.petrel!.reserve - 2)
    const r = launcher()
    r.state.player.mag = 1
    r.tick(1, { buttons: ['reload'] })
    r.tick(400, {})
    const ev = r.events.filter((e) => e.type === 'reload')
    expect(ev.map((e) => e.done)).toEqual([false, true])
    expect(ev[1]!.tick - ev[0]!.tick).toBe(180)
  })
  it('the recoil recovery gate does not scale with the Petrel 200-tick interval: it is capped at the longest other gun interval, so the second missile is not aimed 2 degrees high', () => {
    const others = Object.entries(GUNS).filter(([, g]) => !g.missile).map(([, g]) => fireInterval(g))
    expect(recoilGate(GUNS.petrel!)).toBe(Math.max(...others))
    expect(recoilGate(GUNS.petrel!)).toBe(88) // the AWP's 88 ticks (BL-126) is the longest gun interval; it was the Longwatch's 80
    expect(recoilGate(GUNS.kestrel!)).toBe(5)
    const s = launcher()
    const L = launch(s)
    expect(s.state.player.recoil.pitch).toBeGreaterThan(rad(1.9)) // the kick of 2.0° (± wobble)
    s.tick(199, hold())
    expect(s.state.tick).toBe(L + 199)
    expect(s.state.player.recoil.pitch).toBe(0)
    s.tick(1, { buttons: ['ads', 'fire'] })
    expect(shotTicks(s)).toEqual([L, L + 200])
    const second = s.state.projectiles.find((m) => m.fuseTicks === 300)!
    expect(second.vel[1] / 30).toBeLessThan(0.001) // flies level, not 2° up (sin 2° = 0.035)
  })
})

describe('Breaker-12 pellets and per-shell reload (BL-53)', () => {
  const EYE: Vec3 = [50, 1.65, 50]
  const toward = (from: Vec3, to: Vec3): Vec3 => {
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
    const len = Math.hypot(d[0]!, d[1]!, d[2]!)
    return [d[0]! / len, d[1]! / len, d[2]! / len]
  }
  const breaker = (boxes: { min: Vec3; max: Vec3; material?: string }[] = [], seed = 1) => {
    const s = sim(arena(boxes), seed)
    equip(s.state.player, 'breaker12', 'p10')
    return s
  }
  const shotHits = (ev: SimEvent[], targetId: number): SimEvent[] => ev.filter((e) => e.type === 'hit' && e.targetId === targetId)

  it('at 8 m with 5, 6, 7 and 8 body pellets the shot kills an unarmoured actor (21 x 5 = 105); with 4 body pellets it does not (BL-176; 6 m and 6 pellets of 18 before)', () => {
    const onBody = toward(EYE, [50, 1.2, 42])
    const aside = toward(EYE, [51.3, 1.2, 42]) // 1 m beside the target's box
    for (const [n, dead] of [[8, true], [7, true], [6, true], [5, true], [4, false]] as const) {
      const s = breaker()
      const enemy = addEnemy(s, 8)
      const ev: SimEvent[] = []
      firePellets(s.state, s.state.player, EYE, Array.from({ length: 8 }, (_, i) => (i < n ? onBody : aside)), [enemy], s.map, ev)
      expect(shotHits(ev, enemy.id).length, `${n} pellets`).toBe(Math.min(n, 5)) // the fifth kills; later body pellets pass the dead actor
      expect(enemy.alive, `${n} pellets`).toBe(!dead)
    }
  })
  it('pellet directions all lie inside the cone (half the full angle from the aim line)', () => {
    const half = rad(GUNS.breaker12!.coneDeg! / 2)
    const line = lineDir(0.7, -0.3)
    const next = lcg(3)
    let max = 0
    for (let i = 0; i < 2000; i++) for (const d of pelletDirections(0.7, -0.3, half, Array.from({ length: 16 }, next))) max = Math.max(max, angleBetween(d, line))
    expect(max).toBeLessThanOrEqual(half + 1e-9)
    expect(max).toBeGreaterThan(half * 0.95) // the cone is really used
  })
  it('aimed at y 1.2 m (inside the body zone) of a standing target at 6 m, in ADS, at least 90% of 1,000 seeded shots kill', () => {
    let kills = 0
    for (let seed = 1; seed <= 1000; seed++) {
      const s = breaker([], seed)
      const enemy = addEnemy(s, 6)
      s.state.player.adsT = 1
      s.tick(1, { buttons: ['ads', 'fire'], pitch: pitchAt(6, 1.2) })
      if (!enemy.alive) kills++
    }
    expect(kills).toBeGreaterThanOrEqual(900)
  })
  it('aimed at y 1.2 m of a standing target at 8 m with armour 100 and a helmet, in ADS, at least 900 of 1,000 seeded shots kill with ONE shot (BL-176, the one-shot line of the Breaker-12 band; measured 0.99)', () => {
    let kills = 0
    for (let seed = 1; seed <= 1000; seed++) {
      const s = breaker([], seed)
      const enemy = addEnemy(s, 8)
      enemy.armour = 100
      enemy.helmet = true
      s.state.player.adsT = 1
      s.tick(1, { buttons: ['ads', 'fire'], pitch: pitchAt(8, 1.2) })
      if (!enemy.alive) kills++
    }
    expect(kills).toBeGreaterThanOrEqual(900)
  })
  it('each pellet gets its own seeded spread: a Breaker-12 shot draws 20 numbers from the gun RNG, every other gun 4', () => {
    const draws = (gun: string): number => {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      const ref = { rng: s.state.rng }
      s.tick(1, { buttons: ['fire'] })
      let n = 0
      while (ref.rng !== s.state.rng && n < 50) {
        random(ref)
        n++
      }
      return n
    }
    expect(draws('breaker12')).toBe(20)
    for (const gun of ['kestrel', 'hornet', 'longwatch', 'harrier', 'gannet', 'wren']) expect(draws(gun), gun).toBe(4)
    // the 8 pellets of one shot land in different places, and a different seed gives a different pattern
    const wall = [{ min: [20, 0, 29] as Vec3, max: [80, 20, 30] as Vec3 }]
    const spots = (seed: number): string[] => {
      const s = breaker(wall, seed)
      s.tick(1, { buttons: ['fire'] })
      return s.events.filter((e) => e.type === 'hit').map((e) => e.pos!.join(','))
    }
    const one = spots(1)
    expect(one.length).toBe(8)
    expect(new Set(one).size).toBe(8)
    expect(spots(2)).not.toEqual(one)
  })
  it('a Breaker-12 shot draws 2 aim-line numbers first, then 2 per pellet, then 2 for the recoil wobble (BL-53, BL-80)', () => {
    const s = breaker([{ min: [20, 0, 29], max: [80, 20, 30] }], 7)
    const p = s.state.player
    const ref = { rng: s.state.rng }
    const d = Array.from({ length: 20 }, () => random(ref))
    const line = aimLineAngles(p, [d[0]!, d[1]!])
    const dirs = pelletDirections(line.yaw, line.pitch, rad(GUNS.breaker12!.coneDeg! / 2), d.slice(2, 18))
    s.tick(1, { buttons: ['fire'] })
    const hits = s.events.filter((e) => e.type === 'hit')
    expect(hits.length).toBe(8)
    dirs.forEach((dir, i) => {
      const k = (EYE[2] - 30) / -dir[2] // the wall's near face is z = 30
      const at = hits[i]!.pos!
      expect(at[0], `pellet ${i} x`).toBeCloseTo(EYE[0] + dir[0] * k, 4)
      expect(at[1], `pellet ${i} y`).toBeCloseTo(EYE[1] + dir[1] * k, 4)
    })
    const wobble = rad(RECOIL.guns.breaker12!.wobbleDeg)
    expect(p.recoil.yaw).toBeCloseTo(wobble * (2 * d[18]! - 1), 9)
    expect(p.recoil.pitch).toBeCloseTo(rad(2) + wobble * (2 * d[19]! - 1), 9)
  })
  it('Breaker-12 damage per pellet falls from 21 at 8 m to 8 at 14 m (BL-176)', () => {
    const damageAt = (t: number): number => {
      const s = breaker()
      const enemy = addEnemy(s, t + 0.3) // the front face is `t` m from the muzzle
      const ev: SimEvent[] = []
      firePellets(s.state, s.state.player, [50, 1.2, 50], [[0, 0, -1]], [enemy], s.map, ev)
      return shotHits(ev, enemy.id)[0]!.damage!
    }
    expect(damageAt(3)).toBeCloseTo(21, 9)
    expect(damageAt(8)).toBeCloseTo(21, 9)
    expect(damageAt(11)).toBeCloseTo(14.5, 9)
    expect(damageAt(14)).toBeCloseTo(8, 9)
    expect(damageAt(20)).toBeCloseTo(8, 9)
  })
  it('the zone multiplier applies per pellet: a head pellet and a limb pellet of one shot deal their own zone damage (BL-53)', () => {
    const s = breaker()
    const enemy = addEnemy(s, 6)
    const ev: SimEvent[] = []
    firePellets(s.state, s.state.player, EYE, [toward(EYE, [50, 1.7, 44]), toward(EYE, [50, 0.3, 44]), toward(EYE, [50, 1.2, 44])], [enemy], s.map, ev)
    const hits = shotHits(ev, enemy.id)
    expect(hits.map((h) => h.zone)).toEqual(['head', 'limb', 'body'])
    expect(hits.map((h) => h.damage)).toEqual([21 * zoneMultiplier('head'), 21 * zoneMultiplier('limb'), 21 * zoneMultiplier('body')])
    expect(new Set(hits.map((h) => h.damage)).size).toBe(3)
  })
  it('a Breaker-12 shot uses one magazine round, emits one shot event and one hit event per pellet that lands', () => {
    const s = breaker([{ min: [20, 0, 29], max: [80, 20, 30] }])
    s.tick(1, { buttons: ['fire'] })
    expect(s.state.player.mag).toBe(GUNS.breaker12!.mag - 1)
    expect(s.events.filter((e) => e.type === 'shot').length).toBe(1)
    expect(s.events.filter((e) => e.type === 'hit').length).toBe(8)
  })
  it('when the third pellet kills, the later pellets pass the dead actor and no second kill event is emitted', () => {
    const s = breaker()
    const first = addEnemy(s, 4)
    first.hp = 63 // three pellets of 21
    const second = addEnemy(s, 6, 3)
    second.hp = 120 // five pellets of 21 (105) must leave him alive
    const ev: SimEvent[] = []
    firePellets(s.state, s.state.player, [50, 1.2, 50], Array.from({ length: 8 }, (): Vec3 => [0, 0, -1]), [first, second], s.map, ev)
    expect(ev.filter((e) => e.type === 'kill').length).toBe(1)
    expect(ev.find((e) => e.type === 'kill')!.targetId).toBe(first.id)
    expect(shotHits(ev, first.id).length).toBe(3)
    expect(shotHits(ev, second.id).length).toBe(5)
    expect(second.alive).toBe(true)
    expect(second.hp).toBe(15)
    expect(first.deaths).toBe(1)
  })
  it('Breaker-12 pellets pass through a glass box without a hit event', () => {
    const run = (material: string): SimEvent[] => {
      const s = breaker([{ min: [40, 0, 46], max: [60, 3, 47], material }])
      const enemy = addEnemy(s, 6.3)
      const ev: SimEvent[] = []
      firePellets(s.state, s.state.player, [50, 1.2, 50], Array.from({ length: 5 }, (): Vec3 => [0, 0, -1]), [enemy], s.map, ev) // 5 x 21 = 105: the fifth pellet kills, every pellet still lands a hit event
      return ev
    }
    const glass = run('glass')
    expect(glass.filter((e) => e.type === 'hit').length).toBe(5)
    expect(glass.every((e) => e.type !== 'hit' || e.targetId === 2)).toBe(true) // no hit on the glass itself
    expect(run('concrete').every((e) => e.type !== 'hit' || e.targetId === undefined)).toBe(true) // a solid box takes them all
  })

  it('Breaker-12 pellets pass through a protected actor to the enemy behind him (BL-53, BL-44)', () => {
    const s = breaker()
    const shielded = addEnemy(s, 3)
    shielded.protectedUntil = 1000
    const behind = addEnemy(s, 5, 3)
    s.state.player.adsT = 1
    s.tick(1, { buttons: ['ads', 'fire'], pitch: pitchAt(5, 1.2) })
    expect(behind.hp).toBeLessThan(100)
    expect(shielded.hp).toBe(100)
    expect(shotHits(s.events, shielded.id)).toHaveLength(0)
  })

  describe('reload, one shell at a time', () => {
    const start = (mag: number) => {
      const s = breaker()
      s.state.player.mag = mag
      s.tick(1, { buttons: ['reload'] }) // tick 0: the start
      return s
    }
    const reloadEvents = (s: ReturnType<typeof breaker>): boolean[] => s.events.filter((e) => e.type === 'reload').map((e) => e.done!)
    it('reload adds one shell every 30 ticks, an empty magazine of 6 is full after 180 ticks with one start event and one done event, and a held fire with at least 1 shell loaded ends the reload and shoots in the same tick without a done event', () => {
      const s = start(0)
      expect(s.state.player.reloading).toBe(true)
      for (let shell = 1; shell <= 6; shell++) {
        s.tick(29)
        expect(s.state.player.mag).toBe(shell - 1)
        s.tick(1)
        expect(s.state.player.mag).toBe(shell)
      }
      expect(s.state.player.reloading).toBe(false)
      expect(reloadEvents(s)).toEqual([false, true])
      // an Extended mag counts: 9 shells, 270 ticks
      const x = breaker()
      x.state.player.attachment = 'extmag'
      x.state.player.mag = 0
      x.tick(1, { buttons: ['reload'] })
      x.tick(269)
      expect(x.state.player.mag).toBe(8)
      x.tick(1)
      expect(x.state.player.mag).toBe(9)
      expect(x.state.player.reloading).toBe(false)
      // the interrupt: 2 shells loaded after 70 ticks, fire held shoots at once, keeps the 2 shells (one is spent), no done event
      const i = start(0)
      i.tick(69)
      expect(i.state.player.mag).toBe(2)
      i.tick(1, { buttons: ['fire'] })
      expect(i.state.player.reloading).toBe(false)
      expect(i.state.player.mag).toBe(1)
      expect(i.events.filter((e) => e.type === 'shot').length).toBe(1)
      expect(reloadEvents(i)).toEqual([false])
    })
    it('with 0 shells loaded a held fire does nothing and the reload goes on', () => {
      const s = start(0)
      s.tick(29, { buttons: ['fire'] })
      expect(s.events.filter((e) => e.type === 'shot').length).toBe(0)
      expect(s.state.player.reloading).toBe(true)
      expect(s.state.player.mag).toBe(0)
      s.tick(1, { buttons: ['fire'] }) // the first shell lands
      expect(s.state.player.mag).toBe(1)
      expect(s.state.player.reloading).toBe(true)
    })
    it('a weapon switch cancels the shell reload and keeps the shells loaded so far', () => {
      const s = start(0)
      s.tick(40)
      s.tick(1, { buttons: ['weapon3'] })
      expect(s.state.player.reloading).toBe(false)
      expect(s.state.player.mags[0]).toBe(1)
    })
    it('the other guns keep their one-timer reload', () => {
      const s = sim(arena())
      s.state.player.mag = 0
      s.tick(1, { buttons: ['reload'] })
      s.tick(ticks(GUNS.kestrel!.reload))
      expect(s.state.player.mag).toBe(GUNS.kestrel!.mag)
    })
  })
})

describe('seven guns with real names (BL-125 to BL-128)', () => {
  /** One press every `interval` ticks, `n` times (semi-auto guns), then lets the trigger go. */
  const tapEvery = (d: ReturnType<typeof duel>, n: number, interval: number): void => {
    for (let i = 0; i < n; i++) {
      d.s.tick(1, { ...d.hold, buttons: ['ads', 'fire'] })
      d.s.tick(interval - 1, d.hold)
    }
  }
  /** Kill-time setup of BL-81: ADS fully raised before the first shot, aim line at `aimY` m above the target's feet, 5 m away; `interval` taps a semi-auto gun, absent holds fire. */
  const killRun = (gun: string, aimY: number, n: number, interval?: number) => {
    const d = duel(5, gun)
    d.hold.pitch = pitchAt(5, aimY)
    if (interval) tapEvery(d, n, interval)
    else fireShots(d, n)
    return { d, hits: d.s.events.filter((e) => e.type === 'hit'), kill: d.s.events.find((e) => e.type === 'kill') }
  }
  /** Bullets of `gun` in `zone` at `t` m (falloff applied) that kill an unarmoured 100 HP actor, and the HP left one bullet short. */
  const bulletsToKill = (gun: string, t: number, zone: 'body' | 'head' | 'limb' = 'body'): { n: number; hpBefore: number } => {
    const s = sim(arena())
    const enemy = addEnemy(s, 5)
    const events: SimEvent[] = []
    let n = 0
    let hpBefore = 100
    while (enemy.alive && n < 60) {
      hpBefore = enemy.hp
      applyShotHit(s.state, s.state.player, gun, { t, pos: [50, 1, 45], normal: [0, 0, 1], target: enemy, zone }, events)
      n++
    }
    return { n, hpBefore }
  }
  const killTime = (r: ReturnType<typeof killRun>): number => r.kill!.tick - r.hits[0]!.tick

  it('Glock-18: 4 body hits at 5 m kill in 27 ticks (+-1), 3 do not; 1 head hit kills; mag 20, reserve 60, reload 2.3 s, ADS 0.15 s; damage 30 at 10 m and nearer and 22 at 20 m and beyond (BL-176: 25 and 17)', () => {
    const four = killRun('glock18', 1.2, 4, 9)
    expect(four.hits.map((h) => h.damage)).toEqual([30, 30, 30, 30])
    expect(Math.abs(killTime(four) - 27)).toBeLessThanOrEqual(1)
    const three = killRun('glock18', 1.2, 3, 9)
    expect([three.d.enemy.alive, three.d.enemy.hp]).toEqual([true, 10])
    const head = killRun('glock18', 1.7, 1, 9)
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 120]])
    expect(head.d.enemy.alive).toBe(false)
    expect([falloffDamage('glock18', 0), falloffDamage('glock18', 10), falloffDamage('glock18', 20), falloffDamage('glock18', 90)]).toEqual([30, 30, 22, 22])
    expect(GUNS.glock18).toMatchObject({ mag: 20, reserve: 60, reload: 2.3, ads: 0.15 })
    expect([ticks(GUNS.glock18!.reload), ticks(GUNS.glock18!.ads)]).toEqual([138, 9])
    // at 20 m and beyond: 5 body hits kill (110) and 4 do not; a head hit does 88 (2 hits); a limb hit at 5 m 22.5 (5 hits)
    expect(bulletsToKill('glock18', 20)).toEqual({ n: 5, hpBefore: 100 - 4 * 22 })
    expect(bulletsToKill('glock18', 20, 'head').n).toBe(2)
    expect(bulletsToKill('glock18', 5, 'limb').n).toBe(5)
  })
  it('Desert Eagle: 2 body hits at 5 m kill in 14 ticks (+-1), 1 does not (75); 1 head hit kills at 5 m and at 28 m; 2 body hits still kill at 28 m and beyond (55 x 2 = 110) and 1 does not; mag 7, reserve 21, reload 2.2 s, ADS 0.20 s; damage 75 at 12 m and nearer, 65 at 20 m and 55 at 28 m and beyond (P9)', () => {
    const two = killRun('deagle', 1.2, 2, 14)
    expect(two.hits.map((h) => h.damage)).toEqual([75, 75])
    expect(Math.abs(killTime(two) - 14)).toBeLessThanOrEqual(1)
    const one = killRun('deagle', 1.2, 1, 14)
    expect([one.d.enemy.alive, one.d.enemy.hp]).toEqual([true, 25])
    const head = killRun('deagle', 1.7, 1, 14)
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 300]])
    expect(head.d.enemy.alive).toBe(false)
    expect([falloffDamage('deagle', 0), falloffDamage('deagle', 12), falloffDamage('deagle', 20), falloffDamage('deagle', 28), falloffDamage('deagle', 90)]).toEqual([75, 75, 65, 55, 55])
    for (const d of [5, 28, 90]) {
      expect(bulletsToKill('deagle', d, 'head').n, `head ${d} m`).toBe(1)
      expect(bulletsToKill('deagle', d), `body ${d} m`).toEqual({ n: 2, hpBefore: 100 - falloffDamage('deagle', d) })
    }
    expect(GUNS.deagle).toMatchObject({ mag: 7, reserve: 21, reload: 2.2, ads: 0.2 })
    expect([ticks(GUNS.deagle!.reload), ticks(GUNS.deagle!.ads)]).toEqual([132, 12])
  })
  it('Desert Eagle limb hits (P9): one limb hit at 5 m does 56.25 and 2 kill; at 28 m one does 41.25, 2 do not kill (82.5) and 3 kill; 2 kill up to about 18.7 m and 3 beyond', () => {
    expect(falloffDamage('deagle', 5) * zoneMultiplier('limb')).toBeCloseTo(56.25, 9)
    expect(falloffDamage('deagle', 28) * zoneMultiplier('limb')).toBeCloseTo(41.25, 9)
    expect(bulletsToKill('deagle', 5, 'limb').n).toBe(2)
    expect(bulletsToKill('deagle', 28, 'limb').n).toBe(3)
    expect(bulletsToKill('deagle', 18.5, 'limb').n).toBe(2)
    expect(bulletsToKill('deagle', 18.9, 'limb').n).toBe(3)
  })
  it('Glock-18 holding the trigger fires one shot; presses 8 ticks apart fire once and 9 ticks apart fire twice', () => {
    const held = duel(5, 'glock18')
    held.s.tick(60, { ...held.hold, buttons: ['ads', 'fire'] })
    expect(shotCount(held.s)).toBe(1)
    for (const [gap, shots] of [[8, 1], [9, 2]] as const) {
      const s = sim(arena())
      equip(s.state.player, 'glock18', 'kestrel')
      s.tick(1, { buttons: ['fire'] })
      s.tick(gap - 1, {})
      s.tick(1, { buttons: ['fire'] })
      s.tick(20, {})
      expect(shotCount(s), `${gap} ticks`).toBe(shots)
    }
  })
  it('Desert Eagle presses 13 ticks apart fire once and 14 ticks apart fire twice (semiInterval 0.23 s)', () => {
    for (const [gap, shots] of [[13, 1], [14, 2]] as const) {
      const s = sim(arena())
      equip(s.state.player, 'deagle', 'kestrel')
      s.tick(1, { buttons: ['fire'] })
      s.tick(gap - 1, {})
      s.tick(1, { buttons: ['fire'] })
      s.tick(30, {})
      expect(shotCount(s), `${gap} ticks`).toBe(shots)
    }
  })
  it('AWP: 1 body hit at 5 m kills, also an actor with armour 100 and a helmet (112.1 HP); 1 head hit kills; 1 limb hit does not (86.25) and 2 do; damage is 115 at every range; 88 ticks between shots when the trigger is held; mag 5, reserve 10, reload 3.7 s, ADS 0.5 s', () => {
    const body = killRun('awp', 1.2, 1)
    expect(body.hits.map((h) => [h.zone, h.damage])).toEqual([['body', 115]])
    expect(body.d.enemy.alive).toBe(false)
    const head = killRun('awp', 1.7, 1)
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 460]])
    expect(head.d.enemy.alive).toBe(false)
    const limb = killRun('awp', 0.5, 1)
    expect(limb.hits.map((h) => [h.zone, h.damage])).toEqual([['limb', 86.25]])
    expect([limb.d.enemy.alive, limb.d.enemy.hp]).toEqual([true, 13.75])
    expect(bulletsToKill('awp', 5, 'limb').n).toBe(2)
    for (const d of [0, 5, 30, 100, 400]) expect(falloffDamage('awp', d)).toBe(115)
    // armour 100 and a helmet: a body hit takes 112.125 HP and kills
    const s = sim(arena())
    const armoured = addEnemy(s, 5)
    armoured.armour = 100
    armoured.helmet = true
    const ev: SimEvent[] = []
    applyShotHit(s.state, s.state.player, 'awp', { t: 5, pos: [50, 1, 45], normal: [0, 0, 1], target: armoured, zone: 'body' }, ev)
    expect(armoured.alive).toBe(false)
    expect(Math.abs(ev.find((e) => e.type === 'hit')!.damage! - 112.125)).toBeLessThan(1e-9) // the HP loss, 115 less the 2.875 the armour takes
    // held fire: 88 ticks between shots
    const h = sim(arena())
    equip(h.state.player, 'awp', 'p10')
    h.tick(400, { buttons: ['fire'] })
    const t = shotTicks(h)
    expect(t.length).toBeGreaterThan(3)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(88)
    expect(GUNS.awp).toMatchObject({ mag: 5, reserve: 10, reload: 3.7, ads: 0.5 })
    expect([ticks(GUNS.awp!.reload), ticks(GUNS.awp!.ads)]).toEqual([222, 30])
  })
  it('AUG: 4 body hits at 5 m kill in 18 ticks (+-1), 3 do not; 1 head hit kills; at 50 m 5 body hits kill and 4 do not; damage 27 at 25 m and nearer and 20 at 50 m and beyond; 6 ticks between shots; mag 30, reserve 90, reload 3.0 s, ADS 0.30 s (BL-176: 26, 19 and 3.8 s)', () => {
    const four = killRun('aug', 1.2, 4)
    expect(four.hits.map((h) => h.damage)).toEqual([27, 27, 27, 27])
    expect(Math.abs(killTime(four) - 18)).toBeLessThanOrEqual(1)
    const three = killRun('aug', 1.2, 3)
    expect([three.d.enemy.alive, three.d.enemy.hp]).toEqual([true, 19])
    const head = killRun('aug', 1.7, 1)
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 108]])
    expect(head.d.enemy.alive).toBe(false)
    expect([falloffDamage('aug', 25), falloffDamage('aug', 50), falloffDamage('aug', 120)]).toEqual([27, 20, 20])
    expect(bulletsToKill('aug', 50)).toEqual({ n: 5, hpBefore: 100 - 4 * 20 })
    expect(bulletsToKill('aug', 50, 'head').n).toBe(2) // 80 per head hit
    expect(fireInterval(GUNS.aug!)).toBe(6)
    expect(GUNS.aug).toMatchObject({ mag: 30, reserve: 90, reload: 3.0, ads: 0.3 })
    expect([ticks(GUNS.aug!.reload), ticks(GUNS.aug!.ads)]).toEqual([180, 18])
  })
  it('P90: 5 body hits at 5 m kill in 16 ticks (+-1), 4 do not; 1 head hit does not kill and 2 do; at 22 m 9 body hits kill and 8 do not; damage 24 at 10 m and nearer and 12 at 22 m and beyond (BL-176: 15); 4 ticks between shots; mag 50, reserve 100, reload 3.3 s, ADS 0.15 s', () => {
    const five = killRun('p90', 1.2, 5)
    expect(five.hits.map((h) => h.damage)).toEqual([24, 24, 24, 24, 24])
    expect(Math.abs(killTime(five) - 16)).toBeLessThanOrEqual(1)
    const four = killRun('p90', 1.2, 4)
    expect([four.d.enemy.alive, four.d.enemy.hp]).toEqual([true, 4])
    const oneHead = killRun('p90', 1.7, 1)
    expect(oneHead.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 96]]) // P90 head hit (96) does not kill
    expect([oneHead.d.enemy.alive, oneHead.d.enemy.hp]).toEqual([true, 4])
    const twoHead = killRun('p90', 1.7, 2)
    expect(twoHead.d.enemy.alive).toBe(false)
    expect([falloffDamage('p90', 10), falloffDamage('p90', 22), falloffDamage('p90', 90)]).toEqual([24, 12, 12])
    expect(bulletsToKill('p90', 22)).toEqual({ n: 9, hpBefore: 100 - 8 * 12 })
    expect(bulletsToKill('p90', 22, 'head').n).toBe(3) // 48 per head hit
    expect(fireInterval(GUNS.p90!)).toBe(4)
    expect(GUNS.p90).toMatchObject({ mag: 50, reserve: 100, reload: 3.3, ads: 0.15 })
    expect([ticks(GUNS.p90!.reload), ticks(GUNS.p90!.ads)]).toEqual([198, 9])
  })
  it('M249: 4 body hits at 5 m kill in 15 ticks (+-1), 3 do not; 1 head hit kills; at 42 m 5 body hits kill and 4 do not; damage 29 at 20 m and nearer and 22 at 42 m and beyond; mag 100, reserve 200, reload 5.7 s, ADS 0.40 s; 5 ticks between shots', () => {
    const four = killRun('m249', 1.2, 4)
    expect(four.hits.map((h) => h.damage)).toEqual([29, 29, 29, 29])
    expect(Math.abs(killTime(four) - 15)).toBeLessThanOrEqual(1)
    const three = killRun('m249', 1.2, 3)
    expect([three.d.enemy.alive, three.d.enemy.hp]).toEqual([true, 13])
    const head = killRun('m249', 1.7, 1)
    expect(head.hits.map((h) => [h.zone, h.damage])).toEqual([['head', 116]])
    expect(head.d.enemy.alive).toBe(false)
    expect([falloffDamage('m249', 20), falloffDamage('m249', 42), falloffDamage('m249', 90)]).toEqual([29, 22, 22])
    expect(bulletsToKill('m249', 42)).toEqual({ n: 5, hpBefore: 100 - 4 * 22 })
    expect(fireInterval(GUNS.m249!)).toBe(5)
    expect(GUNS.m249).toMatchObject({ mag: 100, reserve: 200, reload: 5.7, ads: 0.4 })
    expect([ticks(GUNS.m249!.reload), ticks(GUNS.m249!.ads)]).toEqual([342, 24])
  })
  it('XM1014: at 6 m with 6 body pellets the shot kills and with 5 it does not; damage per pellet is 19 at 6 m and nearer and 9 at 13 m and beyond; 21 ticks between shots when the trigger is held; mag 7, reserve 32', () => {
    const onBody = ((): Vec3 => {
      const d = [0, 1.2 - 1.65, -6]
      const len = Math.hypot(d[0]!, d[1]!, d[2]!)
      return [d[0]! / len, d[1]! / len, d[2]! / len]
    })()
    const aside: Vec3 = [0.2, -0.07, -0.97]
    for (const [n, dead] of [[6, true], [5, false]] as const) {
      const s = sim(arena())
      equip(s.state.player, 'xm1014', 'p10')
      const enemy = addEnemy(s, 6)
      const ev: SimEvent[] = []
      firePellets(s.state, s.state.player, [50, 1.65, 50], Array.from({ length: 6 }, (_, i) => (i < n ? onBody : aside)), [enemy], s.map, ev)
      expect(enemy.alive, `${n} pellets`).toBe(!dead)
      if (!dead) expect(Math.abs(enemy.hp - (100 - 5 * 19))).toBeLessThan(1e-9)
    }
    expect([falloffDamage('xm1014', 0), falloffDamage('xm1014', 6), falloffDamage('xm1014', 13), falloffDamage('xm1014', 60)]).toEqual([19, 19, 9, 9])
    expect(6 * falloffDamage('xm1014', 13)).toBe(54) // a full shot at 13 m and beyond
    expect(bulletsToKill('xm1014', 5, 'head').n).toBe(2) // 76 per head pellet
    const s = sim(arena())
    equip(s.state.player, 'xm1014', 'p10')
    expect([s.state.player.mag, s.state.player.reserve[0]]).toEqual([7, 32])
    s.tick(100, { buttons: ['fire'] })
    const t = shotTicks(s)
    expect(t.length).toBeGreaterThan(3)
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(21)
    expect(GUNS.xm1014).toMatchObject({ pellets: 6, coneDeg: 6, mag: 7, reserve: 32 })
  })
  it('XM1014 reload adds one shell every 30 ticks from the reserve, a held fire with at least 1 shell loaded interrupts it and shoots in the same tick, and a shot draws 16 numbers from the gun RNG', () => {
    const start = (mag: number) => {
      const s = sim(arena())
      equip(s.state.player, 'xm1014', 'p10')
      s.state.player.mag = mag
      s.tick(1, { buttons: ['reload'] })
      return s
    }
    const s = start(0)
    for (let shell = 1; shell <= 7; shell++) {
      s.tick(29)
      expect(s.state.player.mag).toBe(shell - 1)
      s.tick(1)
      expect(s.state.player.mag).toBe(shell)
      expect(s.state.player.reserve[0]).toBe(32 - shell)
    }
    expect(s.state.player.reloading).toBe(false)
    expect(s.events.filter((e) => e.type === 'reload').map((e) => e.done)).toEqual([false, true])
    const i = start(0)
    i.tick(69) // 2 shells after 70 ticks
    expect(i.state.player.mag).toBe(2)
    i.tick(1, { buttons: ['fire'] })
    expect([i.state.player.reloading, i.state.player.mag, shotCount(i)]).toEqual([false, 1, 1])
    const x = sim(arena())
    equip(x.state.player, 'xm1014', 'p10')
    const ref = { rng: x.state.rng }
    x.tick(1, { buttons: ['fire'] })
    let n = 0
    while (ref.rng !== x.state.rng && n < 50) {
      random(ref)
      n++
    }
    expect(n).toBe(16) // 2 aim line + 2 x 6 pellets + 2 wobble
  })
  it('the 18 guns: every one reloads from the reserve in its table time (R key on a part-full magazine), by shell for the shotguns', () => {
    for (const gun of ['glock18', 'deagle', 'awp', 'aug', 'p90', 'm249']) {
      const s = sim(arena())
      equip(s.state.player, gun, 'p10')
      const g = GUNS[gun]!
      s.state.player.mag = 1
      s.tick(1, { buttons: ['reload'] })
      s.tick(400)
      const r = s.events.filter((e) => e.type === 'reload')
      expect(r.map((e) => e.done), gun).toEqual([false, true])
      expect(r[1]!.tick - r[0]!.tick, gun).toBe(ticks(g.reload))
      expect([s.state.player.mag, s.state.player.reserve[0]], gun).toEqual([g.mag, g.reserve - (g.mag - 1)])
    }
  })
  it('Extended mag gives the AWP 7 and leaves its reserve at 10; the AUG 45, the P90 75, the XM1014 10, the M249 150; the pistols take none (BL-82, C11)', () => {
    for (const [gun, mag] of [['awp', 7], ['aug', 45], ['p90', 75], ['xm1014', 10], ['m249', 150]] as const) {
      const x = sim(arena())
      x.state.player.attachment = 'extmag'
      equip(x.state.player, gun, 'p10')
      expect(magSize(x.state.player), gun).toBe(mag)
      expect([x.state.player.mag, x.state.player.reserve[0]], gun).toEqual([mag, GUNS[gun]!.reserve])
    }
    for (const gun of ['glock18', 'deagle']) {
      const x = sim(arena())
      x.state.player.attachment = 'extmag'
      equip(x.state.player, 'kestrel', gun)
      x.state.player.weapon = gun
      x.state.player.slot = 2
      expect(magSize(x.state.player), gun).toBe(GUNS[gun]!.mag)
      expect(x.state.player.mags[2], gun).toBe(GUNS[gun]!.mag)
    }
  })
  it('100 held M249 shots end with a total yaw within 5 percent of the 30-shot total (BL-121, BL-128)', () => {
    const pattern = RECOIL.guns.m249!.pattern
    const total = (n: number): number => {
      let yaw = 0
      for (let i = 0; i < n; i++) yaw += recoilKick(patternKick(pattern, i), RECOIL.guns.m249!.wobbleDeg, [0.5, 0.5], 0)[0]
      return yaw
    }
    expect(Math.abs(total(30))).toBeGreaterThan(rad(1)) // the table does sway to one side
    expect(Math.abs(total(100) - total(30)) / Math.abs(total(30))).toBeLessThanOrEqual(0.05)
    // through shoot(): the seeded wobble of the 70 extra shots is the only drift left
    const h = sim(arena(), 2)
    equip(h.state.player, 'm249', 'p10')
    const yaws: number[] = []
    while (yaws.length < 100) {
      const before = shotCount(h)
      h.tick(1, { buttons: ['fire'] })
      if (shotCount(h) > before) yaws.push(h.state.player.recoil.yaw)
    }
    expect(Math.abs(yaws[99]! - yaws[29]!)).toBeLessThan(rad(1))
  })
})

describe('the reload time of every gun is unchanged by the rack on every reload (BL-150, RK9)', () => {
  it('every gun reloads in the ticks of a table typed in the test, from mag 0 and from a partial magazine, and the Breaker-12 and the XM1014 one shell per 30 ticks', () => {
    // BL-149, RK9: the sim is unchanged, a shot needs `!a.reloading` (src/sim/weapons.ts:134) and the rack sits inside `GUNS[weapon].reload`. The ticks are typed from the spec, not read from `ticks(GUNS...)`: N = round(T x 60)
    const TICKS: Record<string, number> = {
      kestrel: 132, hornet: 114, wren: 96, p90: 198, harrier: 144, aug: 180, ak47: 150, p10: 84, glock18: 138, deagle: 132, gannet: 252, hailstone: 180, m249: 342, longwatch: 180, awp: 222, petrel: 180,
    }
    const SHELLS: Record<string, number> = { breaker12: 6, xm1014: 7 } // the magazine sizes of the two pellet guns
    const run = (id: string, mag: number): { start: number; done: number; dones: number; mag: number } => {
      const s = sim(arena())
      equip(s.state.player, id, 'p10')
      s.state.player.mag = mag
      s.tick(1, { buttons: ['reload'] })
      s.tick(500, {})
      const r = s.events.filter((e) => e.type === 'reload')
      return { start: r[0]!.tick, done: r[r.length - 1]!.tick, dones: r.filter((e) => e.done).length, mag: s.state.player.mag }
    }
    let n = 0
    for (const [id, want] of Object.entries(TICKS)) {
      for (const mag of [0, 1]) {
        const r = run(id, mag)
        expect(r.done - r.start, `${id} from mag ${mag}`).toBe(want)
        expect(r.dones, `${id} from mag ${mag}`).toBe(1)
        expect(r.mag, `${id} from mag ${mag}`).toBe(GUNS[id]!.mag)
        n++
      }
    }
    for (const [id, size] of Object.entries(SHELLS)) {
      expect(GUNS[id]!.mag, id).toBe(size)
      for (const mag of [0, size - 3]) {
        const r = run(id, mag)
        expect(r.done - r.start, `${id} from mag ${mag}`).toBe((size - mag) * 30)
        expect(r.dones, `${id} from mag ${mag}`).toBe(1)
        expect(r.mag, id).toBe(size)
        n++
      }
    }
    expect(n).toBe(2 * 16 + 2 * 2)
  })
})

describe('a pistol-only loadout (BL-192 rule 6)', () => {
  it('with a pistol-only loadout, pressing weapon2 and weapon3 changes nothing (slot 0, weapon p10, no switchLock)', () => {
    const s = sim(arena())
    const p = s.state.player
    equip(p, 'p10', null)
    for (const key of ['weapon2', 'weapon3'] as const) {
      s.tick(1, { buttons: [key] })
      s.tick(1, {})
      expect([p.slot, p.weapon, p.switchLock], key).toEqual([0, 'p10', 0])
    }
  })
})
