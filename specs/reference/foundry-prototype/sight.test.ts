// Sightline of the Foundry draft on the REAL raycast (BL-186): the full result, and the five damaged copies with early exit.
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateMap } from '../../../src/map/map'
import { sightline } from './sightline'

const dir = new URL('./', import.meta.url).pathname // the measurement files are written next to the tests
const raw = JSON.parse(readFileSync(process.env.FOUNDRY_JSON ?? dir + 'foundry.draft.json', 'utf8'))
const foundry = () => validateMap(structuredClone(raw))

describe('foundry sightline', () => {
  it('the cheap always-on version: the waypoints only, early exit', () => {
    const t0 = performance.now()
    const s = sightline(foundry(), { stopAbove: 30, waypointsOnly: true })
    const out = { spots: s.spots.length, seconds: +((performance.now() - t0) / 1000).toFixed(1), max: s.max }
    writeFileSync(dir + 'cheap.json', JSON.stringify(out))
    console.log(JSON.stringify(out))
    expect(s.max).toBe(0)
  })

  it('the whole sample set', () => {
    const t0 = performance.now()
    const s = sightline(foundry())
    const kinds = { grid: 0, waypoint: 0, top: 0 }
    for (const p of s.spots) kinds[p.kind]++
    const out = {
      seconds: +((performance.now() - t0) / 1000).toFixed(1),
      spots: s.spots.length,
      kinds,
      walkableAreaM2: s.gridCount * 4,
      max: +s.max.toFixed(2),
      maxFrom: s.maxFrom,
      maxTo: s.maxTo,
      shareLe20_grid: +(s.gridLe20 / s.gridCount).toFixed(4),
      shareLe20_ground: +(s.groundLe20 / s.groundCount).toFixed(4),
      over30: s.over30,
      bins: s.bins,
    }
    writeFileSync(dir + 'measure.json', JSON.stringify(out, null, 1))
    console.log(JSON.stringify(out))
    const heat: string[] = []
    for (const y of [0, 3.4]) {
      heat.push(`level ${y}`)
      for (let z = 1; z < 100; z += 2) {
        let row = ''
        for (let x = 1; x < 140; x += 2) {
          const i = s.spots.findIndex((q) => q.kind === 'grid' && q.p[0] === x && q.p[1] === y && q.p[2] === z)
          row += i < 0 ? (y === 0 ? '@' : ' ') : s.L[i]! <= 15 ? '.' : s.L[i]! <= 20 ? ':' : s.L[i]! <= 25 ? '+' : s.L[i]! <= 30 ? 'o' : '#'
        }
        heat.push(row)
      }
    }
    writeFileSync(dir + 'heat.txt', heat.join('\n') + '\n')
    expect(s.max).toBeLessThanOrEqual(30)
  })

  it('five damaged copies, early exit', () => {
    const res: Record<string, unknown> = {}
    const run = (name: string, keep: (b: { min: number[]; max: number[]; material: string }) => boolean) => {
      const m = foundry()
      m.boxes = m.boxes.filter(keep as never)
      const t0 = performance.now()
      const s = sightline(m, { stopAbove: 30 })
      res[name] = { removed: raw.boxes.length - m.boxes.length, over30: s.over30, max: +s.max.toFixed(1), seconds: +((performance.now() - t0) / 1000).toFixed(1) }
    }
    run('walls x30.5 and x44', (b) => !((b.min[0] === 44 && b.max[0] === 44.5) || (b.min[0] === 30.5 && b.max[0] === 31)))
    run('baffles', (b) => !(b.material === 'concrete' && b.max[1] === 2.8 && b.min[1] === 0))
    run('hall west wall', (b) => !(b.min[0] === 56.5 && b.max[0] === 57))
    run('hall banks north', (b) => !(b.min[0] >= 56.9 && b.max[0] <= 83.1 && b.min[2] >= 28.9 && b.max[2] <= 43 && b.min[1] === 0 && b.max[1] >= 2.9 && b.max[1] < 6))
    // the boxes of mutation (a) made glass: the same result as removing them (glass is see-through in 'sight' mode, BL-86)
    const isWall = (b: { min: number[]; max: number[] }) => (b.min[0] === 44 && b.max[0] === 44.5) || (b.min[0] === 30.5 && b.max[0] === 31)
    const glass = foundry()
    for (const b of glass.boxes) if (isWall(b)) b.material = 'glass'
    const gone = foundry()
    gone.boxes = gone.boxes.filter((b) => !isWall(b))
    const g = sightline(glass, { stopAbove: 30 })
    const n = sightline(gone, { stopAbove: 30 })
    res.glass = { max: +g.max.toFixed(2), sameAsRemoved: g.max === n.max && g.maxFrom.join() === n.maxFrom.join() }
    writeFileSync(dir + 'mutations.json', JSON.stringify(res, null, 1))
    console.log(JSON.stringify(res))
  })
})
