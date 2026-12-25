import { describe, expect, it } from 'vitest'
import { longshore } from '../map/longshore'
import type { MapData, Vec3 } from '../map/map'
import { foundry } from '../map/foundry'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import { arena } from '../testing/helpers'
import { guardSpot, createBotBrains, spawnBots, thinkAll } from './bots'
import * as brute from './bruteforce'
import { rayBoxFace, raycastBoxes, segmentClear, type RayMode } from './raycast'
import { traceShot } from './damage'
import { boxGridOf, boxesNear, gridStats, useGrid, waypointGridOf } from './grid'
import { chooseSpawn } from './match'
import { SAME_LEVEL, astar, distancesFrom, lift, navOf, snap, type Nav } from './nav'
import { type SimEvent, createActor, createState, emptyFrame, random } from './state'
import { step } from './step'
import { BOT, GRID } from './tuning'
import { bodyHeight, yawVectors } from './movement'

/** BL-135: the grid, the heaps and the outward searches give exactly the answers of the brute-force code (bruteforce.ts). "Each map" is the four bundled maps. */
const EACH: [string, MapData][] = [
  ['saltworks', saltworks],
  ['longshore', longshore],
  ['ridgeline', ridgeline],
  ['foundry', foundry],
]

const rngOf = (seed: number): (() => number) => {
  const h = { rng: seed >>> 0 }
  return () => random(h)
}
const MODES: RayMode[] = ['sight', 'solid']

/** A random point in the map's bounds; every third one is on a 2 m lattice so that rays start on and touch box faces and cell boundaries. */
function point(map: MapData, r: () => number, lattice: boolean): Vec3 {
  const { min, max } = map.bounds
  const at = (i: 0 | 1 | 2): number => {
    const v = min[i]! + r() * (max[i]! - min[i]!)
    return lattice ? Math.round(v / 2) * 2 : v
  }
  return [at(0), at(1), at(2)]
}

/** A direction for the ray tests: a random one, or (every third) an axis step so that rays run exactly along box faces. */
function direction(r: () => number, lattice: boolean): Vec3 {
  if (!lattice) {
    const d: Vec3 = [r() - 0.5, (r() - 0.5) * 0.4, r() - 0.5]
    const len = Math.hypot(...d)
    return [d[0] / len, d[1] / len, d[2] / len]
  }
  const pick = (): number => Math.floor(r() * 3) - 1
  const d: Vec3 = [pick(), pick(), pick()]
  return d[0] === 0 && d[1] === 0 && d[2] === 0 ? [1, 0, 0] : d
}

