import { describe, expect, it } from 'vitest'
import { foundry } from '../map/foundry'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import { arena, botWorld, sim } from '../testing/helpers'
import { createActor } from './state'
import { mapBoxModel, radarModel } from './selectors'
import { RADAR } from './tuning'

const world = () => {
  const map = arena([
    { min: [10, 0, 10], max: [20, 3, 20] },
    { min: [30, 0, 30], max: [40, 1, 40] },
  ])
  const s = sim(map)
  const mate = createActor(2, 'A', [60, 0, 60], 0)
  const guard = createActor(3, 'A', [62, 0, 60], 0)
  guard.guardOf = 1
  const foe = createActor(4, 'B', [20, 0, 80], 0)
  s.state.bots.push(mate, guard, foe)
  return { map, state: s.state, mate, guard, foe }
}

describe('mapBoxModel (BL-95)', () => {
  it('the model has one dot per living fighter at its exact position, and none for a dead one', () => {
    const { map, state, foe } = world()
    let m = mapBoxModel(state, map)
    expect(m.dots).toHaveLength(4)
    expect(m.dots.find((d) => d.id === 4)).toMatchObject({ x: 20, z: 80 })
    foe.alive = false
    m = mapBoxModel(state, map)
    expect(m.dots.map((d) => d.id)).toEqual([1, 2, 3])
  })
  it('the animals list has an entry (kind, x, z) for a living animal and none for a down one, its dots list holds the 45 fighters on Ridgeline whatever the animals do, and an animal id never meets a dot id (BL-140 rule 13)', () => {
    const w = botWorld(ridgeline)
    expect(w.state.bots.length + 1).toBe(45)
    const m = mapBoxModel(w.state, ridgeline)
    expect(m.dots).toHaveLength(45)
    expect(m.animals).toEqual([
      { kind: 'brindle', x: 170, z: 135 }, { kind: 'brindle', x: 180, z: 125 }, { kind: 'brindle', x: 190, z: 145 },
      { kind: 'rover', x: 180, z: 40 }, { kind: 'raker', x: 180, z: 230 },
    ])
    for (const an of w.state.animals) an.hp = 0
    w.state.animals[4]!.hp = 300
    const down = mapBoxModel(w.state, ridgeline)
    expect(down.animals).toEqual([{ kind: 'raker', x: 180, z: 230 }])
    expect(down.dots).toHaveLength(45)
    expect(Object.keys(down.animals[0]!).sort()).toEqual(['kind', 'x', 'z'])
    expect(mapBoxModel(world().state, world().map).animals).toEqual([]) // a map without animals
  })
  it('lists the boxes ascending by top', () => {
    const { map, state } = world()
    expect(mapBoxModel(state, map).boxes.map((b) => b.top)).toEqual([1, 3])
  })
  it('team colours: own team blue, other team orange, the player an arrow with its yaw, the bodyguard ringed', () => {
    const { map, state } = world()
    state.player.yaw = 1.25
    const m = mapBoxModel(state, map)
    const dot = (id: number) => m.dots.find((d) => d.id === id)!
    expect(dot(1)).toMatchObject({ kind: 'self', team: 'A', yaw: 1.25 })
    expect(dot(2)).toMatchObject({ kind: 'mate', team: 'A' })
    expect(dot(3)).toMatchObject({ kind: 'guard', team: 'A' })
    expect(dot(4)).toMatchObject({ kind: 'enemy', team: 'B' })
  })
  it('a fighter at y 3.5 has floor 2 and at y 7.0 floor 3; a dot\'s label is "2" or "3" from floor 2 and null on floor 1, and floorLabel is "Floor N" for the player always, "Floor 1" included', () => {
    const { map, state, mate, foe } = world()
    expect(mapBoxModel(state, map)).toMatchObject({ playerFloor: 1, floorLabel: 'Floor 1' })
    mate.pos[1] = 3.5
    foe.pos[1] = 7.0
    let m = mapBoxModel(state, map)
    expect(m.dots.find((d) => d.id === 2)).toMatchObject({ floor: 2, label: '2' })
    expect(m.dots.find((d) => d.id === 4)).toMatchObject({ floor: 3, label: '3' })
    expect(m.dots.find((d) => d.id === 1)).toMatchObject({ floor: 1, label: null })
    state.player.pos[1] = 3.5
    m = mapBoxModel(state, map)
    expect(m).toMatchObject({ playerFloor: 2, floorLabel: 'Floor 2' })
  })
  it('a dead player\'s map box stays and uses his last position', () => {
    const { map, state } = world()
    state.player.pos = [33, 3.6, 44]
    state.player.alive = false
    const m = mapBoxModel(state, map)
    expect(m.floorLabel).toBe('Floor 2')
    expect(m.dots.some((d) => d.id === 1)).toBe(false)
    expect(m.boxes).toHaveLength(2)
  })
  it('north is up whatever the player\'s yaw and the box does not move with the player', () => {
    const { map, state } = world()
    const before = mapBoxModel(state, map)
    state.player.yaw = 2.1
    state.player.pos = [5, 0, 5]
    const after = mapBoxModel(state, map)
    expect(after.boxes).toEqual(before.boxes)
    // the other fighters stay where they are, in map coordinates (north is -z, no rotation)
    expect(after.dots.filter((d) => d.id !== 1)).toEqual(before.dots.filter((d) => d.id !== 1))
  })
})

