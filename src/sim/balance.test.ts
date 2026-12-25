import { describe, expect, it } from 'vitest'
import { addEnemy, arena, sim } from '../testing/helpers'
import { applyShotHit, falloffDamage } from './damage'
import type { SimEvent } from './state'
import { GUNS, RECOIL, SPREAD, fireInterval, ticks } from './tuning'

/**
 * The gun-balance guard (BL-176): the role bands of part 4 and the rules R1 to R8 of part 5, read from the real `GUNS` rows and the real damage code.
 * Every bullet lands and there is no reaction time. "Armoured" is armour 100 and a helmet (BL-119), "unarmoured" armour 0. No number is tuned here:
 * a failing line means a number of the table drifted, and the owner decides (BL-176 part 3).
 */

/** Bullets of `gun` that land in the body at `distance` m and kill a 100 HP actor, by the real `applyShotHit`. */
const bulletsToKill = (gun: string, distance: number, armoured: boolean): number => {
  const s = sim(arena())
  const victim = addEnemy(s, 5)
  victim.armour = armoured ? 100 : 0
  victim.helmet = armoured
  const events: SimEvent[] = []
  let n = 0
  while (victim.alive && n < 100) {
    applyShotHit(s.state, s.state.player, gun, { t: distance, pos: [50, 1, 45], normal: [0, 0, 1], target: victim, zone: 'body' }, events)
    n++
  }
  return n
}

/** Time to kill in integer ticks: (bullets - 1) intervals between the shots. */
const killTicks = (gun: string, distance: number, armoured: boolean): number => (bulletsToKill(gun, distance, armoured) - 1) * fireInterval(GUNS[gun]!)

const DISTANCES = [10, 20, 45] as const
type Band = readonly [number, number] // seconds, both ends inclusive
const same = (b: Band): readonly [Band, Band, Band] => [b, b, b]

// The class lists are literal gun lists, not `gunClassOf` (the AUG is `marksman` there, a rifle here).
const BANDS: { name: string; guns: string[]; armoured: readonly [Band, Band, Band]; unarmoured: readonly [Band, Band, Band] }[] = [
  { name: 'pistol', guns: ['p10', 'glock18'], armoured: [[0.6, 1.2], [0.9, 1.5], [0.9, 1.8]], unarmoured: [[0.3, 0.6], [0.3, 0.75], [0.3, 0.9]] },
  { name: 'heavy pistol', guns: ['deagle'], armoured: [[0.2, 0.3], [0.2, 0.5], [0.6, 0.9]], unarmoured: [[0.2, 0.3], [0.2, 0.5], [0.4, 0.6]] },
  { name: 'SMG', guns: ['hornet', 'wren', 'p90'], armoured: [[0.3, 0.5], [0.5, 0.8], [0.8, 1.5]], unarmoured: [[0.15, 0.35], [0.3, 0.5], [0.4, 0.65]] },
  { name: 'rifle', guns: ['kestrel', 'ak47', 'aug'], armoured: [[0.2, 0.4], [0.2, 0.45], [0.3, 0.55]], unarmoured: [[0.1, 0.3], [0.1, 0.3], [0.2, 0.4]] },
  { name: 'marksman', guns: ['harrier'], armoured: same([0.35, 0.45]), unarmoured: same([0.35, 0.45]) },
  { name: 'machine gun', guns: ['gannet', 'm249'], armoured: [[0.3, 0.5], [0.3, 0.5], [0.4, 0.65]], unarmoured: [[0.2, 0.4], [0.2, 0.4], [0.3, 0.5]] },
  { name: 'Hailstone', guns: ['hailstone'], armoured: same([0, 0.15]), unarmoured: same([0, 0.1]) },
]
const SNIPERS = ['longwatch', 'awp']
const SHOTGUNS = ['breaker12', 'xm1014']
const LAUNCHERS = ['petrel']
/** The two lines the owner left as they are ("Leave it as it is"): the Desert Eagle at 45 m, armoured and unarmoured. */
const KNOWN_MISSES = ['heavy pistol deagle armoured 45 m', 'heavy pistol deagle unarmoured 45 m']

