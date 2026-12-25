// BL-184: the pure functions of the blood spray (blood.ts imports only ./fxflag; this test file may import look.ts).
import { describe, expect, it } from 'vitest'
import { bloodArea, bloodDroplets, bloodNearFade, bloodPx, bloodUPx, hash, mistPx, type BloodInput } from './blood'
import { BLOOD } from './fxflag'
import { hash as lookHash } from './look'

const input = (o: Partial<BloodInput> = {}): BloodInput => ({ kind: 'soldier', zone: 'body', killing: false, seed: 977, origin: [10, 1.225, 20], away: [1, 0], floorY: 0, ...o })

/** The integrator of fx.ts at dt 1/60 (spliced first, then velocity, then position, then age): the lowest y that is DRAWN. */
function lowestDrawn(y0: number, up: number, life: number): number {
  const dt = 1 / 60
  let [y, vy, age, low] = [y0, up, 0, Infinity]
  while (age < life) {
    vy -= BLOOD.gravity * dt
    y += vy * dt
    low = Math.min(low, y)
    age += dt
  }
  return low
}
const fallTime = (y0: number, floorY: number, up: number): number => (up + Math.sqrt(up * up + 2 * BLOOD.gravity * Math.max(0, y0 - floorY - BLOOD.floorGap))) / BLOOD.gravity

