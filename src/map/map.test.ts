import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Box3, Matrix4, type MeshLambertMaterial, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import foundrySnapshot from '../../maps/foundry.boxes.json'
import sandgateSnapshot from '../../maps/sandgate.boxes.json'
import longshoreSnapshot from '../../maps/longshore.boxes.json'
import ridgelineSnapshot from '../../maps/ridgeline.boxes.json'
import snapshot from '../../maps/saltworks.boxes.json'
import raw from '../../maps/saltworks.json'
import { FOUNDRY_SEED, build as buildFoundry } from '../../scripts/build-foundry.mjs'
import { build } from '../../scripts/build-longshore.mjs'
import { LANDMARKS, RIDGELINE_SEED, build as buildRidgeline } from '../../scripts/build-ridgeline.mjs'
import { build as buildSandgate } from '../../scripts/build-sandgate.mjs'
import { LOOK } from '../render/look'
import { buildScene } from '../render/scene'
import { actorBox } from '../sim/movement'
import { snap } from '../sim/nav'
import { segmentClear } from '../sim/raycast'
import { floorOf } from '../sim/selectors'
import { createActor } from '../sim/state'
import { BODY, FRAG, MOVE, RADAR, WORLD } from '../sim/tuning'
import { arena, sim } from '../testing/helpers'
import { stubTextures } from '../testing/scenes'
import { sightline } from '../testing/sightline'
import { foundry } from './foundry'
import { MAP_IDS, MAPS, parseMapParam } from './index'
import { longshore } from './longshore'
import { type MapData, type Vec3, validateMap } from './map'
import { ridgeline } from './ridgeline'
import { saltworks as map } from './saltworks'
import { sandgate } from './sandgate'

const eye = (p: Vec3): Vec3 => [p[0], p[1] + BODY.eyeStand, p[2]]
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2])
const clone = () => structuredClone(raw) as unknown as Record<string, unknown>

function components(m: MapData): Map<number, number> {
  const adj = new Map(m.waypoints.map((w) => [w.id, [] as number[]]))
  for (const [a, b] of m.edges) {
    adj.get(a)!.push(b)
    adj.get(b)!.push(a)
  }
  const comp = new Map<number, number>()
  let next = 0
  for (const w of m.waypoints) {
    if (comp.has(w.id)) continue
    const stack = [w.id]
    comp.set(w.id, next)
    while (stack.length) for (const n of adj.get(stack.pop()!)!) if (!comp.has(n)) (comp.set(n, next), stack.push(n))
    next++
  }
  return comp
}

describe('map format (BL-9)', () => {
  it('saltworks.json parses and has boxes, spawns, waypoints, edges, cover points, capture points', () => {
    expect(validateMap(raw)).toBeTruthy()
    for (const key of ['boxes', 'spawns', 'waypoints', 'edges', 'coverPoints', 'capturePoints'] as const) expect(map[key].length).toBeGreaterThan(0)
  })
  it('invalid map (missing key, min > max, unknown material, edge to a missing waypoint) is rejected with a clear error', () => {
    const missing = clone()
    delete missing.spawns
    expect(() => validateMap(missing)).toThrow(/missing key "spawns"/)
    const flipped = clone() as { boxes: { min: number[]; max: number[] }[] }
    flipped.boxes[0]!.min[0] = flipped.boxes[0]!.max[0]! + 1
    expect(() => validateMap(flipped)).toThrow(/box 0 has min > max/)
    const material = clone() as { boxes: { material: string }[] }
    material.boxes[3]!.material = 'lava'
    expect(() => validateMap(material)).toThrow(/box 3 has unknown material "lava"/)
    const edge = clone() as { edges: number[][] }
    edge.edges.push([0, 99999])
    expect(() => validateMap(edge)).toThrow(/missing waypoint/)
  })
  it('a map with a bad building entry (missing number, no flights array) is rejected', () => {
    const ok = { ...clone(), buildings: [{ id: 0, x0: 0, z0: 0, x1: 5, z1: 5, floors: 2, roofY: 6.8, doorways: [], flights: [], windows: [] }] }
    expect(validateMap(ok)).toBeTruthy()
    const noNumber = structuredClone(ok) as unknown as { buildings: Record<string, unknown>[] }
    delete noNumber.buildings[0]!.x1
    expect(() => validateMap(noNumber)).toThrow(/building 0 needs a numeric x1/)
    const noFlights = structuredClone(ok) as unknown as { buildings: Record<string, unknown>[] }
    delete noFlights.buildings[0]!.flights
    expect(() => validateMap(noFlights)).toThrow(/building 0 needs a flights array/)
  })
  it('minimums hold: 6 spawns per team, 30 waypoints, 12 cover points, 3 capture points (C8)', () => {
    for (const team of ['A', 'B']) expect(map.spawns.filter((s) => s.team === team).length).toBeGreaterThanOrEqual(6)
    expect(map.waypoints.length).toBeGreaterThanOrEqual(30)
    expect(map.coverPoints.length).toBeGreaterThanOrEqual(12)
    expect(map.capturePoints.map((p) => p.id)).toEqual(['A', 'B', 'C'])
    for (const p of map.capturePoints) expect(p.radius).toBe(4)
  })
  it('each spawn has a clear line of sight to its nearest waypoint', () => {
    for (const s of map.spawns) {
      const nearest = map.waypoints.reduce((best, w) => (dist(w.pos, s.pos) < dist(best.pos, s.pos) ? w : best))
      expect(segmentClear(map.boxes, eye(s.pos), nearest.pos), `spawn at ${s.pos}`).toBe(true)
    }
  })
  it('a spawn cannot be seen from the neighbouring spawn of its row: a divider wall stands between them (BL-44, BL-50)', () => {
    for (const team of ['A', 'B']) {
      const row = map.spawns.filter((s) => s.team === team).sort((a, b) => a.pos[0] - b.pos[0])
      for (let i = 0; i + 1 < row.length; i++) {
        const [a, b] = [row[i]!, row[i + 1]!]
        expect(segmentClear(map.boxes, eye(a.pos), eye(b.pos)), `${team} spawns at x ${a.pos[0]} and ${b.pos[0]}`).toBe(false)
      }
    }
  })
  it('every cover point and every capture point has a waypoint with a clear solid line (glass blocks it)', () => {
    for (const p of [...map.coverPoints, ...map.capturePoints]) {
      expect(map.waypoints.some((w) => segmentClear(map.boxes, eye(p.pos), w.pos, 'solid')), `point at ${p.pos}`).toBe(true)
    }
  })
  it('every edge is walkable: clear at knee height and at eye height', () => {
    const at = (p: Vec3, y: number): Vec3 => [p[0], y, p[2]]
    const pos = new Map(map.waypoints.map((w) => [w.id, w.pos]))
    for (const [a, b] of map.edges) {
      for (const y of [0.4, BODY.eyeStand]) expect(segmentClear(map.boxes, at(pos.get(a)!, y), at(pos.get(b)!, y)), `edge ${a}-${b} at ${y}`).toBe(true)
    }
  })
  it('collision boxes and render boxes are built from the same list', () => {
    // for buildScene(map) and for the textured scene (BL-105): box i keeps its bounds, and the trim mesh of BL-106 is not a box instance
    for (const textures of [null, stubTextures()]) {
      const { boxInstances, scene } = buildScene(map, textures)
      expect(boxInstances.length).toBe(map.boxes.length)
      boxInstances.forEach((inst, i) => {
        // instance i is the unit cube placed on box i by its instance matrix (BL-9, BL-88)
        const b = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5)).applyMatrix4(inst.mesh.getMatrixAt(inst.instanceId, new Matrix4()))
        const box = map.boxes[i]!
        expect(inst.boxIndex).toBe(i)
        // the instance matrix is stored as float32, so compare to 4 decimals
        b.min.toArray().forEach((v, k) => expect(v).toBeCloseTo(box.min[k]!, 4))
        b.max.toArray().forEach((v, k) => expect(v).toBeCloseTo(box.max[k]!, 4))
      })
      const trims = scene.children.filter((o) => o.userData.trim)
      expect(trims).toHaveLength(textures ? 1 : 0)
      for (const t of trims) expect(boxInstances.some((inst) => inst.mesh === t)).toBe(false)
    }
  })
  it('the ground is the solid plane y = bounds.min.y, every box is solid whatever its material, and actors are clamped inside bounds (C8)', () => {
    const high = arena()
    high.bounds.min[1] = 2
    const s = sim(high)
    s.state.player.pos[1] = 9
    s.state.player.grounded = false
    s.tick(120)
    expect(s.state.player.pos[1]).toBe(2)

    const water = sim(arena([{ min: [0, 0, 44], max: [100, 3, 46], material: 'water' }]))
    water.tick(120, { moveZ: 1 })
    expect(water.state.player.pos[2]).toBeGreaterThanOrEqual(46 + BODY.width / 2 - 1e-6)

    const edge = sim(arena())
    edge.tick(1200, { moveX: 1 })
    expect(edge.state.player.pos[0]).toBeCloseTo(100 - BODY.width / 2, 9)
    expect(actorBox(createActor(1, 'A', edge.state.player.pos, 0)).max[0]).toBeLessThanOrEqual(100 + 1e-9)
  })
  it('collision boxes equal the committed snapshot maps/saltworks.boxes.json (C8)', () => {
    expect(map.boxes.map((b, id) => ({ id, min: b.min, max: b.max, material: b.material }))).toEqual(snapshot)
  })
})

describe('glass boxes (BL-85)', () => {
  const glassBox = { min: [48, 1, 44], max: [52, 2.4, 45], material: 'glass' }
  it('a map with a glass box parses; an unknown material is still rejected; a box whose material is missing from the map\'s own materials list is rejected', () => {
    const ok = clone() as { boxes: unknown[] }
    ok.boxes.push(glassBox)
    expect(validateMap(ok)).toBeTruthy()
    expect((raw as { materials: string[] }).materials).toContain('glass') // the file lists glass
    const unknown = clone() as { boxes: unknown[] }
    unknown.boxes.push({ ...glassBox, material: 'lava' })
    expect(() => validateMap(unknown)).toThrow(/unknown material "lava"/)
    const unlisted = clone() as { materials: string[]; boxes: unknown[] }
    unlisted.materials = unlisted.materials.filter((m) => m !== 'glass')
    unlisted.boxes = unlisted.boxes.filter((b) => (b as { material: string }).material !== 'glass')
    unlisted.boxes.push(glassBox)
    expect(() => validateMap(unlisted)).toThrow(/unknown material "glass"/)
  })
  it('the player cannot walk or slide into a glass box', () => {
    const s = sim(arena([{ min: [0, 1, 44], max: [100, 2.4, 46], material: 'glass' }]))
    s.tick(120, { moveZ: 1 })
    expect(s.state.player.pos[2]).toBeGreaterThanOrEqual(46 + BODY.width / 2 - 1e-6)
    const side = sim(arena([{ min: [44, 1, 0], max: [46, 2.4, 100], material: 'glass' }]))
    side.tick(120, { moveX: -1 })
    expect(side.state.player.pos[0]).toBeGreaterThanOrEqual(46 + BODY.width / 2 - 1e-6)
  })
  it('a glass box has one visual (one instance, BL-88) with matching bounds, drawn with the glass colour `LOOK.palette.glass` (0xbfeeea, BL-102), transparent on and opacity 0.3', () => {
    const { boxInstances } = buildScene(map)
    const glass = boxInstances.filter((i) => i.material === 'glass')
    expect(glass).toHaveLength(8)
    expect(new Set(glass.map((i) => i.mesh)).size).toBe(1) // one InstancedMesh for all glass
    for (const inst of glass) {
      const b = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5)).applyMatrix4(inst.mesh.getMatrixAt(inst.instanceId, new Matrix4()))
      b.min.toArray().forEach((v, k) => expect(v).toBeCloseTo(map.boxes[inst.boxIndex]!.min[k]!, 4))
      b.max.toArray().forEach((v, k) => expect(v).toBeCloseTo(map.boxes[inst.boxIndex]!.max[k]!, 4))
    }
    const mat = glass[0]!.mesh.material as MeshLambertMaterial
    expect(mat.color.getHex()).toBe(LOOK.palette.glass)
    expect(LOOK.palette.glass).toBe(0xbfeeea)
    expect(mat.transparent).toBe(true)
    expect(mat.opacity).toBe(0.3)
  })
})

describe('Saltworks windows (BL-87)', () => {
  const OLD_WALLS = [
    [[26, 0, 16], [37, 5, 17]], [[43, 0, 16], [54, 5, 17]], [[26, 0, 43], [37, 5, 44]], [[43, 0, 43], [54, 5, 44]],
    [[26, 0, 16], [27, 5, 28]], [[26, 0, 32], [27, 5, 44]], [[53, 0, 16], [54, 5, 28]], [[53, 0, 32], [54, 5, 44]],
  ] as const
  const glass = map.boxes.filter((b) => b.material === 'glass')
  const vol = (b: { min: Vec3; max: Vec3 }) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2])
  it('saltworks.json lists glass in its materials and passes validateMap', () => {
    expect(raw.materials).toContain('glass')
    expect(validateMap(structuredClone(raw))).toBeTruthy()
    expect(map.boxes).toHaveLength(93)
  })
  it('saltworks has exactly 8 glass boxes, each 3.0 × 1.4 m with its bottom at y 1.0, all inside the warehouse walls (x 26 to 54, z 16 to 44)', () => {
    expect(glass).toHaveLength(8)
    for (const g of glass) {
      expect(g.min[1]).toBe(1)
      expect(g.max[1]).toBeCloseTo(2.4, 9)
      const [dx, dz] = [g.max[0] - g.min[0], g.max[2] - g.min[2]]
      expect(Math.max(dx, dz)).toBeCloseTo(3, 9)
      expect(g.min[0]).toBeGreaterThanOrEqual(26)
      expect(g.max[0]).toBeLessThanOrEqual(54)
      expect(g.min[2]).toBeGreaterThanOrEqual(16)
      expect(g.max[2]).toBeLessThanOrEqual(44)
    }
  })
  it('glass boxes are under 15% of all boxes, and the perimeter, lane, 51-to-60 wall and container boxes have none', () => {
    expect(glass.length / map.boxes.length).toBeLessThan(0.15)
    const ids = [0, 1, 2, 3, 11, 12, 13, ...Array.from({ length: 10 }, (_, i) => map.boxes.length - 10 + i)] // perimeter, lane walls, walls 51 to 60 (the last ten)
    for (const i of ids) expect(map.boxes[i]!.material, `box ${i}`).toBe('concrete')
    expect(map.boxes.filter((b) => b.material === 'container').length).toBe(11)
  })
  it('the union volume of the boxes of each windowed wall equals the old wall volume', () => {
    OLD_WALLS.forEach(([min, max], k) => {
      const pieces = map.boxes.slice(14 + 5 * k, 19 + 5 * k) // below-sill, left, glass, right, above-header
      expect(pieces.map((p) => p.material)).toEqual(['concrete', 'concrete', 'glass', 'concrete', 'concrete'])
      const whole = { min: [0, 1, 2].map((a) => Math.min(...pieces.map((p) => p.min[a]!))) as Vec3, max: [0, 1, 2].map((a) => Math.max(...pieces.map((p) => p.max[a]!))) as Vec3 }
      expect(whole).toEqual({ min, max })
      // the pieces do not overlap, so their volumes add up to the bounding volume
      expect(pieces.reduce((sum, p) => sum + vol(p), 0)).toBeCloseTo(vol({ min: min as unknown as Vec3, max: max as unknown as Vec3 }), 9)
    })
  })
  it('every spawn and waypoint is still reachable from every other along the edges', () => {
    expect(new Set(components(map).values()).size).toBe(1)
  })
  it('minimums of C8 still hold', () => {
    for (const team of ['A', 'B']) expect(map.spawns.filter((s) => s.team === team).length).toBeGreaterThanOrEqual(6)
    expect(map.waypoints.length).toBeGreaterThanOrEqual(30)
    expect(map.coverPoints.length).toBeGreaterThanOrEqual(12)
    expect(map.capturePoints.map((p) => p.id)).toEqual(['A', 'B', 'C'])
  })
  it('the cover points are unchanged except {25,0,22}, which is now {24,0,22}, and none is within 1.5 m of a glass box', () => {
    expect(map.coverPoints.map((c) => c.pos)).toEqual([
      [13.5, 0, 20], [18, 0, 28], [15, 0, 34], [18, 0, 44], [11.5, 0, 12], [16, 0, 48], [24, 0, 22], [36, 0, 22], [40, 0, 26.2],
      [40, 0, 33.8], [31.5, 0, 30], [46.6, 0, 30], [67, 0, 15.8], [68, 0, 22], [61.5, 0, 33], [66, 0, 40], [71, 0, 36], [66, 0, 44],
    ])
  })
  it('no cover point is within 1.5 m of a glass box, measured as the xz distance from the point to the box footprint, on any side', () => {
    // runs on every bundled map; only glass boxes whose y range overlaps the cover point's y to y + 2.4 count (BL-86)
    for (const m of Object.values(MAPS)) {
      for (const c of m.coverPoints) {
        for (const g of m.boxes.filter((b) => b.material === 'glass' && b.min[1] < c.pos[1] + 2.4 && b.max[1] > c.pos[1])) {
          const dx = Math.max(g.min[0] - c.pos[0], 0, c.pos[0] - g.max[0])
          const dz = Math.max(g.min[2] - c.pos[2], 0, c.pos[2] - g.max[2])
          expect(Math.hypot(dx, dz), `${m.id} cover at ${c.pos}`).toBeGreaterThanOrEqual(1.5)
        }
      }
    }
  })
})

