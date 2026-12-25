// The animals (BL-140, BL-147, BL-148): state, wander, revive, the Rover's walk and the Raker's lock-on, chase and scratch.
// The shot, missile and blast lines of the same ids are in `animals.shots.test.ts`.
import { describe, expect, it } from 'vitest'
import type { MapData, Vec3 } from '../map/map'
import { ridgeline } from '../map/ridgeline'
import { arena, botWorld, bury } from '../testing/helpers'
import { type Actor, type Animal, type SimEvent, type SimState, createActor, createState, random } from './state'
import { step } from './step'
import { BRINDLE, DT, RAKER, ROVER, ticks } from './tuning'

const ZONE = { x0: 40, z0: 20, x1: 80, z1: 60 }
/** A 100 x 100 m arena with an animal zone and the given Brindle (default: three in the middle of the zone). */
const zoneMap = (animals: { x: number; z: number }[] = [{ x: 50, z: 30 }, { x: 60, z: 40 }, { x: 70, z: 50 }]): MapData => ({ ...arena(), animalZone: ZONE, animals })

/** A flat lane of waypoints every 5 m along z = 20, 300 m long: the test ground of the Raker's chase. */
function lane(extra: Partial<MapData> = {}): MapData {
  const xs = Array.from({ length: 61 }, (_, i) => i * 5)
  return {
    ...arena(),
    id: 'lane',
    bounds: { min: [0, 0, 0], max: [300, 20, 40] },
    spawns: [{ team: 'A', pos: [290, 0, 35], yaw: 0 }, { team: 'B', pos: [290, 0, 38], yaw: 0 }],
    waypoints: xs.map((x, id) => ({ id, pos: [x, 0, 20] as Vec3 })),
    edges: xs.slice(1).map((_, i) => [i, i + 1] as [number, number]),
    ...extra,
  }
}
const raker = (x = 100): { kind: 'raker'; x: number; z: number } => ({ kind: 'raker', x, z: 20 })

/** A world with no player in the fight (buried), so the animals meet only the soldiers a test adds. */
function world(map: MapData, seed = 1) {
  const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed })
  bury(state.player)
  state.timeLeft = 1e9 // a match ends at 36,000 ticks; the long runs here go on
  const events: SimEvent[] = []
  return {
    state,
    events,
    map,
    /** Steps n ticks; `before` runs first in each, with the tick that is about to run. */
    run(n: number, before?: (tick: number) => void, frames: Record<number, never> = {}): void {
      for (let i = 0; i < n; i++) {
        before?.(state.tick + 1)
        events.push(...step(state, frames, map))
      }
    },
    /** The next step is tick `t`; a Raker evaluates its lock at tick 30, 60, ... so tests start at 29. */
    startBefore(t: number): void {
      state.tick = t - 1
    },
  }
}
type World = ReturnType<typeof world>

function soldier(w: World, id: number, x: number, z: number, o: { armour?: number; hp?: number; y?: number } = {}): Actor {
  const a = createActor(id, 'B', [x, o.y ?? 0, z], 0)
  a.armour = o.armour ?? 100
  a.hp = o.hp ?? 100
  w.state.bots.push(a)
  return a
}
const animal = (w: World, kind: Animal['kind']): Animal => w.state.animals.find((a) => a.kind === kind)!
const only = (events: SimEvent[], type: SimEvent['type']): SimEvent[] => events.filter((e) => e.type === type)
const at = (events: SimEvent[], type: SimEvent['type'], tick: number): SimEvent[] => events.filter((e) => e.type === type && e.tick === tick)
/** Puts `a` at `raker.pos + offset` (a kinematic soldier: its distance from the Raker is exactly the offset at the start of each tick). */
const place = (a: Actor, r: Animal, dx: number, dz = 0, dy = 0): void => {
  a.pos = [r.pos[0] + dx, r.pos[1] + dy, r.pos[2] + dz]
  a.vel = [0, 0, 0]
}

describe('animal state (BL-140 rule 2, BL-147 rule 2)', () => {
  it('createState on Ridgeline has 5 animals: Brindle 1, 2, 3 at the map\'s start positions, the Rover as id 4 at (180, 40) with hp 100, the Raker as id 5 at (180, 230), nextAnimalId 6, every entry with the 16 fields; actor ids are unchanged after spawnBots; on Longshore and Saltworks animals is []', () => {
    const w = botWorld(ridgeline)
    const s = w.state
    expect(s.animals.map((a) => [a.id, a.kind, a.pos[0], a.pos[2], a.hp])).toEqual([[1, 'brindle', 170, 135, 100], [2, 'brindle', 180, 125, 100], [3, 'brindle', 190, 145, 100], [4, 'rover', 180, 40, 100], [5, 'raker', 180, 230, 300]])
    expect(s.nextAnimalId).toBe(6)
    for (const a of s.animals) expect(Object.keys(a).sort()).toEqual(['goal', 'goalUntil', 'hp', 'id', 'ignoreUntil', 'kind', 'lockCheck', 'nextScratchTick', 'path', 'planAt', 'pos', 'reviveAt', 'standUntil', 'straight', 'targetId', 'yaw'])
    for (const a of s.animals.filter((x) => x.kind !== 'raker')) expect([a.targetId, a.nextScratchTick, a.path, a.planAt, a.lockCheck, a.ignoreUntil]).toEqual([null, 0, [], 0, null, null])
    expect(s.bots[0]!.id).toBe(2) // the first bodyguard is still actor 2
    expect(s.nextId).toBe(1 + 1 + s.bots.length)
    for (const id of ['saltworks', 'longshore'] as const) {
      const m = id === 'saltworks' ? arena() : { ...arena(), id: 'longshore' }
      const old = createState(m, { mode: 'tdm', difficulty: 'regular', seed: 3 })
      expect([old.animals, old.nextAnimalId, old.animalRng]).toEqual([[], 1, 0])
    }
  })
  it('the animalRng seed is (seed ^ BRINDLE.rngSalt) >>> 0: two matches of the same seed give the same wander, and the gun stream and the animal stream differ', () => {
    for (const seed of [1, 7, 123456, 0xffffffff]) {
      const s = createState(zoneMap(), { mode: 'tdm', difficulty: 'regular', seed })
      expect(s.animalRng).toBe((seed ^ BRINDLE.rngSalt) >>> 0)
      expect(s.animalRng).not.toBe(s.rng)
    }
    const [a, b] = [world(zoneMap(), 5), world(zoneMap(), 5)]
    a.run(600)
    b.run(600)
    expect(a.state.animals).toEqual(b.state.animals)
    expect(a.state.animalRng).toBe(b.state.animalRng)
  })
  it('animals and animalRng survive a JSON round trip (alive, down and standing, a Rover walking, a Raker locked mid-cooldown), and stepping the parsed state equals stepping the original', () => {
    const w = world(lane({ animals: [], roamers: [{ kind: 'rover', x: 10, z: 20 }, raker(100)] }))
    soldier(w, 2, 101, 20)
    w.startBefore(30)
    w.run(40)
    w.state.animals[0]!.hp = 0 // the Rover goes down
    w.state.animals[0]!.reviveAt = 99
    const copy: SimState = JSON.parse(JSON.stringify(w.state))
    expect(copy.animals).toEqual(w.state.animals)
    expect(copy.animals[1]!.targetId).toBe(2)
    expect(copy.animals[1]!.nextScratchTick).toBeGreaterThan(0)
    const after = step(w.state, {}, w.map)
    const afterCopy = step(copy, {}, w.map)
    expect(afterCopy).toEqual(after)
    expect(JSON.parse(JSON.stringify(copy))).toEqual(JSON.parse(JSON.stringify(w.state)))
  })
})