describe('blood spray, pure functions (BL-184)', () => {
  it('bloodDroplets is a pure function: the same input gives the same droplets; the counts of rule 3 (and 10 and 16 for an animal); with away null the 44 droplets of a head kill have azimuths in all four quadrants; a droplet\'s life is min(lerp(0.5, 0.8), the exact fall time to floorY + 0.07) and at least 0.05 for a limb origin (0.45 m), a crouched body origin (0.775 m) and an animal origin (0.5 m); integrated with the integrator of fx.ts at dt 1/60 a droplet is never drawn below floorY - 0.10 for the origins 1.675, 1.225, 0.775, 0.45, 0.3 and 0.5 m over the whole range of up speeds and lives; the local hash equals the hash of look.ts at five inputs', () => {
    expect(bloodDroplets(input())).toEqual(bloodDroplets(input()))
    expect(bloodDroplets(input({ seed: 978 }))).not.toEqual(bloodDroplets(input()))
    const n = (o: Partial<BloodInput>): number => bloodDroplets(input(o)).length
    expect([n({ zone: 'body' }), n({ zone: 'head' }), n({ zone: 'limb' })]).toEqual([18, 30, 12])
    expect([n({ killing: true }), n({ zone: 'head', killing: true }), n({ zone: 'limb', killing: true })]).toEqual([32, 44, 26])
    expect([n({ kind: 'animal' }), n({ kind: 'animal', killing: true }), n({ kind: 'animal', zone: 'head' })]).toEqual([10, 16, 10])
    const quadrants = new Set(bloodDroplets(input({ zone: 'head', killing: true, away: null })).map((d) => `${Math.sign(d.vel[0])}${Math.sign(d.vel[2])}`))
    expect(quadrants.size).toBe(4)
    for (const [y0, kind, seedBase] of [[0.45, 'soldier', 1], [0.775, 'soldier', 2], [0.5, 'animal', 3], [1.675, 'soldier', 4], [1.225, 'soldier', 5], [0.3, 'soldier', 6]] as const) {
      let lowest = Infinity
      for (let seed = 0; seed < 600; seed++) {
        const i = input({ kind, zone: 'head', killing: true, seed: seed * 7 + seedBase, origin: [0, y0, 0], floorY: 0 })
        bloodDroplets(i).forEach((d, k) => {
          const s = i.seed + 17.3 * k
          expect(d.life, `y0 ${y0} seed ${seed} ${k}`).toBeCloseTo(Math.max(BLOOD.lifeMin, Math.min(0.5 + 0.3 * hash(s + 3), fallTime(y0, 0, d.vel[1]))), 9)
          expect(d.life).toBeGreaterThanOrEqual(0.05)
          lowest = Math.min(lowest, lowestDrawn(y0, d.vel[1], d.life))
        })
      }
      // the whole range of up speeds and lives (up 0.5 to 3.0 in steps of 0.01, life 0.5 to 0.8, cut to the fall time)
      for (let up = 0.5; up <= 3.0001; up += 0.01) for (let life = 0.5; life <= 0.8001; life += 0.025) lowest = Math.min(lowest, lowestDrawn(y0, up, Math.max(BLOOD.lifeMin, Math.min(life, fallTime(y0, 0, up)))))
      expect(lowest, `origin ${y0}`).toBeGreaterThanOrEqual(-0.1)
    }
    for (const x of [0, 1.5, 977, 13457.3, -22.7]) expect(hash(x)).toBe(lookHash(x))
  })

  it('bloodPx(0.23, 10, 540) is 12.42, bloodPx(0.23, 25, 540) is 4.97 and at 40 m 3.1 within 0.01, never above 14 or below 3 (bloodPx(0.18, 40, 540) is 3); mistPx(0.45, 25, 540) is 9.72 and never above 40; bloodUPx(1080, 1), bloodUPx(540, 2) are 540 and bloodUPx(1080, 2) is 1080; bloodNearFade is 0 at 0.3, 1 at 1.0 and 0.5 at 0.65 m', () => {
    expect(Math.abs(bloodPx(0.23, 10, 540) - 12.42)).toBeLessThan(0.01)
    expect(Math.abs(bloodPx(0.23, 25, 540) - 4.97)).toBeLessThan(0.01)
    expect(Math.abs(bloodPx(0.23, 40, 540) - 3.1)).toBeLessThan(0.01)
    expect(bloodPx(0.28, 0.5, 540)).toBe(14)
    expect(bloodPx(0.28, 0.01, 540)).toBe(14) // depth below 0.2 m is 0.2
    expect(bloodPx(0.18, 40, 540)).toBe(3)
    expect(Math.abs(mistPx(0.45, 25, 540) - 9.72)).toBeLessThan(0.01)
    expect(mistPx(0.9, 0.5, 540)).toBe(40)
    expect(mistPx(0.45, 100, 540)).toBe(3)
    expect([bloodUPx(1080, 1), bloodUPx(540, 2), bloodUPx(1080, 2)]).toEqual([540, 540, 1080])
    expect(bloodNearFade(0.3)).toBe(0)
    expect(bloodNearFade(0.1)).toBe(0)
    expect(bloodNearFade(1.0)).toBe(1)
    expect(bloodNearFade(5)).toBe(1)
    expect(bloodNearFade(0.65)).toBeCloseTo(0.5, 9)
  })

  it('the coloured area at distance (rule 13): bloodArea at 1080 px for the body hit is at least 295 at 25 m and 115 at 40 m, the limb hit 205 and 80, the head hit 465 and 180, the body kill 495 and 195, the animal hit 100 and 51, the animal down 150 and 77; at the low end of the size range (`bloodArea(18, depth, 1080, false, 0.22)`) the body hit is at least 195 at 25 m and 92 at 40 m; BLOOD.dropInk and BLOOD.mistInk equal the numerical integrals of their edges within 0.002', () => {
    const rows: [string, number, boolean, number, number][] = [
      ['body', 18, false, 295, 115], ['limb', 12, false, 205, 80], ['head', 30, false, 465, 180], ['body kill', 32, false, 495, 195], ['animal hit', 10, true, 100, 51], ['animal down', 16, true, 150, 77],
    ]
    for (const [name, n, animal, at25, at40] of rows) {
      expect(bloodArea(n, 25, 1080, animal), `${name} 25 m`).toBeGreaterThanOrEqual(at25)
      expect(bloodArea(n, 40, 1080, animal), `${name} 40 m`).toBeGreaterThanOrEqual(at40)
    }
    expect(bloodArea(18, 25, 1080, false)).toBeCloseTo(310, 0)
    expect(bloodArea(18, 25, 1080, false, 0.22)).toBeGreaterThanOrEqual(195)
    expect(bloodArea(18, 40, 1080, false, 0.22)).toBeGreaterThanOrEqual(92)
    const ink = ([a, b]: [number, number]): number => {
      const steps = 200000
      let sum = 0
      for (let i = 0; i < steps; i++) {
        const r = ((i + 0.5) / steps) * 0.5
        const t = Math.min(1, Math.max(0, (r - a) / (b - a)))
        sum += 2 * Math.PI * r * t * t * (3 - 2 * t) * (0.5 / steps)
      }
      return sum
    }
    expect(Math.abs(BLOOD.dropInk - ink(BLOOD.edge.drop))).toBeLessThan(0.002)
    expect(Math.abs(BLOOD.mistInk - ink(BLOOD.edge.other))).toBeLessThan(0.002)
  })
})