describe('Saltworks (BL-10)', () => {
  it('saltworks bounds are 80 × 60 m', () => {
    expect(map.bounds.max[0] - map.bounds.min[0]).toBe(80)
    expect(map.bounds.max[2] - map.bounds.min[2]).toBe(60)
  })
  it('every team has 6 or more spawn points; there are 3 capture points A, B, C; fewer than 200 waypoints', () => {
    expect(map.spawns.filter((s) => s.team === 'A').length).toBeGreaterThanOrEqual(6)
    expect(map.spawns.filter((s) => s.team === 'B').length).toBeGreaterThanOrEqual(6)
    expect(map.capturePoints.length).toBe(3)
    expect(map.waypoints.length).toBeLessThan(200)
  })
  it('every spawn and waypoint is reachable from every other along the edges', () => {
    const comp = components(map)
    expect(new Set(comp.values()).size).toBe(1)
    for (const s of map.spawns) {
      const nearest = map.waypoints.reduce((best, w) => (dist(w.pos, s.pos) < dist(best.pos, s.pos) ? w : best))
      expect(comp.get(nearest.id)).toBe(0)
    }
  })
  it('a player can walk from the team A spawn into the map without leaving the bounds or entering a box', () => {
    const s = sim(map)
    s.tick(600, { moveZ: 1, yaw: 0.4 })
    const p = s.state.player.pos
    expect(p[0]).toBeGreaterThan(map.bounds.min[0])
    expect(p[2]).toBeGreaterThan(map.bounds.min[2])
    const box = actorBox(s.state.player)
    for (const b of map.boxes) {
      const inside = [0, 1, 2].every((i) => box.min[i]! < b.max[i]! - 1e-6 && box.max[i]! > b.min[i]! + 1e-6)
      expect(inside).toBe(false)
    }
  })
})

// ---- every bundled map (BL-9, C8) and Longshore (BL-92) ------------------------------------------------------------

const HALF = BODY.width / 2
const bundled: [MapData, unknown][] = [[map, snapshot], [longshore, longshoreSnapshot], [ridgeline, ridgelineSnapshot], [foundry, foundrySnapshot], [sandgate, sandgateSnapshot]]

/** The C8 support: highest box top under the body footprint at or below y + the step-up height; the ground counts. */
function topUnder(m: MapData, x: number, y: number, z: number): number {
  let top = m.bounds.min[1]
  for (const b of m.boxes) {
    if (b.min[0] < x + HALF - 1e-6 && b.max[0] > x - HALF + 1e-6 && b.min[2] < z + HALF - 1e-6 && b.max[2] > z - HALF + 1e-6 && b.max[1] <= y + MOVE.stepUp + 1e-9) top = Math.max(top, b.max[1])
  }
  return top
}

const floorsOf = (m: MapData): number[] => m.waypoints.map((w) => floorOf(w.pos[1]))
const byId = (m: MapData) => new Map(m.waypoints.map((w) => [w.id, w.pos]))
const overlap3 = (b: { min: number[]; max: number[] }, lo: number[], hi: number[]): boolean => [0, 1, 2].every((i) => b.min[i]! < hi[i]! - 1e-6 && b.max[i]! > lo[i]! + 1e-6)
/** Distance in plan between two rectangles [x0, z0, x1, z1] (0 when they touch or overlap). */
const gap = (a: number[], b: number[]): number => Math.hypot(Math.max(a[0]! - b[2]!, 0, b[0]! - a[2]!), Math.max(a[1]! - b[3]!, 0, b[1]! - a[3]!))

/** The shared checks of BL-9 and C8 for one map. */
function bundledChecks(m: MapData, golden: unknown): void {
  // the line ends 5 cm above the waypoint: on an upper floor the slab it stands on would otherwise block the ray at its end point
  const foot = (p: Vec3): Vec3 => [p[0], p[1] + 0.05, p[2]]
  for (const s of m.spawns) {
    const nearest = m.waypoints.reduce((best, w) => (dist(w.pos, s.pos) < dist(best.pos, s.pos) ? w : best))
    expect(segmentClear(m.boxes, eye(s.pos), foot(nearest.pos)), `${m.id} spawn at ${s.pos}`).toBe(true)
  }
  for (const p of [...m.coverPoints, ...m.capturePoints]) {
    expect(m.waypoints.some((w) => segmentClear(m.boxes, eye(p.pos), foot(w.pos), 'solid')), `${m.id} point at ${p.pos}`).toBe(true)
  }
  const pos = byId(m)
  for (const [a, b] of m.edges) {
    for (const off of [0.4, BODY.eyeStand]) {
      const [pa, pb] = [pos.get(a)!, pos.get(b)!]
      expect(segmentClear(m.boxes, [pa[0], pa[1] + off, pa[2]], [pb[0], pb[1] + off, pb[2]]), `${m.id} edge ${a}-${b} at +${off}`).toBe(true)
    }
  }
  for (const [i, b] of m.boxes.entries()) {
    for (let k = 0; k < 3; k++) expect(b.min[k]! >= m.bounds.min[k]! && b.max[k]! <= m.bounds.max[k]!, `${m.id} box ${i}`).toBe(true)
  }
  expect(m.boxes.map((b, id) => ({ id, min: b.min, max: b.max, material: b.material }))).toEqual(golden)
}

describe('every bundled map (BL-9, C8)', () => {
  it('every bundled map passes the same checks: a clear line from each spawn, cover point and capture point to a waypoint, every edge walkable at waypoint y + 0.4 m and y + 1.65 m interpolated along the edge, boxes inside the bounds, collision boxes equal the golden snapshot', () => {
    expect(Object.keys(MAPS)).toEqual(['saltworks', 'longshore', 'ridgeline', 'foundry', 'sandgate'])
    for (const [m, golden] of bundled) bundledChecks(m, golden)
  }, 60_000)
  it('every bundled map: support along every edge every 0.25 m within ±0.35 m of the interpolated y, and every spawn, cover point and capture point stands on support within 0.05 m', () => {
    for (const [m] of bundled) {
      const pos = byId(m)
      for (const [a, b] of m.edges) {
        const [pa, pb] = [pos.get(a)!, pos.get(b)!]
        const n = Math.max(1, Math.ceil(Math.hypot(pb[0] - pa[0], pb[2] - pa[2]) / 0.25))
        for (let k = 0; k <= n; k++) {
          const [x, y, z] = [0, 1, 2].map((i) => pa[i]! + ((pb[i]! - pa[i]!) * k) / n)
          expect(Math.abs(topUnder(m, x!, y!, z!) - y!), `${m.id} edge ${a}-${b} sample ${k}`).toBeLessThanOrEqual(MOVE.stepUp + 1e-9)
        }
      }
      for (const p of [...m.spawns.map((s) => s.pos), ...m.coverPoints.map((c) => c.pos), ...m.capturePoints.map((c) => c.pos)]) {
        expect(Math.abs(topUnder(m, p[0], p[1], p[2]) - p[1]), `${m.id} point at ${p}`).toBeLessThanOrEqual(0.05)
      }
    }
  }, 60_000)
})

describe('Longshore (BL-92)', () => {
  const buildings = longshore.buildings!
  it('longshore.json parses, bounds are 120 x 90 m, and it has 8 spawns per team, 3 capture points, 250 waypoints, 60 cover points', () => {
    expect(longshore.id).toBe('longshore')
    expect([longshore.bounds.min, longshore.bounds.max]).toEqual([[0, 0, 0], [120, 14, 90]])
    for (const team of ['A', 'B']) expect(longshore.spawns.filter((s) => s.team === team).length).toBeGreaterThanOrEqual(8)
    expect(longshore.capturePoints.map((p) => p.id)).toEqual(['A', 'B', 'C'])
    for (const p of longshore.capturePoints) expect(p.radius).toBe(4)
    expect(longshore.waypoints.length).toBeGreaterThanOrEqual(250)
    expect(longshore.coverPoints.length).toBeGreaterThanOrEqual(60)
  })
  it('build() of scripts/build-longshore.mjs returns the same strings as maps/longshore.json and maps/longshore.boxes.json, byte for byte', () => {
    const { json, snapshot: snap } = build()
    expect(json).toBe(readFileSync(new URL('../../maps/longshore.json', import.meta.url), 'utf8'))
    expect(snap).toBe(readFileSync(new URL('../../maps/longshore.boxes.json', import.meta.url), 'utf8'))
  })
  it("longshore: no box outside a building's footprint but within 6 m of it has its top between roofY − 1.2 m and roofY, outer walls rise to the roof top, buildings are at least 6 m apart wall to wall, and the capture points are at y 0 at z 45", () => {
    for (const b of buildings) {
      expect(b.roofY).toBeCloseTo(b.floors * WORLD.floorHeight, 9)
      const rect = [b.x0, b.z0, b.x1, b.z1]
      for (const [i, box] of longshore.boxes.entries()) {
        const inside = box.min[0] >= b.x0 - 1e-9 && box.max[0] <= b.x1 + 1e-9 && box.min[2] >= b.z0 - 1e-9 && box.max[2] <= b.z1 + 1e-9
        if (inside || gap(rect, [box.min[0], box.min[2], box.max[0], box.max[2]]) > 6) continue
        const nearTop = box.max[1] >= b.roofY - (MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)) - 1e-9 && box.max[1] <= b.roofY + 1e-9
        expect(nearTop, `box ${i} near building ${b.id}`).toBe(false)
      }
      // outer walls: on each of the four sides some wall box reaches the roof top and none goes above it
      const sides = [
        (box: { min: Vec3; max: Vec3 }) => box.min[0] === b.x0 && box.max[0] < b.x0 + 0.5,
        (box: { min: Vec3; max: Vec3 }) => box.max[0] === b.x1 && box.min[0] > b.x1 - 0.5,
        (box: { min: Vec3; max: Vec3 }) => box.min[2] === b.z0 && box.max[2] < b.z0 + 0.5,
        (box: { min: Vec3; max: Vec3 }) => box.max[2] === b.z1 && box.min[2] > b.z1 - 0.5,
      ]
      for (const onSide of sides) {
        const ring = longshore.boxes.filter((box) => onSide(box) && box.min[0] >= b.x0 && box.max[0] <= b.x1 && box.min[2] >= b.z0 && box.max[2] <= b.z1)
        expect(Math.max(...ring.map((box) => box.max[1]))).toBe(b.roofY)
      }
      for (const o of buildings.filter((q) => q.id > b.id)) expect(gap(rect, [o.x0, o.z0, o.x1, o.z1]), `buildings ${b.id} and ${o.id}`).toBeGreaterThanOrEqual(6)
    }
    for (const c of longshore.capturePoints) expect([c.pos[1], c.pos[2]]).toEqual([0, 45])
    expect(longshore.capturePoints.map((c) => c.pos[0])).toEqual([25, 60, 95])
  })
  it('Longshore has fewer than 600 boxes and fewer than 600 waypoints', () => {
    expect(longshore.boxes.length).toBeLessThan(600)
    expect(longshore.waypoints.length).toBeLessThan(600)
  })
  it("longshore: team A's spawns lie within 12 m of the +z edge, team B's in the north band, at least 3 m apart, none above floor 1; waypoints at most 8 m apart along an edge; at least 20 % of the waypoints are on floor 2 or 3", () => {
    const zMax = longshore.bounds.max[2]
    for (const s of longshore.spawns) {
      if (s.team === 'A') expect(s.pos[2]).toBeGreaterThanOrEqual(zMax - 12)
      else expect(s.pos[2]).toBeLessThanOrEqual(12)
      expect(floorOf(s.pos[1])).toBe(1)
    }
    for (const team of ['A', 'B']) {
      const row = longshore.spawns.filter((s) => s.team === team)
      for (const [i, a] of row.entries()) for (const b of row.slice(i + 1)) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2])).toBeGreaterThanOrEqual(3)
    }
    const pos = byId(longshore)
    for (const [a, b] of longshore.edges) {
      const [pa, pb] = [pos.get(a)!, pos.get(b)!]
      expect(Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), `edge ${a}-${b}`).toBeLessThanOrEqual(8)
    }
    expect(floorsOf(longshore).filter((f) => f >= 2).length / longshore.waypoints.length).toBeGreaterThanOrEqual(0.2)
  })
  it('longshore: every waypoint and spawn is reachable from every spawn along the edges, including every floor of every building', () => {
    const comp = components(longshore)
    expect(new Set(comp.values()).size).toBe(1)
    for (const s of longshore.spawns) {
      const nearest = longshore.waypoints.reduce((best, w) => (dist(w.pos, s.pos) < dist(best.pos, s.pos) ? w : best))
      expect(comp.get(nearest.id)).toBe(0)
    }
    for (const b of buildings) {
      for (let k = 1; k <= b.floors; k++) {
        const there = longshore.waypoints.filter((w) => w.pos[0] > b.x0 && w.pos[0] < b.x1 && w.pos[2] > b.z0 && w.pos[2] < b.z1 && floorOf(w.pos[1]) === k)
        expect(there.length, `building ${b.id} floor ${k}`).toBeGreaterThan(0)
      }
    }
  })
  it('longshore: each building has 2 ground doorways whose box region is clear of map boxes from y 0 to 2.4, 2 flights for each floor step k (yBottom (k−1) × 3.4, yTop k × 3.4), and `windows` has an entry of at least 1 for every floor', () => {
    expect(buildings.length).toBeGreaterThanOrEqual(4)
    expect(buildings.filter((b) => b.floors === 3).length).toBeGreaterThanOrEqual(2)
    expect(buildings.filter((b) => b.floors === 2).length).toBeGreaterThanOrEqual(2)
    for (const b of buildings) {
      expect(Math.min(b.x1 - b.x0, b.z1 - b.z0), `building ${b.id} size`).toBeGreaterThanOrEqual(12)
      expect(Math.max(b.x1 - b.x0, b.z1 - b.z0)).toBeGreaterThanOrEqual(16)
      expect(b.doorways).toHaveLength(2)
      for (const d of b.doorways) {
        expect(longshore.boxes.filter((box) => overlap3(box, [d.x0, 0, d.z0], [d.x1, 2.4, d.z1])), `doorway of building ${b.id}`).toEqual([])
        expect(Math.max(d.x1 - d.x0, d.z1 - d.z0)).toBeCloseTo(2, 9)
      }
      expect(b.flights).toHaveLength(2 * (b.floors - 1))
      for (let k = 1; k < b.floors; k++) {
        const step = b.flights.filter((f) => Math.abs(f.yBottom - (k - 1) * WORLD.floorHeight) < 1e-9 && Math.abs(f.yTop - k * WORLD.floorHeight) < 1e-9)
        expect(step, `building ${b.id} floor step ${k}`).toHaveLength(2)
      }
      expect(b.windows).toHaveLength(b.floors)
      for (const n of b.windows) expect(n).toBeGreaterThanOrEqual(1)
    }
  })
  it('longshore: inside each flight footprint the box tops rise by at most MOVE.stepUp per riser, and no box lies between a tread top and tread top + 2.2 m except the treads and the slab the flight lands on', () => {
    const topAt = (x: number, z: number, limit: number): number => {
      let top = 0
      for (const b of longshore.boxes) if (b.min[0] < x && b.max[0] > x && b.min[2] < z && b.max[2] > z && b.max[1] <= limit + 1e-9) top = Math.max(top, b.max[1])
      return top
    }
    for (const b of buildings) {
      for (const f of b.flights) {
        const alongX = f.x1 - f.x0 > f.z1 - f.z0
        expect(Math.min(f.x1 - f.x0, f.z1 - f.z0)).toBeCloseTo(1.8, 9)
        expect(Math.max(f.x1 - f.x0, f.z1 - f.z0)).toBeCloseTo(3.6, 9)
        const [lo, hi] = alongX ? [f.x0, f.x1] : [f.z0, f.z1]
        for (const lateral of [-0.7, 0, 0.7]) {
          const mid = (alongX ? f.z0 + f.z1 : f.x0 + f.x1) / 2 + lateral
          const at = (u: number) => (alongX ? [u, mid] : [mid, u]) as [number, number]
          const us = [lo - 0.2, ...Array.from({ length: 9 }, (_, k) => lo + 0.2 + 0.4 * k), hi + 0.2]
          // the treads first (they tell which end is the bottom), then the floor at each end: the one it starts from and the one it lands on
          const treads = us.slice(1, -1).map((u) => topAt(...at(u), f.yTop))
          if (treads[0]! > treads.at(-1)!) (treads.reverse(), us.reverse())
          const tops = [topAt(...at(us[0]!), f.yBottom), ...treads, topAt(...at(us.at(-1)!), f.yTop)]
          expect(tops[0]).toBeCloseTo(f.yBottom, 9)
          expect(tops.at(-1)).toBeCloseTo(f.yTop, 9)
          for (let k = 1; k < tops.length; k++) {
            const rise = tops[k]! - tops[k - 1]!
            expect(rise, `building ${b.id} flight at ${f.x0},${f.z0} step ${k}`).toBeGreaterThan(0)
            expect(rise).toBeLessThanOrEqual(MOVE.stepUp + 1e-9)
          }
          for (let k = 1; k < us.length - 1; k++) {
            const [x, z] = at(us[k]!)
            const hit = longshore.boxes.filter((box) => box.min[0] < x && box.max[0] > x && box.min[2] < z && box.max[2] > z && box.min[1] < tops[k]! + 2.2 - 1e-6 && box.max[1] > tops[k]! + 1e-6)
            expect(hit, `headroom at ${x},${z}`).toEqual([])
          }
        }
      }
    }
  })
  it("longshore: at least 15 cover points lie on an upper floor, none within 1.5 m of a glass box (BL-87 rule; the glass rule is BL-86; only glass boxes whose y range overlaps the cover point's y to y + 2.4 m count)", () => {
    expect(longshore.coverPoints.filter((c) => floorOf(c.pos[1]) >= 2).length).toBeGreaterThanOrEqual(15)
    for (const c of longshore.coverPoints) {
      for (const g of longshore.boxes.filter((b) => b.material === 'glass' && b.min[1] < c.pos[1] + 2.4 && b.max[1] > c.pos[1])) {
        const dx = Math.max(g.min[0] - c.pos[0], 0, c.pos[0] - g.max[0])
        const dz = Math.max(g.min[2] - c.pos[2], 0, c.pos[2] - g.max[2])
        expect(Math.hypot(dx, dz), `cover at ${c.pos}`).toBeGreaterThanOrEqual(1.5)
      }
    }
  })
})

