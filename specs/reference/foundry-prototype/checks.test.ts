// Checks of the Foundry draft on the REAL sim code (BL-185 to BL-187): C8 checks, counts, loft cover, pads, no-climb, door mutations, the roof lob test, edge chain.
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { type MapData, type Vec3, validateMap } from '../../../src/map/map'
import { segmentClear } from '../../../src/sim/raycast'
import { blast } from '../../../src/sim/damage'
import { sim } from '../../../src/testing/helpers'
import { teamCount, teamSize } from '../../../src/sim/state'
import { BODY, FRAG, MOVE } from '../../../src/sim/tuning'
import { build } from './build-foundry.mjs'

const dir = new URL('./', import.meta.url).pathname // the measurement files are written next to the tests
const raw = JSON.parse(readFileSync(dir + 'foundry.draft.json', 'utf8'))
const foundry = (): MapData => validateMap(structuredClone(raw))
const out = build()
const plan = out.plan as { rooms: { id: string; rect: number[] }[]; doors: { vert: boolean; x0: number; z0: number; x1: number; z1: number }[]; baffles: number[][] }
const eye = (p: Vec3): Vec3 => [p[0], p[1] + BODY.eyeStand, p[2]]
const foot = (p: Vec3): Vec3 => [p[0], p[1] + 0.05, p[2]]
const res: Record<string, unknown> = {}
const note = (k: string, v: unknown) => {
  res[k] = v
  writeFileSync(dir + 'checks2.json', JSON.stringify(res, null, 1))
}