describe('the box grid (BL-135)', () => {
  it('GRID.cell is 10 and every box index appears in every cell its footprint overlaps, in ascending order', () => {
    expect(GRID.cell).toBe(10)
    for (const [name, map] of EACH) {
      const g = boxGridOf(map)!
      const cellsOf = (c: number): number[] => [...g.items.slice(g.start[c]!, g.start[c + 1]!)]
      for (let c = 0; c < g.nx * g.nz; c++) {
        const list = cellsOf(c)
        expect(list, `${name} cell ${c} ascending`).toEqual([...list].sort((a, b) => a - b))
      }
      map.boxes.forEach((b, i) => {
        const cx0 = Math.floor((b.min[0] - g.x0) / GRID.cell)
        const cx1 = Math.min(g.nx - 1, Math.floor((b.max[0] - g.x0) / GRID.cell))
        const cz0 = Math.floor((b.min[2] - g.z0) / GRID.cell)
        const cz1 = Math.min(g.nz - 1, Math.floor((b.max[2] - g.z0) / GRID.cell))
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) if (!cellsOf(cz * g.nx + cx).includes(i)) throw new Error(`${name}: box ${i} is missing from cell ${cx},${cz}`)
      })
    }
  })

  it('segmentClear equals the brute-force result on each map for 20,000 seeded random segments in sight mode and 20,000 in solid mode, glass included', { timeout: 60_000 }, () => {
    for (const [name, map] of EACH) {
      boxGridOf(map)
      const r = rngOf(11)
      for (const mode of MODES) {
        let wrong = 0
        let blocked = 0
        for (let n = 0; n < 20_000; n++) {
          const lattice = n % 3 === 0
          const a = point(map, r, lattice)
          const b = point(map, r, lattice)
          const want = brute.segmentClear(map.boxes, a, b, mode)
          if (!want) blocked++
          if (segmentClear(map.boxes, a, b, mode) !== want) wrong++
        }
        expect(wrong, `${name} ${mode}`).toBe(0)
        expect(blocked, `${name} ${mode}: some segments are blocked and some clear`).toBeGreaterThan(100)
      }
    }
  })

  it('raycastBoxes equals the brute-force hit on each map for 20,000 seeded random rays: same t within 1e-12, same box index, and a ray that touches two boxes at the same t reports the lower index', { timeout: 60_000 }, () => {
    for (const [name, map] of EACH) {
      boxGridOf(map)
      const r = rngOf(12)
      let wrong = 0
      let hits = 0
      for (let n = 0; n < 20_000; n++) {
        const lattice = n % 3 === 0
        const o = point(map, r, lattice)
        const d = direction(r, lattice)
        const maxT = n % 4 === 0 ? Infinity : r() * 120
        const mode = MODES[n % 2]!
        const want = brute.raycastBoxes(o, d, map.boxes, maxT, mode)
        const got = raycastBoxes(o, d, map.boxes, maxT, mode)
        if (want) hits++
        if ((want === null) !== (got === null) || (want && got && (want.index !== got.index || Math.abs(want.t - got.t) > 1e-12))) wrong++
      }
      expect(wrong, name).toBe(0)
      expect(hits, `${name}: the rays really hit boxes`).toBeGreaterThan(1000)
      expect(gridStats.rays, 'the queries went through the grid').toBeGreaterThanOrEqual(20_000)
    }
  })

  it('traceShot reports the same box, distance and face normal (from rayBoxFace) with the grid as without it on 20,000 seeded random rays on each map, and raycastBoxes and segmentClear on an ad hoc array that is not map.boxes give the brute-force result', { timeout: 60_000 }, () => {
    const shooter = createActor(1, 'A', [0, 0, 0], 0)
    for (const [name, map] of EACH) {
      boxGridOf(map)
      const r = rngOf(13)
      let wrong = 0
      for (let n = 0; n < 20_000; n++) {
        const lattice = n % 3 === 0
        const o = point(map, r, lattice)
        const d = direction(r, lattice)
        const mode = MODES[n % 2]!
        // the old loop of traceShot: every box in index order, the first of the nearest wins
        let want: { t: number; normal: Vec3 } | null = null
        for (const box of map.boxes) {
          const h = rayBoxFace(o, d, box, want ? want.t : Infinity, mode)
          if (h && (!want || h.t < want.t)) want = h
        }
        const got = traceShot(shooter, o, d, [], map, mode)
        if ((want === null) !== (got === null) || (want && got && (want.t !== got.t || want.normal.join() !== got.normal.join()))) wrong++
      }
      expect(wrong, name).toBe(0)
      // an array that is not a map's own `boxes` has no grid and is scanned: same answers as the oracle
      const copy = [...map.boxes]
      for (let n = 0; n < 500; n++) {
        const o = point(map, r, false)
        const d = direction(r, false)
        expect(raycastBoxes(o, d, copy, 80, 'solid')).toEqual(brute.raycastBoxes(o, d, copy, 80, 'solid'))
        const b = point(map, r, false)
        expect(segmentClear(copy, o, b, 'sight')).toBe(brute.segmentClear(copy, o, b, 'sight'))
      }
    }
  })

  it('a ray that ends exactly on a cell boundary with a box on each side reports the lower box index, and a ray of zero xz length (straight down) uses its single cell and equals brute force', () => {
    // boxes 1 and 2 touch along z = 20; a ray along +x at z = 20 enters both at the same t and must report box 1; box 0 only sets the grid origin
    const map = arena([
      { min: [-30, 0, -30], max: [-29, 1, -29] },
      { min: [0, 0, 20], max: [20, 4, 30] },
      { min: [0, 0, 10], max: [20, 4, 20] },
    ])
    boxGridOf(map)
    const tie = raycastBoxes([-5, 2, 20], [1, 0, 0], map.boxes)!
    expect(tie).toEqual(brute.raycastBoxes([-5, 2, 20], [1, 0, 0], map.boxes))
    expect(tie.index).toBe(1) // boxes 1 and 2 both touch the ray at t = 5: the lower index
    // rays that end on the cell border (a cell is 10 m, the grid starts 1e-6 below the lowest box)
    const g = boxGridOf(map)!
    for (const z of [g.z0 + GRID.cell, g.z0 + 2 * GRID.cell, 20, 10, 30]) {
      for (const x of [g.x0 + GRID.cell, 0, 20]) {
        const a: Vec3 = [x - 5, 2, z]
        const b: Vec3 = [x + 5, 2, z]
        expect(segmentClear(map.boxes, a, b, 'solid')).toBe(brute.segmentClear(map.boxes, a, b, 'solid'))
        expect(raycastBoxes(a, [1, 0, 0], map.boxes, 10)).toEqual(brute.raycastBoxes(a, [1, 0, 0], map.boxes, 10))
      }
    }
    // straight down: one cell
    const down = raycastBoxes([10, 20, 15], [0, -1, 0], map.boxes)
    expect(down).toEqual(brute.raycastBoxes([10, 20, 15], [0, -1, 0], map.boxes))
    expect(down).not.toBeNull()
    expect(raycastBoxes([100, 20, 100], [0, -1, 0], map.boxes)).toBeNull() // outside the grid
  })
})

