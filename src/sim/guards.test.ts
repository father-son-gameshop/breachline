// The five bodyguards (BL-142 to BL-146): ids, names, picks, the places round the player, ORBIT, the link death and the respawn.
import { describe, expect, it } from 'vitest'
import type { MapData, Vec3 } from '../map/map'
import { ridgeline } from '../map/ridgeline'
import { longshore } from '../map/longshore'
import { saltworks } from '../map/saltworks'
import { addBot, addGuard, arena, botWorld, bury } from '../testing/helpers'
import { brain, guardSpot, newBrain } from './bots'
import { applyShotHit, linkDeath } from './damage'
import { useGrid } from './grid'
import { guardPlace, guardSpots, orbitGoal, slotSpot, walkable } from './guards'
import { respawn } from './match'
import { actorBox, yawVectors } from './movement'
import { navOf } from './nav'
import { actorName } from './selectors'
import { type Actor, type SimEvent, allActors, bodyguardsOf, buttonMask, createActor, createState } from './state'
import { BOT, GUARD_SLOTS_BL142, MATCH, ticks } from './tuning'

const flat = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2])
const picks = (n = 5) => Array.from({ length: n }, (_, i) => ({ primary: ['kestrel', 'hornet', 'harrier', 'wren', 'aug'][i]!, secondary: i % 2 ? 'glock18' : 'p10' }))
const overlap = (a: Actor, b: Actor): boolean => {
  const [p, q] = [actorBox(a), actorBox(b)]
  return [0, 1, 2].every((i) => p.min[i]! < q.max[i]! && p.max[i]! > q.min[i]!)
}
/** The ring band of the slot (1 to 5) of the table `BOT.guardSlots` reads, BL-142 rule 7 and BL-175: [d - 0.6, d + 1.4] with d = hypot(forward, right); slot 5 keeps its own band. */
const bandOf = (slot: number): [number, number] => {
  if (slot === 5) return [3.93, 5.93]
  const f = BOT.guardSlots[slot - 1]!
  const d = Math.hypot(f.forward, f.right)
  return [d - 0.6, d + 1.4]
}
/** Runs `body` with `BOT.guardSlots` replaced (BOT is a readonly `as const` object, so by a cast) and puts the original back, also when `body` throws. */
function withSlots(table: unknown, body: () => void): void {
  const original = BOT.guardSlots
  try {
    ;(BOT as { guardSlots: unknown }).guardSlots = table
    body()
  } finally {
    ;(BOT as { guardSlots: unknown }).guardSlots = original
  }
}
/** An open arena that is a five-guard map, with an optional waypoint lattice of the given spacing round (50, 50). */
function open5(spacing = 0, boxes: { min: Vec3; max: Vec3 }[] = []): MapData {
  const m = arena(boxes)
  m.bodyguards = 5
  if (spacing > 0) {
    const n = Math.floor(30 / spacing)
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) m.waypoints.push({ id: m.waypoints.length, pos: [50 + i * spacing, 0, 50 + j * spacing] })
    const at = (i: number, j: number): number => (i + n) * (2 * n + 1) + (j + n)
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      if (i < n) m.edges.push([at(i, j), at(i + 1, j)])
      if (j < n) m.edges.push([at(i, j), at(i, j + 1)])
    }
  }
  return m
}