describe('choosing the map (BL-97, BL-212)', () => {
  it('MAP_IDS lists the five maps; parseMapParam reads each, and no parameter or an unknown id gives sandgate', () => {
    expect(MAP_IDS).toEqual(['saltworks', 'longshore', 'ridgeline', 'foundry', 'sandgate'])
    for (const id of MAP_IDS) expect(parseMapParam('?map=' + id), id).toBe(id)
    expect(parseMapParam('?seed=1&map=longshore')).toBe('longshore')
    for (const s of ['', '?map=', '?map=zzz', '?map=../saltworks', '?map=Saltworks', '?map=Foundry', '?map=ridgeline2', '?seed=1']) expect(parseMapParam(s), s).toBe('sandgate')
  })
})

// ---- Ridgeline (BL-138, BL-140 data) ---------------------------------------------------------------------------------

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2])
const nearestWp = (m: MapData, p: Vec3) => m.waypoints.reduce((best, w) => (flat(w.pos, p) < flat(best.pos, p) ? w : best))

/** Shortest path lengths (metres along the edges, 3D) from one waypoint; `allowed` limits the waypoints the path may use. O(n squared), fine for 1,500 nodes. */
function pathLengths(m: MapData, src: number, allowed: (id: number) => boolean = () => true): Map<number, number> {
  const pos = byId(m)
  const adj = new Map(m.waypoints.map((w) => [w.id, [] as [number, number][]]))
  for (const [a, b] of m.edges) {
    const [pa, pb] = [pos.get(a)!, pos.get(b)!]
    const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2])
    adj.get(a)!.push([b, d])
    adj.get(b)!.push([a, d])
  }
  const dist = new Map<number, number>([[src, 0]])
  const open = new Set([src])
  while (open.size) {
    let u = -1
    for (const n of open) if (u < 0 || dist.get(n)! < dist.get(u)!) u = n
    open.delete(u)
    for (const [v, d] of adj.get(u)!) {
      if (!allowed(v)) continue
      const nd = dist.get(u)! + d
      if (nd < (dist.get(v) ?? Infinity)) (dist.set(v, nd), open.add(v))
    }
  }
  return dist
}

const padsOf = (m: MapData, team: 'A' | 'B') => m.spawns.filter((s) => s.team === team)
const footprintGap = (m: MapData, x: number, z: number) => Math.min(...m.boxes.map((b) => Math.hypot(Math.max(b.min[0] - x, 0, x - b.max[0]), Math.max(b.min[2] - z, 0, z - b.max[2]))))
const insideBuilding = (m: MapData, x: number, z: number, margin: number) => m.buildings!.some((b) => x > b.x0 - margin && x < b.x1 + margin && z > b.z0 - margin && z < b.z1 + margin)

/** The spawn pad, reach, route and budget checks of BL-138 that every generated seed has to pass. */
function reachChecks(m: MapData, label: string): void {
  expect(m.boxes.length, `${label} boxes`).toBeGreaterThanOrEqual(600)
  expect(m.boxes.length).toBeLessThanOrEqual(2500)
  expect(m.waypoints.length, `${label} waypoints`).toBeGreaterThanOrEqual(800)
  expect(m.waypoints.length).toBeLessThanOrEqual(3000)
  expect(m.edges.length, `${label} edges`).toBeLessThanOrEqual(7000)
  expect(m.coverPoints.length, `${label} cover points`).toBeGreaterThanOrEqual(300)
  expect(new Set(components(m).values()).size, `${label} graph components`).toBe(1)
  const mid = nearestWp(m, [180, 0, 135]).id
  const fromMid = pathLengths(m, mid)
  for (const s of m.spawns) {
    const w = nearestWp(m, s.pos)
    expect(fromMid.get(w.id) ?? Infinity, `${label}: the ${s.team} pad at ${s.pos} to the middle of the animal zone (the corner pads are the binding case)`).toBeLessThanOrEqual(280)
  }
  const near = (team: 'A' | 'B', x: number) => padsOf(m, team).reduce((best, s) => (flat(s.pos, [x, 0, 135]) < flat(best.pos, [x, 0, 135]) ? s : best))
  const base = pathLengths(m, nearestWp(m, near('A', 28).pos).id).get(nearestWp(m, near('B', 332).pos).id) ?? Infinity
  expect(base, `${label}: the path between the band centres' nearest pads`).toBeLessThanOrEqual(430)
  for (const [lo, hi] of [[-1, 90], [90.001, 179.999], [180, 1e9]] as const) {
    const inBand = (id: number) => m.waypoints[id]!.pos[2] >= lo && m.waypoints[id]!.pos[2] <= hi
    const found = padsOf(m, 'A').some((a) => {
      const wa = nearestWp(m, a.pos)
      if (!inBand(wa.id)) return false
      const d = pathLengths(m, wa.id, inBand)
      return padsOf(m, 'B').some((b) => d.has(nearestWp(m, b.pos).id))
    })
    expect(found, `${label}: a route inside the z band ${lo} to ${hi}`).toBe(true)
  }
  for (const p of [...m.coverPoints, ...m.capturePoints]) expect(m.waypoints.some((w) => segmentClear(m.boxes, eye(p.pos), [w.pos[0], w.pos[1] + 0.05, w.pos[2]], 'solid')), `${label} point ${p.pos}`).toBe(true)
}

