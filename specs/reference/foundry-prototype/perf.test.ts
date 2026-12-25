// A*, snap and distancesFrom of the real nav.ts on Foundry and Ridgeline, warmed up, 5 repeats of 1,000 queries (the query mix of src/sim/perf.test.ts).
import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { type MapData, type Vec3, validateMap } from '../../../src/map/map'
import { ridgeline } from '../../../src/map/ridgeline'
import { astar, distancesFrom, navOf, snap } from '../../../src/sim/nav'

const dir = new URL('./', import.meta.url).pathname // the measurement files are written next to the tests

function measure(map: MapData) {
  const nav = navOf(map)
  let seed = 99
  const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  const point = (): Vec3 => {
    const w = map.waypoints[Math.floor(r() * map.waypoints.length)]!.pos
    return [w[0] + (r() - 0.5) * 8, w[1], w[2] + (r() - 0.5) * 8]
  }
  const jobs = {
    snap: () => snap(map, point()),
    astar: () => astar(nav, Math.floor(r() * nav.pos.length), Math.floor(r() * nav.pos.length)),
    distancesFrom: () => distancesFrom(nav, Math.floor(r() * nav.pos.length)),
  }
  const out: Record<string, { mean: number; min: number; max: number; p99: number }> = {}
  for (const [name, f] of Object.entries(jobs)) {
    for (let i = 0; i < 200; i++) f() // warm up
    const means: number[] = []
    let all: number[] = []
    for (let rep = 0; rep < 5; rep++) {
      const xs = Array.from({ length: 1000 }, () => {
        const t0 = performance.now()
        f()
        return performance.now() - t0
      })
      means.push(xs.reduce((s, v) => s + v, 0) / xs.length)
      all = all.concat(xs)
    }
    all.sort((a, b) => a - b)
    out[name] = { mean: +(means.reduce((s, v) => s + v, 0) / 5).toFixed(3), min: +Math.min(...means).toFixed(3), max: +Math.max(...means).toFixed(3), p99: +all[Math.floor(all.length * 0.99)]!.toFixed(3) }
  }
  return out
}

it('warmed up A*, snap, distancesFrom', () => {
  const fo = validateMap(JSON.parse(readFileSync(dir + 'foundry.draft.json', 'utf8')))
  const res = { foundry: { waypoints: fo.waypoints.length, edges: fo.edges.length, ...measure(fo) }, ridgeline: { waypoints: ridgeline.waypoints.length, edges: ridgeline.edges.length, ...measure(ridgeline) } }
  writeFileSync(dir + 'perf.json', JSON.stringify(res, null, 1))
  console.log(JSON.stringify(res))
})
