// The one test that repeats the DESIGN.md numbers as literals (C2): a typo in tuning.ts fails here.
import { describe, expect, it } from 'vitest'
import { ADS_ZOOM, ARMOUR, ATTACHMENTS, BODY, BOT, BRINDLE, RAKER, ROVER, DEATH, DT, FEEDBACK, FRAG, GRENADES, GRID, GUARD_SLOTS_BL142, GUARD_SLOTS_FORWARD, GUN_DROPS, GUNS, GUN_NAMES, HEALTH, HEALTH_BAR, HUD, KILL_FEED, MATCH, MAX_STEPS_PER_FRAME, MOVE, PICKUPS, RECOIL, SCOPE_GUNS, SEMI_MIN_INTERVAL, SPREAD, STREAKS, SWITCH_TIME, TICK_RATE, WORLD, XP, ZONE_MULTIPLIER, fireInterval, guardReach, ticks } from './tuning'
import { arena, botWorld } from '../testing/helpers'
import { GUN_CLASS, gunClassOf } from '../render/guns'
import { radarModel } from './selectors'

describe('tuning.ts pins DESIGN.md numbers', () => {
  it('section 6: movement', () => {
    expect(TICK_RATE).toBe(60)
    expect(MAX_STEPS_PER_FRAME).toBe(5)
    expect(MOVE.walk).toBe(4.5)
    expect(MOVE.sprint).toBe(6.5)
    expect(MOVE.crouch).toBe(2.2)
    expect(MOVE.adsWalk).toBe(2.7)
    expect(MOVE.slideStartSpeed).toBe(8.0)
    expect(MOVE.slideEndSpeed).toBe(2.2)
    expect(MOVE.slideDuration).toBe(0.6)
    expect(MOVE.slideCooldown).toBe(1)
    expect(MOVE.sprintFireDelay).toBe(0.15)
    expect(MOVE.jumpSpeed).toBe(6.32)
    expect(MOVE.gravity).toBe(20)
    expect(MOVE.stepUp).toBe(0.35)
    expect(MOVE.groundAccel).toBe(40)
    expect(MOVE.groundDecel).toBe(50)
    expect(MOVE.airAccelFactor).toBe(0.3)
    expect(MOVE.slideMinSpeed).toBe(6)
    expect(ticks(MOVE.slideDuration)).toBe(36)
    expect(ticks(MOVE.slideCooldown)).toBe(60)
    expect(ticks(MOVE.sprintFireDelay)).toBe(9)
  })
  it('WORLD is floorHeight 3.4 and slab 0.2 (BL-92, BL-95)', () => {
    expect(WORLD).toEqual({ floorHeight: 3.4, slab: 0.2 })
  })
  it('C3: body and hit zones', () => {
    expect([BODY.width, BODY.standHeight, BODY.crouchHeight]).toEqual([0.6, 1.8, 1.2])
    expect([BODY.eyeStand, BODY.eyeCrouch]).toEqual([1.65, 1.05])
    expect([BODY.headZone, BODY.limbZoneStand]).toEqual([0.25, 0.9])
  })
  it('Breaker-12 has damageFar 8, 8 pellets and a pellet cone of 5 degrees full angle (BL-176, was 6)', () => {
    expect(GUNS.breaker12).toMatchObject({ damageNear: 21, damageFar: 8, pellets: 8, coneDeg: 5 })
  })
  it('section 7: health, zones, guns, grenade, attachments', () => {
    expect([HEALTH.max, HEALTH.regenDelay, HEALTH.regenFull]).toEqual([100, 4, 2])
    expect(ZONE_MULTIPLIER).toEqual({ head: 4, body: 1, limb: 0.75 }) // BL-20
    expect(GUNS.kestrel).toMatchObject({ damageNear: 30, damageFar: 22, rangeNear: 25, rangeFar: 45, rpm: 750, mag: 30, reload: 2.2, ads: 0.25 })
    expect(GUNS.hornet).toMatchObject({ damageNear: 25, damageFar: 13, rangeNear: 12, rangeFar: 25, rpm: 900, mag: 32, reload: 1.9, ads: 0.18 })
    expect(GUNS.breaker12).toMatchObject({ damageNear: 21, rangeNear: 8, rangeFar: 14, rpm: 70, mag: 6, reload: 0.5, ads: 0.22, pellets: 8 })
    expect(GUNS.longwatch).toMatchObject({ damageNear: 103, damageFar: 103, rpm: 45, mag: 5, reload: 3.0, ads: 0.45 })
    expect(GUNS.p10).toMatchObject({ damageNear: 34, damageFar: 25, rangeNear: 10, rangeFar: 20, mag: 12, reload: 1.4, ads: 0.15 })
    expect(FRAG).toEqual({ damageNear: 10000, damageFar: 0, radius: 50, fuse: 2.5, selfRadius: 30, throwSpeed: 60, gravity: 20, bounce: 0.4, restSpeed: 0.5 })
    expect(GRENADES).toEqual({ start: 20 })
    expect(FRAG.radius).toBe(50) // BL-55: 50 m, about 7 times the Petrel's 7 m (7.1), and 50 times its damage
    expect(FRAG.radius / GUNS.petrel!.rangeFar).toBeCloseTo(7.1, 1)
    expect(FRAG.damageNear).toBe(GUNS.petrel!.damageNear * 50)
    expect(ATTACHMENTS).toEqual({ extmagMag: 1.5, extmagAds: 1.15, suppressorRange: 0.85, foregripRecoil: 0.8, foregripAds: 1.1 })
    expect(Math.round(3600 / GUNS.kestrel!.rpm)).toBe(5)
  })
  it('BRINDLE, ROVER and RAKER are the literals of BL-140, BL-147 and BL-148', () => {
    expect(BRINDLE).toEqual({ hp: 100, speed: 1.2, boxX: 1.2, boxY: 1.0, boxZ: 1.2, goalMinTicks: 240, goalMaxTicks: 480, reviveTicks: 1800, standTicks: 90, rngSalt: 0x0b71d1e })
    expect(ROVER).toEqual({ hp: 100, speed: 2.0, boxX: 1.3, boxY: 1.0, boxZ: 1.3, reviveTicks: 1800, standTicks: 90, minGoalDist: 10, maxDraws: 8 })
    expect(RAKER).toEqual({
      hp: 300, speed: 5.0, boxX: 1.8, boxY: 1.2, boxZ: 1.8, reviveTicks: 2700, standTicks: 90, lockRange: 25, relockMargin: 2, evalTicks: 30, replanTicks: 30, straightRange: 8,
      reach: 1.5, scratchTicks: 180, scratchArmour: 5, scratchHp: 5, lockStallTicks: 600, lockStallGain: 1, ignoreTicks: 1200,
    })
  })
  it('the GUNS rows of harrier, gannet and wren equal the BL-81 table literals', () => {
    expect(GUNS.harrier).toEqual({ damageNear: 48, damageFar: 40, rangeNear: 30, rangeFar: 60, rpm: 300, mag: 15, reserve: 45, reload: 2.4, ads: 0.3, pen: 0.85 })
    expect(GUNS.gannet).toEqual({ damageNear: 34, damageFar: 26, rangeNear: 20, rangeFar: 40, rpm: 500, mag: 60, reserve: 120, reload: 4.2, ads: 0.35, pen: 0.8 })
    expect(GUNS.wren).toEqual({ damageNear: 30, damageFar: 18, rangeNear: 15, rangeFar: 30, rpm: 620, mag: 20, reserve: 60, reload: 1.6, ads: 0.12, pen: 0.6 })
    expect([fireInterval(GUNS.harrier!), fireInterval(GUNS.gannet!), fireInterval(GUNS.wren!)]).toEqual([12, 7, 6])
  })
  it('harrier, gannet, wren and petrel each have a GUNS, ADS_ZOOM, SPREAD.hipDeg and RECOIL.guns row, with the recoil and spread literals', () => {
    for (const g of ['harrier', 'gannet', 'wren', 'petrel']) {
      expect(GUNS[g], g).toBeDefined()
      expect(ADS_ZOOM[g], g).toBeDefined()
      expect(SPREAD.hipDeg[g], g).toBeDefined()
      expect(RECOIL.guns[g], g).toBeDefined()
    }
    expect([SPREAD.hipDeg.harrier, SPREAD.hipDeg.gannet, SPREAD.hipDeg.wren, SPREAD.hipDeg.petrel]).toEqual([2.2, 2.4, 1.6, 1.0])
    expect(RECOIL.guns.petrel).toEqual({ wobbleDeg: 0.06, pattern: [[0, 2.0]] })
    expect(GUNS.petrel).toMatchObject({ missile: true, mag: 2, reload: 3.0, rpm: 18 }) // the Petrel row alone; the launcher is BL-83
  })
  it('the GUNS, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns and GUN_NAMES rows of hailstone equal the BL-89 table literals', () => {
    expect(GUNS.hailstone).toEqual({ damageNear: 83, damageFar: 83, rangeNear: 40, rangeFar: 80, rpm: 900, mag: 100, reserve: 200, reload: 3.0, ads: 0.25, pen: 0.8 })
    expect(fireInterval(GUNS.hailstone!)).toBe(4)
    expect(ADS_ZOOM.hailstone).toBe(1.8)
    expect(SPREAD.hipDeg.hailstone).toBe(2.0)
    expect(GUN_NAMES.hailstone).toBe('Hailstone')
    expect(Object.keys(GUN_NAMES)).toHaveLength(18)
  })
  it('the GUNS, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns (one-entry patterns), GUN_NAMES and GUN_CLASS (glock18 pistol, deagle heavypistol) rows of glock18 and deagle equal the BL-125 table literals', () => {
    expect(GUNS.glock18).toEqual({ damageNear: 30, damageFar: 22, rangeNear: 10, rangeFar: 20, rpm: 0, mag: 20, reserve: 60, reload: 2.3, ads: 0.15, pen: 0.47 })
    expect(GUNS.deagle).toEqual({ damageNear: 75, damageFar: 55, rangeNear: 12, rangeFar: 28, rpm: 0, mag: 7, reserve: 21, reload: 2.2, ads: 0.2, pen: 0.93, semiInterval: 0.23 })
    expect([ADS_ZOOM.glock18, ADS_ZOOM.deagle]).toEqual([1.5, 1.5])
    expect([SPREAD.hipDeg.glock18, SPREAD.hipDeg.deagle]).toEqual([1.2, 1.4])
    expect(RECOIL.guns.glock18).toEqual({ wobbleDeg: 0.06, pattern: [[0, 0.6]] })
    expect(RECOIL.guns.deagle).toEqual({ wobbleDeg: 0.07, pattern: [[0, 2.2]] })
    expect([GUN_NAMES.glock18, GUN_NAMES.deagle]).toEqual(['Glock-18', 'Desert Eagle'])
    expect([gunClassOf('glock18'), gunClassOf('deagle')]).toEqual(['pistol', 'heavypistol'])
  })
  it('GunSpec.semiInterval: the P-10 and Glock-18 have none (9 ticks), the Desert Eagle 0.23 (14 ticks); fireInterval uses it only when rpm is 0', () => {
    expect([GUNS.p10!.semiInterval, GUNS.glock18!.semiInterval, GUNS.deagle!.semiInterval]).toEqual([undefined, undefined, 0.23])
    expect([fireInterval(GUNS.p10!), fireInterval(GUNS.glock18!), fireInterval(GUNS.deagle!)]).toEqual([9, 9, 14])
    expect(fireInterval({ ...GUNS.kestrel!, semiInterval: 1 })).toBe(5) // a hold-to-fire gun ignores it
    expect(fireInterval({ ...GUNS.p10!, semiInterval: 0.5 })).toBe(30)
  })
  it('the GUNS, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns ([[0, 2.0]]), GUN_NAMES and GUN_CLASS rows of awp equal the BL-126 table literals', () => {
    expect(GUNS.awp).toEqual({ damageNear: 115, damageFar: 115, rangeNear: 0, rangeFar: 0, rpm: 41, mag: 5, reserve: 10, reload: 3.7, ads: 0.5, pen: 0.975 })
    expect(fireInterval(GUNS.awp!)).toBe(88)
    expect([ADS_ZOOM.awp, SPREAD.hipDeg.awp, GUN_NAMES.awp, gunClassOf('awp')]).toEqual([6, 3.0, 'AWP', 'boltsniper'])
    expect(RECOIL.guns.awp).toEqual({ wobbleDeg: 0.06, pattern: [[0, 2.0]] })
  })
  it('the GUNS, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns (the BL-121 patterns), GUN_NAMES and GUN_CLASS rows of aug and p90 equal the BL-127 table literals', () => {
    expect(GUNS.aug).toEqual({ damageNear: 27, damageFar: 20, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 30, reserve: 90, reload: 3.0, ads: 0.3, pen: 0.9 })
    expect(GUNS.p90).toEqual({ damageNear: 24, damageFar: 12, rangeNear: 10, rangeFar: 22, rpm: 855, mag: 50, reserve: 100, reload: 3.3, ads: 0.15, pen: 0.69 })
    expect([fireInterval(GUNS.aug!), fireInterval(GUNS.p90!)]).toEqual([6, 4])
    expect([ADS_ZOOM.aug, ADS_ZOOM.p90, SPREAD.hipDeg.aug, SPREAD.hipDeg.p90]).toEqual([3, 1.7, 1.4, 1.7])
    expect([RECOIL.guns.aug!.wobbleDeg, RECOIL.guns.p90!.wobbleDeg]).toEqual([0.04, 0.04])
    expect([RECOIL.guns.aug!.pattern[0], RECOIL.guns.p90!.pattern[0]]).toEqual([[0, 0.26], [0, 0.16]])
    expect([GUN_NAMES.aug, GUN_NAMES.p90, gunClassOf('aug'), gunClassOf('p90')]).toEqual(['AUG', 'P90', 'marksman', 'smg'])
  })
  it('the GUNS (pellets 6, coneDeg 6), ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns (XM1014 [[0, 1.8]], M249 the BL-121 pattern), GUN_NAMES and GUN_CLASS rows of xm1014 and m249 equal the BL-128 table literals', () => {
    expect(GUNS.xm1014).toEqual({ damageNear: 19, damageFar: 9, rangeNear: 6, rangeFar: 13, rpm: 170, mag: 7, reserve: 32, reload: 0.5, ads: 0.22, pen: 0.8, pellets: 6, coneDeg: 6 })
    expect(GUNS.m249).toEqual({ damageNear: 29, damageFar: 22, rangeNear: 20, rangeFar: 42, rpm: 750, mag: 100, reserve: 200, reload: 5.7, ads: 0.4, pen: 0.8 })
    expect([fireInterval(GUNS.xm1014!), fireInterval(GUNS.m249!)]).toEqual([21, 5])
    expect([ADS_ZOOM.xm1014, ADS_ZOOM.m249, SPREAD.hipDeg.xm1014, SPREAD.hipDeg.m249]).toEqual([1.5, 2, 2.4, 2.6])
    expect(RECOIL.guns.xm1014).toEqual({ wobbleDeg: 0.07, pattern: [[0, 1.8]] })
    expect([RECOIL.guns.m249!.wobbleDeg, RECOIL.guns.m249!.pattern[0]]).toEqual([0.05, [0, 0.22]])
    expect([GUN_NAMES.xm1014, GUN_NAMES.m249, gunClassOf('xm1014'), gunClassOf('m249')]).toEqual(['XM1014', 'M249', 'shotgun', 'lmg'])
  })
  it('the GUNS, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns and GUN_NAMES rows of ak47 equal the BL-118 table literals', () => {
    expect(GUNS.ak47).toEqual({ damageNear: 50, damageFar: 38, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 50, reserve: 150, reload: 2.5, ads: 0.28, pen: 0.775 })
    expect(fireInterval(GUNS.ak47!)).toBe(6)
    expect(ADS_ZOOM.ak47).toBe(2)
    expect(SPREAD.hipDeg.ak47).toBe(1.6)
    expect(RECOIL.guns.ak47!.wobbleDeg).toBe(0.06) // BL-176: the wobble had no pin before (FIXED number, 0.07 before)
    expect(GUN_NAMES.ak47).toBe('AK-47')
  })
  it('GUN_NAMES has a display name for each of the eighteen gun ids (BL-129): ten made-up names and the real ones AK-47, Glock-18, Desert Eagle, AWP, AUG, P90, XM1014 and M249', () => {
    expect(GUN_NAMES).toEqual({
      kestrel: 'Kestrel', hornet: 'Hornet', breaker12: 'Breaker-12', longwatch: 'Longwatch', p10: 'P-10',
      harrier: 'Harrier', gannet: 'Gannet', wren: 'Wren', petrel: 'Petrel', hailstone: 'Hailstone', ak47: 'AK-47',
      glock18: 'Glock-18', deagle: 'Desert Eagle', awp: 'AWP', aug: 'AUG', p90: 'P90', xm1014: 'XM1014', m249: 'M249',
    })
    expect(Object.keys(GUNS).sort()).toEqual(Object.keys(GUN_NAMES).sort())
    expect(Object.keys(GUNS)).toHaveLength(18)
  })
  it('every one of the 18 GUNS ids has a GUN_NAMES, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns and GUN_CLASS row, and no table has another id (BL-129)', () => {
    const ids = Object.keys(GUNS).sort()
    for (const table of [GUN_NAMES, ADS_ZOOM, SPREAD.hipDeg, RECOIL.guns, GUN_CLASS]) expect(Object.keys(table).sort()).toEqual(ids)
  })
  it('M1: switch, semi-auto interval, ADS zoom (BL-18, BL-24, BL-76)', () => {
    expect([SWITCH_TIME, SEMI_MIN_INTERVAL]).toEqual([0.4, 0.15])
    expect([ticks(SWITCH_TIME), fireInterval(GUNS.p10!), fireInterval(GUNS.kestrel!), fireInterval(GUNS.hornet!)]).toEqual([24, 9, 5, 4])
    // BL-78 (gameplay pass)
    expect(ADS_ZOOM).toEqual({ kestrel: 2, hornet: 1.8, breaker12: 1.5, longwatch: 6, p10: 1.5, harrier: 3, gannet: 2, wren: 1.6, petrel: 1.5, hailstone: 1.8, ak47: 2, glock18: 1.5, deagle: 1.5, awp: 6, aug: 3, p90: 1.7, xm1014: 1.5, m249: 2 })
  })
  it('BL-77: health bar cues', () => {
    expect(HEALTH_BAR).toEqual({ lowHp: 35, cueSec: 0.3, fill: { normal: '#4fb86a', low: '#e0a030', regen: '#9af0aa', damage: '#ff5a4a' } }) // fill: BL-120
  })
  describe('spray patterns (BL-121)', () => {
    const automatic: Record<string, { first: number; climb: number; sideways: number }> = {
      kestrel: { first: 0.28, climb: 9.06, sideways: 6.28 },
      ak47: { first: 0.27, climb: 9.95, sideways: 6.44 }, // the AK-47: the BL-121 table x 0.9 (BL-176)
      hornet: { first: 0.2, climb: 6.47, sideways: 4.49 },
      wren: { first: 0.18, climb: 4.46, sideways: 3.5 },
      harrier: { first: 0.5, climb: 9.73, sideways: 3.87 },
      gannet: { first: 0.2, climb: 6.47, sideways: 4.49 },
      hailstone: { first: 0.25, climb: 8.09, sideways: 5.61 },
      aug: { first: 0.26, climb: 8.41, sideways: 5.83 },
      p90: { first: 0.16, climb: 5.18, sideways: 3.59 },
      m249: { first: 0.22, climb: 7.12, sideways: 4.93 },
    }
    const patternOf = (id: string): [number, number][] => RECOIL.guns[id]!.pattern
    const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
    it('every automatic gun has a pattern of min(mag, 30) entries; the Breaker-12, XM1014, Longwatch, AWP, Petrel and the three pistols have one entry', () => {
      for (const id of Object.keys(automatic)) expect(patternOf(id), id).toHaveLength(Math.min(GUNS[id]!.mag, 30))
      for (const id of ['breaker12', 'xm1014', 'longwatch', 'awp', 'petrel', 'p10', 'glock18', 'deagle']) expect(patternOf(id), id).toHaveLength(1)
    })
    it("every automatic gun's pattern begins vertical: in its first 10 shots every yaw kick is at most 0.1 x firstKick / 0.28 degree, the sum of the first 10 yaw kicks is at most 1 x firstKick / 0.28, and every pitch kick is above 0", () => {
      for (const id of Object.keys(automatic)) {
        const s = patternOf(id)[0]![1] / 0.28
        const head = patternOf(id).slice(0, 10)
        for (const [yaw, pitch] of head) {
          expect(Math.abs(yaw), id).toBeLessThanOrEqual(0.1 * s + 1e-9)
          expect(pitch, id).toBeGreaterThan(0)
        }
        expect(sum(head.map((k) => k[0])), id).toBeLessThanOrEqual(s + 1e-9)
      }
      expect(Math.max(...patternOf('harrier').slice(0, 10).map((k) => Math.abs(k[0])))).toBeLessThanOrEqual(0.179 + 1e-9)
    })
    it("the pattern totals: the sum of the pitch kicks and the sideways swing of each automatic gun are within 5 percent of the table (AK-47 9.95 and 6.44 since BL-176, Kestrel 9.06 and 6.28)", () => {
      for (const [id, want] of Object.entries(automatic)) {
        const p = patternOf(id)
        let run = 0
        const running = p.map((k) => (run += k[0]))
        const climb = sum(p.map((k) => k[1]))
        const sideways = Math.max(...running) - Math.min(...running)
        expect(Math.abs(climb - want.climb) / want.climb, `${id} climb ${climb}`).toBeLessThanOrEqual(0.05)
        expect(Math.abs(sideways - want.sideways) / want.sideways, `${id} sideways ${sideways}`).toBeLessThanOrEqual(0.05)
      }
    })
    it("the first kick of each pattern equals the gun's first-shot pitch (AK-47 0.27, Kestrel 0.28) and its yaw is 0", () => {
      for (const [id, want] of Object.entries(automatic)) expect(patternOf(id)[0], id).toEqual([0, want.first])
    })
    it('the AK-47 table is the BL-121 table x 0.9 (BL-176), the Kestrel table is the literal of BL-121 and the others are the Kestrel table scaled by first kick over 0.28 and cut to length', () => {
      expect(patternOf('ak47').slice(0, 3)).toEqual([[0, 0.27], [0.027, 0.351], [0.036, 0.36]])
      expect(patternOf('ak47')[29]).toEqual([0.621, 0.189])
      expect(patternOf('kestrel')[10]).toEqual([-0.12, 0.39])
      expect(patternOf('kestrel')[29]).toEqual([0.6, 0.18])
      for (const id of ['hornet', 'wren', 'harrier', 'gannet', 'hailstone', 'aug', 'p90', 'm249']) {
        const k = patternOf('kestrel')
        const f = patternOf(id)[0]![1] / 0.28
        patternOf(id).forEach(([yaw, pitch], i) => {
          expect(Math.abs(yaw - k[i]![0] * f), `${id} ${i}`).toBeLessThanOrEqual(0.0005 + 1e-9)
          expect(Math.abs(pitch - k[i]![1] * f), `${id} ${i}`).toBeLessThanOrEqual(0.0005 + 1e-9)
        })
      }
    })
  })
  it('BL-119: ARMOUR is { start 100, wear 0.5, absorbCap 2 } and every hitscan gun has the pen of the table; the Petrel has none', () => {
    expect(ARMOUR).toEqual({ start: 100, wear: 0.5, absorbCap: 2 })
    const pen: Record<string, number> = { p10: 0.5, hornet: 0.6, wren: 0.6, kestrel: 0.7, ak47: 0.775, harrier: 0.85, breaker12: 0.8, gannet: 0.8, hailstone: 0.8, longwatch: 0.975, glock18: 0.47, deagle: 0.93, awp: 0.975, aug: 0.9, p90: 0.69, xm1014: 0.8, m249: 0.8 }
    for (const [id, g] of Object.entries(GUNS)) {
      if (id === 'petrel') expect(g.pen, id).toBeUndefined()
      else expect(g.pen, id).toBe(pen[id])
    }
  })
  it('BL-122: the GUNS rows hold the reserve of the table (the AK-47 row is `ak47`) and BOT.resupplyTicks is 300', () => {
    const reserve: Record<string, number> = { kestrel: 90, hornet: 96, breaker12: 24, longwatch: 15, p10: 36, harrier: 45, gannet: 120, wren: 60, hailstone: 200, ak47: 150, petrel: 4, glock18: 60, deagle: 21, awp: 10, aug: 90, p90: 100, xm1014: 32, m249: 200 }
    expect(Object.keys(GUNS).sort()).toEqual(Object.keys(reserve).sort())
    for (const [id, g] of Object.entries(GUNS)) expect(g.reserve, id).toBe(reserve[id])
    expect(BOT.resupplyTicks).toBe(300)
  })
  it('BL-132: PICKUPS is { radius 1.2, lifeTicks 1800, max 8 }', () => {
    expect(PICKUPS).toEqual({ radius: 1.2, lifeTicks: 1800, max: 8 })
  })
  it('GUN_DROPS is { radius 1.2, lifeTicks 1800, max 16 }', () => {
    expect(GUN_DROPS).toEqual({ radius: 1.2, lifeTicks: 1800, max: 16 })
  })
  it('BL-135: GRID is { cell: 10 }', () => {
    expect(GRID).toEqual({ cell: 10 })
  })
  it('BL-120: HUD.armourBar is the value the hue test accepts', () => {
    expect(HUD).toEqual({ armourBar: '#5E8C87' })
  })
  it('BL-79: the scoped guns are the Longwatch, the Harrier, the AWP and the AUG (amended 2026-12-17)', () => {
    expect(SCOPE_GUNS).toEqual(['longwatch', 'harrier', 'awp', 'aug'])
  })
  it('M1 builder-proposed defaults: spread, recoil, feedback (BL-22, BL-23, BL-25 to BL-29)', () => {
    // BL-80 (gameplay pass): spread, ADS share, recoil kicks, wobble and recovery rate
    expect(SPREAD).toEqual({ hipDeg: { kestrel: 1.5, hornet: 1.8, breaker12: 2.4, longwatch: 3.0, p10: 1.1, harrier: 2.2, gannet: 2.4, wren: 1.6, petrel: 1.0, hailstone: 2.0, ak47: 1.6, glock18: 1.2, deagle: 1.4, awp: 3.0, aug: 1.4, p90: 1.7, xm1014: 2.4, m249: 2.6 }, adsFactor: 0.03, airFactor: 3 })
    expect(RECOIL.guns.kestrel!.wobbleDeg).toBe(0.04) // its 30-entry spray table is pinned by the BL-121 tests below
    expect(RECOIL.guns.p10).toEqual({ wobbleDeg: 0.06, pattern: [[0, 0.8]] })
    expect(RECOIL.guns.hornet!.wobbleDeg).toBe(0.05)
    expect(RECOIL.guns.breaker12).toEqual({ wobbleDeg: 0.07, pattern: [[0, 2]] })
    expect(RECOIL.guns.longwatch).toEqual({ wobbleDeg: 0.06, pattern: [[0, 1.7]] })
    expect([RECOIL.recoverDegPerSec, RECOIL.resetDelay]).toEqual([10, 0.3])
    expect(SPREAD.adsFactor).toBeLessThan(0.1) // BL-23
    expect(FEEDBACK).toEqual({
      hitmarker: 0.15, killmarker: 0.35, arc: 1.0, muzzleFlash: 0.05, maxHoles: 64,
      kickPitchDeg: 0.6, kickRecoverPerSec: 14, reducedShakeScale: 0.25, crosshairBasePx: 4, crosshairPxPerRad: 400,
    })
  })
  it('section 8: bots', () => {
    expect([BOT.viewCone, BOT.hearRange, BOT.retreatHp, BOT.seekTime]).toEqual([110, 40, 35, 5])
    expect(BOT.loseSightTicks).toBe(180) // BL-32: 3 s grace before ENGAGE goes to SEEK (owner 2026-12-07)
    expect(BOT.difficulty.recruit).toEqual({ reaction: 0.6, aimErrorDeg: 6, turnRateDeg: 90 })
    expect(BOT.difficulty.regular).toEqual({ reaction: 0.35, aimErrorDeg: 3.5, turnRateDeg: 180 })
    expect(BOT.difficulty.veteran).toEqual({ reaction: 0.2, aimErrorDeg: 1.5, turnRateDeg: 300 })
  })
  it('the BOT lever block of BL-178 to BL-181: fireRange 30, closeMargin 2, engageStop 22, nearView 8, nearReact 0.15, nearReactRange 10, nearTurn 2.5, nearPrefer 8, cornerRange 8, swapRange 8, holdCap 10, advanceTime 6, advanceStop 15, standRadius 1.5, seekArrive 2, seekDeaf 3, and viewCone 110, hearRange 40, retreatHp 35, seekTime 5, loseSightTicks 180 and the three difficulty rows are unchanged', () => {
    expect([BOT.fireRange, BOT.closeMargin, BOT.engageStop]).toEqual([30, 2, 22])
    expect([BOT.nearView, BOT.nearReact, BOT.nearReactRange, BOT.nearTurn, BOT.nearPrefer, BOT.cornerRange, BOT.swapRange]).toEqual([8, 0.15, 10, 2.5, 8, 8, 8])
    expect([BOT.holdCap, BOT.advanceTime, BOT.advanceStop, BOT.standRadius]).toEqual([10, 6, 15, 1.5])
    expect([BOT.seekArrive, BOT.seekDeaf]).toEqual([2, 3])
    expect([BOT.viewCone, BOT.hearRange, BOT.retreatHp, BOT.seekTime, BOT.loseSightTicks]).toEqual([110, 40, 35, 5, 180])
    expect(BOT.difficulty).toEqual({ recruit: { reaction: 0.6, aimErrorDeg: 6, turnRateDeg: 90 }, regular: { reaction: 0.35, aimErrorDeg: 3.5, turnRateDeg: 180 }, veteran: { reaction: 0.2, aimErrorDeg: 1.5, turnRateDeg: 300 } })
  })
  it('M2 builder defaults: bot numbers, death presentation (BL-31 to BL-40, C9)', () => {
    expect([BOT.nameA, BOT.nameB, BOT.secondary]).toEqual(['Meridian', 'Ashfall', 'p10'])
    expect(BOT).not.toHaveProperty('friendlyBots') // BL-94: the team size follows the map
    expect(BOT).not.toHaveProperty('enemyBots')
    expect(BOT.primaries).toEqual(['kestrel', 'hornet', 'breaker12', 'longwatch', 'harrier', 'gannet', 'wren', 'aug', 'p90', 'xm1014', 'm249']) // BL-31, BL-129: 11 hitscan primaries, never the Petrel, the Hailstone, the AK-47 (BL-118) or the AWP
    expect([BOT.adsDistance, BOT.coverRange, BOT.coverRadius, BOT.retargetTicks]).toEqual([10, 8, 1, 30])
    expect([BOT.strafeMin, BOT.strafeMax, BOT.aimShrinkTo, BOT.aimShrinkTime]).toEqual([1, 2, 0.3, 1.5])
    expect([BOT.fireAlignDeg, BOT.burstMin, BOT.burstMax, BOT.burstPauseMin, BOT.burstPauseMax]).toEqual([2, 4, 8, 0.25, 0.6])
    expect([BOT.arriveDist, BOT.holdDist, BOT.snapHeight, BOT.stuckTicks, BOT.sidestepTicks]).toEqual([0.7, 1.5, 0.9, 20, 30])
    expect([BOT.guardLeash, BOT.guardBack, BOT.guardSide, BOT.guardReplan, BOT.guardSprintDist, BOT.guardSprintStop, BOT.guardSprintHurt]).toEqual([12, 3, 2, 30, 8, 3, 1]) // BL-91
    expect(DEATH).toEqual({ body: 2, fade: 0.5, fall: 0.35 })
    expect(ticks(DEATH.body)).toBe(120)
  })
  it('the bodyguard numbers: guardLeash 12, guardThreatTime 4, guardWatchDeg 135; guardFightRange no longer exists', () => {
    expect([BOT.guardLeash, BOT.guardThreatTime, BOT.guardWatchDeg]).toEqual([12, 4, 135])
    expect(BOT).not.toHaveProperty('guardFightRange')
  })
  it('BOT.guardSlots is GUARD_SLOTS_FORWARD, GUARD_SLOTS_BL142 is back 3, right 3, left 3, front 4, and the slot 5 respawn offset is { forward -3.2, right -3.2 }', () => {
    expect(GUARD_SLOTS_FORWARD).toEqual([{ forward: -3, right: 0 }, { forward: 4, right: 3.5 }, { forward: 4, right: -3.5 }, { forward: 7, right: 0 }])
    expect(BOT.guardSlots).toBe(GUARD_SLOTS_FORWARD)
    expect(Math.hypot(GUARD_SLOTS_FORWARD[1]!.forward, GUARD_SLOTS_FORWARD[1]!.right) - 0.6).toBeCloseTo(4.7151, 4) // the lower edge of the slot 2 and 3 band (BL-175)
    expect(GUARD_SLOTS_BL142).toEqual([{ forward: -3, right: 0 }, { forward: 0, right: 3 }, { forward: 0, right: -3 }, { forward: 4, right: 0 }])
    expect(BOT.guardSlot5Respawn).toEqual({ forward: -3.2, right: -3.2 })
  })
  it('the BOT.guard block: aimShrinkTo 0.1 and errStep 2.39996 (the golden angle, within 1e-5), and BOT.aimShrinkTo 0.3, aimShrinkTime 1.5 and strafeMin and strafeMax are unchanged', () => {
    expect(BOT.guard.aimShrinkTo).toBe(0.1)
    expect(Math.abs(BOT.guard.errStep - Math.PI * (3 - Math.sqrt(5)))).toBeLessThan(1e-5)
    expect(BOT.guard.errStep).toBe(2.39996)
    expect([BOT.aimShrinkTo, BOT.aimShrinkTime, BOT.strafeMin, BOT.strafeMax]).toEqual([0.3, 1.5, 1, 2])
  })
  it('BOT.orbitRadius is 6, orbitSpeed 4.5, orbitReplan 30 and orbitSprintStop 9, and the angular step is 0.0125 rad a tick (BL-143)', () => {
    expect([BOT.orbitRadius, BOT.orbitSpeed, BOT.orbitReplan, BOT.orbitSprintStop]).toEqual([6, 4.5, 30, 9])
    expect((BOT.orbitSpeed * DT) / BOT.orbitRadius).toBeCloseTo(0.0125, 12)
  })
  it('the threat time fits inside the damage log: guardThreatTime is at most MATCH.assistWindow', () => {
    // dealDamage prunes the player's damageLog to the assist window (damage.ts), and the bodyguard's threat reads that log
    expect(BOT.guardThreatTime).toBeLessThanOrEqual(MATCH.assistWindow)
  })
  it('radarModel(...).radius equals guardReach(w) for all eighteen guns and for null', () => {
    const w = botWorld(arena(), { bots: false })
    const ids = Object.keys(GUNS)
    expect(ids).toHaveLength(18)
    for (const id of [...ids, null]) {
      w.state.player.weapon = id
      expect(radarModel(w.state, w.map, w.state.player.id)!.radius, String(id)).toBe(guardReach(id))
    }
  })
  it('section 4: match', () => {
    expect(MATCH).toEqual({ duration: 600, controlScore: 200, respawn: 3, captureRadius: 4, captureTime: 5, maxTeamSize: 20, spawnSafeRange: 15, assistDamage: 20, assistWindow: 5, spawnProtect: 3 })
    expect(KILL_FEED).toEqual({ lines: 5, life: 5 })
  })
  it('BOT.upstairsHold is 20 s', () => {
    expect(BOT.upstairsHold).toBe(20) // BL-94
  })

  it('MATCH.maxTeamSize is 20 (BL-134)', () => {
    expect(MATCH.maxTeamSize).toBe(20)
    expect(MATCH).not.toHaveProperty('teamSize')
  })
  it('MATCH.spawnProtect is 3', () => {
    expect(MATCH.spawnProtect).toBe(3)
    expect(ticks(MATCH.spawnProtect)).toBe(180)
  })
  it('section 10: streaks', () => {
    expect(STREAKS.echo).toEqual({ kills: 3, duration: 20 })
    expect(STREAKS.barrage).toEqual({ kills: 5, shells: 4, duration: 3, damage: 120, radius: 5 })
    expect(STREAKS.wasp).toEqual({ kills: 7, duration: 30, damage: 15, shotsPerSecond: 4, range: 20 })
  })
  it('section 11: XP and levels', () => {
    expect(XP).toEqual({ kill: 100, headshot: 25, assist: 50, win: 500, loss: 200, streak: 50, perLevel: 1000, maxLevel: 20 })
  })
})