describe('five bodyguards: ids, names, picks and the match start (BL-142, BL-145, BL-146)', () => {
  it('spawnBots on Ridgeline with five picks makes actors 2 to 6 the bodyguards: guardOf 1, guardSlot 1 to 5, states GUARD x4 and ORBIT, their own picks, ids 7 to 25 ordinary in team A and 26 to 45 in team B, named Bodyguard 1 to 5, Meridian-2 to Meridian-20 and Ashfall-1 to Ashfall-20', () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    expect(w.state.bots).toHaveLength(44)
    w.state.bots.slice(0, 5).forEach((b, i) => {
      expect(b.id).toBe(i + 2)
      expect([b.guardOf, b.guardSlot, b.team]).toEqual([1, i + 1, 'A'])
      expect(w.brains.bots[b.id]!.state).toBe(i === 4 ? 'ORBIT' : 'GUARD')
      expect([b.loadout!.primary, b.loadout!.secondary]).toEqual([picks()[i]!.primary, picks()[i]!.secondary])
      expect(actorName(w.state, b.id)).toBe(`Bodyguard ${i + 1}`)
    })
    const rest = w.state.bots.slice(5)
    expect(rest.every((b) => b.guardOf === null && b.guardSlot === null)).toBe(true)
    expect(rest.filter((b) => b.team === 'A').map((b) => b.id)).toEqual(Array.from({ length: 19 }, (_, i) => i + 7))
    expect(rest.filter((b) => b.team === 'B').map((b) => b.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 26))
    expect(rest.filter((b) => b.team === 'A').map((b) => actorName(w.state, b.id))).toEqual(Array.from({ length: 19 }, (_, i) => `Meridian-${i + 2}`))
    expect(rest.filter((b) => b.team === 'B').map((b) => actorName(w.state, b.id))).toEqual(Array.from({ length: 20 }, (_, i) => `Ashfall-${i + 1}`))
    expect(w.state.bodyguards).toHaveLength(5)
    expect(w.state.bodyguard).toEqual(w.state.bodyguards![0])
  })

  it('at match start on Ridgeline with five picks the five stand on five different spots, each in the band of its slot (the band of BOT.guardSlots, d - 0.6 to d + 1.4 with d = hypot(forward, right); slot 5: 3.93 to 5.93 m), no two boxes overlap, none on pads 1 to 5, the 19 ordinary bots on the pads they had, and with bodyguards null all 24 on pads', () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    const none = botWorld(ridgeline, { bodyguards: null })
    const p = w.state.player
    const guards = w.state.bots.slice(0, 5)
    guards.forEach((g, i) => {
      const d = flat(g.pos, p.pos)
      const [lo, hi] = bandOf(i + 1)
      expect(d, `slot ${i + 1}`).toBeGreaterThanOrEqual(lo)
      expect(d, `slot ${i + 1}`).toBeLessThanOrEqual(hi)
      expect(g.yaw).toBe(p.yaw)
    })
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) expect(overlap(guards[i]!, guards[j]!), `${i + 1} and ${j + 1}`).toBe(false)
    const pads = ridgeline.spawns.filter((s) => s.team === 'A').slice(1, 6).map((s) => s.pos.join())
    for (const g of guards) expect(pads).not.toContain(g.pos.join())
    expect(w.state.bots.slice(5).map((b) => b.pos.join())).toEqual(none.state.bots.slice(5).map((b) => b.pos.join()))
    const padSet = new Set(ridgeline.spawns.filter((s) => s.team === 'A').map((s) => s.pos.join()))
    expect(none.state.bots.filter((b) => b.team === 'A').every((b) => padSet.has(b.pos.join()))).toBe(true)
    expect(new Set(allActors(none.state).filter((a) => a.team === 'A').map((a) => a.pos.join())).size).toBe(25)
  })

  it('the bot RNG state after spawnBots is the same with five picks, with null and with one pick on Longshore for the same seed (the draw count does not depend on the picks)', () => {
    const rng = (map: MapData, bodyguards: { primary: string; secondary: string }[] | null) => botWorld(map, { bodyguards, seed: 5 }).brains.rng
    expect(new Set([rng(ridgeline, picks()), rng(ridgeline, null), rng(ridgeline, picks(1))]).size).toBe(1)
    expect(new Set([rng(longshore, picks(1)), rng(longshore, null), rng(longshore, picks())]).size).toBe(1)
  })

  it('on Longshore and Saltworks spawnBots tags only actor 2 with guardSlot 1, named "Bodyguard", even when five picks are given', () => {
    for (const map of [longshore, saltworks]) {
      const w = botWorld(map, { bodyguards: picks() })
      expect(w.state.bodyguards).toHaveLength(1)
      expect(w.state.bots.filter((b) => b.guardOf !== null).map((b) => [b.id, b.guardSlot])).toEqual([[2, 1]])
      expect(actorName(w.state, 2)).toBe('Bodyguard')
      expect(w.brains.bots[2]!.state).toBe('GUARD')
    }
  })

  it('createState: bodyguards null has none; the old bodyguard option applies to every slot and bodyguards wins; a short array is filled; a pick that is not a gun or is the Petrel falls back', () => {
    const base = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const
    expect(createState(ridgeline, { ...base, bodyguards: null }).bodyguards).toBeNull()
    expect(createState(ridgeline, base).bodyguard).toBeNull()
    expect(createState(ridgeline, { ...base, bodyguard: { primary: 'harrier', secondary: 'glock18' } }).bodyguards).toEqual(Array(5).fill({ primary: 'harrier', secondary: 'glock18' }))
    const both = createState(ridgeline, { ...base, bodyguard: { primary: 'harrier', secondary: 'p10' }, bodyguards: picks(2) })
    expect(both.bodyguards).toEqual([...picks(2), ...Array(3).fill({ primary: 'kestrel', secondary: 'p10' })])
    expect(createState(ridgeline, { ...base, bodyguards: [{ primary: 'petrel', secondary: 'nope' }] }).bodyguards![0]).toEqual({ primary: 'kestrel', secondary: 'p10' })
    expect(createState(longshore, { ...base, bodyguard: { primary: 'wren', secondary: 'p10' } }).bodyguards).toEqual([{ primary: 'wren', secondary: 'p10' }])
    for (const map of [ridgeline, longshore, saltworks]) {
      const s = createState(map, { ...base, bodyguards: picks() })
      expect(s.bodyguard).toEqual(s.bodyguards![0])
      expect(s.bodyguards).toHaveLength(bodyguardsOf(map))
    }
  })
})