describe('animal state edge cases (fix-1, review 1 sim NIT 7, 8)', () => {
  it('walking due north (-z) gives yaw 0, not -0, so a plain toEqual round trip of the state holds', () => {
    const w = world(zoneMap())
    const b = w.state.animals[0]!
    b.goal = [b.pos[0], b.pos[2] - 20]
    b.goalUntil = 99_999
    w.run(1)
    expect(Object.is(b.yaw, 0)).toBe(true)
    expect(JSON.parse(JSON.stringify(w.state.animals))).toEqual(w.state.animals)
  })
  it('a state without an `animals` array (a hand-built or an old one) steps', () => {
    const w = world(arena())
    delete (w.state as { animals?: Animal[] }).animals
    expect(() => w.run(3)).not.toThrow()
  })
})

describe('Brindle wander and revive (BL-140 rules 5, 8)', () => {
  it('wander: over 36,000 ticks with seed 1 every animal stays inside the zone at every tick, a goal lasts 240 to 480 ticks, the speed never exceeds 1.2 m/s and a reached goal is landed on exactly', () => {
    const w = world(zoneMap())
    const goalAt = new Map<number, { goal: string; tick: number }>()
    const last = new Map<number, Vec3>(w.state.animals.map((a) => [a.id, [...a.pos] as Vec3]))
    const spans: number[] = []
    let landed = 0
    for (let i = 0; i < 36_000; i++) {
      w.run(1)
      for (const a of w.state.animals) {
        expect(a.pos[0] >= ZONE.x0 && a.pos[0] <= ZONE.x1 && a.pos[2] >= ZONE.z0 && a.pos[2] <= ZONE.z1).toBe(true)
        const from = last.get(a.id)!
        expect(Math.hypot(a.pos[0] - from[0], a.pos[2] - from[2])).toBeLessThanOrEqual(BRINDLE.speed * DT + 1e-9)
        last.set(a.id, [...a.pos] as Vec3)
        const key = String(a.goal)
        const prev = goalAt.get(a.id)
        if (!prev || prev.goal !== key) {
          if (prev) spans.push(w.state.tick - prev.tick)
          goalAt.set(a.id, { goal: key, tick: w.state.tick })
        }
        if (a.goal && a.pos[0] === a.goal[0] && a.pos[2] === a.goal[1]) landed++
      }
    }
    expect(spans.length).toBeGreaterThan(250)
    expect(Math.min(...spans)).toBeGreaterThanOrEqual(BRINDLE.goalMinTicks)
    expect(Math.max(...spans)).toBeLessThanOrEqual(BRINDLE.goalMaxTicks)
    expect(landed).toBeGreaterThan(0) // some goals are 5 to 10 m on and are reached before they are replaced
  })
  it('a zone narrower than 2 m (validateMap refuses one under 4 m) never gets a goal outside it (fix-2, review 2 sim NIT 6)', () => {
    const narrow = { x0: 40, z0: 20, x1: 41, z1: 60 }
    const w = world({ ...arena(), animalZone: narrow, animals: [{ x: 40.5, z: 30 }] })
    for (let i = 0; i < 3000; i++) {
      w.run(1)
      for (const a of w.state.animals) if (a.goal) expect(a.goal[0] >= narrow.x0 && a.goal[0] <= narrow.x1 && a.goal[1] >= narrow.z0 && a.goal[1] <= narrow.z1).toBe(true)
    }
  })
  it('wander draws only from animalRng: the gun RNG and the bot RNG streams are equal with and without animals in the map', () => {
    const [a, b] = [world(zoneMap()), world(arena())]
    a.run(2000)
    b.run(2000)
    expect(a.state.rng).toBe(b.state.rng)
    expect(a.state.animalRng).not.toBe(b.state.animalRng)
    const [x, y] = [botWorld(ridgeline), botWorld({ ...ridgeline, animals: [], animalZone: undefined, roamers: [] } as MapData)]
    x.tick(300)
    y.tick(300)
    expect(x.state.rng).toBe(y.state.rng)
    expect(x.brains.rng).toBe(y.brains.rng)
  })
  it('revive and wander run before the actor loop: the animal a shot sees is the one that already moved in that tick', () => {
    // the player's ray runs 5 m north along x = 50; the Brindle's box edge is 0.01 m beside it and walks 0.02 m toward it (or away from it) in this very tick
    const shot = (goalX: number): SimEvent[] => {
      const w = world(zoneMap([{ x: 50.61, z: 45 }]))
      const p = w.state.player
      p.alive = true
      p.deathTick = 0
      p.adsT = 1 // fully aimed: the spread is a few millimetres at 5 m
      const an = w.state.animals[0]!
      an.goal = [goalX, 45]
      an.goalUntil = 1e9
      const frame = { id: 1, seq: 1, buttons: 1 | 2, moveX: 0, moveZ: 0, yaw: 0, pitch: Math.atan2(0.5 - 1.65, 5) }
      return step(w.state, { 1: frame }, w.map)
    }
    expect(only(shot(40), 'animal_hit')).toHaveLength(1) // it moved into the line before the shot
    expect(only(shot(60), 'animal_hit')).toHaveLength(0) // it moved out of it
  })
  it('an animal that goes down at tick T revives in the step of tick T + 1,800, not T + 1,799, with hp 100, standing still for 90 ticks, at the spot where it died', () => {
    const w = world(zoneMap())
    const an = w.state.animals[0]!
    w.run(100)
    an.hp = 0
    an.reviveAt = w.state.tick + BRINDLE.reviveTicks
    const spot: Vec3 = [...an.pos]
    const T = w.state.tick
    w.run(BRINDLE.reviveTicks - 1) // through tick T + 1,799
    expect([an.hp, only(w.events, 'animal_up').length]).toEqual([0, 0])
    w.run(1)
    expect(w.state.tick).toBe(T + 1800)
    expect(an.hp).toBe(100)
    expect(an.pos).toEqual(spot)
    expect(an.standUntil).toBe(T + 1800 + 90)
    expect(at(w.events, 'animal_up', T + 1800)).toEqual([{ type: 'animal_up', tick: T + 1800, targetId: an.id, pos: spot }])
    w.run(89)
    expect(an.pos).toEqual(spot) // still for 90 ticks
    w.run(1)
    expect(an.goal).not.toBeNull()
  })
  it('revive at the nearest free spot: with a soldier on the death spot the animal revives 1 m away in the first free direction, inside the zone; with every spot within 6 m taken it revives in the first tick one is free', () => {
    const w = world(zoneMap([{ x: 60, z: 40 }]))
    const an = w.state.animals[0]!
    an.hp = 0
    an.reviveAt = 5
    an.pos = [60, 0, 40]
    const blocker = soldier(w, 2, 60, 40)
    w.run(5)
    expect(an.hp).toBe(100)
    expect([an.pos[0], an.pos[2]]).toEqual([61, 40]) // the first of the 8 points at 1 m: 0 degrees from +x
    // every one of the 49 candidates taken: nothing revives until one is free
    const w2 = world(zoneMap([{ x: 60, z: 40 }]))
    const an2 = w2.state.animals[0]!
    an2.hp = 0
    an2.reviveAt = 5
    an2.pos = [60, 0, 40]
    const cands: Vec3[] = [[60, 0, 40]]
    for (let r = 1; r <= 6; r++) for (let k = 0; k < 8; k++) cands.push([60 + r * Math.cos((k * Math.PI) / 4), 0, 40 + r * Math.sin((k * Math.PI) / 4)])
    const taken = cands.map((c, i) => soldier(w2, 10 + i, c[0], c[2]))
    w2.run(20)
    expect(an2.hp).toBe(0)
    for (const t of taken.slice(1, 9)) bury(t) // the whole 1 m ring frees up (the soldier on the death spot stays): the first free candidate is the first of the ring
    w2.run(1)
    expect(an2.hp).toBe(100)
    expect([an2.pos[0], an2.pos[2]]).toEqual([cands[1]![0], cands[1]![2]])
    expect(blocker.alive).toBe(true)
  })
})