describe('guard flag of the map box (BL-95 guard ring)', () => {
  const picks = (n: number) => Array.from({ length: n }, () => ({ primary: 'kestrel', secondary: 'p10' }))
  const guards = (state: ReturnType<typeof botWorld>['state'], map: typeof ridgeline) => mapBoxModel(state, map).dots.filter((d) => d.kind === 'guard')
  it("the guard flag: on Ridgeline exactly five dots have kind 'guard' (guardSlot 1 to 5), on Longshore and Saltworks one, none for an enemy, an ordinary team-mate or the player, no dot (so no ring) for a dead bodyguard, and none in a match with bodyguards null", () => {
    const r = botWorld(ridgeline, { bodyguards: picks(5) })
    const g = guards(r.state, ridgeline)
    expect(g).toHaveLength(5)
    expect(g.map((d) => r.state.bots.find((b) => b.id === d.id)!.guardSlot).sort()).toEqual([1, 2, 3, 4, 5])
    for (const d of mapBoxModel(r.state, ridgeline).dots.filter((x) => x.kind !== 'guard')) expect(r.state.bots.find((b) => b.id === d.id)?.guardOf ?? null).toBeNull() // enemies, mates and the player carry no flag
    const dead = r.state.bots.find((b) => b.guardSlot === 1)!
    dead.alive = false
    expect(guards(r.state, ridgeline)).toHaveLength(4)
    expect(mapBoxModel(r.state, ridgeline).dots.some((d) => d.id === dead.id)).toBe(false)
    for (const map of [longshore, saltworks]) expect(guards(botWorld(map, { bodyguards: picks(1) }).state, map), map.id).toHaveLength(1)
    expect(guards(botWorld(ridgeline, { bodyguards: null }).state, ridgeline)).toHaveLength(0)
  })
})

describe('the map box and the radar on Foundry (BL-185 rule 2, BL-95)', { timeout: 30_000 }, () => {
  it('the model holds the 45 fighters and every box, the roof sorts last, and the map fits the 240 x 180 box at 1.714 px a metre (240 x 171 px)', () => {
    const w = botWorld(foundry)
    const m = mapBoxModel(w.state, foundry)
    expect(m.dots).toHaveLength(45)
    expect(m.boxes).toHaveLength(foundry.boxes.length)
    expect(m.boxes.at(-1)).toMatchObject({ x0: 0, z0: 0, x1: 140, z1: 100, top: 7.2 })
    const k = Math.min(240 / 140, 180 / 100)
    expect(k).toBeCloseTo(1.714, 3)
    expect([140 * k, 100 * k].map(Math.round)).toEqual([240, 171])
  })
  it('radarModel walls of Foundry hold no 140 x 100 m entry, and the roof is thinner than RADAR.wallThick, so the radar never paints it', () => {
    const w = botWorld(foundry)
    const roof = foundry.boxes.at(-1)!
    expect(roof.max[1] - roof.min[1]).toBeLessThan(RADAR.wallThick)
    w.state.player.pos = [70, 0, 50]
    w.state.player.yaw = 0
    const radar = radarModel(w.state, foundry, w.state.player.id)!
    expect(radar.walls.length).toBeGreaterThan(20)
    for (const wall of radar.walls) {
      const [xs, zs] = [0, 1].map((i) => wall.corners.map((c) => c[i]!))
      expect(Math.max(...xs!) - Math.min(...xs!) >= 100 && Math.max(...zs!) - Math.min(...zs!) >= 90).toBe(false)
    }
  })
})