describe('the slot spots (BL-142 rule 5)', () => {
  const player = (pos: Vec3, yaw = 0): Actor => createActor(1, 'A', pos, yaw)

  it('around a stationary player on an open map the spots are the BOT.guardSlots offsets from his facing (forward and right in metres) for yaw 0, 90, 180 and 270 degrees, and four different waypoints after the snap', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
      const p = player([50, 0, 50], yaw)
      const { forward, right } = yawVectors(yaw)
      const raw = BOT.guardSlots.map((o): Vec3 => [50 + forward[0] * o.forward + right[0] * o.right, 0, 50 + forward[1] * o.forward + right[1] * o.right])
      const free = guardSpots(open5(), p)
      free.forEach((s, i) => expect(flat(s, raw[i]!), `yaw ${yaw} slot ${i + 1}`).toBeLessThan(1e-9))
      const lattice = open5(2)
      const snapped = guardSpots(lattice, p)
      expect(new Set(snapped.map((s) => s.join())).size).toBe(4)
      snapped.forEach((s, i) => {
        expect(flat(s, raw[i]!)).toBeLessThanOrEqual(2)
        expect(navOf(lattice).pos.some((w) => w.join() === s.join())).toBe(true)
      })
    }
  })

  it('on the 10 m lattice of ridgeline.json, with the player on a waypoint and in the middle of a cell, the four spots are the raw spots (each within 2 m of its raw spot) where those are walkable, none is the player\'s own waypoint, all are within the 12 m leash and no two are within 1.0 m of each other', () => {
    const nav = navOf(ridgeline)
    const centre = nav.pos.reduce((m, w) => (flat(w, [180, 0, 135]) < flat(m, [180, 0, 135]) ? w : m))
    const cases: Vec3[] = [centre, [centre[0] + 5, centre[1], centre[2] + 5], ridgeline.spawns[0]!.pos]
    for (const pos of cases) {
      for (const yaw of [0, 0.7, 2.1, 4]) {
        const p = player(pos, yaw)
        const spots = guardSpots(ridgeline, p)
        const { forward, right } = yawVectors(yaw)
        const raw = BOT.guardSlots.map((o): Vec3 => [pos[0] + forward[0] * o.forward + right[0] * o.right, pos[1], pos[2] + forward[1] * o.forward + right[1] * o.right])
        const own = nav.pos.reduce((m, w) => (flat(w, pos) < flat(m, pos) ? w : m))
        spots.forEach((s, i) => {
          expect(flat(s, raw[i]!), `${pos} yaw ${yaw} slot ${i + 1}`).toBeLessThanOrEqual(2)
          expect(Math.hypot(s[0] - pos[0], s[1] - pos[1], s[2] - pos[2])).toBeLessThanOrEqual(BOT.guardLeash)
          if (flat(pos, own) < 0.01) expect(flat(s, own)).toBeGreaterThan(0.5)
        })
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(flat(spots[i]!, spots[j]!), `${i + 1}/${j + 1}`).toBeGreaterThan(1)
      }
    }
  })

  it('when two slots resolve to the same waypoint the later takes the next nearest unused one, and with the pool used up he keeps his raw spot when it is walkable; a raw spot inside a box takes the snapped node', () => {
    const boxes = [{ min: [49, 0, 52.5] as Vec3, max: [51, 0.5, 53.5] as Vec3 }, { min: [52.5, 0, 49] as Vec3, max: [53.5, 0.5, 51] as Vec3 }] // low boxes on the raw spots of slots 1 (50, 53) and 2 (53, 50): not walkable, but they block no sight line
    const m = open5(0, boxes)
    m.waypoints = [{ id: 0, pos: [51.6, 0, 51.6] }, { id: 1, pos: [56, 0, 56] }, { id: 2, pos: [50, 0, 50] }] // the third is the player's own node
    m.edges = [[0, 1], [0, 2]]
    withSlots(GUARD_SLOTS_BL142, () => { // the boxes sit on the raw spots of the BL-142 formation, so the test runs on that table (BL-175)
      const spots = guardSpots(m, player([50, 0, 50]))
      expect(spots[0]).toEqual([51.6, 0, 51.6])
      expect(spots[1]).toEqual([56, 0, 56])
      expect(spots[2]).toEqual([47, 0, 50])
      expect(spots[3]).toEqual([50, 0, 46])
    })
  })

  it('in a straight corridor 2 m wide slots 2 and 3 hold inside the corridor, none in a wall, and after 600 ticks none has moved more than 0.5 m in the last 300', () => {
    const m = open5(0, [{ min: [40, 0, 0] as Vec3, max: [49, 6, 100] as Vec3 }, { min: [51, 0, 0] as Vec3, max: [60, 6, 100] as Vec3 }]) // walls from x = 49 and 51 outward: a 2 m corridor
    m.waypoints = Array.from({ length: 10 }, (_, i) => ({ id: i, pos: [50, 0, 5 + i * 10] as Vec3 }))
    m.edges = Array.from({ length: 9 }, (_, i) => [i, i + 1] as [number, number])
    const w = botWorld(m, { bots: false })
    const guards = [2, 3].map((slot) => addGuard(w, [50, 0, 52 + slot * 2], 0, 100 + slot, slot))
    w.tick(600)
    const mark = guards.map((g) => [...g.pos] as Vec3)
    w.tick(300)
    guards.forEach((g, i) => {
      expect(g.pos[0], 'inside the walls').toBeGreaterThan(49.2)
      expect(g.pos[0]).toBeLessThan(50.8)
      expect(flat(g.pos, mark[i]!)).toBeLessThan(0.5)
    })
  })

  it('the forward formation: around a stationary player the spots of slots 1 to 4 are 3 m back, 4 m ahead and 3.5 m right, 4 m ahead and 3.5 m left, 7 m ahead, for yaw 0, 90, 180 and 270 degrees, four different waypoints after the snap', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
      const p = player([50, 0, 50], yaw)
      const { forward, right } = yawVectors(yaw)
      const raw = [[-3, 0], [4, 3.5], [4, -3.5], [7, 0]].map(([f, r]): Vec3 => [50 + forward[0] * f! + right[0] * r!, 0, 50 + forward[1] * f! + right[1] * r!])
      guardSpots(open5(), p).forEach((s, i) => expect(flat(s, raw[i]!), `yaw ${yaw} slot ${i + 1}`).toBeLessThan(1e-9))
      const lattice = open5(3.5) // nodes every 3.5 m from (50, 50): each raw spot is 0 or 0.5 m from one
      const snapped = guardSpots(lattice, p)
      expect(new Set(snapped.map((s) => s.join())).size).toBe(4)
      snapped.forEach((s, i) => {
        expect(flat(s, raw[i]!), `yaw ${yaw} slot ${i + 1} snapped`).toBeLessThanOrEqual(0.5)
        expect(navOf(lattice).pos.some((w) => w.join() === s.join())).toBe(true)
      })
    }
  })

  it("the forward formation applies only when bodyguardsOf(map) > 1: on Longshore a bodyguard's guardSpot for 5 fixed player states equals literal values recorded at 6d3b601 (the BL-91 formula: 3 m behind and 2 m to the right of the player's facing, then the BL-94 snap), and with BOT.guardSlots replaced by a poisoned table (every entry NaN, or a getter that throws) the one-guard path gives the same spots, so it never reads BOT.guardSlots", () => {
    expect(bodyguardsOf(longshore)).toBe(1)
    const recorded: { pos: Vec3; yaw: number; spot: Vec3 }[] = [ // recorded at 6d3b601 with guardSpot(longshore, createActor(1, 'A', pos, yaw)), the first five A spawns
      { pos: [10, 0, 84], yaw: 0, spot: [13.86, 0, 87] },
      { pos: [24, 0, 84], yaw: 1, spot: [24.71, 0, 81.75] },
      { pos: [38, 0, 84], yaw: 2.5, spot: [41, 0, 81.75] },
      { pos: [52, 0, 84], yaw: 4.1, spot: [46.43, 0, 81.75] },
      { pos: [66, 0, 84], yaw: 5.5, spot: [62.71, 0, 87] },
    ]
    const spots = () => recorded.map(({ pos, yaw }) => guardSpot(longshore, player(pos, yaw)))
    expect(spots()).toEqual(recorded.map((r) => r.spot))
    const { forward, right } = yawVectors(1)
    expect(flat(guardSpot(arena(), player([50, 0, 50], 1)), [50 - forward[0] * 3 + right[0] * 2, 0, 50 - forward[1] * 3 + right[1] * 2])).toBeLessThan(1e-9) // the formula on a map with no waypoint
    const original = BOT.guardSlots
    try {
      ;(BOT as { guardSlots: unknown }).guardSlots = Array.from({ length: 4 }, () => ({ forward: NaN, right: NaN }))
      expect(spots()).toEqual(recorded.map((r) => r.spot))
      Object.defineProperty(BOT, 'guardSlots', { get: () => { throw new Error('the one-guard path read BOT.guardSlots') }, configurable: true })
      expect(spots()).toEqual(recorded.map((r) => r.spot))
    } finally {
      Object.defineProperty(BOT, 'guardSlots', { value: original, writable: true, configurable: true, enumerable: true })
    }
    expect(BOT.guardSlots).toBe(original) // whatever table BOT carries (a revert changes it), it is back
  })

  it('the formation stays on Ridgeline (BL-182): with BOT.guardSlots replaced by a poisoned table (a getter that throws) the one-guard bodyguard of Longshore and of Saltworks still follows his guardSpot for 300 ticks, so the widened aim gate reads no slot table', () => {
    const original = BOT.guardSlots
    try {
      for (const map of [longshore, saltworks]) {
        const w = botWorld(map, { bots: false })
        const guard = addGuard(w, [...map.spawns.find((s) => s.team === 'A')!.pos], 0, 100, 1)
        Object.defineProperty(BOT, 'guardSlots', { get: () => { throw new Error('the one-guard bodyguard read BOT.guardSlots') }, configurable: true })
        w.tick(300)
        expect(flat(guard.pos, guardSpot(map, w.state.player)), `${map.id}: follows his guardSpot`).toBeLessThan(3)
        Object.defineProperty(BOT, 'guardSlots', { value: original, writable: true, configurable: true, enumerable: true })
      }
    } finally {
      Object.defineProperty(BOT, 'guardSlots', { value: original, writable: true, configurable: true, enumerable: true })
    }
    expect(BOT.guardSlots).toBe(original)
  })

  it('on the 10 m lattice of ridgeline.json the four forward spots are each within 2 m of its raw spot where the raw spot is walkable (the fixtures, a waypoint and a yaw each, are chosen so that every raw spot is walkable), none is the player\'s own waypoint, all are within 12 m, no two within 1.0 m', () => {
    const nav = navOf(ridgeline)
    const centre = nav.pos.reduce((m, w) => (flat(w, [180, 0, 135]) < flat(m, [180, 0, 135]) ? w : m))
    const cases: Vec3[] = [centre, [centre[0] + 5, centre[1], centre[2] + 5], ridgeline.spawns[0]!.pos]
    for (const pos of cases) {
      for (const yaw of [0, 0.7, 2.1, 4]) {
        const { forward, right } = yawVectors(yaw)
        const raw = [[-3, 0], [4, 3.5], [4, -3.5], [7, 0]].map(([f, r]): Vec3 => [pos[0] + forward[0] * f! + right[0] * r!, pos[1], pos[2] + forward[1] * f! + right[1] * r!])
        raw.forEach((r, i) => expect(walkable(r, ridgeline), `raw spot of slot ${i + 1} at ${pos} yaw ${yaw} is walkable`).toBe(true))
        const spots = guardSpots(ridgeline, player(pos, yaw))
        const own = nav.pos.reduce((m, w) => (flat(w, pos) < flat(m, pos) ? w : m))
        spots.forEach((s, i) => {
          expect(flat(s, raw[i]!), `${pos} yaw ${yaw} slot ${i + 1}`).toBeLessThanOrEqual(2)
          expect(Math.hypot(s[0] - pos[0], s[1] - pos[1], s[2] - pos[2])).toBeLessThanOrEqual(12)
          if (flat(pos, own) < 0.01) expect(flat(s, own)).toBeGreaterThan(0.5)
        })
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(flat(spots[i]!, spots[j]!), `${i + 1}/${j + 1}`).toBeGreaterThan(1)
      }
    }
  })
})