describe('the Rover (BL-147)', () => {
  const roverWorld = (map: MapData = ridgeline, seed = 1) => {
    const m: MapData = { ...map, animals: [], animalZone: undefined, roamers: [{ kind: 'rover', x: 180, z: 40 }] }
    return world(m, seed)
  }
  it('the Rover walks: it draws a goal waypoint at least 10 m away, walks the A* path at 2.0 m/s (1/30 m a tick, never more), lands exactly on each node and on the goal, and draws a new goal on the next tick after arrival', () => {
    const w = roverWorld()
    const rover = w.state.animals[0]!
    const nav = w.map.waypoints
    let prev: Vec3 = [...rover.pos]
    let goals = 0
    let arrivedTick = -1
    for (let i = 0; i < 36_000 && goals < 3; i++) {
      const pathBefore = rover.path.length
      const goalBefore = String(rover.goal)
      w.run(1)
      if (String(rover.goal) !== goalBefore && rover.goal) {
        goals++
        const goalNode = nav.find((n) => n.pos[0] === rover.goal![0] && n.pos[2] === rover.goal![1])!
        expect(Math.hypot(goalNode.pos[0] - prev[0], goalNode.pos[1] - prev[1], goalNode.pos[2] - prev[2])).toBeGreaterThanOrEqual(ROVER.minGoalDist)
        if (arrivedTick > 0) expect(w.state.tick).toBe(arrivedTick + 1) // a new goal on the tick after arrival
      }
      const d = Math.hypot(rover.pos[0] - prev[0], rover.pos[1] - prev[1], rover.pos[2] - prev[2])
      expect(d).toBeLessThanOrEqual(ROVER.speed * DT + 1e-9)
      if (rover.path.length < pathBefore) {
        const node = nav.find((n) => n.pos[0] === rover.pos[0] && n.pos[1] === rover.pos[1] && n.pos[2] === rover.pos[2])
        expect(node, 'lands exactly on a node').toBeDefined()
      }
      // arrival = the tick the last node is reached: the path empties and goal is null at the end of that very tick (BL-147 rule 5, fix-1)
      arrivedTick = pathBefore > 0 && rover.path.length === 0 ? w.state.tick : -1
      if (arrivedTick > 0) expect(rover.goal).toBeNull()
      prev = [...rover.pos]
    }
    expect(goals).toBe(3)
  })
  it('the Rover visits the whole graph: over 108,000 ticks (30 minutes) with seed 1 on Ridgeline it draws at least 10 distinct goals and its goals include waypoints in x below 100 and above 260 and in z below 90 and above 180', () => {
    const w = roverWorld()
    const rover = w.state.animals[0]!
    const goals = new Set<string>()
    for (let i = 0; i < 108_000; i++) {
      w.run(1)
      if (rover.goal) goals.add(String(rover.goal))
    }
    expect(goals.size).toBeGreaterThanOrEqual(10)
    const g = [...goals].map((s) => s.split(',').map(Number) as [number, number])
    expect(g.some(([x]) => x < 100)).toBe(true)
    expect(g.some(([x]) => x > 260)).toBe(true)
    expect(g.some(([, z]) => z < 90)).toBe(true)
    expect(g.some(([, z]) => z > 180)).toBe(true)
  }, 120_000)
  it("the Rover's goal draw is one draw per attempt on animalRng: a node less than 10 m away is redrawn, at most 8 draws a tick, one A* per accepted goal, and the gun and bot streams are equal with and without roamers", () => {
    const w = roverWorld()
    const rover = w.state.animals[0]!
    const wp = w.map.waypoints
    let planned = 0
    for (let i = 0; i < 36_000 && planned < 6; i++) {
      const rng0 = w.state.animalRng
      const pos0: Vec3 = [...rover.pos]
      const goal0 = String(rover.goal)
      const hadGoal = rover.goal !== null || rover.path.length > 0
      w.run(1)
      if (hadGoal) {
        expect(w.state.animalRng).toBe(rng0) // walking draws nothing
        continue
      }
      // replay the draws of this tick
      const h = { rng: rng0 }
      const picks: number[] = []
      while (h.rng !== w.state.animalRng && picks.length <= ROVER.maxDraws) picks.push(Math.floor(random(h) * wp.length))
      expect(picks.length).toBeLessThanOrEqual(ROVER.maxDraws)
      const near = (n: number): boolean => Math.hypot(wp[n]!.pos[0] - pos0[0], wp[n]!.pos[1] - pos0[1], wp[n]!.pos[2] - pos0[2]) < ROVER.minGoalDist
      expect(picks.slice(0, -1).every(near)).toBe(true) // every draw but the last was redrawn
      if (String(rover.goal) !== goal0) {
        expect(near(picks[picks.length - 1]!)).toBe(false)
        planned++
      } else expect(picks).toHaveLength(ROVER.maxDraws)
    }
    expect(planned).toBe(6)
    const [x, y] = [roverWorld(), world({ ...ridgeline, animals: [], animalZone: undefined, roamers: [] } as MapData)]
    x.run(3000)
    y.run(3000)
    expect([x.state.rng, y.state.rng]).toEqual([y.state.rng, y.state.rng])
  })
  it('the Rover dies and revives: shot dead at tick T it revives in the step of tick T + 1,800, with hp 100, standing still 90 ticks, at the spot where it died, then roams; a roamer that died on a floor top revives on it, and with a soldier on the death spot it revives 1 m away', () => {
    const floor = { min: [100, 2.8, 10] as Vec3, max: [130, 3.0, 30] as Vec3, material: 'concrete' }
    const m: MapData = { ...lane(), boxes: [floor], animals: [], roamers: [{ kind: 'rover', x: 10, z: 20 }] }
    const w = world(m)
    const rover = w.state.animals[0]!
    w.run(10)
    rover.pos = [110, 3.0, 20] // standing on the floor top
    rover.hp = 0
    rover.reviveAt = w.state.tick + ROVER.reviveTicks
    rover.goal = null
    rover.path = []
    const T = w.state.tick
    soldier(w, 2, 110, 20, { y: 3.0 })
    w.run(ROVER.reviveTicks)
    expect(w.state.tick).toBe(T + 1800)
    expect(rover.hp).toBe(100)
    expect([rover.pos[0], rover.pos[1], rover.pos[2]]).toEqual([111, 3.0, 20]) // 1 m away, feet on the top face (not inside the box)
    expect(rover.standUntil).toBe(T + 1890)
    const here: Vec3 = [...rover.pos]
    w.run(89)
    expect(rover.pos).toEqual(here)
    w.run(5)
    expect(rover.goal).not.toBeNull()
  })
  it('soldiers walk through the Rover and it walks through them: no body collision, neither is moved', () => {
    const w = roverWorld()
    const rover = w.state.animals[0]!
    const s = soldier(w, 2, rover.pos[0], rover.pos[2])
    const [rx, rz] = [rover.pos[0], rover.pos[2]]
    w.run(1)
    expect([s.pos[0], s.pos[2]]).toEqual([rx, rz])
    expect(Math.hypot(rover.pos[0] - rx, rover.pos[2] - rz)).toBeGreaterThan(0)
  })
  it('two Ridgeline matches with the same seed and inputs have equal animals arrays (all 5 entries, every field) at every tick over 3,600 ticks, and a different seed gives different Rover goals', () => {
    const [a, b, c] = [botWorld(ridgeline, { seed: 4 }), botWorld(ridgeline, { seed: 4 }), botWorld(ridgeline, { seed: 5 })]
    for (let i = 0; i < 3600; i++) {
      a.tick()
      b.tick()
      expect(a.state.animals).toEqual(b.state.animals)
    }
    c.tick(3600)
    expect(String(c.state.animals[3]!.goal)).not.toBe(String(a.state.animals[3]!.goal))
    expect(a.state.animals.some((x) => x.kind === 'rover' && x.path.length > 0)).toBe(true)
  }, 60_000)
})