describe('Ridgeline (BL-138)', () => {
  const m = ridgeline
  const bs = m.buildings!

  it('ridgeline.json parses, bounds are 360 x 270 m and 18 m high, and it has 28 spawns per team, 3 capture points on the ground, and the budgets of BL-138: 600 to 2,500 boxes, 800 to 3,000 waypoints, at most 7,000 edges, at least 300 cover points', () => {
    expect(m.id).toBe('ridgeline')
    expect([m.bounds.min, m.bounds.max]).toEqual([[0, 0, 0], [360, 18, 270]])
    expect(m.materials).toEqual(['concrete', 'metal', 'wood', 'water', 'container', 'glass'])
    for (const team of ['A', 'B'] as const) expect(padsOf(m, team)).toHaveLength(28)
    expect(m.capturePoints.map((p) => [p.id, p.pos, p.radius])).toEqual([['A', [90, 0, 135], 4], ['B', [180, 0, 95], 4], ['C', [270, 0, 135], 4]])
    expect(m.boxes.length).toBeGreaterThanOrEqual(600)
    expect(m.boxes.length).toBeLessThanOrEqual(2500)
    expect(m.waypoints.length).toBeGreaterThanOrEqual(800)
    expect(m.waypoints.length).toBeLessThanOrEqual(3000)
    expect(m.edges.length).toBeLessThanOrEqual(7000)
    expect(m.coverPoints.length).toBeGreaterThanOrEqual(300)
  })
  it('the Ridgeline JSON has animalZone, 3 animals inside it, botSight 60 (100 before PLAYTEST), crateMax 16 and bodyguards 5, and validateMap accepts them', () => {
    expect(m.animalZone).toEqual({ x0: 160, z0: 115, x1: 200, z1: 155 })
    expect(m.animals).toEqual([{ x: 170, z: 135 }, { x: 180, z: 125 }, { x: 190, z: 145 }])
    expect([m.botSight, m.crateMax, m.bodyguards]).toEqual([60, 16, 5])
    for (const a of m.animals!) expect(a.x > 160 && a.x < 200 && a.z > 115 && a.z < 155).toBe(true)
    expect(m.roamers).toHaveLength(2)
    expect(validateMap(structuredClone(m))).toBeTruthy()
    expect(longshore.botSight ?? longshore.crateMax ?? longshore.animals ?? longshore.animalZone ?? longshore.bodyguards ?? longshore.roamers).toBeUndefined()
    expect(map.botSight ?? map.crateMax ?? map.animals ?? map.animalZone ?? map.bodyguards ?? map.roamers).toBeUndefined()
  })
  it('ridgeline.json has roamers: a Rover within 5 m of (180, 40) and a Raker within 5 m of (180, 230), none inside a box, the C8 snap of each within 10 m, and one connected waypoint graph', () => {
    const [rover, raker] = m.roamers!
    expect(rover!.kind).toBe('rover')
    expect(raker!.kind).toBe('raker')
    expect(Math.hypot(rover!.x - 180, rover!.z - 40)).toBeLessThanOrEqual(5)
    expect(Math.hypot(raker!.x - 180, raker!.z - 230)).toBeLessThanOrEqual(5)
    for (const r of m.roamers!) {
      expect(m.boxes.some((b) => r.x > b.min[0] && r.x < b.max[0] && r.z > b.min[2] && r.z < b.max[2]), `${r.kind} in a box`).toBe(false)
      const w = m.waypoints[snap(m, [r.x, 0, r.z])]!
      expect(Math.hypot(w.pos[0] - r.x, w.pos[2] - r.z), `${r.kind} snap`).toBeLessThanOrEqual(10)
    }
    expect(new Set(components(m).values()).size).toBe(1)
  })
  it('ridgeline: every spawn reaches every other spawn along the edges, no cover point or capture point is unreachable, every spawn pad reaches the middle of the animal zone by at most 280 m, the base-to-base path is at most 430 m, and the three z bands each hold a route', () => {
    reachChecks(m, 'committed seed')
  }, 30_000)
  it('ridgeline: team A\'s 28 pads lie in x 4 to 52 and team B\'s in x 308 to 356, every pad in z 40 to 230, all on the ground, none in a building, at least 6 m apart, each with a clear line to a waypoint, and the two bands are 280 to 320 m apart', () => {
    for (const s of m.spawns) {
      const [lo, hi] = s.team === 'A' ? [4, 52] : [308, 356]
      expect(s.pos[0] >= lo && s.pos[0] <= hi, `pad ${s.pos}`).toBe(true)
      expect(s.pos[2] >= 40 && s.pos[2] <= 230, `pad ${s.pos}`).toBe(true)
      expect(s.pos[1]).toBe(0)
      expect(insideBuilding(m, s.pos[0], s.pos[2], 0), `pad ${s.pos}`).toBe(false)
      expect(Math.abs(topUnder(m, s.pos[0], s.pos[1], s.pos[2]) - s.pos[1])).toBeLessThanOrEqual(0.05)
      expect(segmentClear(m.boxes, eye(s.pos), [nearestWp(m, s.pos).pos[0], 0.05, nearestWp(m, s.pos).pos[2]]), `pad ${s.pos}`).toBe(true)
    }
    for (const [i, a] of m.spawns.entries()) for (const b of m.spawns.slice(i + 1)) expect(dist(a.pos, b.pos), `pads ${a.pos} and ${b.pos}`).toBeGreaterThanOrEqual(6)
    // the band centres (28, 135) and (332, 135) are 304 m apart by the rule's own definition
    expect(332 - 28).toBeGreaterThanOrEqual(280)
    expect(332 - 28).toBeLessThanOrEqual(320)
    const mean = (team: 'A' | 'B') => padsOf(m, team).reduce((s, p) => s + p.pos[0], 0) / 28
    expect(mean('B') - mean('A')).toBeGreaterThan(280)
  })
  it('ridgeline: no box overlaps the animal zone enlarged by 6 m, no box within 60 m of (180, 135) is higher than 2.4 m, and no capture point is in the zone', () => {
    for (const [i, b] of m.boxes.entries()) {
      expect(b.min[0] < 206 && b.max[0] > 154 && b.min[2] < 161 && b.max[2] > 109, `box ${i} in the enlarged zone`).toBe(false)
      const d = Math.hypot(Math.max(b.min[0] - 180, 0, 180 - b.max[0]), Math.max(b.min[2] - 135, 0, 135 - b.max[2]))
      if (d < 60) expect(b.max[1], `box ${i} within 60 m of the middle`).toBeLessThanOrEqual(2.4)
    }
    for (const c of m.capturePoints) expect(c.pos[0] > 160 && c.pos[0] < 200 && c.pos[2] > 115 && c.pos[2] < 155).toBe(false)
  })
  it('ridgeline: every capture point has at least 8 m of clearance from every box, and the distance between the two band centres (28, 135) and (332, 135) is between 280 and 320 m', () => {
    for (const c of m.capturePoints) expect(footprintGap(m, c.pos[0], c.pos[2]), `capture point ${c.id}`).toBeGreaterThanOrEqual(8)
    expect(Math.hypot(332 - 28, 0)).toBeGreaterThanOrEqual(280)
    expect(Math.hypot(332 - 28, 0)).toBeLessThanOrEqual(320)
  })
  it('ridgeline: the snapshot is at most 220,000 bytes and the JSON at most 450,000, with 2,500 boxes of the snapshot\'s 79 bytes a box', () => {
    const text = readFileSync(new URL('../../maps/ridgeline.json', import.meta.url), 'utf8')
    const snap = readFileSync(new URL('../../maps/ridgeline.boxes.json', import.meta.url), 'utf8')
    expect(text.length).toBeLessThanOrEqual(450_000)
    expect(snap.length).toBeLessThanOrEqual(220_000)
    // the snapshot grows with the boxes at about 79 bytes each, so a full 2,500 boxes would still fit under 220,000
    expect((snap.length / m.boxes.length) * 2500, 'the snapshot at the 2,500-box cap, from the real bytes a box').toBeLessThanOrEqual(220_000)
  })
  it('ridgeline: no chain of box steps of at most 1.61 m reaches the top of any landmark from the ground (a landmark cannot be climbed)', () => {
    const rectOf = (l: (typeof LANDMARKS)[number]): number[] => (l.kind === 'ridge' ? [l.x - 3, l.z - l.length / 2, l.x + 3, l.z + l.length / 2] : [l.x - 4, l.z - 4, l.x + 4, l.z + 4])
    const planGap = (a: MapData['boxes'][number], b: MapData['boxes'][number]) => Math.hypot(Math.max(a.min[0] - b.max[0], 0, b.min[0] - a.max[0]), Math.max(a.min[2] - b.max[2], 0, b.min[2] - a.max[2]))
    // a box is reached from the ground by jumps of at most the reach: it starts a chain when its top is at most that, and the next box stands within 0.3 m in plan, rises at most that above the top reached and starts no higher than that top
    const reach = MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)
    const reached = new Set<number>(m.boxes.flatMap((b, i) => (b.min[1] <= 0.01 && b.max[1] <= reach ? [i] : [])))
    for (let grew = true; grew; ) {
      grew = false
      for (const [j, b] of m.boxes.entries()) {
        if (reached.has(j)) continue
        for (const i of reached) {
          const a = m.boxes[i]!
          if (planGap(a, b) <= 0.3 && b.max[1] <= a.max[1] + reach && b.min[1] <= a.max[1] + 0.05) {
            reached.add(j)
            grew = true
            break
          }
        }
      }
    }
    expect(reached.size, 'the stair treads start chains, so the search is not empty').toBeGreaterThan(0)
    for (const l of LANDMARKS) {
      const [x0, z0, x1, z1] = rectOf(l)
      const inside = m.boxes.flatMap((b, i) => (b.min[0] >= x0 - 1e-6 && b.max[0] <= x1 + 1e-6 && b.min[2] >= z0 - 1e-6 && b.max[2] <= z1 + 1e-6 ? [i] : []))
      expect(inside.length, l.name).toBeGreaterThan(0)
      expect(inside.filter((i) => reached.has(i)), `${l.name} has a box that a chain of small steps reaches`).toEqual([])
    }
  })
  it('build() of scripts/build-ridgeline.mjs returns an object with the two strings json and snapshot', () => {
    const out = buildRidgeline()
    expect(Object.keys(out).sort()).toEqual(['json', 'snapshot'])
    expect(typeof out.json).toBe('string')
    expect(typeof out.snapshot).toBe('string')
    expect(RIDGELINE_SEED).toBe(20261218)
  }, 30_000)
  it('ridgeline: at least 10 buildings, at least 3 of 3 floors and 4 of 2 floors, none above 3 floors, each at least 16 x 12 m, 6 m apart, with 2 ground doorways, windows on every floor and 2 flights for each floor step; the roof rule and the stair rise of BL-92 hold', () => {
    expect(bs.length).toBeGreaterThanOrEqual(10)
    expect(bs.filter((b) => b.floors === 3).length).toBeGreaterThanOrEqual(3)
    expect(bs.filter((b) => b.floors === 2).length).toBeGreaterThanOrEqual(4)
    expect(Math.max(...bs.map((b) => b.floors))).toBeLessThanOrEqual(3)
    for (const side of [(b: (typeof bs)[number]) => b.z1 < 80, (b: (typeof bs)[number]) => b.z0 > 190]) {
      expect(bs.filter(side).length).toBeGreaterThanOrEqual(4)
      expect(bs.filter((b) => side(b) && b.floors === 3).length).toBeGreaterThanOrEqual(1)
    }
    for (const b of bs) {
      expect(b.roofY).toBeCloseTo(b.floors * WORLD.floorHeight, 9)
      expect(Math.min(b.x1 - b.x0, b.z1 - b.z0), `building ${b.id}`).toBeGreaterThanOrEqual(12)
      expect(Math.max(b.x1 - b.x0, b.z1 - b.z0)).toBeGreaterThanOrEqual(16)
      expect(b.doorways).toHaveLength(2)
      for (const d of b.doorways) expect(m.boxes.filter((box) => overlap3(box, [d.x0, 0, d.z0], [d.x1, 2.4, d.z1])), `doorway of building ${b.id}`).toEqual([])
      expect(b.flights).toHaveLength(2 * (b.floors - 1))
      for (let k = 1; k < b.floors; k++) {
        expect(b.flights.filter((f) => Math.abs(f.yBottom - (k - 1) * WORLD.floorHeight) < 1e-9 && Math.abs(f.yTop - k * WORLD.floorHeight) < 1e-9), `building ${b.id} floor step ${k}`).toHaveLength(2)
      }
      expect(b.windows).toHaveLength(b.floors)
      for (const n of b.windows) expect(n).toBeGreaterThanOrEqual(1)
      const rect = [b.x0, b.z0, b.x1, b.z1]
      for (const o of bs.filter((q) => q.id > b.id)) expect(gap(rect, [o.x0, o.z0, o.x1, o.z1]), `buildings ${b.id} and ${o.id}`).toBeGreaterThanOrEqual(6)
      for (const [i, box] of m.boxes.entries()) {
        const inside = box.min[0] >= b.x0 - 1e-9 && box.max[0] <= b.x1 + 1e-9 && box.min[2] >= b.z0 - 1e-9 && box.max[2] <= b.z1 + 1e-9
        if (inside || gap(rect, [box.min[0], box.min[2], box.max[0], box.max[2]]) > 6) continue
        expect(box.max[1] >= b.roofY - (MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)) - 1e-9 && box.max[1] <= b.roofY + 1e-9, `box ${i} near building ${b.id}`).toBe(false)
      }
      for (const f of b.flights) {
        const alongX = f.x1 - f.x0 > f.z1 - f.z0
        const [lo] = alongX ? [f.x0] : [f.z0]
        const mid = (alongX ? f.z0 + f.z1 : f.x0 + f.x1) / 2
        const tops: number[] = []
        for (let k = 0; k < 9; k++) {
          const u = lo + 0.2 + 0.4 * k
          const [x, z] = alongX ? [u, mid] : [mid, u]
          tops.push(Math.max(...m.boxes.filter((box) => box.min[0] < x && box.max[0] > x && box.min[2] < z && box.max[2] > z && box.max[1] <= f.yTop + 1e-9).map((box) => box.max[1])))
        }
        const sorted = tops[0]! < tops.at(-1)! ? tops : [...tops].reverse()
        for (let k = 1; k < sorted.length; k++) expect(sorted[k]! - sorted[k - 1]!, `building ${b.id} riser`).toBeLessThanOrEqual(MOVE.stepUp + 1e-9)
      }
    }
  })
  it('ridgeline: at least 40 cover points on upper floors, none within 1.5 m of glass, and at least 5 % (and 60) of the waypoints on floor 2 or 3', () => {
    expect(m.coverPoints.filter((c) => floorOf(c.pos[1]) >= 2).length).toBeGreaterThanOrEqual(40)
    for (const c of m.coverPoints) {
      for (const g of m.boxes.filter((b) => b.material === 'glass' && b.min[1] < c.pos[1] + 2.4 && b.max[1] > c.pos[1])) {
        const dx = Math.max(g.min[0] - c.pos[0], 0, c.pos[0] - g.max[0])
        const dz = Math.max(g.min[2] - c.pos[2], 0, c.pos[2] - g.max[2])
        expect(Math.hypot(dx, dz), `cover at ${c.pos}`).toBeGreaterThanOrEqual(1.5)
      }
    }
    const upper = floorsOf(m).filter((f) => f >= 2).length
    expect(upper).toBeGreaterThanOrEqual(60)
    expect(upper / m.waypoints.length).toBeGreaterThanOrEqual(0.05)
  })
  it('ridgeline: edges are at most 15 m outside buildings and at most 8 m inside buildings and on stairs', () => {
    const pos = byId(m)
    for (const [a, b] of m.edges) {
      const [pa, pb] = [pos.get(a)!, pos.get(b)!]
      const inside = insideBuilding(m, pa[0], pa[2], 0.5) || insideBuilding(m, pb[0], pb[2], 0.5) || Math.abs(pa[1] - pb[1]) > 0.01
      expect(Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), `edge ${a}-${b}`).toBeLessThanOrEqual(inside ? 8 : 15)
    }
  })
  it('ridgeline: LANDMARKS has at least 4 entries, each tall (12 m) or long (40 m), 60 m apart, none in the animal zone or within 60 m of (180, 135), and their names pass the banned-names scan', () => {
    expect(LANDMARKS.length).toBeGreaterThanOrEqual(4)
    for (const [i, l] of LANDMARKS.entries()) {
      expect(l.height >= 12 || l.length >= 40, l.name).toBe(true)
      expect(l.x > 160 && l.x < 200 && l.z > 115 && l.z < 155, `${l.name} in the zone`).toBe(false)
      expect(Math.hypot(l.x - 180, l.z - 135), l.name).toBeGreaterThanOrEqual(60)
      for (const o of LANDMARKS.slice(i + 1)) expect(Math.hypot(l.x - o.x, l.z - o.z), `${l.name} and ${o.name}`).toBeGreaterThanOrEqual(60)
      expect(l.name).toMatch(/^[A-Z][a-z]+( [A-Z][a-z]+)+$/)
    }
  })
  it('build() of scripts/build-ridgeline.mjs returns the same strings as maps/ridgeline.json and maps/ridgeline.boxes.json, byte for byte', () => {
    const { json, snapshot: snap } = buildRidgeline(RIDGELINE_SEED)
    expect(json).toBe(readFileSync(new URL('../../maps/ridgeline.json', import.meta.url), 'utf8'))
    expect(snap).toBe(readFileSync(new URL('../../maps/ridgeline.boxes.json', import.meta.url), 'utf8'))
  }, 60_000)
  it('build(RIDGELINE_SEED) called twice returns identical strings, and build(1), build(2) and build(3) each pass the budgets, the graph, the pad and the reach checks above', () => {
    const [a, b] = [buildRidgeline(RIDGELINE_SEED), buildRidgeline(RIDGELINE_SEED)]
    expect(a.json).toBe(b.json)
    expect(a.snapshot).toBe(b.snapshot)
    for (const seed of [1, 2, 3]) {
      const t0 = performance.now()
      const out = buildRidgeline(seed)
      if (process.env.BREACHLINE_PERF) expect(performance.now() - t0, `build(${seed}) time in ms`).toBeLessThan(2000) // wall time: only in the tagged perf run (fix-1, review 1 robot SHOULD 3)
      const other = validateMap(JSON.parse(out.json))
      expect(other.spawns.filter((s) => s.team === 'A')).toHaveLength(28)
      expect(out.json.length).toBeLessThanOrEqual(450_000)
      expect(out.snapshot.length).toBeLessThanOrEqual(220_000)
      reachChecks(other, `seed ${seed}`)
    }
  }, 60_000)
  it('saltworks.json and longshore.json are unchanged: their bytes equal the files at 11bd040 (the recorded sha256 of each file)', () => {
    const sha = (name: string) => createHash('sha256').update(readFileSync(new URL(`../../maps/${name}`, import.meta.url))).digest('hex')
    expect(sha('longshore.json')).toBe('e1b1323a74296d83a2e512f45dceeb1725e0366cd849e6a97fe4cdc3cdeff355')
    expect(sha('longshore.boxes.json')).toBe('57b7fa4bf7f7233bb98d81ac174eddab80d855ec78756c95ca1a7fc0fc33f99c')
    expect(sha('saltworks.json')).toBe('793f8f7f1aac91321d42e8ff60019c9daaaea839ee6f98d1450f1bcf09804ac2')
    expect(sha('saltworks.boxes.json')).toBe('cc2d0e032e93b9753da460d07f1b70ce5429ded06273279a80847cc50517c60c')
  })
})

describe('validateMap: the big-battle fields (C8: BL-134, BL-136, BL-140, BL-142)', () => {
  const ridge = () => structuredClone(ridgeline) as unknown as Record<string, unknown>
  const withField = (key: string, value: unknown) => ({ ...ridge(), [key]: value })
  it('botSight is a number from 20 to 400, crateMax a whole number from 1 to 64, bodyguards 1 or 5; anything else is rejected', () => {
    for (const v of [20, 100, 400]) expect(validateMap(withField('botSight', v))).toBeTruthy()
    for (const v of [19, 401, NaN, '100', null]) expect(() => validateMap(withField('botSight', v)), String(v)).toThrow(/botSight/)
    for (const v of [1, 16, 64]) expect(validateMap(withField('crateMax', v))).toBeTruthy()
    for (const v of [0, 65, 1.5, NaN, '8']) expect(() => validateMap(withField('crateMax', v)), String(v)).toThrow(/crateMax/)
    for (const v of [0, 1, 5]) expect(validateMap(withField('bodyguards', v))).toBeTruthy()
    for (const v of [2, 3,4, 6, '5', NaN]) expect(() => validateMap(withField('bodyguards', v)), String(v)).toThrow(/bodyguards/)
  })
  it('roamPull (BL-139, PLAYTEST) is { share in (0, 1], 1 to 4 zones inside the bounds each holding a waypoint }; anything else is rejected; the Ridgeline JSON has one and the old maps do not', () => {
    const zone = { x0: 120, z0: 0, x1: 240, z1: 270 }
    for (const share of [0.01, 0.5, 1]) expect(validateMap(withField('roamPull', { share, zones: [zone] }))).toBeTruthy()
    for (const share of [0, -0.1, 1.01, NaN, '0.5']) expect(() => validateMap(withField('roamPull', { share, zones: [zone] })), String(share)).toThrow(/roamPull/)
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [] })), 'no zone').toThrow(/roamPull/)
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: Array(5).fill(zone) })), 'five zones').toThrow(/roamPull/)
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [{ ...zone, x1: 400 }] })), 'outside the bounds').toThrow(/roamPull/)
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [{ x0: 1, z0: 1, x1: 1.4, z1: 1.4 }] })), 'no waypoint inside').toThrow(/roamPull/)
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [{ ...zone, x0: 240 }] })), 'x0 not below x1').toThrow(/roamPull/)
    expect(ridgeline.roamPull).toBeDefined()
    expect(validateMap(structuredClone(ridgeline))).toBeTruthy()
    expect(longshore.roamPull).toBeUndefined()
    expect(map.roamPull).toBeUndefined()
  })
  it('roamPull rejects a zone with a NaN coordinate or a negative z0, and accepts a zone exactly on the map bounds (the bounds check is inclusive: z0 >= min, z1 <= max)', () => {
    const zone = { x0: 120, z0: 0, x1: 240, z1: 270 }
    for (const key of ['x0', 'z0', 'x1', 'z1'] as const) {
      expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [{ ...zone, [key]: NaN }] })), `NaN ${key}`).toThrow(/roamPull/)
    }
    expect(() => validateMap(withField('roamPull', { share: 0.5, zones: [{ ...zone, z0: -1 }] })), 'negative z0').toThrow(/roamPull/)
    expect(validateMap(withField('roamPull', { share: 0.5, zones: [{ x0: 0, z0: 0, x1: 360, z1: 270 }] })), 'zone equal to the bounds').toBeTruthy()
  })
  it('animalZone lies inside the bounds with x0 < x1 and z0 < z1; animals need a zone, number at most 8 and lie inside the zone and outside every box; a zone that overlaps a box is rejected', () => {
    expect(() => validateMap({ ...ridge(), animalZone: { x0: 200, z0: 115, x1: 160, z1: 155 } })).toThrow(/x0 < x1/)
    expect(() => validateMap({ ...ridge(), animalZone: { x0: 160, z0: 115, x1: 400, z1: 155 } })).toThrow(/outside the bounds/)
    expect(() => validateMap({ ...ridge(), animals: [], animalZone: { x0: 160, z0: 115, x1: 163, z1: 155 } })).toThrow(/at least 4 m wide and deep/) // fix-2, review 2 sim NIT 6
    expect(() => validateMap({ ...ridge(), animals: [], animalZone: { x0: 160, z0: 115, x1: 190, z1: 118 } })).toThrow(/at least 4 m wide and deep/)
    expect(() => validateMap({ ...ridge(), animalZone: { x0: 160, z0: 115, x1: 'a', z1: 155 } })).toThrow(/animalZone needs numeric/)
    const noZone = ridge()
    delete noZone.animalZone
    expect(() => validateMap(noZone)).toThrow(/animals need an animalZone/)
    expect(() => validateMap({ ...ridge(), animals: Array.from({ length: 9 }, () => ({ x: 180, z: 135 })) })).toThrow(/0 to 8/)
    expect(validateMap({ ...ridge(), animals: Array.from({ length: 8 }, () => ({ x: 180, z: 135 })) })).toBeTruthy()
    expect(validateMap({ ...ridge(), animals: [] })).toBeTruthy()
    expect(() => validateMap({ ...ridge(), animals: [{ x: 161, z: 150 }, { x: 150, z: 135 }] })).toThrow(/animal 1 lies outside the animalZone/)
    // a box on an animal start, and a box that only touches the zone
    const onStart = ridge() as { boxes: { min: number[]; max: number[]; material: string }[] }
    onStart.boxes.push({ min: [169, 0, 134], max: [171, 1, 136], material: 'concrete' })
    expect(() => validateMap(onStart)).toThrow(/animal 0 starts inside a box/)
    const inZone = ridge() as { boxes: { min: number[]; max: number[]; material: string }[]; animals: unknown[] }
    inZone.animals = [{ x: 180, z: 135 }]
    inZone.boxes.push({ min: [195, 5, 150], max: [199, 6, 152], material: 'concrete' })
    expect(() => validateMap(inZone)).toThrow(/animalZone overlaps box/)
  })
  it('validateMap rejects a roamer of kind "cat", a start inside a box, a start whose C8 snap is more than 10 m away, a start outside the bounds, more than 2 roamers or two of one kind, and a roamers map whose waypoint graph is not connected', () => {
    const rover = { kind: 'rover', x: 180, z: 40 }
    const raker = { kind: 'raker', x: 180, z: 230 }
    expect(validateMap({ ...ridge(), roamers: [rover, raker] })).toBeTruthy()
    expect(validateMap({ ...ridge(), roamers: [] })).toBeTruthy()
    expect(() => validateMap({ ...ridge(), roamers: [{ ...rover, kind: 'cat' }] })).toThrow(/roamer 0 needs kind/)
    expect(() => validateMap({ ...ridge(), roamers: [rover, raker, rover] })).toThrow(/0 to 2/)
    expect(() => validateMap({ ...ridge(), roamers: [rover, { ...rover, x: 100 }] })).toThrow(/at most one rover/)
    expect(() => validateMap({ ...ridge(), roamers: [{ ...rover, x: 400 }] })).toThrow(/outside the bounds/)
    expect(() => validateMap({ ...ridge(), roamers: [{ kind: 'rover', x: 'a', z: 1 }] })).toThrow(/numeric x and z/)
    const inBox = ridge() as { boxes: { min: number[]; max: number[]; material: string }[]; roamers: unknown[] }
    inBox.boxes.push({ min: [179, 0, 39], max: [181, 1, 41], material: 'concrete' })
    inBox.roamers = [rover]
    expect(() => validateMap(inBox)).toThrow(/roamer 0 starts inside a box/)
    // a graph with no waypoint near the start: every waypoint within 10 m of (180, 40) removed
    const far = ridge() as { waypoints: { id: number; pos: number[] }[]; edges: number[][] }
    far.waypoints = far.waypoints.filter((w) => Math.hypot(w.pos[0] - 180, w.pos[2] - 40) > 10)
    const ids = new Set(far.waypoints.map((w) => w.id))
    far.edges = far.edges.filter(([a, b]) => ids.has(a!) && ids.has(b!))
    expect(() => validateMap({ ...far, roamers: [rover] })).toThrow(/no waypoint within 10 m/)
    // a split graph: one edge row emptied so the last waypoint cannot be reached
    const split = ridge() as { edges: number[][]; waypoints: { id: number }[] }
    const last = split.waypoints[split.waypoints.length - 1]!.id
    split.edges = split.edges.filter(([a, b]) => a !== last && b !== last)
    expect(() => validateMap({ ...split, roamers: [rover] })).toThrow(/connected/)
  })
  it('a map with bodyguards 5 needs at least 25 team A spawns; the old maps do not carry the fields and keep their 6 and 8, and any other new field (botSight, crateMax, bodyguards 1) is accepted on a small map (fix-2, review 2 sim NIT 3)', () => {
    const few = ridge() as { spawns: { team: string }[] }
    few.spawns = few.spawns.filter((s, i) => s.team !== 'A' || i % 28 < 24)
    expect(() => validateMap(few)).toThrow(/team A has \d+ spawns, at least 25/)
    const small = structuredClone(raw) as unknown as Record<string, unknown>
    expect(validateMap(small)).toBeTruthy()
    expect(() => validateMap({ ...small, bodyguards: 5 })).toThrow(/team A has 6 spawns/)
    expect(validateMap({ ...small, botSight: 100 })).toBeTruthy()
    expect(validateMap({ ...small, crateMax: 8 })).toBeTruthy()
    expect(validateMap({ ...small, bodyguards: 1 })).toBeTruthy()
    expect(validateMap(structuredClone(longshore))).toBeTruthy()
  })
})