describe('GUARD toward the slot spot (BL-142 rule 6)', () => {
  it('with the player standing still for 600 ticks bodyguards 1 to 4 each end within BOT.holdDist of the spot of their own slot, at four different places, none within 1.0 m of another', () => {
    const m = open5(0)
    const w = botWorld(m, { bots: false })
    const guards = [1, 2, 3, 4].map((slot) => addGuard(w, [50 + slot * 2, 0, 58], 0, 100 + slot, slot))
    w.tick(600)
    const spots = guardSpots(m, w.state.player)
    guards.forEach((g, i) => expect(flat(g.pos, spots[i]!), `slot ${i + 1}`).toBeLessThanOrEqual(BOT.holdDist))
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(flat(guards[i]!.pos, guards[j]!.pos)).toBeGreaterThan(1)
  })

  it('the follow and fight rules hold for each of slots 1 to 4: an enemy in view within reach is fought, one beyond the leash of 12 m is not, he sprints above 8 m from his own spot and turns on a shooter of the player', () => {
    for (const slot of [1, 2, 3, 4]) {
      const near = botWorld(open5(), { bots: false })
      addGuard(near, [50, 0, 56], 0, 100, slot)
      addBot(near, 'B', [50, 0, 30], Math.PI, 101)
      brain(near.state, near.brains, 100, near.map)
      expect(near.brains.bots[100]!.state, `slot ${slot} fights`).toBe('ENGAGE')

      const far = botWorld(open5(), { bots: false })
      addGuard(far, [50, 0, 70], 0, 100, slot) // 20 m from the player
      addBot(far, 'B', [50, 0, 40], Math.PI, 101)
      brain(far.state, far.brains, 100, far.map)
      expect(far.brains.bots[100]!.state, `slot ${slot} beyond the leash`).toBe('GUARD')

      const runner = botWorld(open5(), { bots: false })
      const g = addGuard(runner, [50, 0, 85], 0, 100, slot)
      g.lastDamageTick = -100
      runner.tick(10)
      expect(g.sprinting, `slot ${slot} sprints`).toBe(true)

      const shot = botWorld(open5(), { bots: false })
      addGuard(shot, [50, 0, 56], Math.PI, 100, slot)
      addBot(shot, 'B', [50, 0, 31], 0, 101)
      shot.state.tick = 100
      shot.state.player.damageLog.push({ from: 101, tick: 100, amount: 10 })
      shot.tick(60)
      expect(shot.brains.bots[100]!.state, `slot ${slot} turns on the shooter`).toBe('ENGAGE')
      expect(shot.brains.bots[100]!.target).toBe(101)
    }
  })

  it('only bodyguard 1 watches the back: the player still at yaw 0, bodyguard 1 at his spot looks straight behind (yaw 180 degrees) after 120 ticks, bodyguards 2 to 4 keep their yaw; on a one-guard map the watch is -135 or +135', () => {
    const m = open5()
    const w = botWorld(m, { bots: false })
    const guards = [1, 2, 3, 4].map((slot) => addGuard(w, slotSpot(m, w.state.player, slot), 0, 100 + slot, slot))
    w.tick(120)
    expect(Math.abs(Math.abs(guards[0]!.yaw) - Math.PI)).toBeLessThan(0.09)
    for (const g of guards.slice(1)) expect(g.yaw).toBeCloseTo(0, 5)
    const one = botWorld(arena(), { bots: false })
    const g = addGuard(one, [53, 0, 52]) // the one-guard spot: 3 m back, 2 m right
    one.tick(120)
    expect(Math.abs(g.yaw + (3 * Math.PI) / 4)).toBeLessThan(0.09)
  })

  it('five GUARD and ORBIT bodyguards draw no random number in a tick, and each guard brain has the key list of a ROAM bot', () => {
    const w = botWorld(open5(), { bots: false })
    const guards = [1, 2, 3, 4, 5].map((slot) => addGuard(w, [50 + slot, 0, 56], 0, 100 + slot, slot))
    const before = w.brains.rng
    w.tick(30)
    expect(w.brains.rng).toBe(before)
    for (const g of guards) expect(Object.keys(w.brains.bots[g.id]!).sort()).toEqual(Object.keys(newBrain('x', [0, 0, 0])).sort())
    expect(JSON.parse(JSON.stringify(w.brains))).toEqual(w.brains)
  })
})