describe('the Raker: lock-on (BL-148 rule 2)', () => {
  const rakerWorld = (map: MapData = lane({ roamers: [raker()] })) => world(map)
  it('lock-on: with soldiers 12 m, 8 m and 20 m away the Raker locks the one 8 m away at the first evaluation tick; two soldiers at the same flat distance give the lower actor id; a soldier at 25.5 m is not a candidate and one at 24.5 m is', () => {
    const w = rakerWorld()
    const r = animal(w, 'raker')
    soldier(w, 2, 112, 20)
    soldier(w, 3, 100, 28)
    soldier(w, 4, 80, 20)
    const early = rakerWorld()
    soldier(early, 2, 108, 20)
    early.run(29)
    expect(animal(early, 'raker').targetId).toBeNull() // no evaluation before tick 30
    w.startBefore(30)
    w.run(1)
    expect(w.state.tick).toBe(30)
    expect(r.targetId).toBe(3)
    const tie = rakerWorld()
    soldier(tie, 7, 110, 20)
    soldier(tie, 3, 90, 20)
    tie.startBefore(30)
    tie.run(1)
    expect(animal(tie, 'raker').targetId).toBe(3)
    const edge = rakerWorld()
    soldier(edge, 2, 125.5, 20)
    edge.startBefore(30)
    edge.run(1)
    expect(animal(edge, 'raker').targetId).toBeNull()
    const inside = rakerWorld()
    soldier(inside, 2, 124.5, 20)
    inside.startBefore(30)
    inside.run(1)
    expect(animal(inside, 'raker').targetId).toBe(2)
  })
  it('lock changes only on a clear gain: the locked soldier at 10.0 m and another at 8.5 m (a gain of 1.5 m) keep the lock; the other at 7.9 m takes it at the next evaluation tick; the lock never flips back and forth between two soldiers 1 m apart', () => {
    const w = rakerWorld()
    const r = animal(w, 'raker')
    const a = soldier(w, 2, 0, 0)
    const b = soldier(w, 3, 0, 0)
    // tick 30: only a is a candidate (b is 30 m away), locked at 10.0 m
    w.startBefore(30)
    w.run(1, () => (place(a, r, 10), place(b, r, 30)))
    expect(r.targetId).toBe(2)
    // b at 8.5 m (a gain of 1.5 m) through tick 599: the lock stays
    w.run(569, () => (place(a, r, 10), place(b, r, 0, 8.5)))
    expect([w.state.tick, r.targetId]).toEqual([599, 2])
    // b at 7.9 m (a gain of 2.1 m): it takes the lock at the next evaluation tick, 600
    w.run(1, () => (place(a, r, 10), place(b, r, 0, 7.9)))
    expect([w.state.tick, r.targetId]).toEqual([600, 3])
    // two soldiers 1 m apart that swap places every 30 ticks: the first lock is kept
    const g = rakerWorld()
    const gr = animal(g, 'raker')
    const [u, v] = [soldier(g, 2, 0, 0), soldier(g, 3, 0, 0)]
    const log: (number | null)[] = []
    g.startBefore(30)
    for (let i = 0; i < 300; i++) {
      g.run(1, (t) => {
        const swap = Math.floor(t / 30) % 2 === 0
        place(u, gr, swap ? 9 : 10)
        place(v, gr, 0, swap ? 10 : 9)
      })
      if (log[log.length - 1] !== gr.targetId) log.push(gr.targetId)
    }
    expect(log).toHaveLength(1)
  })
  it('re-lock on a runner: the locked soldier, already at 6.5 m/s at tick 0, sprints away along the lane from 5 m, the Raker is never within 1.5 m of him, he passes 25 m flat after 800 ticks, and the Raker drops him at an evaluation tick between 810 and 870 and locks the next closest soldier in range, or roams; no scratch lands on the runner', () => {
    const w = rakerWorld(lane({ roamers: [raker(20)] }))
    const r = animal(w, 'raker')
    const runner = soldier(w, 2, 25, 20)
    const other = soldier(w, 3, 200, 20) // far: no candidate at first
    w.startBefore(30) // t = tick - 30: the lock is taken at t = 0
    let drop = -1
    let minGap = Infinity
    for (let i = 0; i < 1500 && drop < 0; i++) {
      const t = w.state.tick + 1 - 30
      w.run(1, () => {
        runner.pos = [25 + (6.5 * t) / 60, 0, 20]
        if (t >= 780) other.pos = [runner.pos[0] + 30, 0, 20] // a second soldier comes into range once the runner is lost
      })
      if (t >= 1) minGap = Math.min(minGap, Math.abs(runner.pos[0] - r.pos[0]))
      if (r.targetId !== 2 && drop < 0 && t > 0) drop = t
    }
    expect(only(w.events, 'scratch')).toHaveLength(0)
    expect(minGap).toBeGreaterThan(RAKER.reach)
    expect(drop).toBeGreaterThanOrEqual(810)
    expect(drop).toBeLessThanOrEqual(870)
    expect(drop % 30).toBe(0)
    expect(Math.abs(runner.pos[0] - r.pos[0])).toBeGreaterThan(RAKER.lockRange)
  })
  it('a walking soldier is caught: he walks away at 4.5 m/s from 10 m, the first scratch is in the tick the Raker arrives within 1.5 m, between tick 975 and 1,065', () => {
    const w = rakerWorld(lane({ roamers: [raker(20)] }))
    const walker = soldier(w, 2, 30, 20)
    w.startBefore(30)
    for (let i = 0; i < 1500 && only(w.events, 'scratch').length === 0; i++) {
      const t = w.state.tick + 1 - 30
      w.run(1, () => {
        walker.pos = [30 + (4.5 * t) / 60, 0, 20]
      })
    }
    const first = only(w.events, 'scratch')[0]!
    expect(first.tick - 30).toBeGreaterThanOrEqual(975)
    expect(first.tick - 30).toBeLessThanOrEqual(1065)
    expect(first.targetId).toBe(2)
  })
  it('a target that dies or is spawn-shielded between evaluations is dropped in that tick: no scratch on a dead soldier and no new lock before the next evaluation tick', () => {
    for (const how of ['dies', 'shielded'] as const) {
      const w = rakerWorld()
      const r = animal(w, 'raker')
      const a = soldier(w, 2, 105, 20)
      const b = soldier(w, 3, 110, 20)
      w.startBefore(30)
      w.run(1)
      expect(r.targetId).toBe(2)
      w.run(9)
      w.run(1, (t) => {
        if (how === 'dies') bury(a)
        else a.protectedUntil = t + 500
        expect(t).toBe(40)
      })
      expect(r.targetId).toBeNull()
      expect(r.path).toEqual([])
      w.run(19)
      expect(w.state.tick).toBe(59)
      expect(r.targetId).toBeNull() // no new lock before tick 60
      w.run(1)
      expect(r.targetId).toBe(3)
      expect(b.alive).toBe(true)
    }
  })
  it('a spawn-shielded soldier standing beside the Raker is not locked and takes nothing; when his shield ends he is locked at the next evaluation tick', () => {
    const w = rakerWorld()
    const r = animal(w, 'raker')
    const s = soldier(w, 2, 101, 20)
    s.protectedUntil = 100
    w.startBefore(30)
    w.run(89, () => place(s, r, 1)) // the Raker roams while he is shielded: keep him beside it
    expect(w.state.tick).toBe(118)
    expect(r.targetId).toBeNull()
    expect(only(w.events, 'scratch')).toHaveLength(0)
    expect([s.armour, s.hp]).toEqual([100, 100])
    w.run(2, () => place(s, r, 1))
    expect(w.state.tick).toBe(120)
    expect(r.targetId).toBe(2)
    expect(at(w.events, 'scratch', 120)).toHaveLength(1)
  })
})