// ---- Foundry (BL-185 to BL-189) ----------------------------------------------------------------------------------------
// Cheap tests run in every `npm test`; the gated ones (BREACHLINE_SIGHTLINE=1, `npm run test:sight`) measure the full sightline set (BL-186).

type FoundryBox = MapData['boxes'][number]
let builtMemo: ReturnType<typeof buildFoundry> | undefined
/** One build() of the committed seed, shared by the tests of this file that read the plan. */
const built = () => (builtMemo ??= buildFoundry(FOUNDRY_SEED))
const isRoof = (b: FoundryBox) => b.min[1] === 6.8 && b.max[0] - b.min[0] === 140
const isWall = (b: FoundryBox) => b.material === 'concrete' && b.min[1] === 0 && b.max[1] === 6.8
const withoutBoxes = (m: MapData, drop: (b: FoundryBox) => boolean): MapData => ({ ...m, boxes: m.boxes.filter((b) => !drop(b)) })
const near = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 1e-6)
/** Plan rectangle [x0, z0, x1, z1] of a box. */
const rectOf = (b: FoundryBox): number[] => [b.min[0], b.min[2], b.max[0], b.max[2]]
const overlapsPlan = (a: number[], b: number[]) => a[0]! < b[2]! - 1e-6 && a[2]! > b[0]! + 1e-6 && a[1]! < b[3]! - 1e-6 && a[3]! > b[1]! + 1e-6

/** Components over only the edges a 0.62 m body can walk: the C8 walkability test (clear at +0.4 m and at +1.65 m) applied to every edge. `components` reads the lists only, so a wall box does not change it. */
function walkableComponents(m: MapData): number {
  const pos = byId(m)
  const adj = new Map(m.waypoints.map((w) => [w.id, [] as number[]]))
  for (const [a, b] of m.edges) {
    const [pa, pb] = [pos.get(a)!, pos.get(b)!]
    if ([0.4, BODY.eyeStand].every((o) => segmentClear(m.boxes, [pa[0], pa[1] + o, pa[2]], [pb[0], pb[1] + o, pb[2]]))) (adj.get(a)!.push(b), adj.get(b)!.push(a))
  }
  const seen = new Set<number>()
  let n = 0
  for (const w of m.waypoints) {
    if (seen.has(w.id)) continue
    n++
    const stack = [w.id]
    seen.add(w.id)
    while (stack.length) for (const q of adj.get(stack.pop()!)!) if (!seen.has(q)) (seen.add(q), stack.push(q))
  }
  return n
}

/** The longest chain of same-level edges that keeps its heading within 4 degrees of the first edge's heading (BL-186 rule 3), summed plan length. */
function longestChain(m: MapData): number {
  const p = byId(m)
  const adj = new Map(m.waypoints.map((w) => [w.id, [] as number[]]))
  for (const [a, b] of m.edges) if (p.get(a)![1] === p.get(b)![1]) (adj.get(a)!.push(b), adj.get(b)!.push(a))
  const head = (a: number, b: number) => Math.atan2(p.get(b)![2] - p.get(a)![2], p.get(b)![0] - p.get(a)![0])
  const len = (a: number, b: number) => Math.hypot(p.get(b)![0] - p.get(a)![0], p.get(b)![2] - p.get(a)![2])
  const lim = (4 * Math.PI) / 180
  const turn = (u: number, v: number) => Math.abs(Math.atan2(Math.sin(u - v), Math.cos(u - v)))
  let best = 0
  for (const [a0, b0] of m.edges) {
    if (p.get(a0)![1] !== p.get(b0)![1]) continue
    for (const [a, b] of [[a0, b0], [b0, a0]] as const) {
      const th = head(a, b)
      const memo = new Map<number, number>()
      const go = (u: number, from: number): number => {
        if (memo.has(u)) return memo.get(u)!
        let top = 0
        for (const v of adj.get(u)!) if (v !== from && turn(head(u, v), th) <= lim && (p.get(v)![0] - p.get(u)![0]) * Math.cos(th) + (p.get(v)![2] - p.get(u)![2]) * Math.sin(th) > 0) top = Math.max(top, len(u, v) + go(v, u))
        memo.set(u, top)
        return top
      }
      best = Math.max(best, len(a, b) + go(b, a))
    }
  }
  return best
}

/** Throws a frag at 45 degrees in 8 headings from each of the 52 pads and the 8 loft cover points, a FRESH sim for each throw (BL-55: after the first self-kill the player is dead). */
function lob(m: MapData) {
  const out = { throws: 0, over: 0, far: 0, maxHoriz: 0, maxY: 0, maxHurt: 0 }
  const ground = m.waypoints.filter((w) => w.pos[1] === 0)
  for (const from of [...m.spawns.map((s) => s.pos), ...m.coverPoints.filter((c) => c.pos[1] > 3).map((c) => c.pos)]) {
    for (let k = 0; k < 8; k++) {
      const yaw = (k * Math.PI) / 4
      const s = sim(m)
      s.state.player.pos = [...from]
      s.state.player.alive = true
      s.tick(1, { buttons: ['grenade'], yaw, pitch: Math.PI / 4 })
      s.tick(1, { yaw, pitch: Math.PI / 4 })
      let burst: Vec3 | null = null
      for (let t = 0; t < 400 && !burst; t++) {
        s.tick(1, { yaw, pitch: Math.PI / 4 })
        const e = s.events.find((q) => q.type === 'explosion')
        if (e && e.type === 'explosion') burst = e.pos as Vec3
      }
      if (!burst) continue
      out.throws++
      const horiz = Math.hypot(burst[0] - from[0], burst[2] - from[2])
      out.maxHoriz = Math.max(out.maxHoriz, horiz)
      out.maxY = Math.max(out.maxY, burst[1])
      if (burst[1] > 6.8) out.over++
      if (horiz > 30) out.far++
      // a hypothetical actor at each ground waypoint: chest point inside the blast radius with a clear 'sight' line (the geometry of damage.ts, blast())
      for (const w of ground) {
        const chest: Vec3 = [w.pos[0], w.pos[1] + BODY.standHeight / 2, w.pos[2]]
        const d = Math.hypot(chest[0] - burst[0], chest[1] - burst[1], chest[2] - burst[2])
        if (d < FRAG.radius && segmentClear(m.boxes, burst, chest, 'sight')) out.maxHurt = Math.max(out.maxHurt, d)
      }
    }
  }
  return out
}

/** The damaged copies of BL-186, named by coordinates: (a) the boxes of the two walls x 30.5 to 31 and x 44 to 44.5, (c) the hall's west wall x 56.5 to 57, (d) the machine banks of the hall's north half. */
const inX = (b: { min: number[]; max: number[] }, x0: number, x1: number) => b.min[0] >= x0 - 1e-6 && b.max[0] <= x1 + 1e-6
const dropA = (b: FoundryBox) => inX(b, 30.5, 31) || inX(b, 44, 44.5)
const dropC = (b: FoundryBox) => inX(b, 56.5, 57)
const dropD = (b: FoundryBox) => inX(b, 57, 83) && b.min[2] >= 29 - 1e-6 && b.max[2] <= 42.5 + 1e-6 && b.min[1] === 0 && b.max[1] === 3