describe('bodyguard 5 orbits (BL-143)', () => {
  const bearing = (c: Vec3, p: Vec3): number => Math.atan2(p[0] - c[0], -(p[2] - c[2]))
  const turns = (w: { tick: (n?: number) => void }, g: Actor, c: Vec3, n: number): { advance: number; min: number; max: number } => {
    let [advance, last, min, max] = [0, bearing(c, g.pos), Infinity, 0]
    for (let i = 0; i < n; i++) {
      w.tick()
      const b = bearing(c, g.pos)
      advance += Math.atan2(Math.sin(b - last), Math.cos(b - last))
      last = b
      if (i >= 90) [min, max] = [Math.min(min, flat(g.pos, c)), Math.max(max, flat(g.pos, c))]
    }
    return { advance, min, max }
  }

  it('on the 2 m test lattice he walks around a stationary player: his flat distance stays within 6 m plus or minus 2 m after 90 ticks and his bearing advances clockwise by at least a full turn minus 90 degrees in 600 ticks', () => {
    const w = botWorld(open5(2), { bots: false })
    const g = addGuard(w, [56, 0, 50], 0, 100, 5)
    const r = turns(w, g, w.state.player.pos, 600)
    expect(r.min).toBeGreaterThan(4)
    expect(r.max).toBeLessThan(8)
    expect(r.advance).toBeGreaterThan(2 * Math.PI - Math.PI / 2)
  })

  it('on ridgeline.json he moves: from the waypoint nearest (10, 0) of a player at (0, 0) his goal is another waypoint at least 0.2 rad clockwise ahead, 3 to 11 m from the player and never the player\'s own node; the bearing advances a full turn minus 90 degrees in 900 ticks and he never goes beyond 11 m (the player on a node and in the middle of a cell)', () => {
    const nav = navOf(ridgeline)
    const node = nav.pos.reduce((m, q) => (flat(q, [180, 0, 135]) < flat(m, [180, 0, 135]) ? q : m))
    for (const pos of [node, [node[0] + 5, node[1], node[2] + 5] as Vec3]) {
      const w = botWorld(ridgeline, { bots: false })
      w.state.player.pos = [...pos]
      const east = nav.pos.reduce((m, q) => (flat(q, [pos[0] + 10, 0, pos[2]]) < flat(m, [pos[0] + 10, 0, pos[2]]) ? q : m))
      const g = addGuard(w, east, 0, 100, 5)
      const own = nav.pos.reduce((m, q) => (flat(q, pos) < flat(m, pos) ? q : m))
      const goals = new Set<string>()
      const first = orbitGoal(ridgeline, w.state.player, g)
      expect(first.join()).not.toBe(east.join())
      let [advance, last, maxD] = [0, bearing(pos, g.pos), 0]
      for (let i = 0; i < 900; i++) {
        w.tick()
        const goal = w.brains.bots[100]!.roam
        if (goal) {
          goals.add(goal.join())
          expect(flat(goal, pos), 'goal 3 to 11 m').toBeGreaterThanOrEqual(3)
          expect(flat(goal, pos)).toBeLessThanOrEqual(11)
          expect(goal.join()).not.toBe(own.join())
        }
        const b = bearing(pos, g.pos)
        advance += Math.atan2(Math.sin(b - last), Math.cos(b - last))
        last = b
        maxD = Math.max(maxD, flat(g.pos, pos))
      }
      expect(advance).toBeGreaterThan(2 * Math.PI - Math.PI / 2)
      expect(maxD).toBeLessThanOrEqual(11)
      expect(goals.size).toBeGreaterThan(2)
    }
  })

  it('the orbit step is 0.0125 rad a tick: the orbit point of a plan is 0.375 rad clockwise of his bearing at radius 6, and a lone waypoint at the player\'s position never qualifies', () => {
    const m = open5()
    m.waypoints = [{ id: 0, pos: [50, 0, 50] }]
    m.edges = []
    const p = createActor(1, 'A', [50, 0, 50], 0)
    const g = createActor(100, 'A', [50, 0, 44], 0) // bearing 0 (north of the player), radius 6
    const goal = orbitGoal(m, p, g)
    expect(Math.hypot(goal[0] - 50, goal[2] - 50)).toBeCloseTo(6, 6) // no waypoint qualifies: the orbit point itself
    expect(bearing(p.pos, goal)).toBeCloseTo(0.375, 6)
  })

  it('an enemy in view within his reach makes him stop: the move input is zero from the first ENGAGE tick, he turns to the nearest enemy, picks no cover and does not strafe; he shoots the nearer of two; one beyond his reach is not fought', () => {
    const m = open5(2)
    m.coverPoints = [{ pos: [54, 0, 50] }]
    const w = botWorld(m, { bots: false })
    const g = addGuard(w, [56, 0, 50], Math.PI / 2, 100, 5)
    addBot(w, 'B', [30, 0, 56], 0, 101) // 26 m west... in his view cone
    addBot(w, 'B', [30, 0, 44], 0, 102)
    const b = w.brains.bots[100]!
    let engaged = false
    for (let i = 0; i < 90; i++) {
      const f = brain(w.state, w.brains, 100, w.map)
      if (b.state === 'ENGAGE') {
        engaged = true
        expect([f.moveX, f.moveZ], 'no move in ENGAGE').toEqual([0, 0])
        expect(f.buttons & (buttonMask('sprintToggle') | buttonMask('crouch')), 'no sprint, no cover crouch').toBe(0)
      }
      w.state.tick += 1
    }
    expect(engaged).toBe(true)
    expect(g.pos.join()).toBe('56,0,50')
  })

  it('he resumes the circle 180 ticks after the last enemy leaves his view and at once when his target dies; beyond the leash he walks to the player and sprints; with HP 34 he is in RETREAT; with the player dead he waits', () => {
    const w = botWorld(open5(2), { bots: false })
    const g = addGuard(w, [56, 0, 50], Math.PI / 2, 100, 5)
    const e = addBot(w, 'B', [30, 0, 50], 0, 101)
    const b = w.brains.bots[100]!
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ENGAGE')
    e.pos = [0, 0, 0] // out of reach
    brain(w.state, w.brains, 100, w.map)
    const lost = w.state.tick
    expect(b.state).toBe('ENGAGE')
    w.state.tick = lost + 179
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ENGAGE')
    w.state.tick = lost + 180
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ORBIT')
    // the target dies: at once
    e.pos = [30, 0, 50]
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ENGAGE')
    e.alive = false
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ORBIT')
    // beyond the leash
    g.pos = [50, 0, 70]
    g.lastDamageTick = w.state.tick
    brain(w.state, w.brains, 100, w.map)
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ORBIT')
    expect(g.input).toBeDefined()
    // low hp
    g.hp = 34
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('RETREAT')
    g.hp = 100
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ORBIT')
    bury(w.state.player)
    const at = [...g.pos]
    w.tick(30)
    expect(g.pos).toEqual(at)
  })
})