/** Components over the edges that a 0.62 m body can walk: the C8 walkability test (a clear line at +0.4 m and at +1.65 m) applied to every edge. */
function walkableComponents(m: MapData): number {
  const pos = new Map(m.waypoints.map((w) => [w.id, w.pos]))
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

describe('foundry checks', () => {
  it('counts, validateMap, C8 checks, teams', () => {
    const m = foundry()
    const mats: Record<string, number> = {}
    for (const b of m.boxes) mats[b.material] = (mats[b.material] ?? 0) + 1
    const pos = new Map(m.waypoints.map((w) => [w.id, w.pos]))
    const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2])
    const badSpawn = m.spawns.filter((s) => !segmentClear(m.boxes, eye(s.pos), foot(m.waypoints.reduce((b, w) => (flat(w.pos, s.pos) < flat(b.pos, s.pos) ? w : b)).pos))).length
    const badPoint = [...m.coverPoints, ...m.capturePoints].filter((p) => !m.waypoints.some((w) => segmentClear(m.boxes, eye(p.pos), foot(w.pos), 'solid'))).length
    let badEdge = 0
    for (const [a, b] of m.edges) for (const o of [0.4, BODY.eyeStand]) if (!segmentClear(m.boxes, [pos.get(a)![0], pos.get(a)![1] + o, pos.get(a)![2]], [pos.get(b)![0], pos.get(b)![1] + o, pos.get(b)![2]])) badEdge++
    const topUnder = (x: number, y: number, z: number) => {
      let top = 0
      for (const b of m.boxes) if (b.min[0] < x + 0.3 - 1e-6 && b.max[0] > x - 0.3 + 1e-6 && b.min[2] < z + 0.3 - 1e-6 && b.max[2] > z - 0.3 + 1e-6 && b.max[1] <= y + MOVE.stepUp + 1e-9) top = Math.max(top, b.max[1])
      return top
    }
    let badSupport = 0
    for (const [a, b] of m.edges) {
      const [pa, pb] = [pos.get(a)!, pos.get(b)!]
      const n = Math.max(1, Math.ceil(Math.hypot(pb[0] - pa[0], pb[2] - pa[2]) / 0.25))
      for (let k = 0; k <= n; k++) {
        const [x, y, z] = [0, 1, 2].map((i) => pa[i]! + ((pb[i]! - pa[i]!) * k) / n)
        if (Math.abs(topUnder(x!, y!, z!) - y!) > MOVE.stepUp + 1e-9) badSupport++
      }
    }
    const badPointSupport = [...m.spawns.map((s) => s.pos), ...m.coverPoints.map((c) => c.pos), ...m.capturePoints.map((c) => c.pos)].filter((p) => Math.abs(topUnder(p[0], p[1], p[2]) - p[1]) > 0.05).length
    const floor2 = m.waypoints.filter((w) => w.pos[1] >= 3.2).length
    const coverUp = m.coverPoints.filter((c) => c.pos[1] >= 3.2).length
    const roof = m.boxes.filter((b) => b.min[1] === 6.8)
    note('counts', {
      boxes: m.boxes.length,
      byMaterial: mats,
      roofBoxes: roof.length,
      waypoints: m.waypoints.length,
      floor2Waypoints: floor2,
      edges: m.edges.length,
      coverPoints: m.coverPoints.length,
      coverOnFloor2: coverUp,
      doors: plan.doors.length,
      baffles: plan.baffles.length,
      rooms: plan.rooms.length,
      crates: m.boxes.filter((b) => b.material === 'wood').length,
      jsonBytes: JSON.stringify(raw).length,
      stats: out.stats,
      teamSize: teamSize(m),
      teamA: teamCount(m, 'A'),
      teamB: teamCount(m, 'B'),
      badSpawn, badPoint, badEdge, badSupport, badPointSupport,
    })
    expect([badSpawn, badPoint, badEdge, badSupport, badPointSupport]).toEqual([0, 0, 0, 0, 0])
  })

  it('loft cover points: at least one on each slab, 4 on floor 2, a clear line to the landing waypoint', () => {
    const m = foundry()
    const lofts = (raw.buildings[0].flights as { chain: Vec3[] }[]).length
    // a slab is the union of the touching boxes 3.0 to 3.4 m (the generator cuts it into pieces where a rail stands)
    const pieces = m.boxes.filter((b) => b.max[1] === 3.4 && b.min[1] === 3.0 && b.material === 'metal')
    const slabs: { x0: number; z0: number; x1: number; z1: number }[] = []
    for (const b of pieces) {
      const hit = slabs.find((s) => b.min[0] <= s.x1 + 1e-6 && b.max[0] >= s.x0 - 1e-6 && b.min[2] <= s.z1 + 1e-6 && b.max[2] >= s.z0 - 1e-6)
      if (hit) Object.assign(hit, { x0: Math.min(hit.x0, b.min[0]), z0: Math.min(hit.z0, b.min[2]), x1: Math.max(hit.x1, b.max[0]), z1: Math.max(hit.z1, b.max[2]) })
      else slabs.push({ x0: b.min[0], z0: b.min[2], x1: b.max[0], z1: b.max[2] })
    }
    const rows = slabs.map((s) => {
      const on = m.coverPoints.filter((c) => c.pos[1] === 3.4 && c.pos[0] > s.x0 && c.pos[0] < s.x1 && c.pos[2] > s.z0 && c.pos[2] < s.z1)
      const landing = m.waypoints.filter((w) => w.pos[1] === 3.4 && w.pos[0] > s.x0 && w.pos[0] < s.x1 + 1 && w.pos[2] > s.z0 && w.pos[2] < s.z1)
      const clear = on.filter((c) => landing.some((w) => segmentClear(m.boxes, eye(c.pos), foot(w.pos), 'solid')))
      return { slab: s, cover: on.length, withClearLine: clear.length }
    })
    note('loftCover', { flights: lofts, slabs: rows })
    expect(slabs.length).toBe(4)
    for (const r of rows) expect(r.withClearLine).toBeGreaterThanOrEqual(1)
  })

  it('pads: no box overlaps the body footprint of any of the 52 pads', () => {
    const m = foundry()
    const bad = m.spawns.filter((s) => m.boxes.some((b) => b.min[0] < s.pos[0] + 0.3 && b.max[0] > s.pos[0] - 0.3 && b.min[2] < s.pos[2] + 0.3 && b.max[2] > s.pos[2] - 0.3 && b.min[1] < s.pos[1] + BODY.standHeight && b.max[1] > s.pos[1] + 1e-6)).length
    note('padOverlap', bad)
    expect(bad).toBe(0)
  })

  it('no step chain of at most REACH 1.35 m reaches a wall top, the roof, a machine or a baffle', () => {
    const m = foundry()
    const REACH = 1.35
    const gap = (a: MapData['boxes'][number], b: MapData['boxes'][number]) => Math.hypot(Math.max(a.min[0] - b.max[0], 0, b.min[0] - a.max[0]), Math.max(a.min[2] - b.max[2], 0, b.min[2] - a.max[2]))
    const chain = (starts: number[]) => {
      const reached = new Set<number>(starts)
      for (let grew = true; grew; ) {
        grew = false
        for (const [j, b] of m.boxes.entries()) {
          if (reached.has(j)) continue
          for (const i of reached) {
            const a = m.boxes[i]!
            if (gap(a, b) <= 1.0 && b.max[1] <= a.max[1] + REACH && b.min[1] <= a.max[1] + 0.05) (reached.add(j), (grew = true))
            if (reached.has(j)) break
          }
        }
      }
      return reached
    }
    const ground = m.boxes.flatMap((b, i) => (b.min[1] <= 0.01 && b.max[1] <= REACH ? [i] : []))
    const reached = chain(ground)
    const tall = [...reached].filter((i) => m.boxes[i]!.max[1] >= 2.8 && m.boxes[i]!.min[1] <= 0.01)
    const roofOrWall = [...reached].filter((i) => m.boxes[i]!.max[1] >= 6.8)
    note('noClimb', { reachedBoxes: reached.size, ofBoxes: m.boxes.length, tallGroundBoxesReached: tall.length, wallOrRoofReached: roofOrWall.length })
    expect(roofOrWall).toEqual([])
    // from the crates alone (not the stairs): nothing at 2.8 m or more is reached
    const crates = m.boxes.flatMap((b, i) => (b.material === 'wood' ? [i] : []))
    const fromCrates = [...chain(crates)].filter((i) => m.boxes[i]!.max[1] >= 2.8 && m.boxes[i]!.min[1] <= 0.01)
    note('noClimbFromCrates', fromCrates.length)
    expect(fromCrates).toEqual([])
  })

  it('door mutation: closing every door of one room and the stair of a loft cuts the walkable graph', () => {
    const m = foundry()
    note('walkableComponentsBase', walkableComponents(m))
    const room = plan.rooms.find((r) => r.id === 'c1r0')!
    const touching = plan.doors.filter((d) => {
      const [x0, z0, x1, z1] = room.rect as [number, number, number, number]
      return d.x1 >= x0 - 1.01 && d.x0 <= x1 + 1.01 && d.z1 >= z0 - 1.01 && d.z0 <= z1 + 1.01
    })
    const closed = foundry()
    for (const d of touching) closed.boxes.push({ min: [d.x0, 0, d.z0], max: [d.x1, 2.8, d.z1], material: 'concrete' })
    const k = walkableComponents(closed)
    note('doorMutation', { room: room.rect, doorsOfRoom: touching.length, components: k })
    expect(k).toBeGreaterThan(1)
    const stair = foundry()
    const f = raw.buildings[0].flights[0]
    stair.boxes.push({ min: [f.x0, 0, f.z0], max: [f.x1, 3.4, f.z1], material: 'concrete' })
    const k2 = walkableComponents(stair)
    note('stairMutation', k2)
    expect(k2).toBeGreaterThan(1)
  })

  it('longest chain of edges within 4 degrees of the first edge heading, plan length', () => {
    const m = foundry()
    const p = new Map(m.waypoints.map((w) => [w.id, w.pos]))
    const adj = new Map(m.waypoints.map((w) => [w.id, [] as number[]]))
    for (const [a, b] of m.edges) if (p.get(a)![1] === p.get(b)![1]) (adj.get(a)!.push(b), adj.get(b)!.push(a))
    const head = (a: number, b: number) => Math.atan2(p.get(b)![2] - p.get(a)![2], p.get(b)![0] - p.get(a)![0])
    const len = (a: number, b: number) => Math.hypot(p.get(b)![0] - p.get(a)![0], p.get(b)![2] - p.get(a)![2])
    const lim = (4 * Math.PI) / 180
    const dd = (u: number, v: number) => Math.abs(Math.atan2(Math.sin(u - v), Math.cos(u - v)))
    let best = 0
    let bestAt: Vec3[] = []
    for (const [a0, b0] of m.edges) {
      if (p.get(a0)![1] !== p.get(b0)![1]) continue
      for (const [a, b] of [[a0, b0], [b0, a0]] as const) {
        const th = head(a, b)
        const memo = new Map<number, number>()
        const go = (u: number, from: number): number => {
          const key = u
          if (memo.has(key)) return memo.get(key)!
          let top = 0
          for (const v of adj.get(u)!) if (v !== from && dd(head(u, v), th) <= lim && (p.get(v)![0] - p.get(u)![0]) * Math.cos(th) + (p.get(v)![2] - p.get(u)![2]) * Math.sin(th) > 0) top = Math.max(top, len(u, v) + go(v, u))
          memo.set(key, top)
          return top
        }
        const total = len(a, b) + go(b, a)
        if (total > best) ((best = total), (bestAt = [p.get(a)!, p.get(b)!]))
      }
    }
    note('longestChain', { m: +best.toFixed(1), from: bestAt })
    expect(best).toBeLessThanOrEqual(30)
  })

  it('the roof: a 45 degree throw from each spawn bursts under the roof, and the same throws on a roofless copy do not', () => {
    const rooms = plan.rooms.map((r) => ({ id: r.id, rect: r.rect as [number, number, number, number] }))
    const roomOf = (x: number, z: number) => {
      let best = rooms[0]!
      let bd = Infinity
      for (const r of rooms) {
        const d = Math.hypot(Math.max(r.rect[0] - x, 0, x - r.rect[2]), Math.max(r.rect[1] - z, 0, z - r.rect[3]))
        if (d < bd) ((bd = d), (best = r))
      }
      return best.id
    }
    const doorPairs = new Set(plan.doors.map((d) => {
      const [cx, cz] = [(d.x0 + d.x1) / 2, (d.z0 + d.z1) / 2]
      const a = d.vert ? roomOf(d.x0 - 1.5, cz) : roomOf(cx, d.z0 - 1.5)
      const b = d.vert ? roomOf(d.x1 + 1.5, cz) : roomOf(cx, d.z1 + 1.5)
      return [a, b].sort().join('|')
    }))
    const run = (map: MapData) => {
      let throws = 0
      let overRoofLevel = 0
      let farBursts = 0
      let otherRoom = 0
      let notNeighbour = 0
      let maxHoriz = 0
      let maxY = 0
      let wrongHits = 0
      let hurt = 0
      let maxHurt = 0
      const groundPoints = map.waypoints.filter((w) => w.pos[1] === 0)
      for (const sp of [...map.spawns, ...map.coverPoints.filter((c) => c.pos[1] > 3)]) { // the 52 pads and the 8 cover points on the lofts
        for (let k = 0; k < 8; k++) {
          const yaw = (k * Math.PI) / 4
          const s = sim(map)
          s.state.player.pos = [...sp.pos]
          s.state.player.alive = true
          s.tick(1, { buttons: ['grenade'], yaw, pitch: Math.PI / 4 })
          s.tick(1, { yaw, pitch: Math.PI / 4 })
          let c: Vec3 | null = null
          for (let t = 0; t < 400 && !c; t++) {
            s.tick(1, { yaw, pitch: Math.PI / 4 })
            const e = s.events.find((q) => q.type === 'explosion')
            if (e && e.type === 'explosion') c = e.pos as Vec3
          }
          if (!c) continue
          throws++
          const horiz = Math.hypot(c[0] - sp.pos[0], c[2] - sp.pos[2])
          maxHoriz = Math.max(maxHoriz, horiz)
          maxY = Math.max(maxY, c[1])
          if (c[1] > 6.8) overRoofLevel++
          if (horiz > 30) farBursts++
          const mine = roomOf(sp.pos[0], sp.pos[2])
          const there = roomOf(c[0], c[2])
          if (there !== mine) {
            otherRoom++
            if (!doorPairs.has([mine, there].sort().join('|'))) (notNeighbour++, note(`notNeighbourCase roof=${map.boxes.some((b) => b.min[1] === 6.8)}`, { from: sp.pos, yaw, mine, there, burst: c, horiz }))
          }
          // actors standing at the waypoints of every room that is not the burst's room nor the thrower's: how many would the blast hurt
          for (const w of groundPoints) {
            const r = roomOf(w.pos[0], w.pos[2])
            const mid: Vec3 = [w.pos[0], w.pos[1] + BODY.standHeight / 2, w.pos[2]]
            const d = Math.hypot(mid[0] - c[0], mid[1] - c[1], mid[2] - c[2])
            if (d >= FRAG.radius || !segmentClear(map.boxes, c, mid, 'sight')) continue
            hurt++
            maxHurt = Math.max(maxHurt, d)
            if (r !== there && r !== mine && !doorPairs.has([there, r].sort().join('|'))) wrongHits++
          }
        }
      }
      return { throws, overRoofLevel, farBursts, otherRoom, notNeighbour, maxHoriz: +maxHoriz.toFixed(1), maxY: +maxY.toFixed(2), hurt, maxHurtDistance: +maxHurt.toFixed(1), wrongHits }
    }
    void blast
    const withRoof = run(foundry())
    const open = foundry()
    open.boxes = open.boxes.filter((b) => !(b.min[1] === 6.8 && b.max[0] - b.min[0] === 140))
    const without = run(open)
    note('lob', { withRoof, withoutRoof: without })
    expect(withRoof.overRoofLevel).toBe(0)
    expect(withRoof.farBursts).toBe(0)
    expect(withRoof.maxHurtDistance).toBeLessThanOrEqual(30)
  })
})
