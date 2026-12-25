// The pure timeline of the bolt cycle (BL-159) and the predicates of BL-160. The only file that holds the pin literals of BOLT.
import { describe, expect, it } from 'vitest'
import { GUN_CLASS } from '../render/guns'
import { BOLT, BOLT_GUNS, boltPhase, boltV, boltWindow, isBoltGun, ownBoltShot } from './bolt'
import { createActor } from './state'
import { GUNS, SWITCH_TIME, fireInterval, ticks } from './tuning'

const phases = (gun: string, samples: [number, string][]): void => {
  for (const [s, phase] of samples) expect(boltPhase(gun, s), `${gun} s=${s}`).toBe(phase)
}

describe('the bolt cycle timeline (BL-159)', () => {
  it('the window is round(0.55 x fireInterval): 44 ticks for the Longwatch and 48 for the AWP, and the four step fractions are 0.20, 0.30, 0.30, 0.20 and sum to exactly 1', () => {
    expect(boltWindow('longwatch')).toBe(44)
    expect(boltWindow('awp')).toBe(48)
    for (const g of BOLT_GUNS) expect(boltWindow(g)).toBe(Math.round(BOLT.windowFrac * fireInterval(GUNS[g]!)))
    const { up, back, fwd, down } = BOLT.steps
    expect([up, back, fwd, down]).toEqual([0.2, 0.3, 0.3, 0.2])
    expect(up + back + fwd + down).toBe(1)
  })

  it('boltPhase gives the phase of each sampled tick for both guns, and idle for s -1 (before any shot)', () => {
    phases('longwatch', [[0, 'up'], [8, 'up'], [9, 'back'], [21, 'back'], [22, 'fwd'], [35, 'fwd'], [36, 'down'], [43, 'down'], [44, 'aim'], [69, 'aim'], [70, 'idle'], [-1, 'idle']])
    phases('awp', [[0, 'up'], [9, 'up'], [10, 'back'], [23, 'back'], [24, 'fwd'], [38, 'fwd'], [39, 'down'], [47, 'down'], [48, 'aim'], [76, 'aim'], [77, 'idle'], [-1, 'idle']])
  })

  it('boltV is s / W clamped to 0 to 1', () => {
    expect(boltV('longwatch', -5)).toBe(0)
    expect(boltV('longwatch', 22)).toBe(0.5)
    expect(boltV('awp', 480)).toBe(1)
  })

  it('the cycle fits inside the fire interval for both guns: W + A - 1 is 70 and 77, the next shot is possible at 80 and 88, and the slack is at least 6 ticks (9 and 10)', () => {
    const rows = [['longwatch', 70, 80, 9], ['awp', 77, 88, 10]] as const
    for (const [g, full, I, slack] of rows) {
      const A = ticks(GUNS[g]!.ads)
      expect(boltWindow(g) + A - 1).toBe(full)
      expect(fireInterval(GUNS[g]!)).toBe(I)
      expect(I - 1 - full).toBe(slack)
      expect(slack).toBeGreaterThanOrEqual(6)
    }
  })

  it('the bolt window ends before the switch lock of a gun switched back to could run past it: W < I - ticks(SWITCH_TIME)', () => {
    for (const g of BOLT_GUNS) expect(boltWindow(g)).toBeLessThan(fireInterval(GUNS[g]!) - ticks(SWITCH_TIME))
  })

  it('the casing instant is the tick of the rear stop (19 and 20) and lies inside the back step', () => {
    expect(BOLT.eject).toEqual({ longwatch: 19, awp: 20 })
    for (const g of BOLT_GUNS) expect(boltPhase(g, BOLT.eject[g]!)).toBe('back')
  })

  it('the cue starts of BOLT.cues are the contacts of BL-164 minus the recipe hits, ascending, all inside the window, for both guns', () => {
    const want = { longwatch: [0.0763, 0.1917, 0.5407, 0.6673], awp: [0.0775, 0.22, 0.59, 0.728] }
    for (const g of BOLT_GUNS) {
      const cues = BOLT.cues[g]!
      expect(cues.map((c) => c.kind)).toEqual(['bolt_lift', 'bolt_back', 'bolt_fwd', 'bolt_lock'])
      expect(cues.length).toBe(4)
      cues.forEach((c, i) => expect(Math.abs(c.start - want[g as 'longwatch' | 'awp'][i]!)).toBeLessThan(0.0006))
      for (let i = 1; i < cues.length; i++) expect(cues[i]!.start).toBeGreaterThan(cues[i - 1]!.start)
      for (const c of cues) {
        expect(c.start).toBeGreaterThan(0)
        expect(c.contact * 60).toBeLessThanOrEqual(boltWindow(g))
      }
    }
  })

  it('BOLT_GUNS are exactly the two guns whose class in GUN_CLASS is sniper or boltsniper, and nothing else carries a bolt cycle', () => {
    const byClass = Object.keys(GUN_CLASS).filter((id) => GUN_CLASS[id] === 'sniper' || GUN_CLASS[id] === 'boltsniper')
    expect([...BOLT_GUNS].sort()).toEqual(byClass.sort())
    expect(byClass.length).toBe(2)
    for (const id of Object.keys(GUNS)) expect(isBoltGun(id), id).toBe(byClass.includes(id))
  })

  it('BOLT has the keys windowFrac, steps (up, back, fwd, down), dropTicks, ejectV, cues and eject, and the pin literals are the 0.55, the four fractions, 6 and 0.425', () => {
    expect(Object.keys(BOLT).sort()).toEqual(['cues', 'dropTicks', 'eject', 'ejectV', 'steps', 'windowFrac'])
    expect(Object.keys(BOLT.steps)).toEqual(['up', 'back', 'fwd', 'down'])
    expect(BOLT.windowFrac).toBe(0.55)
    expect(BOLT.dropTicks).toBe(6)
    expect(BOLT.ejectV).toBe(0.425)
  })

  it("isBoltGun(null) is false and isBoltGun('kestrel') is false; boltWindow, boltV and boltPhase of 'kestrel' throw a RangeError", () => {
    expect(isBoltGun(null)).toBe(false)
    expect(isBoltGun('kestrel')).toBe(false)
    expect(isBoltGun('awp')).toBe(true)
    expect(() => boltWindow('kestrel')).toThrow(RangeError)
    expect(() => boltV('kestrel', 3)).toThrow(RangeError)
    expect(() => boltPhase('kestrel', 3)).toThrow(RangeError)
  })
})