describe('snap, guardSpot and chooseSpawn through the grid (BL-135)', () => {
  it('snap equals the brute-force result on each map for 2,000 seeded random points, ties by lowest waypoint index, and for every cover point; a point enclosed by boxes (no waypoint with a clear line) returns the same nearest waypoint as brute force', { timeout: 120_000 }, () => {
    for (const [name, map] of EACH) {
      boxGridOf(map)
      waypointGridOf(map)
      const r = rngOf(14)
      let wrong = 0
      const queries = name === 'foundry' ? 300 : 2000 // the brute-force snap tests every waypoint with a ray: in a maze most near ones are blocked, so Foundry's 300 cost as much as Ridgeline's 2,000
      for (let n = 0; n < queries; n++) {
        const wps = map.waypoints
        const base = wps[Math.floor(r() * wps.length)]!.pos
        const p: Vec3 = n % 2 === 0 ? point(map, r, false) : [base[0] + (r() - 0.5) * 6, base[1], base[2] + (r() - 0.5) * 6] // half of them near a waypoint, so the lowest-index tie is common
        if (snap(map, p) !== brute.snap(map, p)) wrong++
      }
      for (const c of map.coverPoints) if (snap(map, c.pos) !== brute.snap(map, c.pos)) wrong++
      // a waypoint that sits on a lattice point and equal distances: the point halfway between two waypoints
      for (let n = 0; n < 200; n++) {
        const a = map.waypoints[Math.floor(r() * map.waypoints.length)]!.pos
        const b = map.waypoints[Math.floor(r() * map.waypoints.length)]!.pos
        const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
        if (snap(map, mid) !== brute.snap(map, mid)) wrong++
      }
      expect(wrong, name).toBe(0)
      // inside the largest box every line is blocked: the answer is the nearest waypoint by distance alone
      const big = map.boxes.reduce((m, b) => ((b.max[0] - b.min[0]) * (b.max[2] - b.min[2]) > (m.max[0] - m.min[0]) * (m.max[2] - m.min[2]) ? b : m))
      const inside: Vec3 = [(big.min[0] + big.max[0]) / 2, (big.min[1] + big.max[1]) / 2 - 0.5, (big.min[2] + big.max[2]) / 2]
      expect(snap(map, inside), name).toBe(brute.snap(map, inside))
    }
  })

  /** The guard spot as it was at 11bd040 (BL-91, BL-94), built from the brute-force functions: every level waypoint is ray-tested from the player's chest. */
  function oldGuardSpot(map: MapData, p: ReturnType<typeof createActor>, band?: [number, number]): Vec3 {
    const { forward, right } = yawVectors(p.yaw)
    const raw: Vec3 = [p.pos[0] - forward[0] * BOT.guardBack + right[0] * BOT.guardSide, p.pos[1], p.pos[2] - forward[1] * BOT.guardBack + right[1] * BOT.guardSide]
    const nav = navOf(map)
    if (nav.pos.length === 0) return raw
    const level = nav.pos.flatMap((w, i) => (Math.abs(w[1] - p.pos[1]) < SAME_LEVEL ? [i] : []))
    const d3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    if (band) {
      let best = -1
      let bestD = Infinity
      for (const i of level) {
        const w = nav.pos[i]!
        const f = Math.hypot(w[0] - p.pos[0], w[2] - p.pos[2])
        const d = d3(w, raw)
        if (f >= band[0] && f <= band[1] && d < bestD) [best, bestD] = [i, d]
      }
      if (best >= 0) return [...nav.pos[best]!]
    }
    const chest: Vec3 = [p.pos[0], p.pos[1] + bodyHeight(p.stance) / 2, p.pos[2]]
    const seen = level.filter((i) => brute.segmentClear(map.boxes, chest, lift(nav.pos[i]!)))
    const pool = seen.length > 0 ? seen : level
    return [...nav.pos[brute.snap(map, raw, pool.length > 0 ? pool : undefined)]!]
  }

  /** A seeded state: the bots of a started match moved to random waypoints (and jitter), some of them dead, at random yaws. */
  function scatter(map: MapData, seed: number) {
    const r = rngOf(seed)
    const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed })
    spawnBots(state, createBotBrains(seed), map)
    for (const a of [state.player, ...state.bots]) {
      const w = map.waypoints[Math.floor(r() * map.waypoints.length)]!.pos
      a.pos = [w[0] + (r() - 0.5) * 2, w[1], w[2] + (r() - 0.5) * 2]
      a.yaw = r() * Math.PI * 2
      a.alive = r() < 0.7
    }
    return { state, r }
  }

  it('guardSpot and chooseSpawn equal the brute-force results for 200 seeded random states on each map', { timeout: 120_000 }, () => {
    for (const [name, map] of EACH) {
      let wrong = 0
      const states = name === 'foundry' ? 60 : 200 // the brute-force oracle is slow on the 1,503-waypoint maze
      for (let seed = 1; seed <= states; seed++) {
        const { state, r } = scatter(map, seed)
        const p = state.player
        p.alive = true
        const band: [number, number] | undefined = seed % 2 === 0 ? [3, 5] : undefined
        const want = oldGuardSpot(map, p, band)
        const got = guardSpot(map, p, band)
        if (want.join() !== got.join()) wrong++
        const dead = [state.player, ...state.bots].filter((a) => !a.alive)
        const who = dead.length > 0 ? dead[Math.floor(r() * dead.length)]! : state.bots[0]!
        const grid = chooseSpawn(state, who, map)
        useGrid(false)
        let plain: number
        try {
          plain = chooseSpawn(state, who, map)
        } finally {
          useGrid(true)
        }
        if (grid !== plain) wrong++
      }
      expect(wrong, name).toBe(0)
    }
  })

  it('guardSpot and guardSpots search the level waypoints outward from the raw spot and stop at the first one the player can see: on Ridgeline a call makes at most 50 rays in a typical open state and returns the same waypoint as the all-level brute-force scan, ties by lowest index', () => {
    const map = ridgeline
    boxGridOf(map)
    const open: Vec3[] = [[180, 0, 135], [150, 0, 120], [210, 0, 150], [180, 0, 100], [180, 0, 170]]
    let most = 0
    for (const [i, pos] of open.entries()) {
      const p = createActor(1, 'A', pos, (i * Math.PI) / 3)
      const before = gridStats.rays
      const got = guardSpot(map, p)
      most = Math.max(most, gridStats.rays - before)
      expect(got).toEqual(oldGuardSpot(map, p))
    }
    expect(most).toBeLessThanOrEqual(50)
  })

  it('astar returns the same waypoint list as before for 1,000 seeded random pairs on each map (100 on Ridgeline, where the scan is slow); distancesFrom returns equal distances (within 1e-9) for 50 sources on each map', { timeout: 120_000 }, () => {
    for (const [name, map] of EACH) {
      const nav = navOf(map)
      const r = rngOf(15)
      const pairs = name === 'ridgeline' || name === 'foundry' ? 100 : 1000
      for (let n = 0; n < pairs; n++) {
        const a = Math.floor(r() * nav.pos.length)
        const b = Math.floor(r() * nav.pos.length)
        expect(astar(nav, a, b), `${name} ${a} to ${b}`).toEqual(brute.astar(nav, a, b))
      }
      for (let n = 0; n < 50; n++) {
        const from = Math.floor(r() * nav.pos.length)
        const want = brute.distancesFrom(nav, from)
        const got = distancesFrom(nav, from)
        expect(got.length).toBe(want.length)
        want.forEach((d, i) => {
          if (d === Infinity) expect(got[i]).toBe(Infinity)
          else if (Math.abs(got[i]! - d) > 1e-9) throw new Error(`${name}: distance ${from} to ${i}`)
        })
      }
    }
  })

  it('astar breaks equal f by insertion order into open (a graph with two equal paths gives the same list as the linear scan)', () => {
    // a lattice of unit squares has many equal paths; so does the diamond 0-1-3 / 0-2-3 and a graph with an improved g after the first add
    const lattice: Nav = { pos: [], adj: [] }
    for (let z = 0; z < 6; z++) for (let x = 0; x < 6; x++) lattice.pos.push([x, 0, z])
    lattice.adj = lattice.pos.map((_, i) => {
      const x = i % 6
      const z = Math.floor(i / 6)
      return [x > 0 ? i - 1 : -1, x < 5 ? i + 1 : -1, z > 0 ? i - 6 : -1, z < 5 ? i + 6 : -1].filter((n) => n >= 0)
    })
    for (let a = 0; a < 36; a++) for (let b = 0; b < 36; b++) expect(astar(lattice, a, b), `${a} to ${b}`).toEqual(brute.astar(lattice, a, b))
    const diamond: Nav = { pos: [[0, 0, 0], [1, 0, 1], [1, 0, -1], [2, 0, 0], [1, 0, 0]], adj: [[1, 2, 4], [0, 3], [0, 3], [1, 2, 4], [0, 3]] }
    for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) expect(astar(diamond, a, b)).toEqual(brute.astar(diamond, a, b))
  })

  it('a 3,600-tick seeded match on each map has the same state JSON at every 600th tick with useGrid on and off (Ridgeline 300 ticks, every 100th, and Foundry 120 ticks, every 40th: the scan costs about 0.1 s a tick at 45 actors)', { timeout: 300_000 }, () => {
    const play = (map: MapData, ticks: number, every: number): string[] => {
      const seed = 1
      const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed })
      const brains = createBotBrains(seed)
      spawnBots(state, brains, map)
      const idle = emptyFrame(state.player.id, state.player.yaw)
      let heard: SimEvent[] = []
      const out: string[] = []
      for (let t = 1; t <= ticks; t++) {
        const frames = thinkAll(state, brains, map, heard)
        frames[state.player.id] = { ...idle, seq: t }
        heard = step(state, frames, map)
        if (t % every === 0) out.push(JSON.stringify([state, brains]))
      }
      return out
    }
    for (const [name, map] of EACH) {
      const [ticks, every] = name === 'ridgeline' ? [300, 100] : name === 'foundry' ? [120, 40] : [3600, 600]
      const on = play(map, ticks, every)
      useGrid(false)
      let off: string[]
      try {
        off = play(map, ticks, every)
      } finally {
        useGrid(true)
      }
      expect(on.length).toBe(ticks / every)
      expect(on, name).toEqual(off)
    }
  })
})

describe('movement through the grid (BL-135)', () => {
  it('boxesNear lists, in ascending order, a handful of boxes around a body on Ridgeline, never the whole map', () => {
    const g = boxGridOf(ridgeline)!
    const r = rngOf(16)
    let most = 0
    for (let n = 0; n < 300; n++) {
      const [x, , z] = point(ridgeline, r, false)
      const near = boxesNear(g, ridgeline.boxes, x - 2, z - 2, x + 2, z + 2)
      most = Math.max(most, near.length)
      const idx = near.map((b) => ridgeline.boxes.indexOf(b))
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
    }
    expect(most).toBeLessThan(100)
  })
})