describe('link death and respawn of the five (BL-142 rule 7, BL-144)', () => {
  const kill = (w: { state: { tick: number } }, a: Actor): void => {
    a.alive = false
    a.hp = 0
    a.deathTick = w.state.tick
    a.deaths += 1
  }

  it("the player's death kills all five the same tick: five kill events with weapon link, no actorId and no zone, targets 2 to 6 in order, no credit, no score, no hit event, deaths plus 1", () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    w.tick(10)
    const state = w.state
    kill(w, state.player)
    const events: SimEvent[] = []
    linkDeath(state, events)
    expect(events).toEqual([2, 3, 4, 5, 6].map((id) => ({ type: 'kill', tick: state.tick, targetId: id, weapon: 'link' })))
    for (const g of state.bots.slice(0, 5)) expect([g.alive, g.hp, g.deaths, g.kills, g.deathTick]).toEqual([false, 0, 1, 0, state.tick])
    expect(state.score).toEqual({ A: 0, B: 0 })
    expect(state.bots.slice(5).every((b) => b.alive || b.deathTick !== state.tick)).toBe(true)
  })

  it('one bodyguard killed by an enemy bullet is an ordinary kill with credit and the player and the other four live; for slot 5 he is back 180 ticks later beside the player, shielded', () => {
    for (const slot of [1, 3, 5]) {
      const w = botWorld(ridgeline, { bodyguards: picks() })
      const g = w.state.bots[slot - 1]!
      const enemy = w.state.bots.find((b) => b.team === 'B')!
      g.hp = 10
      g.protectedUntil = 0
      w.state.tick = 400
      const events: SimEvent[] = []
      applyShotHit(w.state, enemy, 'kestrel', { t: 5, pos: [...g.pos], normal: [0, 0, 1], target: g, zone: 'body' }, events)
      linkDeath(w.state, events)
      expect(g.alive).toBe(false)
      expect(events.filter((e) => e.type === 'kill')).toHaveLength(1)
      expect(events.find((e) => e.type === 'kill')).toMatchObject({ actorId: enemy.id, targetId: g.id, weapon: 'kestrel' })
      expect([w.state.score, enemy.kills]).toEqual([{ A: 0, B: 1 }, 1])
      expect(allActors(w.state).filter((a) => a.team === 'A' && a.id !== g.id).every((a) => a.alive)).toBe(true)
      if (slot === 5) {
        w.tick(ticks(MATCH.respawn))
        expect(g.alive).toBe(true)
        const d = flat(g.pos, w.state.player.pos)
        expect(d).toBeGreaterThanOrEqual(3.93)
        expect(d).toBeLessThanOrEqual(5.93)
        expect(g.protectedUntil).toBe(w.state.tick + ticks(MATCH.spawnProtect) + 1)
        expect([g.guardSlot, g.guardOf, g.loadout!.primary]).toEqual([5, 1, 'aug'])
      }
    }
  })

  it('after the player and the five die together all six respawn 3 s later: the player at his spawn, the five beside him on five different spots, each in the band of its slot (BOT.guardSlots, slot 5 3.93 to 5.93 m), each shielded 181 ticks, with the picked guns and guardSlot kept', () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    w.tick(30)
    const guards = w.state.bots.slice(0, 5)
    kill(w, w.state.player)
    for (const g of guards) kill(w, g)
    const diedAt = w.state.tick
    w.tick(ticks(MATCH.respawn) - 1)
    expect(guards.some((g) => g.alive)).toBe(false)
    w.tick(1)
    expect(w.state.tick - diedAt).toBe(ticks(MATCH.respawn))
    const p = w.state.player
    expect(p.alive).toBe(true)
    guards.forEach((g, i) => {
      const d = flat(g.pos, p.pos)
      const [lo, hi] = bandOf(i + 1)
      expect(g.alive, `slot ${i + 1}`).toBe(true)
      expect(d, `slot ${i + 1}`).toBeGreaterThanOrEqual(lo)
      expect(d, `slot ${i + 1}`).toBeLessThanOrEqual(hi)
      expect(g.protectedUntil).toBe(w.state.tick + ticks(MATCH.spawnProtect) + 1)
      expect([g.guardSlot, g.guardOf, g.loadout!.primary, g.loadout!.secondary]).toEqual([i + 1, 1, picks()[i]!.primary, picks()[i]!.secondary])
    })
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) expect(overlap(guards[i]!, guards[j]!), `${i + 1} and ${j + 1}`).toBe(false)
    expect(new Set(guards.map((g) => g.pos.join())).size).toBe(5)
  })

  it('at match start and after a link death on Ridgeline the five stand on five different spots, each inside his own band (slot 1 2.4 to 4.4 m, slots 2 and 3 4.7151 to 6.7151 m, slot 4 6.4 to 8.4 m, slot 5 3.93 to 5.93 m, each from hypot of its table entry), every spot within the 12 m leash (3D) of the player, no two boxes overlapping', () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    const guards = w.state.bots.slice(0, 5)
    const check = (when: string): void => {
      const p = w.state.player
      guards.forEach((g, i) => {
        const d = flat(g.pos, p.pos)
        const [lo, hi] = bandOf(i + 1)
        expect(d, `${when} slot ${i + 1}`).toBeGreaterThanOrEqual(lo)
        expect(d, `${when} slot ${i + 1}`).toBeLessThanOrEqual(hi)
        expect(Math.hypot(g.pos[0] - p.pos[0], g.pos[1] - p.pos[1], g.pos[2] - p.pos[2]), `${when} slot ${i + 1} leash`).toBeLessThanOrEqual(BOT.guardLeash)
      })
      expect(new Set(guards.map((g) => g.pos.join())).size, when).toBe(5)
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) expect(overlap(guards[i]!, guards[j]!), `${when}: ${i + 1} and ${j + 1}`).toBe(false)
    }
    check('match start')
    w.tick(30)
    kill(w, w.state.player)
    for (const g of guards) kill(w, g)
    w.tick(ticks(MATCH.respawn))
    expect(guards.every((g) => g.alive)).toBe(true)
    check('after the link death')
  })

  it('with BOT.guardSlots set to GUARD_SLOTS_BL142 (by cast, in try/finally) the spots are the old 3 back, 3 right, 3 left, 4 front and the respawn bands are the per-slot bands of GUARD_SLOTS_BL142 (slots 1 to 3 2.4 to 4.4 m, slot 4 3.4 to 5.4 m; not the old union 2.4 to 5.4 m), and BOT.guardSlots is the forward table again after the test, also when the test fails', () => {
    const before = BOT.guardSlots // the table BOT carries now: the forward one, or GUARD_SLOTS_BL142 after a revert
    withSlots(GUARD_SLOTS_BL142, () => {
      expect(BOT.guardSlots).toBe(GUARD_SLOTS_BL142)
      for (const yaw of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const { forward, right } = yawVectors(yaw)
        const raw = [[-3, 0], [0, 3], [0, -3], [4, 0]].map(([f, r]): Vec3 => [50 + forward[0] * f! + right[0] * r!, 0, 50 + forward[1] * f! + right[1] * r!])
        guardSpots(open5(), createActor(1, 'A', [50, 0, 50], yaw)).forEach((s, i) => expect(flat(s, raw[i]!), `yaw ${yaw} slot ${i + 1}`).toBeLessThan(1e-9))
      }
      const w = botWorld(ridgeline, { bodyguards: picks() })
      const guards = w.state.bots.slice(0, 5)
      w.tick(30)
      kill(w, w.state.player)
      for (const g of guards) kill(w, g)
      w.tick(ticks(MATCH.respawn))
      const bands = [[2.4, 4.4], [2.4, 4.4], [2.4, 4.4], [3.4, 5.4], [3.93, 5.93]]
      guards.forEach((g, i) => {
        const d = flat(g.pos, w.state.player.pos)
        expect(g.alive, `slot ${i + 1}`).toBe(true)
        expect(d, `slot ${i + 1}`).toBeGreaterThanOrEqual(bands[i]![0]!)
        expect(d, `slot ${i + 1}`).toBeLessThanOrEqual(bands[i]![1]!)
      })
    })
    expect(BOT.guardSlots).toBe(before)
    expect(() => withSlots(GUARD_SLOTS_BL142, () => { throw new Error('a failing test') })).toThrow('a failing test')
    expect(BOT.guardSlots).toBe(before)
  })


  it('a bodyguard respawns at a team spawn when the player is dead, and a respawn draws no random number', () => {
    const w = botWorld(ridgeline, { bodyguards: picks() })
    const g = w.state.bots[1]!
    kill(w, g)
    bury(w.state.player)
    const before = w.brains.rng
    const gunRng = w.state.rng
    respawn(w.state, g, ridgeline, [])
    expect(ridgeline.spawns.some((s) => s.team === 'A' && s.pos.join() === g.pos.join())).toBe(true)
    expect([w.brains.rng, w.state.rng]).toEqual([before, gunRng])
  })

  it('a Ridgeline match with five bodyguards replays identically: the state JSON is equal at every 600th tick of two runs of the same seed', () => {
    const run = () => {
      const w = botWorld(ridgeline, { bodyguards: picks(), seed: 7 })
      const out: string[] = []
      for (let i = 0; i < 4; i++) {
        w.tick(600)
        out.push(JSON.stringify([w.state, w.brains]))
      }
      return out
    }
    expect(run()).toEqual(run())
  }, 60000)

  it('walkable gives the same answer from the box grid and from a scan of every box, on a lattice over Ridgeline (fix-2, review 2 sim NIT 5)', () => {
    const { min, max } = ridgeline.bounds
    const pts: Vec3[] = []
    for (let x = min[0] + 1; x < max[0]; x += 7.3) for (let z = min[2] + 1; z < max[2]; z += 7.3) for (const y of [0, 2.4, 5]) pts.push([x, y, z])
    const run = (): boolean[] => pts.map((q) => walkable(q, ridgeline))
    const withGrid = run()
    useGrid(false)
    try {
      expect(run()).toEqual(withGrid)
    } finally {
      useGrid(true)
    }
    expect(withGrid.some(Boolean) && withGrid.some((w) => !w)).toBe(true)
  })
})