describe('the role bands of BL-176 part 4', () => {
  it('every one of the 18 guns is in exactly one class list of the band table', () => {
    const listed = [...BANDS.flatMap((b) => b.guns), ...SNIPERS, ...SHOTGUNS, ...LAUNCHERS]
    expect(new Set(listed).size).toBe(listed.length)
    expect([...listed].sort()).toEqual(Object.keys(GUNS).sort())
  })

  it("every gun's time to kill, in integer ticks and both band ends inclusive, is inside its role band at 10, 20 and 45 m, armoured and unarmoured, and every sniper body hit kills: 88 of the 90 deterministic lines are met and the two missed lines are exactly the Desert Eagle's at 45 m", () => {
    const lines: { name: string; ok: boolean; got: number | string }[] = []
    for (const band of BANDS) {
      for (const gun of band.guns) {
        for (const [armoured, set] of [[true, band.armoured], [false, band.unarmoured]] as const) {
          DISTANCES.forEach((d, i) => {
            const [lo, hi] = set[i]!
            const got = killTicks(gun, d, armoured)
            lines.push({ name: `${band.name} ${gun} ${armoured ? 'armoured' : 'unarmoured'} ${d} m`, ok: got >= Math.round(lo * 60) && got <= Math.round(hi * 60), got })
          })
        }
      }
    }
    expect(lines).toHaveLength(78)
    for (const gun of SNIPERS) {
      for (const d of DISTANCES) {
        for (const armoured of [true, false]) {
          // "damage x pen of one body hit is at least 100", and the real function agrees: one bullet kills
          const hit = falloffDamage(gun, d) * (armoured ? GUNS[gun]!.pen! : 1)
          lines.push({ name: `sniper ${gun} ${armoured ? 'armoured' : 'unarmoured'} ${d} m`, ok: hit >= 100 && bulletsToKill(gun, d, armoured) === 1, got: hit })
        }
      }
    }
    expect(lines).toHaveLength(90)
    const missed = lines.filter((l) => !l.ok).map((l) => l.name)
    expect(missed.sort()).toEqual([...KNOWN_MISSES].sort())
    expect(lines.filter((l) => l.ok)).toHaveLength(88)
  })

  it('the two known misses are the Desert Eagle at 45 m: 2 bullets, 14 ticks (0.23 s) against bands starting at 0.60 and 0.40 s', () => {
    for (const armoured of [true, false]) {
      expect(bulletsToKill('deagle', 45, armoured)).toBe(2)
      expect(killTicks('deagle', 45, armoured)).toBe(14)
    }
  })

  it('the Breaker-12 kills an armoured actor with ONE shot at 8 m with a chance of at least 0.80: the seeded test of BL-53 in weapons.test.ts asks at least 900 of 1,000 (see there)', () => {
    // the band's own line is the chance test, not a deterministic one: here only the numbers it stands on
    expect(falloffDamage('breaker12', 8)).toBe(21)
    expect(Math.ceil(100 / (21 * GUNS.breaker12!.pen!))).toBe(6) // six pellets of 16.8 kill an armoured actor, so 6 of the 8 must land
    expect(GUNS.breaker12!.pellets).toBe(8)
  })
})