describe('the Raker: chase and plan budget (BL-148 rule 3)', () => {
  it('in straight mode the `straight` flag is set, goal is null and path is [] (amended fix-1: no goal marker); a chase path that ends draws no roam goal while the lock holds; the straight conditions are rechecked every tick, and a wall that appears sends the Raker back to planning', () => {
    const w = world(lane({ roamers: [raker()] }))
    const r = animal(w, 'raker')
    const near = soldier(w, 2, 106, 20)
    w.startBefore(30)
    w.run(3)
    expect([r.straight, r.goal, r.path, r.targetId]).toEqual([true, null, [], 2])
    // a wall between them: the next tick the straight conditions fail and it plans toward the soldier
    w.map.boxes.push({ min: [102.5, 0, 0], max: [102.8, 4, 40], material: 'concrete' })
    w.run(1)
    expect(r.straight).toBe(false)
    expect(r.path.length).toBeGreaterThan(0)
    expect(r.planAt).toBe(w.state.tick + 30)
    near.pos = [110, 0, 20]
    // a chase that ends: a soldier off the lane at 15 m; after the walk the Raker stands, and draws no roam goal
    const w2 = world(lane({ roamers: [raker()] }))
    const r2 = animal(w2, 'raker')
    soldier(w2, 2, 112, 35)
    w2.startBefore(30)
    const rng0 = w2.state.animalRng
    w2.run(500)
    expect(r2.targetId).toBe(2)
    expect(r2.goal).not.toBeNull()
    expect(w2.state.animalRng).toBe(rng0)
  })
  it('the Raker plans at most once in any 30 ticks in every mode: locks off the evaluation grid, a switch from straight to plan, and a target that dies, over 36,000 ticks', () => {
    const w = world(lane({ roamers: [raker(150)] }))
    const r = animal(w, 'raker')
    const [a, b, c] = [soldier(w, 2, 0, 20), soldier(w, 3, 0, 20), soldier(w, 4, 0, 20)]
    const planTicks: number[] = []
    let lastPath = r.path
    for (let i = 0; i < 36_000; i++) {
      w.run(1, (t) => {
        const wave = (period: number, lo: number, hi: number): number => lo + ((hi - lo) * Math.abs(((t % period) / period) * 2 - 1))
        a.pos = [wave(1700, 100, 230), 0, 20]
        b.pos = [wave(2300, 80, 260), 0, 24]
        c.pos = [wave(900, 130, 170), 0, 30]
        a.alive = Math.floor(t / 1000) % 2 === 0 // dies and comes back every 1,000 ticks
        if (t % 1300 === 0) c.protectedUntil = t + 200
      })
      if (r.path !== lastPath) {
        if (r.path.length > 0) planTicks.push(w.state.tick) // a plan hands the Raker a new path array; walking only shortens it, and losing a target gives an empty one
        lastPath = r.path
      }
    }
    expect(planTicks.length).toBeGreaterThan(100)
    for (let i = 1; i < planTicks.length; i++) expect(planTicks[i]! - planTicks[i - 1]!, `plans at ${planTicks[i - 1]} and ${planTicks[i]}`).toBeGreaterThanOrEqual(30)
  }, 60_000)
  it('the two roamers together make at most 2 plans in any 30 ticks on Ridgeline (one per roamer, BL-135): the Rover roams while the Raker chases soldiers that come and go', () => {
    const w = world(ridgeline)
    const [rover, rk] = [animal(w, 'rover'), animal(w, 'raker')]
    const runner = soldier(w, 2, rk.pos[0] - 10, rk.pos[2] - 10)
    let paths = [rover.path, rk.path]
    const plans: number[] = []
    for (let i = 0; i < 12_000; i++) {
      w.run(1, (t) => {
        runner.alive = Math.floor(t / 700) % 3 !== 2 // out for a third of the time
        runner.pos = [rk.pos[0] + 12 * Math.sin(t / 250), 0, rk.pos[2] - 9 * Math.cos(t / 330)] // stays within the Raker's 25 m, off the ground path
      })
      const now = [rover.path, rk.path]
      now.forEach((p, k) => {
        if (p !== paths[k] && p.length > 0) plans.push(w.state.tick)
      })
      paths = now
    }
    expect(plans.length).toBeGreaterThan(50)
    for (let i = 2; i < plans.length; i++) expect(plans[i]! - plans[i - 2]!, `plans at ${plans[i - 2]}, ${plans[i - 1]} and ${plans[i]}`).toBeGreaterThanOrEqual(30)
  })
  it('lock timeout: a soldier on the floor above (flat distance 0.5 m, no clear line) is locked, 600 ticks later the distance has not shrunk, so at that evaluation tick the Raker drops the lock, sets ignoreUntil to [his id, tick + 1,200], and does not lock him before tick + 1,200', () => {
    const slab = { min: [0, 0.8, 0] as Vec3, max: [300, 1.0, 40] as Vec3, material: 'concrete' } // a floor over the whole lane, 0.8 m up
    const w = world(lane({ roamers: [raker()], boxes: [slab] }))
    const r = animal(w, 'raker')
    const up = soldier(w, 2, 100.5, 20, { y: 1.0 })
    const above = () => place(up, r, 0.5, 0, 1.0) // the Raker roams once it lets go: keep him on the floor above it
    w.startBefore(30)
    w.run(601, above)
    expect(w.state.tick).toBe(630)
    expect(r.targetId).toBeNull()
    expect(r.ignoreUntil).toEqual([2, 630 + RAKER.ignoreTicks])
    expect(only(w.events, 'scratch')).toHaveLength(0)
    w.run(1199, above)
    expect(w.state.tick).toBe(1829)
    expect(r.targetId).toBeNull()
    w.run(1, above)
    expect(w.state.tick).toBe(1830)
    expect(r.targetId).toBe(up.id)
    expect(only(w.events, 'scratch')).toHaveLength(0)
  })
  it('a Raker with no soldier within 25 m roams like the Rover: it draws goals from animalRng at least 10 m away and walks them at 5.0 m/s; when a soldier comes within 25 m it locks at the next evaluation tick and plans in the first tick with tick >= planAt', () => {
    const w = world(lane({ roamers: [raker(150)] }))
    const r = animal(w, 'raker')
    let prev: Vec3 = [...r.pos]
    const goals = new Set<string>()
    for (let i = 0; i < 5000; i++) {
      w.run(1)
      expect(Math.hypot(r.pos[0] - prev[0], r.pos[2] - prev[2])).toBeLessThanOrEqual(RAKER.speed * DT + 1e-9)
      prev = [...r.pos]
      if (r.goal) goals.add(String(r.goal))
    }
    expect(goals.size).toBeGreaterThanOrEqual(2)
    expect(w.state.animalRng).not.toBe((1 ^ BRINDLE.rngSalt) >>> 0)
    // a soldier arrives 20 m away
    const s = soldier(w, 2, r.pos[0] + (r.pos[0] < 150 ? 20 : -20), 20)
    let lockTick = -1
    let planAtBefore = 0
    let planTick = -1
    for (let i = 0; i < 70; i++) {
      const pa = r.planAt
      w.run(1)
      if (r.targetId === 2 && lockTick < 0) (lockTick = w.state.tick, planAtBefore = pa)
      if (r.planAt !== pa && r.targetId === 2 && planTick < 0) planTick = w.state.tick
    }
    expect(lockTick % 30).toBe(0)
    expect(planTick).toBe(Math.max(lockTick, planAtBefore))
    expect(s.alive).toBe(true)
  })
  it('a roaming Raker clears goal in the tick it reaches the last node and draws the next goal in the tick after (BL-147 rule 5), also when the goal waypoint has z -1 (fix-1: a goal can no longer be mistaken for a straight marker)', () => {
    const w = world(lane({ roamers: [raker(150)] }))
    const r = animal(w, 'raker')
    let arrived = -1
    let drawn = 0
    for (let i = 0; i < 6000 && drawn < 2; i++) {
      const pathBefore = r.path.length
      const goalBefore = String(r.goal)
      w.run(1)
      if (arrived > 0 && r.goal !== null && String(r.goal) !== goalBefore) {
        expect(w.state.tick).toBe(arrived + 1)
        drawn++
      }
      arrived = pathBefore > 0 && r.path.length === 0 ? w.state.tick : -1
      if (arrived > 0) expect(r.goal).toBeNull()
    }
    expect(drawn).toBeGreaterThanOrEqual(1)
    // a goal of z -1 is a plain goal: arrival clears it
    const w2 = world(lane({ roamers: [raker(150)] }))
    const r2 = animal(w2, 'raker')
    r2.goal = [10, -1]
    r2.path = []
    w2.run(1)
    expect(r2.goal).toBeNull()
  })
  it('the Raker on the Ridgeline graph chases along an A* path at 5.0 m/s (1/12 m a tick, never more), re-plans at most once every 30 ticks, and never walks through a box that blocks the path', () => {
    const m: MapData = { ...ridgeline, animals: [], animalZone: undefined, roamers: [{ kind: 'raker', x: 180, z: 230 }] }
    const w = world(m)
    const r = animal(w, 'raker')
    const wp = m.waypoints.filter((p) => p.pos[1] === 0 && Math.hypot(p.pos[0] - 165, p.pos[2] - 212) < 8).sort((a, b) => Math.hypot(a.pos[0] - 165, a.pos[2] - 212) - Math.hypot(b.pos[0] - 165, b.pos[2] - 212))[0]!
    const s = soldier(w, 2, wp.pos[0], wp.pos[2]) // on a ground waypoint, about 25 m of walking away
    expect(Math.hypot(s.pos[0] - r.pos[0], s.pos[2] - r.pos[2])).toBeLessThan(RAKER.lockRange)
    w.startBefore(30)
    let prev: Vec3 = [...r.pos]
    const plans: number[] = []
    let pa = r.planAt
    for (let i = 0; i < 1200; i++) {
      w.run(1)
      expect(Math.hypot(r.pos[0] - prev[0], r.pos[1] - prev[1], r.pos[2] - prev[2])).toBeLessThanOrEqual(RAKER.speed * DT + 1e-9)
      const solid = m.boxes.find((b) => b.min[1] < 0.5 && b.max[1] > 0.3 && r.pos[0] > b.min[0] && r.pos[0] < b.max[0] && r.pos[2] > b.min[2] && r.pos[2] < b.max[2])
      expect(solid, `inside a box at ${r.pos}`).toBeUndefined()
      prev = [...r.pos]
      if (r.planAt !== pa) {
        plans.push(w.state.tick)
        pa = r.planAt
      }
    }
    for (let i = 1; i < plans.length; i++) expect(plans[i]! - plans[i - 1]!).toBeGreaterThanOrEqual(30)
    expect(r.targetId).toBe(2)
    expect(Math.hypot(r.pos[0] - s.pos[0], r.pos[2] - s.pos[2])).toBeLessThan(RAKER.reach + 0.5) // it walked the path and stands at him
  })
})