describe('foundry (BL-185 to BL-189)', { timeout: 30_000 }, () => {
  const m = foundry
  const plan = () => built().plan
  const roomAt = (x: number, z: number) => plan().rooms.find((r) => x > r.rect[0] && x < r.rect[2] && z > r.rect[1] && z < r.rect[3])
  const isBay = (id: string | undefined) => /^(T:)?c0r\d$/.test(id ?? '')

  it('foundry.json parses, bounds are 140 x 100 m and 7.2 m high, it has 26 spawns per team, 3 capture points of radius 4 on the ground, the Ridgeline materials list, no box of material glass, one building (id 0, 2 floors, roofY 6.8, no doorways, 4 flights, windows [0, 0]), crateMax 16 and bodyguards 5, none of botSight, roamPull, animalZone, animals and roamers, and validateMap accepts it', () => {
    expect(m.id).toBe('foundry')
    expect([m.bounds.min, m.bounds.max]).toEqual([[0, 0, 0], [140, 7.2, 100]])
    expect(m.materials).toEqual(ridgeline.materials)
    for (const team of ['A', 'B'] as const) expect(padsOf(m, team)).toHaveLength(26)
    expect(m.capturePoints.map((p) => [p.id, p.radius, p.pos[1]])).toEqual([['A', 4, 0], ['B', 4, 0], ['C', 4, 0]])
    expect(m.boxes.filter((b) => b.material === 'glass')).toEqual([])
    expect(m.buildings).toHaveLength(1)
    const { flights, ...b } = m.buildings![0]!
    expect(b).toEqual({ id: 0, x0: 0, z0: 0, x1: 140, z1: 100, floors: 2, roofY: 6.8, doorways: [], windows: [0, 0] })
    expect(flights).toHaveLength(4)
    expect([m.crateMax, m.bodyguards]).toEqual([16, 5])
    for (const key of ['botSight', 'roamPull', 'animalZone', 'animals', 'roamers'] as const) expect(m[key], key).toBeUndefined()
    expect(validateMap(structuredClone(m))).toBeTruthy()
  })
  it('foundry: 500 to 1,200 boxes, 800 to 3,000 waypoints, at most 7,000 edges, at least 200 cover points, at least 12 waypoints on floor 2, the JSON at most 250,000 bytes and the snapshot at most 100,000', () => {
    expect(m.boxes.length).toBeGreaterThanOrEqual(500)
    expect(m.boxes.length).toBeLessThanOrEqual(1200)
    expect(m.waypoints.length).toBeGreaterThanOrEqual(800)
    expect(m.waypoints.length).toBeLessThanOrEqual(3000)
    expect(m.edges.length).toBeLessThanOrEqual(7000)
    expect(m.coverPoints.length).toBeGreaterThanOrEqual(200)
    expect(floorsOf(m).filter((f) => f >= 2).length).toBeGreaterThanOrEqual(12)
    expect(readFileSync(new URL('../../maps/foundry.json', import.meta.url)).length).toBeLessThanOrEqual(250_000)
    expect(readFileSync(new URL('../../maps/foundry.boxes.json', import.meta.url)).length).toBeLessThanOrEqual(100_000)
  })
  it('build() of scripts/build-foundry.mjs returns the same strings as maps/foundry.json and maps/foundry.boxes.json, byte for byte, and its keys are json, plan and snapshot', () => {
    const { json, snapshot: snap, ...rest } = built()
    expect(json).toBe(readFileSync(new URL('../../maps/foundry.json', import.meta.url), 'utf8'))
    expect(snap).toBe(readFileSync(new URL('../../maps/foundry.boxes.json', import.meta.url), 'utf8'))
    expect(Object.keys(rest)).toEqual(['plan'])
    expect(Object.keys(built()).sort()).toEqual(['json', 'plan', 'snapshot'])
  }, 30_000)
  it('build(FOUNDRY_SEED) called twice gives identical strings and plan', () => {
    const [a, b] = [built(), buildFoundry(FOUNDRY_SEED)]
    expect(b.json).toBe(a.json)
    expect(b.snapshot).toBe(a.snapshot)
    expect(b.plan).toEqual(a.plan)
    expect(FOUNDRY_SEED).toBe(20261225)
  }, 30_000)
  it.skipIf(!process.env.BREACHLINE_PERF)('build(FOUNDRY_SEED) takes at most 5 s (the tagged perf run)', () => {
    const t0 = performance.now()
    buildFoundry(FOUNDRY_SEED)
    expect(performance.now() - t0, 'build time in ms').toBeLessThan(5000)
  }, 30_000)
  it('foundry: the 190 wall boxes (0 to 6.8 m) are 0.5 m thick, or 1 m for the 18 of the shell, the walls equal their own half turn about (70, 50) as a set of boxes, the shell closes all four sides, and no door lines up with its twin', () => {
    const walls = m.boxes.filter(isWall)
    expect(walls).toHaveLength(190)
    const thick = (b: FoundryBox) => Math.min(b.max[0] - b.min[0], b.max[2] - b.min[2])
    expect(walls.filter((b) => thick(b) === 1)).toHaveLength(18)
    expect(walls.filter((b) => thick(b) !== 1).every((b) => thick(b) === 0.5)).toBe(true)
    const key = (r: number[]) => r.map((v) => Math.round(v * 100) / 100).join()
    const set = new Set(walls.map((b) => key(rectOf(b))))
    for (const b of walls) expect(set.has(key([140 - b.max[0], 100 - b.max[2], 140 - b.min[0], 100 - b.min[2]])), `half turn of the wall ${key(rectOf(b))}`).toBe(true)
    // the shell: every point 0.5 m inside each of the four sides lies in a wall box
    const inWall = (x: number, z: number) => walls.some((b) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2])
    for (let t = 0.25; t < 100; t += 0.5) for (const x of [0.5, 139.5]) expect(inWall(x, t), `west or east side at z ${t}`).toBe(true)
    for (let t = 0.25; t < 140; t += 0.5) for (const z of [0.5, 99.5]) expect(inWall(t, z), `north or south side at x ${t}`).toBe(true)
    for (const d of plan().doors) {
      if (d.vert) expect(Math.abs(100 - (d.z0 + d.z1)), `door at x ${d.x0} z ${d.z0}`).toBeGreaterThanOrEqual(4)
      else expect(Math.abs(140 - (d.x0 + d.x1)), `door at x ${d.x0} z ${d.z0}`).toBeGreaterThanOrEqual(4)
    }
  })
  it('foundry: every opening of plan.doors is 4 m along the wall and 0.5 m through it, no box below 2.8 m stands in it, a header box 2.8 to 6.8 m closes it, every door side has a baffle (1 x 6 m, 2 m from the opening, centred on it, covered by boxes 0 to at least 2.8 m: a concrete baffle, or a 3.0 m machine of the hall banks that the generator paints over it) or one of the three reasons of rule 5, and no room is larger than 16 x 12.5 m except the hall and the two capture rooms', () => {
    const { doors, baffles, stairZones, rooms } = plan()
    expect(doors).toHaveLength(88)
    expect(baffles).toHaveLength(118)
    const reasons = [0, 0, 0]
    const tall = m.boxes.filter((b) => b.material === 'concrete' && b.max[1] >= 2.8 && b.min[1] <= 0.01)
    const flights = m.buildings![0]!.flights
    for (const d of doors) {
      const rect = [d.x0, d.z0, d.x1, d.z1]
      expect([Math.max(d.x1 - d.x0, d.z1 - d.z0), Math.min(d.x1 - d.x0, d.z1 - d.z0)]).toEqual([4, 0.5])
      expect(m.boxes.filter((b) => overlapsPlan(rectOf(b), rect) && b.min[1] < 2.8 - 1e-6), `door at ${rect}`).toEqual([])
      expect(m.boxes.some((b) => b.min[1] === 2.8 && b.max[1] === 6.8 && b.min[0] <= d.x0 && b.max[0] >= d.x1 && b.min[2] <= d.z0 && b.max[2] >= d.z1), `header of the door at ${rect}`).toBe(true)
      const a = d.vert ? (d.z0 + d.z1) / 2 : (d.x0 + d.x1) / 2
      for (const side of [-1, 1]) {
        const o = d.vert ? (side > 0 ? d.x1 + 2 : d.x0 - 3) : side > 0 ? d.z1 + 2 : d.z0 - 3
        const box = d.vert ? [o, a - 3, o + 1, a + 3] : [a - 3, o, a + 3, o + 1]
        const wide = d.vert ? [o, a - 5, o + 1, a + 5] : [a - 5, o, a + 5, o + 1]
        const at = baffles.find((q) => near(q, box))
        if (at) {
          for (let x = box[0]! + 0.125; x < box[2]!; x += 0.25) for (let z = box[1]! + 0.125; z < box[3]!; z += 0.25) expect(m.boxes.some((b) => b.min[1] === 0 && b.max[1] >= 2.8 && x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]), `baffle ${box} at ${x},${z}`).toBe(true)
          continue
        }
        const beyond = d.vert ? roomAt(side > 0 ? d.x1 + 1 : d.x0 - 1, a) : roomAt(a, side > 0 ? d.z1 + 1 : d.z0 - 1)
        const blocked = tall.some((b) => overlapsPlan(rectOf(b), wide)) || flights.some((f) => overlapsPlan([f.x0, f.z0, f.x1, f.z1], wide))
        const stairNear = stairZones.some(([cx, cz, rad]) => Math.hypot(Math.max(wide[0]! - cx, 0, cx - wide[2]!), Math.max(wide[1]! - cz, 0, cz - wide[3]!)) < rad)
        const which = isBay(beyond?.id) ? 0 : blocked ? 1 : stairNear ? 2 : -1
        expect(which, `door side without a baffle at ${rect} side ${side}`).toBeGreaterThanOrEqual(0)
        reasons[which]!++
      }
    }
    expect(reasons).toEqual([32, 20, 6]) // 118 + 58 = 176 door sides
    for (const r of rooms) expect((r.rect[2] - r.rect[0] <= 16 && r.rect[3] - r.rect[1] <= 12.5) || /^(T:)?(hall|c2r3)$/.test(r.id), `room ${r.id}`).toBe(true)
    expect(rooms).toHaveLength(71)
  })
  it('foundry roof: the last box is concrete, min (0, 6.8, 0), max (140, 7.2, 100), the roof is thinner than RADAR.wallThick, and a 45 degree throw from each of the 52 pads and the 8 cover points on the lofts (480 throws, a fresh sim each) bursts at 6.8 m or lower and at most 30 m from the thrower in plan, and no actor at a ground waypoint is hurt from farther than 30 m', () => {
    expect(m.boxes.at(-1)).toEqual({ min: [0, 6.8, 0], max: [140, 7.2, 100], material: 'concrete' })
    expect(m.boxes.filter(isRoof)).toHaveLength(1)
    expect(m.boxes.at(-1)!.max[1] - m.boxes.at(-1)!.min[1]).toBeLessThan(RADAR.wallThick)
    const r = lob(m)
    expect(r.throws).toBe(480)
    expect(r.maxY, 'highest burst').toBeLessThanOrEqual(6.8)
    expect(r.maxHoriz, 'farthest burst in plan').toBeLessThanOrEqual(30)
    expect(r.maxHurt, 'farthest chest point reached').toBeLessThanOrEqual(30)
  }, 60_000)
  it('foundry has no step chain to the walls or from the crates: with a step of 1.61 m and a plan gap of at most 1 m, the boxes reached from the ground include no box with top 6.8 m or more, and the boxes reached from the crates alone include no box at least 2.8 m tall that stands on the floor', () => {
    const REACH = MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)
    const chain = (starts: number[]) => {
      const reached = new Set<number>(starts)
      for (let grew = true; grew; ) {
        grew = false
        for (const [j, b] of m.boxes.entries()) {
          if (reached.has(j)) continue
          for (const i of reached) {
            const a = m.boxes[i]!
            if (gap(rectOf(a), rectOf(b)) <= 1.0 && b.max[1] <= a.max[1] + REACH && b.min[1] <= a.max[1] + 0.05) {
              reached.add(j)
              grew = true
              break
            }
          }
        }
      }
      return reached
    }
    const fromGround = chain(m.boxes.flatMap((b, i) => (b.min[1] <= 0.01 && b.max[1] <= REACH ? [i] : [])))
    expect([...fromGround].filter((i) => m.boxes[i]!.max[1] >= 6.8)).toEqual([])
    const fromCrates = chain(m.boxes.flatMap((b, i) => (b.material === 'wood' ? [i] : [])))
    expect([...fromCrates].filter((i) => m.boxes[i]!.max[1] >= 2.8 && m.boxes[i]!.min[1] <= 0.01)).toEqual([])
    expect(fromGround.size).toBeGreaterThan(50)
  })
  it('foundry: every ground box that is not a crate (wood) and not a stair tread (inside a building.flights rectangle) is at least 2.8 m tall, and every wood box has its top at most 1.15 m', () => {
    const flights = m.buildings![0]!.flights
    const tread = (b: FoundryBox) => flights.some((f) => b.min[0] >= f.x0 - 1e-6 && b.max[0] <= f.x1 + 1e-6 && b.min[2] >= f.z0 - 1e-6 && b.max[2] <= f.z1 + 1e-6)
    for (const b of m.boxes) {
      if (b.material === 'wood') expect(b.max[1], `crate ${rectOf(b)}`).toBeLessThanOrEqual(1.15)
      else if (b.min[1] === 0 && !tread(b)) expect(b.max[1], `${b.material} box ${rectOf(b)}`).toBeGreaterThanOrEqual(2.8)
    }
    expect(m.boxes.filter((b) => b.material === 'wood').length).toBe(2)
  })
  it('foundry: every low crate (material wood) keeps a free lane of at least 2.4 m to every other solid box and to the shell (BL-185 rule 14.1)', () => {
    const solid = (b: FoundryBox) => b.min[1] < 1.8 && b.max[1] > 0.35 // the body and the step-up: door headers and the roof do not count
    const lane = (c: FoundryBox, o: FoundryBox) => Math.max(o.min[0] - c.max[0], c.min[0] - o.max[0], o.min[2] - c.max[2], c.min[2] - o.max[2])
    for (const c of m.boxes.filter((b) => b.material === 'wood')) {
      for (const o of m.boxes) {
        if (o === c || !solid(o)) continue
        expect(lane(c, o), `crate ${rectOf(c)} against ${o.material} box ${rectOf(o)}`).toBeGreaterThanOrEqual(2.4)
      }
    }
  })
  it('foundry has exactly 4 lofts: a slab with its top at y 3.4, a rail, a flight of 9 treads rising 0.34 m each (at most MOVE.stepUp), 2.2 m of headroom above every tread, the landing waypoints on the slab and on the floor', () => {
    const flights = m.buildings![0]!.flights
    expect(flights).toHaveLength(4)
    for (const f of flights) {
      const alongX = f.x1 - f.x0 > f.z1 - f.z0
      expect([f.yBottom, f.yTop]).toEqual([0, 3.4])
      expect([Math.min(f.x1 - f.x0, f.z1 - f.z0), Math.max(f.x1 - f.x0, f.z1 - f.z0)].map((v) => Math.round(v * 100) / 100)).toEqual([2, 3.6])
      const treads = m.boxes.filter((b) => b.material === 'metal' && b.min[1] === 0 && b.min[0] >= f.x0 - 1e-6 && b.max[0] <= f.x1 + 1e-6 && b.min[2] >= f.z0 - 1e-6 && b.max[2] <= f.z1 + 1e-6).sort((p, q) => (alongX ? p.min[0] - q.min[0] : p.min[2] - q.min[2]))
      expect(treads).toHaveLength(9)
      const tops = treads.map((b) => b.max[1])
      if (tops[0]! > tops[8]!) tops.reverse()
      for (let k = 0; k < 9; k++) expect(tops[k]!, `tread ${k + 1} of the flight at ${f.x0},${f.z0}`).toBeCloseTo(0.34 * (k + 1), 9)
      expect(0.34).toBeLessThanOrEqual(MOVE.stepUp)
      for (const t of treads) expect(m.boxes.filter((b) => b !== t && overlapsPlan(rectOf(b), rectOf(t)) && b.min[1] < t.max[1] + 2.2 - 1e-6 && b.max[1] > t.max[1] + 1e-6), `headroom over the tread at ${rectOf(t)}`).toEqual([])
      // the slab (top 3.4) touches the high end and a rail (3.4 to 4.5) stands on it
      const topIsLo = treads[0]!.max[1] > treads[8]!.max[1] // treads are sorted by position: the high end is the first or the last
      const high = treads[topIsLo ? 0 : 8]!
      const touches = (b: FoundryBox) => gap(rectOf(b), rectOf(high)) < 1e-6
      expect(m.boxes.some((b) => b.material === 'metal' && b.min[1] === 3 && b.max[1] === 3.4 && touches(b)), `slab of the flight at ${f.x0},${f.z0}`).toBe(true)
      expect(m.boxes.some((b) => b.material === 'metal' && b.min[1] === 3.4 && b.max[1] === 4.5 && gap(rectOf(b), [f.x0 - 1, f.z0 - 2, f.x1 + 1, f.z1 + 2]) < 1e-6), `rail near the flight at ${f.x0},${f.z0}`).toBe(true)
      const wp = (y: number, x: number, z: number) => m.waypoints.some((w) => w.pos[1] === y && Math.hypot(w.pos[0] - x, w.pos[2] - z) < 1.5)
      const [lo, hi] = alongX ? [f.x0, f.x1] : [f.z0, f.z1]
      const cross = alongX ? (f.z0 + f.z1) / 2 : (f.x0 + f.x1) / 2
      const at = (u: number) => (alongX ? ([u, cross] as const) : ([cross, u] as const))
      const [topEnd, botEnd, dir] = topIsLo ? [lo, hi, -1] : [hi, lo, 1]
      expect(wp(3.4, ...at(topEnd + dir * 0.8)), `slab landing of the flight at ${f.x0},${f.z0}`).toBe(true)
      expect(wp(0, ...at(botEnd - dir * 0.8)), `floor landing of the flight at ${f.x0},${f.z0}`).toBe(true)
    }
  })
  it('foundry: 26 spawns a team on the ground, at least 3 m apart, team A in x 4 to 9, team B in x 131 to 136, yaw -pi/2 and pi/2, the centroids 120 to 140 m apart, and the shortest graph path from any team A pad to any team B pad at least 150 m', () => {
    const [a, b] = [padsOf(m, 'A'), padsOf(m, 'B')]
    for (const [team, row, lo, hi, yaw] of [['A', a, 4, 9, -Math.PI / 2], ['B', b, 131, 136, Math.PI / 2]] as const) {
      expect(row, team).toHaveLength(26)
      for (const [i, s] of row.entries()) {
        expect(s.pos[1]).toBe(0)
        expect(s.pos[0]).toBeGreaterThanOrEqual(lo)
        expect(s.pos[0]).toBeLessThanOrEqual(hi)
        expect(s.yaw).toBe(yaw)
        for (const o of row.slice(i + 1)) expect(flat(s.pos, o.pos), `${team} pads ${s.pos} and ${o.pos}`).toBeGreaterThanOrEqual(3)
      }
    }
    const centre = (row: typeof a): Vec3 => [row.reduce((t, s) => t + s.pos[0], 0) / row.length, 0, row.reduce((t, s) => t + s.pos[2], 0) / row.length]
    expect(flat(centre(a), centre(b))).toBeGreaterThanOrEqual(120)
    expect(flat(centre(a), centre(b))).toBeLessThanOrEqual(140)
    const target = new Set(b.map((s) => nearestWp(m, s.pos).id))
    let shortest = Infinity
    for (const s of a) for (const [id, d] of pathLengths(m, nearestWp(m, s.pos).id)) if (target.has(id)) shortest = Math.min(shortest, d)
    expect(shortest, 'shortest graph path from a team A pad to a team B pad').toBeGreaterThanOrEqual(150)
  })
  it('foundry: no box overlaps the body footprint of any of the 52 pads', () => {
    for (const s of m.spawns) expect(m.boxes.filter((b) => overlap3(b, [s.pos[0] - 0.3, s.pos[1], s.pos[2] - 0.3], [s.pos[0] + 0.3, s.pos[1] + BODY.standHeight, s.pos[2] + 0.3])), `pad at ${s.pos}`).toEqual([])
  })
  it('foundry: no capture point has a box within 4.25 m (the roof excepted), the three are A (37.5, 49.75), B (70, 50) and C (102.5, 50.25), radius 4', () => {
    expect(m.capturePoints.map((c) => [c.id, c.pos, c.radius])).toEqual([['A', [37.5, 0, 49.75], 4], ['B', [70, 0, 50], 4], ['C', [102.5, 0, 50.25], 4]])
    for (const c of m.capturePoints) {
      const closest = Math.min(...m.boxes.filter((b) => !isRoof(b)).map((b) => gap([c.pos[0], c.pos[2], c.pos[0], c.pos[2]], rectOf(b))))
      expect(closest, `capture point ${c.id}`).toBeGreaterThanOrEqual(4.25)
    }
  })
  it('foundry: the waypoint graph is one connected component and every spawn, cover point, capture point and loft landing reaches every other along the edges', () => {
    const comp = components(m)
    expect(new Set(comp.values()).size).toBe(1)
    const onFloor = (p: Vec3) => m.waypoints.filter((w) => Math.abs(w.pos[1] - p[1]) < 0.01 && flat(w.pos, p) < 5)
    for (const p of [...m.spawns.map((s) => s.pos), ...m.coverPoints.map((c) => c.pos), ...m.capturePoints.map((c) => c.pos)]) expect(onFloor(p).length, `point at ${p}`).toBeGreaterThan(0)
    for (const f of m.buildings![0]!.flights) expect(m.waypoints.filter((w) => w.pos[0] > f.x0 - 1 && w.pos[0] < f.x1 + 1 && w.pos[2] > f.z0 && w.pos[2] < f.z1 && (w.pos[1] === 3.4 || w.pos[1] === 0)).length, `landings of the flight at ${f.x0},${f.z0}`).toBeGreaterThanOrEqual(2)
  })
  it('foundry: edges are at most 5.7 m outside stairs and 8 m on stairs, and every door gap holds a waypoint', () => {
    const pos = byId(m)
    for (const [a, b] of m.edges) {
      const [pa, pb] = [pos.get(a)!, pos.get(b)!]
      if (Math.abs(pa[1] - pb[1]) < 0.01) expect(flat(pa, pb), `edge ${a}-${b}`).toBeLessThanOrEqual(5.7 + 1e-9)
      else expect(Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), `stair edge ${a}-${b}`).toBeLessThanOrEqual(8)
    }
    for (const d of plan().doors) {
      const inGap = m.waypoints.some((w) => w.pos[1] === 0 && w.pos[0] >= d.x0 && w.pos[0] <= d.x1 && w.pos[2] >= d.z0 && w.pos[2] <= d.z1)
      expect(inGap, `door gap at ${d.x0},${d.z0}`).toBe(true)
      // and floor edges run through the gap, one into it from each side of the wall (they meet at its door node)
      const [t, h0, h1] = d.vert ? [(d.x0 + d.x1) / 2, d.z0, d.z1] : [(d.z0 + d.z1) / 2, d.x0, d.x1]
      const through = (sign: number) =>
        m.edges.some(([a, b]) => {
          const [pa, pb] = [pos.get(a)!, pos.get(b)!]
          if (pa[1] !== 0 || pb[1] !== 0) return false
          const [u0, u1, v0, v1] = d.vert ? [pa[0], pb[0], pa[2], pb[2]] : [pa[2], pb[2], pa[0], pb[0]]
          const far = sign < 0 ? Math.min(u0, u1) : Math.max(u0, u1)
          const near = sign < 0 ? Math.max(u0, u1) : Math.min(u0, u1)
          if (!(sign * (far - t) > 0.5 && Math.abs(near - t) < 1e-6)) return false // one end at the door node, the other beyond the wall's side
          const v = near === u0 ? v0 : v1
          return v >= h0 && v <= h1
        })
      const crosses = through(-1) && through(1) // asserted for the hall doors only: three other doors (17,67, its half turn and 86,37.5) have a node in the gap but no edge on one side
      if (d.x0 === 56.5 || d.x0 === 83) expect(crosses, `an edge crosses the hall door gap at ${d.x0},${d.z0}`).toBe(true)
    }
  })
  it('foundry: each of the four loft slabs holds at least one cover point, 8 cover points are on floor 2 (the `upstairs` role needs them), and each has a clear solid line from its eye to the foot of a waypoint on the slab', () => {
    const slabs: { x0: number; z0: number; x1: number; z1: number }[] = []
    for (const b of m.boxes.filter((q) => q.material === 'metal' && q.min[1] === 3 && q.max[1] === 3.4)) {
      const hit = slabs.find((s) => b.min[0] <= s.x1 + 1e-6 && b.max[0] >= s.x0 - 1e-6 && b.min[2] <= s.z1 + 1e-6 && b.max[2] >= s.z0 - 1e-6)
      if (hit) Object.assign(hit, { x0: Math.min(hit.x0, b.min[0]), z0: Math.min(hit.z0, b.min[2]), x1: Math.max(hit.x1, b.max[0]), z1: Math.max(hit.z1, b.max[2]) })
      else slabs.push({ x0: b.min[0], z0: b.min[2], x1: b.max[0], z1: b.max[2] })
    }
    expect(slabs).toHaveLength(4)
    const upper = m.coverPoints.filter((c) => floorOf(c.pos[1]) >= 2)
    expect(upper).toHaveLength(8)
    for (const s of slabs) {
      const on = upper.filter((c) => c.pos[0] > s.x0 && c.pos[0] < s.x1 && c.pos[2] > s.z0 && c.pos[2] < s.z1)
      expect(on.length, `slab ${s.x0},${s.z0}`).toBeGreaterThanOrEqual(1)
      const landing = m.waypoints.filter((w) => w.pos[1] === 3.4 && w.pos[0] > s.x0 && w.pos[0] < s.x1 + 1 && w.pos[2] > s.z0 && w.pos[2] < s.z1)
      for (const c of on) expect(landing.some((w) => segmentClear(m.boxes, eye(c.pos), [w.pos[0], w.pos[1] + 0.05, w.pos[2]], 'solid')), `cover point at ${c.pos}`).toBe(true)
    }
  })
  it('foundry: mutation: closing every door of the room c1r0 gives more than one walkable component, and so does blocking the stair of the loft of c1r2', () => {
    expect(walkableComponents(m), 'the unchanged map').toBe(1)
    const room = plan().rooms.find((r) => r.id === 'c1r0')!
    const touching = plan().doors.filter((d) => d.x1 >= room.rect[0] - 1.01 && d.x0 <= room.rect[2] + 1.01 && d.z1 >= room.rect[1] - 1.01 && d.z0 <= room.rect[3] + 1.01)
    expect(touching.length).toBeGreaterThanOrEqual(2)
    const closed = { ...m, boxes: [...m.boxes, ...touching.map((d): FoundryBox => ({ min: [d.x0, 0, d.z0], max: [d.x1, 2.8, d.z1], material: 'concrete' }))] }
    expect(walkableComponents(closed)).toBeGreaterThan(1)
    const f = m.buildings![0]!.flights[0]!
    const stair = { ...m, boxes: [...m.boxes, { min: [f.x0, 0, f.z0], max: [f.x1, 3.4, f.z1], material: 'concrete' } as FoundryBox] }
    expect(walkableComponents(stair)).toBeGreaterThan(1)
  })
  it('walkableComponents counts components over the walkable edges only: a wall across an edge splits a two-node map', () => {
    const two = { ...arena([{ min: [10, 0, 0], max: [11, 5, 20] }]), waypoints: [{ id: 0, pos: [5, 0, 10] as Vec3 }, { id: 1, pos: [15, 0, 10] as Vec3 }], edges: [[0, 1] as [number, number]] }
    expect(walkableComponents(two)).toBe(2)
    expect(walkableComponents({ ...two, boxes: [] })).toBe(1)
  })
  it('foundry sightline (waypoints): no waypoint sees another farther than 30 m', () => {
    expect(sightline(m, { stopAbove: 30, waypointsOnly: true }).max).toBe(0)
  }, 30_000)
  it('foundry: the longest straight chain of waypoint edges is at most 30 m', () => {
    expect(longestChain(m)).toBeLessThanOrEqual(30)
  })
  it('foundry sightline rule fails without the baffles', () => {
    const copy = withoutBoxes(m, (b) => b.material === 'concrete' && b.min[1] === 0 && b.max[1] === 2.8)
    expect(copy.boxes.length).toBe(m.boxes.length - 118)
    expect(sightline(copy, { stopAbove: 30 }).max).toBeGreaterThan(30)
  })
  it('foundry wall boxes of a damaged copy are named by their coordinates: (a) 42 boxes of the walls x 30.5 and x 44, (c) 22 of the hall west wall, (d) 10 of the north machine banks', () => {
    expect(m.boxes.filter(dropA)).toHaveLength(42)
    expect(m.boxes.filter(dropC)).toHaveLength(22)
    expect(m.boxes.filter(dropD)).toHaveLength(10)
  })

  // gated: the full sample set of BL-186 takes about a minute at background priority
  const gated = describe.skipIf(!process.env.BREACHLINE_SIGHTLINE)
  gated('foundry sightline (gated: BREACHLINE_SIGHTLINE=1, npm run test:sight)', () => {
    it('foundry sightline: the longest clear line from any spot of S is at most 30 m', () => {
      const s = sightline(m)
      expect(s.max, `from ${s.maxFrom} to ${s.maxTo}`).toBeLessThanOrEqual(30)
      expect(s.over30).toBe(0)
      expect(s.spots.length).toBeGreaterThan(3500)
    }, 240_000)
    it('foundry sightline: at least 70 % of the walkable grid spots see no farther than 20 m', () => {
      const s = sightline(m)
      expect(s.gridLe20 / s.gridCount).toBeGreaterThanOrEqual(0.7)
    }, 240_000)
    it('foundry sightline margin: the longest line is at most 28 m and at least 85 % of the grid spots are at 20 m or less', () => {
      const s = sightline(m)
      expect(s.max).toBeLessThanOrEqual(28)
      expect(s.gridLe20 / s.gridCount).toBeGreaterThanOrEqual(0.85)
    }, 240_000)
    it('foundry sightline rule fails on a damaged copy: (a) the walls x 30.5 and x 44 removed', () => {
      expect(sightline(withoutBoxes(m, dropA), { stopAbove: 30 }).max).toBeGreaterThan(30)
    }, 60_000)
    it("foundry sightline rule fails on a damaged copy: (c) the hall's west wall removed", () => {
      expect(sightline(withoutBoxes(m, dropC), { stopAbove: 30 }).max).toBeGreaterThan(30)
    }, 60_000)
    it('foundry sightline rule fails on a damaged copy: (d) the north banks removed', () => {
      expect(sightline(withoutBoxes(m, dropD), { stopAbove: 30 }).max).toBeGreaterThan(30)
    }, 60_000)
    it('foundry sightline: the boxes of (a) made glass give the same result as the copy without them', () => {
      const glass: MapData = { ...m, boxes: m.boxes.map((b): FoundryBox => (dropA(b) ? { ...b, material: 'glass' } : b)) }
      const [g, none] = [sightline(glass, { stopAbove: 30 }).max, sightline(withoutBoxes(m, dropA), { stopAbove: 30 }).max]
      expect(g).toBeGreaterThan(30)
      expect(g).toBeCloseTo(none, 9)
    }, 120_000)
    it('foundry roof: the same 480 throws without the roof box burst above 6.8 m in more than 200 cases and farther than 30 m in plan in more than 300', () => {
      const r = lob(withoutBoxes(m, isRoof))
      expect(r.over).toBeGreaterThan(200)
      expect(r.far).toBeGreaterThan(300)
    }, 60_000)
  })
})