describe('the guard rules of BL-176 part 5', () => {
  /** "Automatic" is the BL-121 definition: a hold-to-fire gun that is not in the shotgun, sniper, boltsniper or launcher class; written out, not computed. */
  const AUTOMATIC = ['kestrel', 'hornet', 'wren', 'harrier', 'gannet', 'hailstone', 'ak47', 'aug', 'p90', 'm249']
  const OTHERS = AUTOMATIC.filter((g) => g !== 'hailstone')
  const perSecond = (g: string, d: number, armoured: boolean): number => falloffDamage(g, d) * (60 / fireInterval(GUNS[g]!)) * (armoured ? GUNS[g]!.pen! : 1)
  /** Armoured damage a second at 20 m over a whole magazine and its reload, the reload starting after the last interval. */
  const sustained = (g: string): number => {
    const gun = GUNS[g]!
    return (gun.mag * falloffDamage(g, 20) * gun.pen!) / ((gun.mag * fireInterval(gun) + ticks(gun.reload)) / 60)
  }
  const secondsOfFire = (g: string): number => (GUNS[g]!.mag * fireInterval(GUNS[g]!)) / 60
  const best = (xs: number[]): number => Math.max(...xs)

  it('the list of automatic guns is the 10 of BL-121 (a hold-to-fire gun that is no shotgun, sniper or launcher)', () => {
    const holdToFire = Object.keys(GUNS).filter((g) => GUNS[g]!.rpm > 0 && !SHOTGUNS.includes(g) && !SNIPERS.includes(g) && !LAUNCHERS.includes(g))
    expect([...holdToFire].sort()).toEqual([...AUTOMATIC].sort())
  })

  it("the Hailstone is strictly the highest damage per bullet and per second of every automatic gun, and the AK-47 is first among the others by damage per second at 10, 20 and 45 m and by sustained damage (R1, R3)", () => {
    for (const d of [10, 20, 30, 45, 60]) expect(falloffDamage('hailstone', d), `per bullet at ${d} m`).toBeGreaterThan(best(OTHERS.map((g) => falloffDamage(g, d))))
    for (const armoured of [false, true]) {
      for (const d of DISTANCES) {
        const label = `${armoured ? 'armoured' : 'unarmoured'} ${d} m`
        expect(perSecond('hailstone', d, armoured), `Hailstone per second ${label}`).toBeGreaterThan(best(OTHERS.map((g) => perSecond(g, d, armoured))))
        for (const g of OTHERS.filter((o) => o !== 'ak47')) expect(perSecond('ak47', d, armoured), `AK-47 over ${g} per second ${label}`).toBeGreaterThan(perSecond(g, d, armoured))
      }
    }
    expect(sustained('hailstone')).toBeGreaterThan(best(OTHERS.map(sustained)))
    for (const g of OTHERS.filter((o) => o !== 'ak47')) expect(sustained('ak47'), `AK-47 over ${g} sustained`).toBeGreaterThan(sustained(g))
    // the values the spec states
    expect(perSecond('hailstone', 10, false)).toBeCloseTo(1245, 6)
    expect(perSecond('hailstone', 20, true)).toBeCloseTo(996, 6)
    expect(perSecond('ak47', 10, false)).toBeCloseTo(500, 6)
    expect(perSecond('ak47', 20, true)).toBeCloseTo(387.5, 6)
    expect(sustained('ak47')).toBeCloseTo(258.3, 1) // 50 x 50 x 0.775 / ((50 x 6 + 150) / 60); counting 49 intervals (261.8) is wrong
    expect(sustained('hailstone')).toBeCloseTo(686.9, 1)
  })

  it("the Hailstone's damage a second is 2.3 to 2.6 times the AK-47's at 10 m unarmoured and at 20 m armoured (R2)", () => {
    for (const [d, armoured] of [[10, false], [20, true]] as const) {
      const ratio = perSecond('hailstone', d, armoured) / perSecond('ak47', d, armoured)
      expect(ratio, `${d} m`).toBeGreaterThanOrEqual(2.3)
      expect(ratio, `${d} m`).toBeLessThanOrEqual(2.6)
    }
  })

  it('the AK-47 has a magazine of at least 45 and fewer seconds of fire than every machine gun; the machine guns, the Hailstone heavy-gun rules, the pistol rules and "no gun is dominated by another of its class" hold, except the two listed Desert Eagle lines (R3 to R6)', () => {
    // R3 magazine, R4 machine guns
    expect(GUNS.ak47!.mag).toBeGreaterThanOrEqual(45)
    for (const g of ['gannet', 'm249', 'hailstone']) {
      expect(GUNS[g]!.mag, g).toBeGreaterThanOrEqual(60)
      expect(secondsOfFire(g), g).toBeGreaterThanOrEqual(6.5)
      expect(secondsOfFire('ak47'), `AK-47 against ${g}`).toBeLessThan(secondsOfFire(g))
    }
    expect([secondsOfFire('gannet'), secondsOfFire('m249'), secondsOfFire('hailstone'), secondsOfFire('ak47')].map((x) => Math.round(x * 100) / 100)).toEqual([7, 8.33, 6.67, 5])
    for (const g of Object.keys(GUNS)) expect(GUNS.hailstone!.mag, `Hailstone magazine against ${g}`).toBeGreaterThanOrEqual(GUNS[g]!.mag)
    expect(ticks(GUNS.hailstone!.reload)).toBeGreaterThanOrEqual(180)
    // R5 pistols
    for (const d of [10, 20]) {
      const perMag = (g: string): number => GUNS[g]!.mag / bulletsToKill(g, d, true)
      expect(perMag('glock18') / perMag('p10'), `armoured kills a magazine at ${d} m`).toBeGreaterThanOrEqual(1.25)
      expect(killTicks('p10', d, true), `P-10 kills faster at ${d} m`).toBeLessThan(killTicks('glock18', d, true))
    }
    expect([10, 20].map((d) => GUNS.glock18!.mag / bulletsToKill('glock18', d, true))).toEqual([2.5, 2])
    expect([10, 20].map((d) => GUNS.p10!.mag / bulletsToKill('p10', d, true))).toEqual([2, 1.5])
    // the two Desert Eagle lines of the original R5 stay known misses (owner: "Leave it as it is")
    expect(bulletsToKill('deagle', 45, true)).toBe(2) // "needs more than 2 hits at 45 m" is NOT met
    expect(sustained('deagle')).toBeGreaterThan(100) // "at most 100" is NOT met (110.39)
    // R6 no dominated gun: another gun of the same literal class is not at least as good on every metric and better on one
    const metrics = (g: string): number[] => {
      const gun = GUNS[g]!
      const climb = RECOIL.guns[g]!.pattern.slice(0, 10).reduce((a, k) => a + k[1], 0)
      // larger is better: damage near and far, damage a second, magazine, reserve, range; smaller is better (negated): reload, hip spread, spray climb
      return [gun.damageNear, gun.damageFar, perSecond(g, 10, false), perSecond(g, 20, true), perSecond(g, 45, true), gun.mag, gun.reserve, -gun.reload, gun.rangeFar, -SPREAD.hipDeg[g]!, -climb]
    }
    const classes = [...BANDS.map((b) => b.guns), SNIPERS, SHOTGUNS]
    for (const guns of classes) {
      for (const a of guns) {
        for (const b of guns) {
          if (a === b) continue
          const [ma, mb] = [metrics(a), metrics(b)]
          const dominated = ma.every((x, i) => x <= mb[i]!) && ma.some((x, i) => x < mb[i]!)
          expect(dominated, `${a} is dominated by ${b}`).toBe(false)
        }
      }
    }
  })

  it("the AK-47's 10-shot spray climb is above the Kestrel's (3.978 against 3.63 degrees) and its hip spread is not smaller than the Kestrel's (1.6 against 1.5) (R7, R8)", () => {
    const climb = (g: string): number => RECOIL.guns[g]!.pattern.slice(0, 10).reduce((a, k) => a + k[1], 0)
    expect(climb('ak47')).toBeGreaterThan(climb('kestrel'))
    expect(climb('ak47')).toBeCloseTo(3.978, 3)
    expect(climb('kestrel')).toBeCloseTo(3.63, 3)
    expect(SPREAD.hipDeg.ak47!).toBeGreaterThanOrEqual(SPREAD.hipDeg.kestrel!)
  })
})