describe('ownBoltShot (BL-160 item 5)', () => {
  const shooter = (weapon: string, lastShotWeapon: string | null, lastShotTick: number) => {
    const a = createActor(1, 'A', [0, 0, 0], 0)
    a.weapon = weapon
    a.lastShotWeapon = lastShotWeapon
    a.lastShotTick = lastShotTick
    return a
  }
  it('is s for the shooting bolt gun, null once s reaches fireInterval, before the shot, for another gun and for a gun that did not shoot last', () => {
    expect(ownBoltShot(100, shooter('longwatch', 'longwatch', 100))).toBe(0)
    expect(ownBoltShot(179, shooter('longwatch', 'longwatch', 100))).toBe(79)
    expect(ownBoltShot(180, shooter('longwatch', 'longwatch', 100))).toBeNull()
    expect(ownBoltShot(187, shooter('awp', 'awp', 100))).toBe(87)
    expect(ownBoltShot(188, shooter('awp', 'awp', 100))).toBeNull()
    expect(ownBoltShot(99, shooter('awp', 'awp', 100))).toBeNull()
    expect(ownBoltShot(100, shooter('awp', 'longwatch', 100))).toBeNull()
    expect(ownBoltShot(100, shooter('awp', null, 0))).toBeNull()
    expect(ownBoltShot(100, shooter('kestrel', 'kestrel', 100))).toBeNull()
  })
  it('is null for an actor with no weapon', () => {
    const a = shooter('awp', 'awp', 0)
    a.weapon = null
    expect(ownBoltShot(5, a)).toBeNull()
  })
})