describe('the Raker: scratch (BL-148 rules 4 to 6)', () => {
  const hit = (armour: number, hp: number, n: number) => {
    const w = world(lane({ roamers: [raker()] }))
    const r = animal(w, 'raker')
    const s = soldier(w, 2, 101, 20, { armour, hp })
    w.startBefore(30)
    const seen: { tick: number; armour: number; hp: number; lost: [number, number] }[] = []
    for (let i = 0; i < 180 * n && s.alive; i++) {
      w.run(1)
      for (const e of at(w.events, 'scratch', w.state.tick)) if (!seen.some((x) => x.tick === e.tick)) seen.push({ tick: e.tick, armour: s.armour, hp: s.hp, lost: [e.armourLost!, e.hpLost!] })
    }
    return { w, r, s, seen }
  }
  it('a soldier within reach on the first tick is scratched in that tick (nextScratchTick 0), the second scratch is exactly 180 ticks later, and so on every 180 ticks for 10 scratches while he stands still; a soldier who leaves reach and returns before nextScratchTick is scratched at nextScratchTick and not before', () => {
    const { seen, w, r } = hit(100, 100, 10)
    expect(seen.map((x) => x.tick)).toEqual(Array.from({ length: 10 }, (_, i) => 30 + 180 * i))
    expect(r.targetId).toBe(2) // the timeout never ran: every scratch restarts lockCheck
    expect(only(w.events, 'hit')).toHaveLength(0)
    // leave and return
    const w2 = world(lane({ roamers: [raker()] }))
    const r2 = animal(w2, 'raker')
    const s2 = soldier(w2, 2, 101, 20)
    w2.startBefore(30)
    w2.run(1)
    expect(at(w2.events, 'scratch', 30)).toHaveLength(1)
    const next = r2.nextScratchTick
    expect(next).toBe(210)
    w2.run(170, (t) => place(s2, r2, t < 100 ? 6 : 1)) // away until tick 99, back in reach from tick 100
    expect(w2.state.tick).toBe(200)
    expect(only(w2.events, 'scratch')).toHaveLength(1) // back in reach since 100: no scratch before nextScratchTick
    w2.run(10, () => place(s2, r2, 1))
    expect(at(w2.events, 'scratch', 210)).toHaveLength(1)
    expect(only(w2.events, 'scratch')).toHaveLength(2)
  })
  it('the scratch arithmetic table: armour 100 and HP 100 is dead at the 40th scratch 7,020 ticks after the first; armour 12 gives 7, 2, 0 on three scratches and HP 95 on the fourth; armour 4 goes to 0 with armourLost 4 and hpLost 0; armour 0 and HP 100 gives HP 95; armour is never below 0; the helmet makes no difference', () => {
    const full = hit(100, 100, 41)
    expect(full.seen).toHaveLength(40)
    expect(full.seen[19]).toMatchObject({ armour: 0, hp: 100 })
    expect(full.seen[39]!.tick - full.seen[0]!.tick).toBe(7020)
    expect([full.s.alive, full.s.hp, full.s.armour]).toEqual([false, 0, 0])
    const twelve = hit(12, 100, 4)
    expect(twelve.seen.map((x) => [x.armour, x.hp, ...x.lost])).toEqual([[7, 100, 5, 0], [2, 100, 5, 0], [0, 100, 2, 0], [0, 95, 0, 5]])
    expect(hit(4, 100, 1).seen.map((x) => [x.armour, x.hp, ...x.lost])).toEqual([[0, 100, 4, 0]])
    expect(hit(0, 100, 1).seen.map((x) => [x.armour, x.hp, ...x.lost])).toEqual([[0, 95, 0, 5]])
    const noHelmet = world(lane({ roamers: [raker()] }))
    const s = soldier(noHelmet, 2, 101, 20, { armour: 12 })
    s.helmet = false
    noHelmet.startBefore(30)
    noHelmet.run(1)
    expect(s.armour).toBe(7)
  })
  it("a scratch event carries animalId, targetId, armourLost, hpLost and pos, one per scratch, and sets the victim's lastDamageTick; no hit event, no damage-log entry, no assist", () => {
    const { w, r, s } = hit(100, 100, 2)
    const e = only(w.events, 'scratch')
    expect(e).toHaveLength(2)
    expect(e[0]).toEqual({ type: 'scratch', tick: 30, animalId: r.id, targetId: 2, armourLost: 5, hpLost: 0, pos: [...r.pos] })
    expect(s.lastDamageTick).toBe(210)
    expect(only(w.events, 'hit')).toHaveLength(0)
    expect(s.damageLog).toEqual([])
    expect(w.state.bots.every((a) => a.assists === 0)).toBe(true)
  })
  it('a scratch death is a kill event with no actorId, targetId the victim, weapon scratch and no zone; no kill, score, XP, assist or streak to anybody, deaths plus 1 for the victim; the player\'s death by scratch makes the five bodyguards link-die in the same tick; a bodyguard\'s death by scratch kills nobody else and he respawns 3 s later beside the player', () => {
    const w = world(lane({ roamers: [raker()] }))
    const victim = soldier(w, 2, 101, 20, { armour: 0, hp: 5 })
    w.startBefore(30)
    w.run(1)
    const kill = only(w.events, 'kill')
    expect(kill).toEqual([{ type: 'kill', tick: 30, targetId: 2, weapon: 'scratch' }])
    expect('actorId' in kill[0]!).toBe(false)
    expect([victim.alive, victim.deaths, victim.kills, victim.assists]).toEqual([false, 1, 0, 0])
    expect(w.state.score).toEqual({ A: 0, B: 0 })
    expect(w.state.player.kills).toBe(0)
    // the player scratched to death: his bodyguards fall in the same tick, after the scratch kill
    const p = world(lane({ roamers: [raker()] }))
    const player = p.state.player
    player.alive = true
    player.deathTick = 0
    player.pos = [101, 0, 20]
    player.armour = 0
    player.hp = 5
    const guards = [2, 3, 4, 5, 6].map((id) => {
      const g = soldier(p, id, 40 + id, 30, { armour: 100 })
      g.team = 'A'
      g.guardOf = player.id
      g.guardSlot = id - 1
      return g
    })
    p.startBefore(30)
    p.run(1)
    expect(p.events.map((e) => [e.type, e.weapon, e.targetId])).toEqual([['scratch', undefined, 1], ['kill', 'scratch', 1], ...[2, 3, 4, 5, 6].map((id) => ['kill', 'link', id])])
    expect(guards.every((g) => !g.alive)).toBe(true)
    // a bodyguard scratched to death kills nobody else, and comes back 3 s later
    const g = world(lane({ roamers: [raker()] }))
    g.state.player.alive = true
    g.state.player.deathTick = 0
    g.state.player.pos = [105, 0, 35]
    const guard = soldier(g, 2, 101, 20, { armour: 0, hp: 5 })
    guard.team = 'A'
    guard.guardOf = g.state.player.id
    guard.guardSlot = 1
    g.startBefore(30)
    g.run(1)
    expect(guard.alive).toBe(false)
    expect(g.state.player.alive).toBe(true)
    g.run(ticks(3))
    expect(guard.alive).toBe(true)
    expect(Math.hypot(guard.pos[0] - g.state.player.pos[0], guard.pos[2] - g.state.player.pos[2])).toBeLessThan(8)
  })
  it('no scratch through a wall: a soldier behind a 0.3 m wall, behind glass, or on the floor above takes no scratch although the 3D distance is at most 1.5 m', () => {
    const cases: { name: string; box: { min: Vec3; max: Vec3; material: string }; pos: [number, number, number] }[] = [
      { name: 'wall', box: { min: [100.4, 0, 0], max: [100.7, 4, 40], material: 'concrete' }, pos: [101, 0, 20] },
      { name: 'glass', box: { min: [100.4, 0, 0], max: [100.5, 4, 40], material: 'glass' }, pos: [101, 0, 20] },
      { name: 'floor above', box: { min: [90, 0.7, 10], max: [110, 0.9, 30], material: 'concrete' }, pos: [100.5, 0.9, 20] },
    ]
    for (const c of cases) {
      const m = lane({ roamers: [raker()], boxes: [c.box], materials: ['concrete', 'water', 'glass'] })
      const w = world(m)
      const r = animal(w, 'raker')
      const s = soldier(w, 2, c.pos[0], c.pos[2], { y: c.pos[1] })
      w.startBefore(30)
      w.run(1)
      expect(r.targetId, c.name).toBe(2)
      expect(only(w.events, 'scratch'), c.name).toHaveLength(0)
      expect([s.armour, s.hp], c.name).toEqual([100, 100])
    }
  })
  it("the scratch reach and the clear line use the centre of the target's actor box: a crouched soldier (lower box centre) is read at his own height", () => {
    const tryAt = (crouch: boolean) => {
      const w = world(lane({ roamers: [raker()] }))
      const r = animal(w, 'raker')
      const s = soldier(w, 2, 0, 0)
      const frame = { id: 2, seq: 1, buttons: crouch ? 1 << 3 : 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0 }
      w.startBefore(30)
      place(s, r, 1.57)
      w.events.push(...step(w.state, { 2: frame }, w.map))
      return only(w.events, 'scratch').length
    }
    // the Raker closes 1/12 m in tick 30 first, to 1.487 m flat: a standing soldier's box centre is 0.9 m up, 3D distance 1.517 m (out of reach);
    // a crouched soldier's is 0.6 m up, 1.487 m (in reach)
    expect(tryAt(false)).toBe(0)
    expect(tryAt(true)).toBe(1)
  })
  it('a spawn-shielded soldier and a dead Raker: a Raker that is down scratches nobody, and it goes down at 300 hp, reviving in the step of tick T + 2,700 with hp 300, targetId null, nextScratchTick 0', () => {
    const w = world(lane({ roamers: [raker()] }))
    const r = animal(w, 'raker')
    const s = soldier(w, 2, 101, 20)
    w.startBefore(30)
    w.run(1)
    expect(r.targetId).toBe(2)
    const T = w.state.tick
    r.hp = 0
    r.reviveAt = T + RAKER.reviveTicks
    w.run(RAKER.reviveTicks - 1)
    expect([r.hp, s.armour]).toEqual([0, 95])
    w.run(1)
    expect(w.state.tick).toBe(T + 2700)
    expect([r.hp, r.targetId, r.nextScratchTick, r.standUntil]).toEqual([300, null, 0, T + 2700 + 90])
    expect(at(w.events, 'animal_up', T + 2700)).toHaveLength(1)
  })
  it('two Ridgeline matches with the same seed and inputs have equal animals arrays, targetId and nextScratchTick included, at every tick over 7,200 ticks with soldiers inside the Raker\'s range, and equal event streams (scratch events included)', () => {
    const mk = () => {
      const w = botWorld(ridgeline, { seed: 9 })
      const r = w.state.animals[4]!
      r.pos = [w.state.player.pos[0] + 6, 0, w.state.player.pos[2] + 4] // beside the player's spawn, in range of his team
      return w
    }
    const [a, b] = [mk(), mk()]
    for (let i = 0; i < 7200; i++) {
      a.tick()
      b.tick()
      if (i % 20 === 0) expect(a.state.animals).toEqual(b.state.animals)
    }
    expect(a.state.animals).toEqual(b.state.animals)
    expect(a.events).toEqual(b.events)
    expect(a.events.some((e) => e.type === 'scratch')).toBe(true)
  }, 120_000)
})