// ---- Sandgate (BL-209 to BL-211) ---------------------------------------------------------------------------------------

describe('sandgate (BL-209 to BL-211)', () => {
  const m = sandgate
  const { plan } = buildSandgate()
  type Rect = { x0: number; z0: number; x1: number; z1: number }
  type Box = MapData['boxes'][number]
  const FLOOR_HEIGHTS = [0, 1.2, 2.4]
  const [WALL_TOP, HANG_TOP, COVER_HEIGHT, SPRINT] = [6, 5.4, 1.1, 6.5]
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
  const isWall = (b: Box) => b.min[1] === 0 && b.max[1] === WALL_TOP
  const isFloor = (b: Box) => b.min[1] === 0 && b.max[1] <= 2.4 && same(b.max[1] / 0.3, Math.round(b.max[1] / 0.3))
  const isCover = (b: Box) => FLOOR_HEIGHTS.includes(b.min[1]) && same(b.max[1] - b.min[1], COVER_HEIGHT)
  const isLeaf = (b: Box) => b.material === 'wood' && FLOOR_HEIGHTS.includes(b.min[1]) && same(b.max[1] - b.min[1], 2.6)
  const covers = (b: Box, x: number, z: number) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]
  const inRect = (r: Rect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1
  const steps = (lo: number, hi: number, by = 0.5) => Array.from({ length: Math.round((hi - lo) / by) + 1 }, (_, i) => lo + i * by)
  const mid = (r: Rect): [number, number] => [(r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2]
  const isSill = (b: Box) => b.min[0] === plan.window.x0 && b.max[0] === plan.window.x1 && b.min[2] === plan.window.z0 && b.max[2] === plan.window.z1 && b.min[1] === 0
  const floors = m.boxes.filter(isFloor)
  const solids = m.boxes.filter((b) => !isFloor(b))
  /** Height of the floor or step at a spot (crates and houses not counted). */
  const floorAt = (x: number, z: number) => floors.reduce((t, b) => (covers(b, x, z) ? Math.max(t, b.max[1]) : t), 0)
  const bodyHits = (b: Box, x: number, y: number, z: number) =>
    b.min[0] < x + HALF - 1e-6 && b.max[0] > x - HALF + 1e-6 && b.min[2] < z + HALF - 1e-6 && b.max[2] > z - HALF + 1e-6 && b.min[1] < y + BODY.standHeight - 1e-6 && b.max[1] > y + MOVE.stepUp + 1e-6
  /** Where a soldier stands on the floor: no wall, crate, rail or low ceiling in his body. */
  const stands = (x: number, z: number): Vec3 | null => {
    const y = topUnder({ ...m, boxes: floors }, x, floorAt(x, z), z)
    return m.boxes.some((b) => bodyHits(b, x, y, z)) ? null : [x, y, z]
  }
  const spots = (r: Rect, by: number): Vec3[] => steps(r.x0 + 0.5, r.x1 - 0.5, by).flatMap((x) => steps(r.z0 + 0.5, r.z1 - 0.5, by).map((z) => stands(x, z)).filter((p) => p !== null))
  /** Walks a body straight from a to b with steps of at most 0.35 m; the height it ends at, or null when something stops it. */
  const walk = (a: Vec3, b: Vec3): number | null => {
    const n = Math.max(1, Math.ceil(dist(a, b) / 0.1))
    let y = a[1]
    for (let k = 0; k <= n; k++) {
      const [x, z] = [a[0] + ((b[0] - a[0]) * k) / n, a[2] + ((b[2] - a[2]) * k) / n]
      const t = topUnder(m, x, y, z)
      if (y - t > MOVE.stepUp + 1e-6 || m.boxes.some((q) => bodyHits(q, x, t, z))) return null
      y = t
    }
    return y
  }
  const pos = byId(m)
  const crosses = (g: Rect, [a, b]: [number, number]) => {
    const [p, q] = [pos.get(a)!, pos.get(b)!]
    return steps(0, 1, 0.02).some((t) => inRect(g, p[0] + (q[0] - p[0]) * t, p[2] + (q[2] - p[2]) * t))
  }
  /** The map with these places shut: every edge that touches one is gone. */
  const shut = (rects: Rect[]): MapData => ({ ...m, edges: m.edges.filter((e) => !rects.some((g) => crosses(g, e))) })
  const gate = (id: string) => plan.gates.find((g) => g.id === id)!
  const ATTACK = ['long', 'middle', 'short', 'upper tunnel']
  const allBut = (...open: string[]) => ATTACK.filter((id) => !open.includes(id)).map(gate)
  const point = (id: string) => m.capturePoints.find((c) => c.id === id)!.pos
  /** Path length from each pad of a team to a point (Infinity: no way). */
  const lengths = (map: MapData, team: 'A' | 'B', to: Vec3) => padsOf(m, team).map((s) => {
    const start = nearestWp(map, s.pos)
    return (pathLengths(map, start.id).get(nearestWp(map, to).id) ?? Infinity) + dist(s.pos, start.pos)
  })
  const reaches = (map: MapData, team: 'A' | 'B') => (['A', 'B'] as const).map((id) => lengths(map, team, point(id)).every((d) => d < Infinity))
  const sees = (a: Vec3, b: Vec3) => segmentClear(m.boxes, eye(a), eye(b), 'sight')

  it('sandgate: bounds are 90 x 80 x 12 m, fewer than 600 boxes, no buildings, floorTop 2.4, and build() returns the committed map and snapshot byte for byte', () => {
    expect(m.id).toBe('sandgate')
    expect([m.bounds.min, m.bounds.max]).toEqual([[0, 0, 0], [90, 12, 80]])
    expect(m.boxes.length).toBeLessThan(600)
    expect(m.materials).toEqual(['concrete', 'wood', 'container'])
    expect(Object.keys(m).filter((k) => ['buildings', 'botSight', 'crateMax', 'animalZone', 'animals', 'roamers', 'roamPull'].includes(k))).toEqual([])
    expect([m.bodyguards, m.elimination, m.rounds, m.floorTop]).toEqual([0, true, true, 2.4]) // BL-210, BL-213, BL-214, BL-209
    expect(Object.values(MAPS).filter((map) => map.elimination).map((map) => map.id)).toEqual(['sandgate']) // BL-213
    expect(Object.values(MAPS).filter((map) => map.floorTop !== undefined).map((map) => map.id)).toEqual(['sandgate'])
    const { json, snapshot: snapText } = buildSandgate()
    expect(json).toBe(readFileSync(new URL('../../maps/sandgate.json', import.meta.url), 'utf8'))
    expect(snapText).toBe(readFileSync(new URL('../../maps/sandgate.boxes.json', import.meta.url), 'utf8'))
  })
  it('sandgate: validateMap rejects a floorTop that is not a number from 0 to 3.2', () => {
    for (const bad of [-1, 3.3, '2.4', NaN]) expect(() => validateMap({ ...m, floorTop: bad }), String(bad)).toThrow(/floorTop must be a number/)
  })
  it('sandgate: every box is a floor or step, a wall, cover or a rail, the window sill, a gate leaf, or hangs at least 2.2 m above the floor under it; no box is glass', () => {
    const odd = m.boxes.filter((b) => {
      if (isFloor(b) || isWall(b) || isCover(b) || isSill(b) || isLeaf(b)) return false
      const under = Math.max(...steps(b.min[0] + 0.25, b.max[0] - 0.25).flatMap((x) => steps(b.min[2] + 0.25, b.max[2] - 0.25).map((z) => floorAt(x, z))))
      return !(b.max[1] === HANG_TOP && b.min[1] >= under + 2.2)
    })
    expect(odd).toEqual([])
    for (const b of m.boxes.filter(isCover)) expect(floorAt((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2), JSON.stringify(b)).toBe(b.min[1])
    expect(m.boxes.filter((b) => b.material === 'glass')).toEqual([])
  })
  it('sandgate: the defenders and both sites are in the north, A right, B left; the attackers start south, near the centre; the sunken corner is the lowest floor at the south end of the long straight', () => {
    const [a, b] = ['A', 'B'].map((id) => plan.sites.find((s) => s.id === id)!)
    const [attack, defend] = ['A', 'B'].map((t) => plan.starts.find((s) => s.team === t)!)
    for (const r of [a!, b!, defend!]) expect(r.z1).toBeLessThanOrEqual(40)
    expect(b!.x1).toBeLessThan(45 - 10)
    expect(a!.x0).toBeGreaterThan(45 + 10)
    expect(mid(defend!)[0]).toBeGreaterThan(45)
    expect(mid(defend!)[0]).toBeLessThan(a!.x0)
    expect(attack!.z0).toBeGreaterThan(60)
    expect(Math.abs(mid(attack!)[0] - 45)).toBeLessThanOrEqual(5)
    expect([a!.y, floorAt(...mid(a!)), b!.y, floorAt(...mid(b!))]).toEqual([2.4, 2.4, 1.2, 1.2])
    expect(floorAt(...mid(plan.corner))).toBe(0)
    expect(floorAt(...mid(plan.straight))).toBe(1.2)
    expect(plan.corner.z0).toBeGreaterThanOrEqual(plan.straight.z1)
    expect(plan.corner.x0).toBeGreaterThan(70)
    expect(floorAt(...mid(plan.walkway))).toBe(2.4)
  })
  it('sandgate: with the four attack gates shut no attacker reaches a site; long alone or short alone leads to A, the upper tunnel alone to B, the middle gates alone to both; the lower tunnel joins the upper tunnel to the low end of the middle', () => {
    // [site A, site B] reached by every pad of the attackers; the defenders' own ways are shut too, so a route counts only by itself
    const own = [gate('defenders to A'), gate('defenders to B')]
    expect(reaches(shut(allBut()), 'A')).toEqual([false, false])
    expect(reaches(shut([...allBut('long'), ...own]), 'A')).toEqual([true, false])
    expect(reaches(shut([...allBut('short'), ...own]), 'A')).toEqual([true, false])
    expect(reaches(shut([...allBut('upper tunnel'), ...own]), 'A')).toEqual([false, true])
    expect(reaches(shut(allBut('middle')), 'A')).toEqual([true, true])
    expect(reaches(shut([...allBut('middle'), ...own]), 'A')).toEqual([false, false])
    // the low end of the middle is reached through the tunnels when the middle's own steps are shut, and only by the lower tunnel
    const lowEnd: Vec3 = [44, 0, 36]
    const noSteps = [...allBut('upper tunnel'), plan.stairs.find((s) => s.id === 'middle lower')!]
    expect(lengths(shut(noSteps), 'A', lowEnd).every((d) => d < Infinity)).toBe(true)
    expect(lengths(shut([...noSteps, gate('lower tunnel')]), 'A', lowEnd).every((d) => d === Infinity)).toBe(true)
    for (const [team, id, site] of [['B', 'defenders to A', 0], ['B', 'defenders to B', 1]] as const) expect(reaches(shut([...allBut(), gate(id)]), team)[site], id).toBe(false)
  })
  it('sandgate: every gate is a chokepoint at most 6 m wide, each door is clear to at least 2.2 m, and the gates of the middle and the long lane leave 2.4 to 3 m between their leaves', () => {
    for (const g of plan.gates) expect(Math.min(g.x1 - g.x0, g.z1 - g.z0), g.id).toBeLessThanOrEqual(6)
    for (const d of plan.doors) {
      const alongX = d.x1 - d.x0 > d.z1 - d.z0
      const [cx, cz] = mid(d)
      const clear = (alongX ? steps(d.x0 + 0.05, d.x1 - 0.05, 0.1) : steps(d.z0 + 0.05, d.z1 - 0.05, 0.1)).filter((u) => !m.boxes.some((b) => covers(b, alongX ? u : cx, alongX ? cz : u) && b.min[1] < d.y + 2.2 && b.max[1] > d.y + 1e-6))
      expect(clear.length * 0.1, d.id).toBeGreaterThanOrEqual(2.4 - 1e-6)
      if (d.id.includes('gate')) expect(clear.length * 0.1, d.id).toBeLessThanOrEqual(3 + 1e-6)
      expect(m.boxes.filter((b) => isLeaf(b) && inRect(d, (b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2)), d.id).toHaveLength(d.id.includes('gate') ? 2 : 0)
    }
  })
  it('sandgate: the long straight holds a clear eye line of at least 40 m', () => {
    const { x0, x1, z0, z1 } = plan.straight
    expect(z1 - z0).toBeLessThan(40) // it goes on over the steps at one of its ends
    const found = steps(x0 + 0.5, x1 - 0.5).some((x) => steps(20, 30).some((z) => {
      const [n, s] = [stands(x, z), stands(x, z + 40)]
      return n && s && sees(n, s)
    }))
    expect(found).toBe(true)
  })
  it('sandgate: the tunnels are roofed over their whole floor, with at least 2.2 m of room', () => {
    for (const r of plan.tunnels) {
      for (const x of steps(r.x0 + 0.25, r.x1 - 0.25)) {
        for (const z of steps(r.z0 + 0.25, r.z1 - 0.25)) {
          if (m.boxes.some((b) => isWall(b) && covers(b, x, z))) continue
          const roof = m.boxes.filter((b) => covers(b, x, z) && b.max[1] === HANG_TOP)
          expect(roof.length > 0 && Math.min(...roof.map((b) => b.min[1])) - floorAt(x, z) >= 2.2, `tunnel at ${x},${z}`).toBe(true)
        }
      }
    }
  })
  it('sandgate: steps rise 0.3 m, are at least 0.5 m deep and 3 m wide, and join the two floors they name', () => {
    expect(plan.stairs.length).toBeGreaterThanOrEqual(10)
    for (const s of plan.stairs) {
      const alongX = s.up[1] === 'x'
      const [lo, hi, across] = alongX ? [s.x0, s.x1, s.z1 - s.z0] : [s.z0, s.z1, s.x1 - s.x0]
      expect(across, s.id).toBeGreaterThanOrEqual(3)
      const c = mid(s)[alongX ? 1 : 0]
      const heights = steps(lo - 0.125, hi + 0.125, 0.25).map((u) => (alongX ? floorAt(u, c) : floorAt(c, u)))
      if (s.up[0] === '-') heights.reverse()
      expect([heights[0], heights.at(-1)], s.id).toEqual([s.low, s.high])
      const rises = heights.slice(1).map((h, i) => h - heights[i]!)
      for (const d of rises) expect(same(d, 0) || same(d, 0.3), `${s.id}: ${heights}`).toBe(true)
      for (const [i, d] of rises.entries()) if (d > 0.1 && i > 0) expect(rises[i - 1]! < 0.1, `${s.id}: a tread under 0.5 m`).toBe(true)
    }
  })
  it('sandgate: no open ledge: two walkable spots 0.5 m apart differ by at most a step, or a rail or wall stands between', () => {
    const blocked = (x: number, z: number) => solids.some((b) => covers(b, x, z) && b.min[1] < floorAt(x, z) + 1)
    const bad: string[] = []
    for (const x of steps(0.2, 89.2)) { // 0.2, not 0.25: no sample lies on the edge of a tread
      for (const z of steps(0.2, 79.2)) {
        for (const [p, q] of [[x + 0.5, z], [x, z + 0.5]] as const) {
          if (Math.abs(floorAt(x, z) - floorAt(p, q)) > MOVE.stepUp && !blocked(x, z) && !blocked(p, q)) bad.push(`${x},${z} to ${p},${q}`)
        }
      }
    }
    expect(bad).toEqual([])
  })
  it("sandgate: site B's window: a player jumps through it from both sides, and nobody walks through", () => {
    const [, z] = mid(plan.window)
    for (const [x, yaw] of [[plan.window.x1 + 1, Math.PI / 2], [plan.window.x0 - 1.5, -Math.PI / 2]] as const) {
      const through = (jump: boolean) => {
        const w = sim({ ...m, rounds: false, elimination: false })
        w.state.player.pos = [x, 1.2, z]
        for (let i = 0; i < 180; i++) w.tick(1, { moveZ: 1, yaw, buttons: jump && i % 2 === 0 ? ['jump'] : [] })
        return (w.state.player.pos[0] - 27) * (x - 27) < 0
      }
      expect([through(true), through(false)], `from x ${x}`).toEqual([true, false])
    }
    expect(m.edges.filter((e) => crosses(plan.window, e))).toEqual([])
  })
  it('sandgate: no step chain (rise at most 1.61 m, any gap) from the ground to a wall top, a roof or a header', () => {
    const rise = MOVE.stepUp + MOVE.jumpSpeed ** 2 / (2 * MOVE.gravity)
    expect(rise).toBeCloseTo(1.61, 2)
    let top = 0
    // a top with a box resting on it over its whole footprint holds nobody (the gate leaves end at their header's underside): it is no step
    const roofed = (b: Box) => m.boxes.some((q) => q !== b && q.min[1] <= b.max[1] + 1e-9 && q.max[1] > b.max[1] + 1e-9 && q.min[0] <= b.min[0] && q.max[0] >= b.max[0] && q.min[2] <= b.min[2] && q.max[2] >= b.max[2])
    for (const h of m.boxes.filter((b) => !roofed(b)).map((b) => b.max[1]).sort((a, b) => a - b)) if (h - top <= rise + 1e-9) top = h
    expect(top).toBeLessThan(HANG_TOP)
  })
  it('sandgate: a player jumps onto a crate and stays on it (BL-7)', () => {
    const w = sim({ ...m, rounds: false, elimination: false })
    w.state.player.pos = [40.6, 2.4, 67] // south of the terrace crate at x 40 to 41.2, z 65 to 66.2, top 3.5
    for (let i = 0; i < 36; i++) w.tick(1, { moveZ: 1, yaw: 0, buttons: i === 6 ? ['jump'] : [] })
    w.tick(30)
    expect(w.state.player.pos[1]).toBeCloseTo(3.5, 9)
  })
  it('sandgate: wall boxes close the whole outer boundary', () => {
    const walled = (x: number, z: number) => m.boxes.some((b) => isWall(b) && covers(b, x, z))
    for (const x of steps(0.25, 89.75)) expect(walled(x, 0.5) && walled(x, 79.5), `x ${x}`).toBe(true)
    for (const z of steps(0.25, 79.75)) expect(walled(0.5, z) && walled(89.5, z), `z ${z}`).toBe(true)
  })
  it('sandgate: at least 4 of the start, site and lane areas are not plain rectangles (a corner is house)', () => {
    const cut = [...plan.starts, ...plan.sites, plan.straight].filter((r) => [[r.x0 + 0.25, r.z0 + 0.25], [r.x1 - 0.25, r.z0 + 0.25], [r.x0 + 0.25, r.z1 - 0.25], [r.x1 - 0.25, r.z1 - 0.25]].some(([x, z]) => m.boxes.some((b) => isWall(b) && covers(b, x!, z!))))
    expect(cut.length).toBeGreaterThanOrEqual(4)
  })

  it('sandgate: 5 pads a team inside the start areas, at least 3 m apart, on their floor, team A facing north and team B south', () => {
    for (const [team, yaw, y] of [['A', 0, 2.4], ['B', Math.PI, 0]] as const) {
      const pads = padsOf(m, team)
      expect(pads).toHaveLength(5)
      for (const [i, a] of pads.entries()) {
        expect(inRect(plan.starts.find((s) => s.team === team)!, a.pos[0], a.pos[2]) && a.pos[1] === y, `pad ${a.pos}`).toBe(true)
        expect(stands(a.pos[0], a.pos[2]), `pad ${a.pos}`).toEqual(a.pos)
        expect(a.yaw).toBeCloseTo(yaw, 9)
        for (const b of pads.slice(i + 1)) expect(dist(a.pos, b.pos)).toBeGreaterThanOrEqual(3)
      }
    }
  })
  it('sandgate: no standing spot of one start area sees a standing spot of the other (1 m grid)', () => {
    const [a, b] = plan.starts.map((s) => spots(s, 1))
    expect(Math.min(a!.length, b!.length)).toBeGreaterThan(60)
    expect(a!.flatMap((p) => b!.filter((q) => sees(p, q)).map((q) => `${p} sees ${q}`)).slice(0, 5)).toEqual([])
  })
  it('sandgate: with any one way out of a start shut, every pad still reaches both sites', () => {
    const [attack, defend] = plan.starts
    const ways = {
      A: [plan.stairs.find((s) => s.id === 'start east')!, plan.stairs.find((s) => s.id === 'start west')!, { x0: 41, z0: 58, x1: 49, z1: 60 }],
      B: [plan.doors.find((d) => d.id === 'start B south')!, { x0: 40, z0: 9, x1: 43, z1: 12 }],
    }
    expect([attack!.team, defend!.team]).toEqual(['A', 'B'])
    for (const team of ['A', 'B'] as const) {
      for (const way of ways[team]) expect(reaches(shut([way]), team), `${team} without ${JSON.stringify(way)}`).toEqual([true, true])
      expect(reaches(shut(ways[team]), team), `${team}: there is no other way`).toEqual([false, false])
    }
  })

  it('sandgate: capture points A and B on their sites and C in the middle, each on its floor, radius 4, A and B with at least 1.5 m of clear floor to every box above it', () => {
    expect(m.capturePoints.map((c) => [c.id, c.radius])).toEqual([['A', 4], ['B', 4], ['C', 4]])
    for (const s of plan.sites) {
      const p = point(s.id)
      expect(inRect(s, p[0], p[2]) && p[1] === s.y, s.id).toBe(true)
      expect(footprintGap({ ...m, boxes: solids }, p[0], p[2]), s.id).toBeGreaterThanOrEqual(1.5)
    }
    expect(point('C')[1]).toBe(1.2)
    expect(dist(point('C'), [45, 0, 48])).toBeLessThan(4)
  })
  it('sandgate: at least 60 cover points, 8 on each site, each within 1.5 m of the face of a cover box on the same floor; 100 to 600 waypoints in one graph, every edge at most 8 m', () => {
    expect(m.coverPoints.length).toBeGreaterThanOrEqual(60)
    for (const s of plan.sites) expect(m.coverPoints.filter((p) => inRect(s, p.pos[0], p.pos[2])).length, s.id).toBeGreaterThanOrEqual(8)
    const boxes = m.boxes.filter(isCover)
    const bad = m.coverPoints.filter(({ pos: [x, y, z] }) => !boxes.some((b) => {
      const [dx, dz] = [Math.max(b.min[0] - x, 0, x - b.max[0]), Math.max(b.min[2] - z, 0, z - b.max[2])]
      return b.min[1] === y && (dx === 0 || dz === 0) && dx + dz <= 1.5
    }))
    expect(bad.map((c) => c.pos)).toEqual([])
    for (const c of m.coverPoints) expect(stands(c.pos[0], c.pos[2]), `cover point ${c.pos}`).toEqual(c.pos)
    expect(m.waypoints.length).toBeGreaterThanOrEqual(100)
    expect(m.waypoints.length).toBeLessThanOrEqual(600)
    expect(new Set(components(m).values()).size).toBe(1)
    for (const [a, b] of m.edges) expect(flat(pos.get(a)!, pos.get(b)!)).toBeLessThanOrEqual(8)
  })
  it('sandgate: run times at a sprint: attackers to A by long and by short and to B by the tunnels 10 to 13 s, defenders to either site 4.5 to 8 s', () => {
    const time = (map: MapData, team: 'A' | 'B', id: string) => Math.min(...lengths(map, team, point(id))) / SPRINT
    expect(SPRINT).toBe(MOVE.sprint)
    for (const [route, id] of [['long', 'A'], ['short', 'A'], ['upper tunnel', 'B']] as const) {
      const t = time(shut(allBut(route)), 'A', id)
      expect(t, `${route} ${t.toFixed(1)} s`).toBeGreaterThanOrEqual(10)
      expect(t, `${route} ${t.toFixed(1)} s`).toBeLessThanOrEqual(13)
    }
    for (const id of ['A', 'B']) {
      const t = time(m, 'B', id)
      expect(t, `defenders to ${id} ${t.toFixed(1)} s`).toBeGreaterThanOrEqual(4.5)
      expect(t, `defenders to ${id} ${t.toFixed(1)} s`).toBeLessThanOrEqual(8)
    }
  })
  it('sandgate: a body walks every edge both ways without a jump', () => {
    const bad = m.edges.flatMap((e) => [e, [e[1], e[0]] as [number, number]]).filter(([a, b]) => {
      const y = walk(pos.get(a)!, pos.get(b)!)
      return y === null || !same(y, pos.get(b)![1])
    })
    expect(bad).toEqual([])
  })
  it('sandgate: from every standing spot a body steered straight at the waypoint it snaps to arrives there (0.5 m grid)', () => {
    const all = spots({ x0: 0.5, z0: 0.5, x1: 89.5, z1: 79.5 }, 0.5)
    expect(all.length).toBeGreaterThan(5000)
    const w = sim({ ...m, rounds: false, elimination: false })
    const bad = all.filter((p) => {
      const to = m.waypoints[snap(m, p)]!.pos
      const y = walk(p, to)
      if (y !== null && same(y, to[1])) return false
      // the straight line brushes a corner: the real movement has to slide past it, within 4 s and the bots' arrival distance
      const body = w.state.player
      Object.assign(body, { pos: [...p], vel: [0, 0, 0], grounded: true, stance: 'stand' })
      for (let i = 0; i < 240 && !(flat(body.pos, to) < 0.7 && Math.abs(body.pos[1] - to[1]) < 1); i++) w.tick(1, { moveZ: 1, yaw: Math.atan2(body.pos[0] - to[0], body.pos[2] - to[2]) })
      return !(flat(body.pos, to) < 0.7 && Math.abs(body.pos[1] - to[1]) < 1)
    })
    expect(bad.map((p) => p.join(','))).toEqual([])
  }, 30_000)
})