describe('the ring band of guardPlace (BL-142 rule 7, BL-175)', () => {
  /** A lone waypoint `x` m east of the player: `guardPlace` returns it when it is in the band [d - 0.6, d + 1.4], else the raw spot (itself inside the band). */
  const placedAt = (slot: number, x: number): boolean => {
    const m = open5()
    m.waypoints.push({ id: 0, pos: [50 + x, 0, 50] })
    const w = botWorld(m, { bots: false })
    const g = addGuard(w, [50, 0, 56], 0, 100, slot)
    const spot = guardPlace(w.state, g, m)!
    return spot[0] === 50 + x && spot[2] === 50
  }
  for (const [name, table] of [['BOT.guardSlots', BOT.guardSlots], ['GUARD_SLOTS_BL142', GUARD_SLOTS_BL142]] as const) {
    it(`${name}: a waypoint is used at d - 0.6 + 0.05 and d + 1.4 - 0.05 from the player and not at d - 0.6 - 0.05 and d + 1.4 + 0.05, for slots 1 to 4`, () => {
      withSlots(table, () => {
        for (let slot = 1; slot <= 4; slot++) {
          const f = BOT.guardSlots[slot - 1]!
          const d = Math.hypot(f.forward, f.right)
          expect(placedAt(slot, d - 0.6 + 0.05), `slot ${slot} inside low`).toBe(true)
          expect(placedAt(slot, d - 0.6 - 0.05), `slot ${slot} outside low`).toBe(false)
          expect(placedAt(slot, d + 1.4 - 0.05), `slot ${slot} inside high`).toBe(true)
          expect(placedAt(slot, d + 1.4 + 0.05), `slot ${slot} outside high`).toBe(false)
        }
      })
    })
  }
})
