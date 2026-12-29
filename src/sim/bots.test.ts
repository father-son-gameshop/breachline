import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { MapData, Vec3 } from '../map/map'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import { LEVERS_OFF, addBot, addGuard, arena, botWorld, bury, withBot } from '../testing/helpers'
import { type BotBrain, aimErrorRad, brain, canSee, roamGoal, createBotBrains, guardSpot, hearShot, nearestCover, newBrain, spawnBots, thinkAll } from './bots'
import { bodyHeight, eyeHeight, yawVectors } from './movement'
import { type Nav, astar, navOf, pathLength, snap } from './nav'
import { segmentClear } from './raycast'
import { actorName, floorOf } from './selectors'
import { type Actor, type InputFrame, type SimEvent, allActors, bodyguardsOf, buttonMask, createActor, createState, emptyFrame, equip, fullReserve, random } from './state'
import { step } from './step'
import { MOVE, BOT, DT, GUNS, HEALTH, SPREAD, fireInterval, guardReach, ticks } from './tuning'

const rad = (deg: number) => (deg * Math.PI) / 180
const fire = buttonMask('fire')
const ads = buttonMask('ads')
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2])

/** A world with the player (team A, id 1) at (50, 0, 50) and one enemy bot (id 100) at the given spot. */
function duel(opts: { botAt?: Vec3; botYaw?: number; map?: MapData; difficulty?: 'recruit' | 'regular' | 'veteran'; seed?: number } = {}) {
  const w = botWorld(opts.map ?? arena(), { bots: false, difficulty: opts.difficulty, seed: opts.seed })
  const bot = addBot(w, 'B', opts.botAt ?? [50, 0, 40], opts.botYaw ?? Math.PI)
  return { w, bot, brain: w.brains.bots[100]! }
}

// A map where cover C1 is 4.2 m away across a wall but 48 m by path, and cover C2 is 15 m away on an open path.
function coverMap(): MapData {
  const m = arena([{ min: [52, 0, 30], max: [53, 5, 70] }])
  m.waypoints = [
    { id: 0, pos: [49, 0, 50] },
    { id: 1, pos: [35, 0, 50] },
    { id: 2, pos: [54.2, 0, 50] },
    { id: 3, pos: [50, 0, 28] },
    { id: 4, pos: [54.2, 0, 28] },
  ]
  m.edges = [[0, 3], [3, 4], [4, 2], [0, 1]]
  m.coverPoints = [{ pos: [54.2, 0, 50] }, { pos: [35, 0, 50] }]
  return m
}

type World = ReturnType<typeof botWorld>

/** The loop of the test world. `bot` is the measured bot (its frame comes from `brain`; without it `thinkAll` runs every bot). `pre` runs before the brain call of tick `i` (counted from the first call of `drive`), `post` after it and before `step`. */
function drive(w: World, n: number, o: { bot?: number; refill?: boolean; pre?: (i: number) => void; post?: (i: number, frames: Record<number, InputFrame>) => void; hear?: (i: number) => SimEvent[] } = {}): void {
  const full = new Map(allActors(w.state).filter((a) => a.id !== o.bot).map((a) => [a.id, { hp: a.hp, armour: a.armour }]))
  let heard: SimEvent[] = []
  for (let i = 0; i < n; i++) {
    for (const a of allActors(w.state)) {
      const f = full.get(a.id)
      if (f) [a.hp, a.armour] = [f.hp, f.armour]
    }
    const me = w.state.bots.find((x) => x.id === o.bot)
    if (me && o.refill !== false) [me.mag, me.reserve] = [GUNS.kestrel.mag, [90, 0, 90]]
    o.pre?.(i)
    const h = o.hear ? o.hear(i) : heard
    const frames = o.bot === undefined ? thinkAll(w.state, w.brains, w.map, h) : { [o.bot]: brain(w.state, w.brains, o.bot, w.map, h) }
    for (const a of allActors(w.state)) if (a.id !== o.bot && (o.bot !== undefined || a.id === w.state.player.id)) frames[a.id] = { ...emptyFrame(a.id, a.yaw), seq: w.state.tick }
    o.post?.(i, frames)
    heard = step(w.state, frames, w.map)
  }
}


describe('eleven bots (BL-31)', () => {
  it('a started match has 11 bots, 5 on the player team and 6 on the enemy team', () => {
    const w = botWorld(saltworks)
    expect(w.state.bots).toHaveLength(11)
    expect(w.state.bots.filter((b) => b.team === 'A')).toHaveLength(5)
    expect(w.state.bots.filter((b) => b.team === 'B')).toHaveLength(6)
  })
  it('bot names and loadouts follow C9', () => {
    const w = botWorld(saltworks, { seed: 4 })
    const names = w.state.bots.map((b) => w.brains.bots[b.id]!.name)
    expect(names).toEqual(['Meridian-2', 'Meridian-3', 'Meridian-4', 'Meridian-5', 'Meridian-6', 'Ashfall-1', 'Ashfall-2', 'Ashfall-3', 'Ashfall-4', 'Ashfall-5', 'Ashfall-6'])
    for (const b of w.state.bots) {
      expect(b.loadout?.secondary).toBe('p10')
      expect(b.loadout?.primary2).toBeNull() // two guns, no slot 2 (BL-90)
      expect(b.slot).toBe(0)
      expect(b.attachment).toBeNull()
      expect(b.grenades).toBe(0)
      expect(b.rewards).toEqual([])
      expect(b.mag).toBe(GUNS[b.weapon!]!.mag)
    }
  })
  it("each bot's primary is one of the implemented hitscan guns", () => {
    for (let seed = 1; seed <= 5; seed++) {
      for (const b of botWorld(saltworks, { seed }).state.bots) {
        expect(BOT.primaries).toContain(b.loadout!.primary)
        expect(GUNS[b.loadout!.primary]!.missile).toBeUndefined()
      }
    }
  })
  it('across seeds the bots use harrier, gannet and wren and never petrel', () => {
    const used = new Set<string>()
    for (let seed = 1; seed <= 40; seed++) for (const b of botWorld(saltworks, { seed }).state.bots) used.add(b.loadout!.primary)
    for (const gun of ['harrier', 'gannet', 'wren']) expect(used, gun).toContain(gun)
    expect(used).not.toContain('petrel')
    expect(BOT.primaries).not.toContain('petrel')
  })
  it('no bot picks the AK-47 as its primary, over 200 seeds (BL-118, owner 2026-12-16)', () => {
    const used = new Set<string>()
    for (let seed = 1; seed <= 200; seed++) for (const b of botWorld(saltworks, { seed }).state.bots) used.add(b.loadout!.primary)
    expect(used).not.toContain('ak47')
    expect(BOT.primaries).not.toContain('ak47')
  })
  it('no bot picks the Hailstone as its primary, over 200 seeds (BL-89)', () => {
    const used = new Set<string>()
    for (let seed = 1; seed <= 200; seed++) for (const b of botWorld(saltworks, { seed }).state.bots) used.add(b.loadout!.primary)
    expect(used).not.toContain('hailstone')
    expect(BOT.primaries).not.toContain('hailstone')
  })
  it('across seeds the bots use aug, p90, xm1014 and m249, never awp, ak47, petrel or hailstone, and every bot keeps the P-10 as its secondary (BL-31, BL-129)', () => {
    const used = new Set<string>()
    for (let seed = 1; seed <= 200; seed++) {
      for (const b of botWorld(saltworks, { seed }).state.bots) {
        used.add(b.loadout!.primary)
        expect(b.loadout!.secondary).toBe('p10')
      }
    }
    for (const gun of ['aug', 'p90', 'xm1014', 'm249']) expect(used, gun).toContain(gun)
    for (const gun of ['awp', 'ak47', 'petrel', 'hailstone']) {
      expect(used, gun).not.toContain(gun)
      expect(BOT.primaries, gun).not.toContain(gun)
    }
    expect(BOT.primaries).toHaveLength(11)
  })
  it('ids are unique numbers and the bots stand on distinct own-team spawns', () => {
    const w = botWorld(saltworks)
    const ids = allActors(w.state).map((a) => a.id)
    expect(new Set(ids).size).toBe(12)
    for (const team of ['A', 'B'] as const) {
      const spots = allActors(w.state).filter((a) => a.team === team).map((a) => a.pos.join())
      expect(new Set(spots).size).toBe(spots.length)
    }
  })
  it('11 bots run 60 s of sim steps with no exception, staying inside the map and finite', { timeout: 30_000 }, () => {
    const w = botWorld(saltworks, { seed: 3 })
    w.tick(60 * 60)
    for (const a of allActors(w.state)) {
      expect(a.pos.every(Number.isFinite)).toBe(true)
      expect(a.pos[0]).toBeGreaterThanOrEqual(0)
      expect(a.pos[0]).toBeLessThanOrEqual(80)
      expect(a.pos[2]).toBeGreaterThanOrEqual(0)
      expect(a.pos[2]).toBeLessThanOrEqual(60)
    }
    expect(w.events.some((e) => e.type === 'shot')).toBe(true)
  })
  it('bots roam: after 20 s most bots have moved far from their spawn', () => {
    const w = botWorld(saltworks, { seed: 2 })
    const start = w.state.bots.map((b) => [...b.pos] as Vec3)
    w.tick(20 * 60)
    const moved = w.state.bots.filter((b, i) => flat(b.pos, start[i]!) > 5)
    expect(moved.length).toBeGreaterThanOrEqual(8)
  })
})

describe('bot state machine (BL-32)', () => {
  it('ROAM → ENGAGE on sight', () => {
    const d = duel()
    expect(d.brain.state).toBe('ROAM')
    d.w.tick(1)
    expect(d.brain.state).toBe('ENGAGE')
    expect(d.brain.target).toBe(1)
  })
  it('ENGAGE → SEEK after the lose-sight grace; SEEK → ROAM after 5.0 s (BL-181 (a) off by cast: the arrival rule has its own test 20)', () => {
    withBot({ seekArrive: 1e9 }, () => {
      const d = duel()
      d.w.tick(1)
      expect(d.brain.state).toBe('ENGAGE')
      d.w.state.player.pos = [50, 0, 10] // behind the bot: out of sight, alive
      d.w.tick(BOT.loseSightTicks + 1)
      expect(d.brain.state).toBe('SEEK')
      let n = 1
      while (d.brain.state === 'SEEK' && n < 1000) {
        d.w.tick(1)
        n++
      }
      expect(d.brain.state).toBe('ROAM')
      expect(Math.abs(n - ticks(BOT.seekTime))).toBeLessThanOrEqual(2)
    })
  })
  it('ENGAGE holds at tick 179 after sight is lost and goes to SEEK at tick 180; during the grace it keeps its target, aims at lastKnown, does not fire and draws no random number (BL-32)', () => {
    const d = duel()
    d.w.map.coverPoints = [{ pos: [50, 0, 36] }] // cover in range, so ENGAGE walks and never strafes (a strafe draws)
    d.w.tick(1)
    expect(d.brain.state).toBe('ENGAGE')
    d.w.state.player.pos = [50, 0, 10] // behind the bot: out of sight, alive
    const rng = d.w.brains.rng
    const lastKnown = d.brain.lastKnown
    d.brain.fireUntil = 1e9 // a burst under way must stop
    d.w.tick(BOT.loseSightTicks - 1) // sightless brain steps L .. L + 178
    d.w.tick(1) // step L + 179
    expect(d.brain.state).toBe('ENGAGE')
    expect(d.brain.target).toBe(1)
    expect(d.brain.lastKnown).toEqual(lastKnown)
    expect(d.w.brains.rng).toBe(rng)
    expect(d.w.recorded.slice(-BOT.loseSightTicks).every((f) => (f[100]!.buttons & fire) === 0)).toBe(true)
    d.w.tick(1) // step L + 180
    expect(d.brain.state).toBe('SEEK')
  })
  it('sight regained during the grace continues ENGAGE with the same target and engageStart (BL-32)', () => {
    const d = duel()
    d.w.tick(1)
    const start = d.brain.engageStart
    d.w.state.player.pos = [50, 0, 10]
    d.w.tick(100)
    expect(d.brain.state).toBe('ENGAGE')
    d.w.state.player.pos = [50, 0, 50]
    d.w.tick(1)
    expect(d.brain.state).toBe('ENGAGE')
    expect(d.brain.lostAt).toBe(-1)
    expect(d.brain.target).toBe(1)
    expect(d.brain.engageStart).toBe(start)
    d.w.state.player.pos = [50, 0, 10]
    d.w.tick(BOT.loseSightTicks - 1) // the grace starts again from zero
    expect(d.brain.state).toBe('ENGAGE')
  })
  it("the target's death ends the grace at once (BL-32)", () => {
    const d = duel()
    d.w.tick(1)
    d.w.state.player.pos = [50, 0, 10]
    d.w.tick(10)
    expect(d.brain.state).toBe('ENGAGE')
    bury(d.w.state.player)
    d.w.tick(1)
    expect(d.brain.state).toBe('SEEK')
  })
  it('two enemy bots on a grazing sight line each reach their cover point instead of cycling ENGAGE and SEEK (BL-32; BL-178 off by cast: 64 m apart the bots would walk in)', () => withBot({ fireRange: 1e9 }, () => {
    // the robot's Longshore s22 positions: they see each other at 64 m along a line that grazes a wall corner by 1.7 cm
    const w = botWorld(longshore, { bots: false })
    bury(w.state.player)
    const p3: Vec3 = [9.82, 0, 17.41]
    const p12: Vec3 = [72.24, 0, 3.0]
    const yawTo = (from: Vec3, to: Vec3) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))
    const a = addBot(w, 'A', p3, yawTo(p3, p12), 3)
    const b = addBot(w, 'B', p12, yawTo(p12, p3), 12)
    let [closestA, closestB] = [Infinity, Infinity] // they hold the cover for the grace, then go on to SEEK: the closest approach counts
    for (let i = 0; i < 300; i++) {
      w.tick(1)
      closestA = Math.min(closestA, flat(a.pos, [10.6, 0, 21]))
      closestB = Math.min(closestB, flat(b.pos, [76.6, 0, 7]))
    }
    expect(closestA).toBeLessThan(1)
    expect(closestB).toBeLessThan(1)
  }))
  it('SEEK → ENGAGE when the enemy is seen again', () => {
    const d = duel()
    d.w.tick(1)
    d.w.state.player.pos = [50, 0, 10]
    d.w.tick(BOT.loseSightTicks + 1)
    expect(d.brain.state).toBe('SEEK')
    d.w.state.player.pos = [50, 0, 60]
    d.w.tick(2)
    expect(d.brain.state).toBe('ENGAGE')
  })
  it('HP 34 → RETREAT, HP 35 does not', () => {
    const lo = duel({ botAt: [50, 0, 20] })
    lo.bot.hp = 34
    bury(lo.w.state.player)
    lo.w.tick(1)
    expect(lo.brain.state).toBe('RETREAT')
    const hi = duel({ botAt: [50, 0, 20] })
    hi.bot.hp = 35
    bury(hi.w.state.player)
    hi.w.tick(1)
    expect(hi.brain.state).toBe('ROAM')
  })
  it('HP 34 in ROAM, SEEK or ENGAGE also goes to RETREAT', () => {
    for (const from of ['ROAM', 'SEEK', 'ENGAGE'] as const) {
      const d = duel()
      d.brain.state = from
      if (from === 'ENGAGE') d.brain.target = 1
      d.bot.hp = 34
      d.w.tick(1)
      expect(d.brain.state, from).toBe('RETREAT')
    }
  })
  it('ENGAGE picks the nearest visible enemy', () => {
    const d = duel({ botAt: [50, 0, 50 + 0] })
    d.w.state.player.pos = [50, 0, 30] // 20 m ahead
    addBot(d.w, 'A', [50, 0, 38], 0, 101) // 12 m ahead: nearer
    d.bot.pos = [50, 0, 50]
    d.bot.yaw = 0
    d.w.tick(1)
    expect(d.brain.target).toBe(101)
  })
  it('ENGAGE moves to a cover point within 8 m and crouches in it', () => {
    const m = arena()
    m.coverPoints = [{ pos: [50, 0, 44] }]
    const d = duel({ map: m, botAt: [50, 0, 50], botYaw: 0 })
    d.w.state.player.pos = [50, 0, 25] // 25 m: at 30 m (above 28 m, BL-178) the bot would walk in
    d.w.state.player.hp = 1e9
    d.w.tick(120)
    expect(d.brain.state).toBe('ENGAGE')
    expect(flat(d.bot.pos, [50, 0, 44])).toBeLessThanOrEqual(BOT.coverRadius)
    expect(d.bot.stance).toBe('crouch')
  })
  it('ENGAGE strafes when no cover point is near: the sideways position changes over time', () => {
    const d = duel({ botAt: [50, 0, 50], botYaw: 0 })
    d.w.state.player.pos = [50, 0, 25] // 25 m: at 30 m (above 28 m, BL-178) the bot would walk in
    d.w.state.player.hp = 1e9
    const xs = new Set<number>()
    for (let i = 0; i < 6; i++) {
      d.w.tick(30)
      xs.add(Math.round(d.bot.pos[0]))
    }
    expect(xs.size).toBeGreaterThan(2)
  })
  it('BotBrains survives a JSON round trip and is not part of the sim world state', () => {
    const w = botWorld(saltworks, { seed: 6 })
    w.tick(600)
    expect(JSON.parse(JSON.stringify(w.brains))).toEqual(w.brains)
    expect(Object.values(w.brains.bots).every((b) => Number.isInteger(b.lostAt))).toBe(true) // BL-32 grace field, -1 or a tick
    expect('brains' in w.state).toBe(false)
    expect('state' in w.state.bots[0]!).toBe(false)
    expect(typeof w.brains.rng).toBe('number')
  })
  it('cover points and actors snap to the nearest waypoint with clear line of sight', () => {
    const m = coverMap()
    expect(snap(m, [51.95, 0, 50])).toBe(0) // waypoint 2 is nearer (2.25 m) but behind the wall
    expect(snap(m, [54.2, 0, 50])).toBe(2)
    expect(snap(m, [35.5, 0, 50])).toBe(1)
  })
})

/** The Control fixture of the 'Control rules' tests and of BL-178 test 26: a bot (B, id 100) at (50, 0, 50), the player buried, the three points with the given owners. Control is not built; a match never has points. */
function control(owners: Record<'A' | 'B' | 'C', 'A' | 'B' | null>) {
  const m = arena()
  m.waypoints = [
    { id: 0, pos: [50, 0, 50] },
    { id: 1, pos: [20, 0, 50] },
    { id: 2, pos: [50, 0, 15] },
    { id: 3, pos: [50, 0, 90] },
  ]
  m.edges = [[0, 1], [0, 2], [0, 3]]
  m.capturePoints = [
    { id: 'A', pos: [20, 0, 50], radius: 4 },
    { id: 'B', pos: [50, 0, 15], radius: 4 },
    { id: 'C', pos: [50, 0, 90], radius: 4 },
  ]
  const d = duel({ map: m, botAt: [50, 0, 50], botYaw: 0 })
  d.w.state.mode = 'control'
  bury(d.w.state.player)
  d.w.state.points = (['A', 'B', 'C'] as const).map((id) => ({ id, owner: owners[id], capturingTeam: null, progress: 0, contested: false }))
  return d
}

describe('Control rules (BL-32, C9)', () => {
  it('ROAM in Control targets the nearest point the team does not own', () => {
    const d = control({ A: 'B', B: 'A', C: null })
    d.w.tick(1)
    expect(d.brain.goalPoint).toBe('B') // A is owned; B (35 m) is nearer than C (40 m)
  })
  it('with all three points owned, ROAM goes to the nearest owned point and holds within its radius', () => {
    const d = control({ A: 'B', B: 'B', C: 'B' })
    d.w.tick(1)
    expect(d.brain.goalPoint).toBe('A')
    d.w.tick(600)
    expect(flat(d.bot.pos, [20, 0, 50])).toBeLessThanOrEqual(4)
    d.w.tick(120)
    expect(flat(d.bot.pos, [20, 0, 50])).toBeLessThanOrEqual(4)
    expect(d.brain.goalPoint).toBe('A')
  })
  it('a capturing bot stays inside the radius until captured or until it engages', () => {
    const d = control({ A: 'B', B: 'A', C: null })
    d.w.tick(600)
    expect(d.brain.goalPoint).toBe('B')
    expect(flat(d.bot.pos, [50, 0, 15])).toBeLessThanOrEqual(4)
    d.w.tick(120)
    expect(flat(d.bot.pos, [50, 0, 15])).toBeLessThanOrEqual(4)
    d.w.state.points.find((p) => p.id === 'B')!.owner = 'B' // captured: the bot moves on to the next point
    d.w.tick(1)
    expect(d.brain.goalPoint).toBe('C')
  })
})

describe('navigation (BL-33)', () => {
  const nav: Nav = {
    pos: [[0, 0, 0], [10, 0, 0], [20, 0, 0], [0, 0, 30], [20, 0, 30], [99, 0, 99]],
    adj: [[1, 3], [0, 2], [1, 4], [0, 4], [3, 2], []],
  }
  it('A* returns the shortest path on a known graph', () => {
    expect(astar(nav, 0, 2)).toEqual([0, 1, 2])
    expect(astar(nav, 3, 1)).toEqual([3, 0, 1]) // 40 m; the way round through 4 and 2 is 60 m
    expect(astar(nav, 2, 2)).toEqual([2])
  })
  it('A* returns no path when the goal is unreachable, and the bot stays put', () => {
    expect(astar(nav, 0, 5)).toBeNull()
    const m = arena()
    m.waypoints = [{ id: 0, pos: [50, 0, 50] }, { id: 1, pos: [20, 0, 20] }]
    m.edges = []
    const d = duel({ map: m, botAt: [50, 0, 50], botYaw: 0 })
    bury(d.w.state.player)
    d.w.tick(120)
    expect(d.bot.pos).toEqual([50, 0, 50])
  })
  it('an ENGAGE bot whose cover point is unreachable strafes instead of standing still (BL-33, 2026-12-18)', () => {
    const m = arena()
    m.waypoints = [{ id: 0, pos: [50, 0, 40] }, { id: 1, pos: [50, 0, 34] }]
    m.edges = [] // no path from the bot to the cover point 6 m away
    m.coverPoints = [{ pos: [50, 0, 34] }]
    const d = duel({ map: m, botAt: [50, 0, 40], botYaw: Math.PI })
    d.w.state.player.hp = 1e9 // the enemy in view stays alive
    const start = [...d.bot.pos] as Vec3
    d.w.tick(60)
    expect(d.brain.state).toBe('ENGAGE')
    expect(d.brain.blocked).toBe(true)
    expect(flat(d.bot.pos, start)).toBeGreaterThan(1)
  })
  it('a bot follows the waypoint graph around a wall to its goal', () => {
    const m = coverMap()
    const d = duel({ map: m, botAt: [50, 0, 50], botYaw: 0 })
    bury(d.w.state.player)
    d.brain.state = 'RETREAT'
    d.bot.hp = 10
    d.bot.lastDamageTick = 1e9 // no regeneration during the test
    d.brain.cover = [54.2, 0, 50]
    d.w.tick(60 * 15)
    expect(flat(d.bot.pos, [54.2, 0, 50])).toBeLessThanOrEqual(BOT.coverRadius)
  })
})

describe('unstick sidestep (BL-33, C9)', () => {
  // A 40 x 12 x 40 m map, a corridor 6 m wide (x -3 to 3) with a waypoint every 5 m on x = 0, z -15 to 15, each joined to the next.
  function corridor(): MapData {
    const m = arena([{ min: [-3.5, 0, -20], max: [-3, 12, 20] }, { min: [3, 0, -20], max: [3.5, 12, 20] }])
    m.bounds = { min: [-20, 0, -20], max: [20, 12, 20] }
    m.spawns = [{ team: 'A', pos: [0, 0, 18], yaw: 0 }, { team: 'B', pos: [0, 0, -18], yaw: Math.PI }]
    m.waypoints = [-15, -10, -5, 0, 5, 10, 15].map((z, id) => ({ id, pos: [0, 0, z] }))
    m.edges = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]
    return m
  }
  function corridorWorld() {
    const w = botWorld(corridor(), { bots: false })
    bury(w.state.player)
    return w
  }

  it('two bots walking head on along one waypoint line pass each other within 5 s', () => {
    const w = corridorWorld()
    const a = addBot(w, 'A', [0, 0, -5], 0, 100)
    const b = addBot(w, 'A', [0, 0, 5], Math.PI, 101)
    w.brains.bots[100]!.roam = [0, 0, 15]
    w.brains.bots[101]!.roam = [0, 0, -15]
    let passed = false
    for (let i = 0; i < 300 && !passed; i++) {
      w.tick()
      passed = a.pos[2] > 5 && b.pos[2] < -5
    }
    expect(passed).toBe(true)
  })

  it('a bot behind a standing bot reaches its waypoint', () => {
    const w = corridorWorld()
    const walker = addBot(w, 'A', [0, 0, -5], 0, 100)
    const stander = addBot(w, 'A', [0, 0, 0], 0, 101)
    w.brains.bots[100]!.roam = [0, 0, 15]
    for (let i = 0; i < 600 && flat(walker.pos, [0, 0, 15]) > BOT.arriveDist; i++) {
      // only the walker thinks; the standing bot gets the empty frame (its dir stays null)
      const pid = w.state.player.id
      const frames = { [pid]: { ...emptyFrame(pid, 0), seq: i }, [101]: emptyFrame(101, 0), [100]: brain(w.state, w.brains, 100, w.map) }
      step(w.state, frames, w.map)
    }
    expect(flat(walker.pos, [0, 0, 15])).toBeLessThanOrEqual(BOT.arriveDist)
    expect(stander.pos).toEqual([0, 0, 0])
  })

  it('a bot that cannot move for 21 ticks turns its walk direction a quarter turn to the right for 30 ticks (a walk direction equal to the forward direction (0, -1) becomes (1, 0)) and draws nothing from the bot RNG', () => {
    const w = botWorld(arena(), { bots: false })
    bury(w.state.player)
    const bot = addBot(w, 'A', [50, 0, 50], 0, 100) // yaw 0 faces -z, so the goal straight ahead makes dir (0, -1)
    w.brains.bots[100]!.roam = [50, 0, -1000]
    const rng = w.brains.rng
    // the world direction a frame asks for
    const worldDir = (f: { moveX: number; moveZ: number; yaw: number }): [number, number] => {
      const { forward, right } = yawVectors(f.yaw)
      return [f.moveX * right[0] + f.moveZ * forward[0], f.moveX * right[1] + f.moveZ * forward[1]]
    }
    let last: [number, number] = [0, 0]
    for (let call = 1; call <= 21; call++) {
      last = worldDir(brain(w.state, w.brains, 100, w.map))
      w.state.tick++
    }
    expect(last[0]).toBeCloseTo(0, 5)
    expect(last[1]).toBeCloseTo(-1, 5) // calls 1 to 21: straight on, still 20 at most
    // call 22: still is 21 > BOT.stuckTicks; from here the bot moves a little each call so it is not stuck again
    for (let call = 22; call <= 51; call++) {
      last = worldDir(brain(w.state, w.brains, 100, w.map))
      expect(last[0]).toBeCloseTo(1, 5)
      expect(last[1]).toBeCloseTo(0, 5)
      w.state.tick++
      bot.pos[2] -= 0.05
    }
    expect(w.brains.bots[100]!.sidestepUntil).toBe(21 + BOT.sidestepTicks) // the 22nd call ran at tick 21
    last = worldDir(brain(w.state, w.brains, 100, w.map)) // call 52: the 30 ticks are over
    expect(last[0]).toBeCloseTo(0, 5)
    expect(last[1]).toBeCloseTo(-1, 5)
    expect(w.brains.rng).toBe(rng)
  })

  it('the right turn is (dx, dz) to (-dz, dx): at yaw 90 degrees (-1, 0) becomes (0, -1)', () => {
    const w = botWorld(arena(), { bots: false })
    bury(w.state.player)
    const bot = addBot(w, 'A', [50, 0, 50], Math.PI / 2, 100) // yaw 90 degrees faces -x
    const br = w.brains.bots[100]!
    br.sidestepUntil = 1000
    br.roam = [-1000, 0, 50] // dir (-1, 0)
    let f = brain(w.state, w.brains, 100, w.map)
    const { forward, right } = yawVectors(f.yaw)
    // the world direction asked for is (0, -1): the right of the facing direction at yaw 90 degrees
    expect(f.moveX * right[0] + f.moveZ * forward[0]).toBeCloseTo(0, 1)
    expect(f.moveX * right[1] + f.moveZ * forward[1]).toBeLessThan(-0.9)
    br.roam = [50, 0, 50] // arrived: dir null, sidestep still running
    bot.pos = [50, 0, 50]
    f = brain(w.state, w.brains, 100, w.map)
    expect([f.moveX, f.moveZ]).toEqual([0, 0])
  })

  it('the sidestep leaves a null walk direction alone and rotates the ENGAGE strafe vector', () => {
    // in cover (a cover point under the bot) dir is null: the sidestep does nothing
    const m = arena()
    m.coverPoints = [{ pos: [50, 0, 40] }]
    const c = duel({ botAt: [50, 0, 40], botYaw: Math.PI, map: m })
    c.brain.sidestepUntil = 1e9
    const g = brain(c.w.state, c.w.brains, 100, c.w.map)
    expect(c.brain.state).toBe('ENGAGE')
    expect([g.moveX, g.moveZ]).toEqual([0, 0])
    // no cover: the held strafe vector is turned, and the bot still looks at its target
    const d = duel({ botAt: [50, 0, 40], botYaw: Math.PI }) // enemy 10 m north of the player, facing it; no cover on the arena
    d.brain.strafe = 1
    d.brain.strafeUntil = 1e9 // the strafe is held
    d.brain.sidestepUntil = 1e9
    d.w.state.player.hp = 1e9
    const f = brain(d.w.state, d.w.brains, 100, d.w.map)
    expect(d.brain.state).toBe('ENGAGE')
    // facing +z the bot's right is (-1, 0); strafe +1 gives dir (-1, 0), turned to (0, -1): away from the target at z = 50
    const { forward, right } = yawVectors(f.yaw)
    const dz = f.moveX * right[1] + f.moveZ * forward[1]
    expect(dz).toBeLessThan(-0.9)
  })

  it('BotBrains with sidestepUntil survives a JSON round trip', () => {
    const w = botWorld(saltworks, { seed: 3 })
    w.tick(60)
    w.brains.bots[w.state.bots[0]!.id]!.sidestepUntil = 123
    expect(JSON.parse(JSON.stringify(w.brains))).toEqual(w.brains)
    expect(newBrain('x', [0, 0, 0]).sidestepUntil).toBe(0)
  })
})

describe('sight (BL-34)', () => {
  const at = (deg: number): { bot: ReturnType<typeof createActor>; enemy: ReturnType<typeof createActor> } => {
    const bot = createActor(2, 'B', [50, 0, 50], 0)
    const t = rad(deg)
    return { bot, enemy: createActor(3, 'A', [50 - 20 * Math.sin(t), 0, 50 - 20 * Math.cos(t)], 0) }
  }
  it('enemy at 54° from the facing direction is seen; at 56° is not', () => {
    const m = arena()
    expect(canSee(at(54).bot, at(54).enemy, m)).toBe(true)
    expect(canSee(at(-54).bot, at(-54).enemy, m)).toBe(true)
    expect(canSee(at(56).bot, at(56).enemy, m)).toBe(false)
    expect(canSee(at(180).bot, at(180).enemy, m)).toBe(false)
  })
  it('the view cone ignores pitch', () => {
    const { bot, enemy } = at(10)
    bot.pitch = 1.4
    expect(canSee(bot, enemy, arena())).toBe(true)
  })
  it('enemy behind a wall is not seen', () => {
    const { bot, enemy } = at(0)
    expect(canSee(bot, enemy, arena())).toBe(true)
    expect(canSee(bot, enemy, arena([{ min: [40, 0, 44], max: [60, 5, 45] }]))).toBe(false)
  })
})

describe('hearing (BL-35)', () => {
  const shotAt = (distance: number, over: Partial<SimEvent> = {}): SimEvent => ({ type: 'shot', tick: 1, actorId: 1, pos: [50, 1.65, 50 - distance], weapon: 'kestrel', suppressed: false, ...over })
  function ears() {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
    addBot(w, 'B', [50, 0, 80], 0, 101) // a teammate
    w.state.player.pos = [10, 0, 10]
    return { w, bot }
  }
  it('a shot at 39 m is heard; at 41 m is not', () => {
    const { w, bot } = ears()
    expect(hearShot(w.state, bot, [shotAt(39)])).not.toBeNull()
    expect(hearShot(w.state, bot, [shotAt(41)])).toBeNull()
  })
  it("a suppressed shot at 5 m is not heard; a teammate's shot at 5 m is not heard", () => {
    const { w, bot } = ears()
    expect(hearShot(w.state, bot, [shotAt(5, { suppressed: true })])).toBeNull()
    expect(hearShot(w.state, bot, [shotAt(5, { actorId: 101 })])).toBeNull()
    expect(hearShot(w.state, bot, [shotAt(5)])).not.toBeNull()
  })
  it("a drone's shot is heard through its owner's team", () => {
    const { w, bot } = ears()
    expect(hearShot(w.state, bot, [shotAt(5, { actorId: 900, ownerId: 1, weapon: 'wasp' })])).not.toBeNull()
  })
  it('on hearing a shot a bot in ROAM goes to SEEK at the shot position', () => {
    const { w, bot } = ears()
    const b = w.brains.bots[100]!
    bury(w.state.player)
    brain(w.state, w.brains, bot.id, w.map, [shotAt(30)])
    expect(b.state).toBe('SEEK')
    expect(b.lastKnown).toEqual([50, 1.65, 20])
  })
})

describe('aim model (BL-36, BL-37)', () => {
  it('aim error at 3 s of tracking < aim error at 0 s; it shrinks to 30% over 1.5 s', () => {
    for (const d of ['recruit', 'regular', 'veteran'] as const) {
      expect(aimErrorRad(d, ticks(3))).toBeLessThan(aimErrorRad(d, 0))
      expect(aimErrorRad(d, ticks(1.5))).toBeCloseTo(aimErrorRad(d, 0) * BOT.aimShrinkTo, 9)
      expect(aimErrorRad(d, ticks(3))).toBeCloseTo(aimErrorRad(d, 0) * BOT.aimShrinkTo, 9)
    }
  })
  it('starting aim errors are 6/3.5/1.5°', () => {
    expect(aimErrorRad('recruit', 0)).toBeCloseTo(rad(6), 9)
    expect(aimErrorRad('regular', 0)).toBeCloseTo(rad(3.5), 9)
    expect(aimErrorRad('veteran', 0)).toBeCloseTo(rad(1.5), 9)
  })
  // the duel is at exactly 10.0 m and the near range (BL-179) is STRICTLY below 10 m, so the difficulty's reaction is the one read here
  it('Recruit/Regular/Veteran reaction times are 600/350/200 ms: first shot that many ticks after first sight', () => {
    for (const d of ['recruit', 'regular', 'veteran'] as const) {
      const run = duel({ difficulty: d })
      run.w.state.player.hp = 1e9
      run.w.tick(90)
      const first = run.w.recorded.findIndex((f) => (f[100]!.buttons & fire) !== 0)
      expect(Math.abs(first - ticks(BOT.difficulty[d].reaction)), d).toBeLessThanOrEqual(1)
    }
  })
  it('the first shot after sighting is never at 0° error', () => {
    for (const d of ['recruit', 'regular', 'veteran'] as const) {
      const run = duel({ difficulty: d })
      run.w.state.player.hp = 1e9
      let off = -1
      for (let i = 0; i < 90 && off < 0; i++) {
        run.w.tick(1)
        if (run.w.events.some((e) => e.type === 'shot')) {
          const eye: Vec3 = [run.bot.pos[0], 1.65, run.bot.pos[2]]
          const aimYaw = Math.atan2(-(50 - eye[0]), -(50 - eye[2]))
          const aimPitch = Math.atan2(0.9 - eye[1], flat(eye, [50, 0, 50]))
          off = Math.hypot(wrap(run.bot.yaw - aimYaw), run.bot.pitch - aimPitch)
        }
      }
      expect(off, d).toBeGreaterThan(rad(0.1))
    }
  })
  it('bot yaw change per tick is below the difficulty turn-rate limit (BL-179 (b), (c) off by cast: within 10 m the limit is 2.5 times it, test 11)', () => withBot({ nearReactRange: 0 }, () => {
    for (const d of ['recruit', 'regular', 'veteran'] as const) {
      const w = botWorld(saltworks, { seed: 5, difficulty: d })
      const limit = rad(BOT.difficulty[d].turnRateDeg) * DT + 1e-9
      const prev = new Map(w.state.bots.map((b) => [b.id, { yaw: b.yaw, alive: true }]))
      let worst = 0
      for (let t = 0; t < 900; t++) {
        w.tick(1)
        for (const b of w.state.bots) {
          const p = prev.get(b.id)!
          if (b.alive && p.alive) worst = Math.max(worst, Math.abs(wrap(b.yaw - p.yaw)))
          p.yaw = b.yaw
          p.alive = b.alive
        }
      }
      expect(worst, d).toBeLessThanOrEqual(limit)
    }
  }))
  it('tracking speed Recruit < Regular < Veteran: turn after 10 ticks toward a target 50° off', () => {
    const turned = (['recruit', 'regular', 'veteran'] as const).map((d) => {
      const run = duel({ difficulty: d, botAt: [50, 0, 50], botYaw: 0 })
      run.w.state.player.pos = [50 - 20 * Math.sin(rad(50)), 0, 50 - 20 * Math.cos(rad(50))]
      run.w.state.player.hp = 1e9
      run.w.tick(10)
      return Math.abs(run.bot.yaw)
    })
    expect(turned[0]).toBeLessThan(turned[1]!)
    expect(turned[1]).toBeLessThan(turned[2]!)
    expect(turned[0]).toBeLessThanOrEqual(rad(BOT.difficulty.recruit.turnRateDeg) * 10 * DT + 1e-9)
  })
})

describe('retreat (BL-38)', () => {
  it('RETREAT targets the nearest cover point by path length', () => {
    const m = coverMap()
    // straight-line nearest is C1 (3.2 m) behind the wall; by path C2 (15 m) is nearer
    expect(nearestCover(m, [50, 0, 50])).toEqual([35, 0, 50])
  })
  it('RETREAT → ROAM when HP is full', () => {
    const d = duel({ map: coverMap(), botAt: [50, 0, 50], botYaw: 0 })
    bury(d.w.state.player)
    d.bot.hp = 20
    d.w.tick(1)
    expect(d.brain.state).toBe('RETREAT')
    expect(d.brain.cover).toEqual([35, 0, 50])
    d.bot.hp = HEALTH.max - 1
    d.w.tick(1)
    expect(d.brain.state).toBe('RETREAT')
    d.bot.hp = HEALTH.max
    d.w.tick(1)
    expect(d.brain.state).toBe('ROAM')
  })
  it('a bot standing on a cover point keeps it when he drops to RETREAT: he is not a teammate holding it (BL-38, C9)', () => {
    const d = duel({ map: coverMap(), botAt: [35, 0, 50], botYaw: 0 })
    bury(d.w.state.player)
    d.bot.hp = 20
    d.w.tick(1)
    expect(d.brain.state).toBe('RETREAT')
    expect(d.brain.cover).toEqual([35, 0, 50])
  })
  it('a retreating bot walks to its cover point and crouches there', () => {
    const d = duel({ map: coverMap(), botAt: [50, 0, 50], botYaw: 0 })
    bury(d.w.state.player)
    d.bot.hp = 20
    d.bot.lastDamageTick = 1e9 // no regeneration during the test
    d.w.tick(60 * 8)
    expect(flat(d.bot.pos, [35, 0, 50])).toBeLessThanOrEqual(BOT.coverRadius)
    expect(d.bot.stance).toBe('crouch')
  })
})

describe('held cover is skipped (BL-38, C9)', () => {
  /** An ENGAGE bot (B, id 100) at (50,0,50) facing the player at 25 m (BL-178: at 30 m it would walk in); cover 4 m ahead (z 46) and 6 m to the side (x 56). */
  function held() {
    const m = arena()
    m.coverPoints = [{ pos: [50, 0, 46] }, { pos: [56, 0, 50] }]
    const d = duel({ map: m, botAt: [50, 0, 50], botYaw: 0 })
    d.w.state.player.pos = [50, 0, 25]
    d.w.state.player.hp = 1e9
    return { ...d, map: m }
  }
  it('a second bot picks the next nearest cover point when a teammate holds the nearest', () => {
    const d = held()
    addBot(d.w, 'B', [50, 0, 46], 0, 101) // a teammate in the nearest point
    d.w.tick(120)
    expect(flat(d.bot.pos, [56, 0, 50])).toBeLessThanOrEqual(BOT.coverRadius)
    // RETREAT: the nearest cover by path, minus the held point
    const m = coverMap()
    expect(nearestCover(m, [50, 0, 50], (p) => p[0] === 35)).toEqual([54.2, 0, 50])
  })
  it('with every cover point held, a bot has no cover and behaves as with no cover', () => {
    const d = held()
    d.map.coverPoints = [{ pos: [50, 0, 46] }]
    addBot(d.w, 'B', [50, 0, 46], 0, 101)
    const xs = new Set<number>()
    for (let i = 0; i < 6; i++) {
      d.w.tick(30)
      xs.add(Math.round(d.bot.pos[0]))
    }
    expect(xs.size).toBeGreaterThan(2) // strafes
    expect(nearestCover(coverMap(), [50, 0, 50], () => true)).toBeNull()
  })
  it('the cover skip rule ignores enemies and dead teammates', () => {
    const dead = held()
    addBot(dead.w, 'B', [50, 0, 46], 0, 101).alive = false
    dead.w.tick(60)
    expect(dead.bot.pos[2]).toBeLessThan(48.5) // walks to the nearest point (z 46)
    const enemy = held()
    addBot(enemy.w, 'A', [50, 0, 46], 0, 102)
    enemy.w.tick(60)
    expect(enemy.bot.pos[2]).toBeLessThan(48.5)
  })
  it('the cover skip rule draws no random number', () => {
    const a = held()
    addBot(a.w, 'B', [50, 0, 46], 0, 101) // holds the nearest point
    const b = held()
    b.map.coverPoints = [{ pos: [53, 0, 50] }] // the same teammate, but the only point is free
    addBot(b.w, 'B', [50, 0, 46], 0, 101)
    a.w.tick(1)
    b.w.tick(1)
    expect(a.w.brains.rng).toBe(b.w.brains.rng)
  })
})

describe('bots act like people (BL-39)', () => {
  /** A bot in ENGAGE against a standing target at 20 m (the target is kept alive and still); returns the hit rate of its first 200 shots. */
  function hitRate(difficulty: 'recruit' | 'regular' | 'veteran', seed: number): number {
    const run = duel({ difficulty, seed, botAt: [50, 0, 30], botYaw: Math.PI })
    run.w.state.bots.find((b) => b.id === 100)!.reserve = [10_000, 0, 10_000] // 200 shots are more than the Kestrel's 120 rounds (BL-122); the test is about aim, not ammo
    let shots = 0
    let hits = 0
    for (let t = 0; t < 60 * 120 && shots < 200; t++) {
      run.w.state.player.hp = 100
      run.w.tick(1)
      for (const e of run.w.events.splice(0)) {
        if (e.type === 'shot' && e.actorId === 100 && shots < 200) shots++
        if (e.type === 'hit' && e.actorId === 100 && e.targetId === 1 && shots <= 200) hits++
      }
    }
    expect(shots).toBe(200)
    return hits / shots
  }
  it('over 200 seeded shots at a standing target at 20 m, aimed at its body centre, Regular hit rate is between 5% and 95%', () => {
    for (const seed of [1, 2, 3]) {
      const rate = hitRate('regular', seed)
      expect(rate, `seed ${seed}`).toBeGreaterThan(0.05)
      expect(rate, `seed ${seed}`).toBeLessThan(0.95)
    }
  })
  it('Recruit misses more than Veteran over 200 seeded shots in the same setup', () => {
    let recruit = 0
    let veteran = 0
    for (const seed of [1, 2, 3, 4]) {
      recruit += hitRate('recruit', seed)
      veteran += hitRate('veteran', seed)
    }
    expect(recruit).toBeLessThan(veteran)
  })
  it('a bot aims down sights beyond 10 m and fires from the hip at 10 m or less', () => {
    const adsAt = (distance: number): boolean => {
      const run = duel({ botAt: [50, 0, 50 - distance], botYaw: Math.PI })
      run.w.state.player.hp = 1e9
      run.w.tick(40)
      return run.w.recorded.slice(-1)[0]![100]!.buttons === (run.w.recorded.slice(-1)[0]![100]!.buttons | ads)
    }
    expect(adsAt(20)).toBe(true)
    expect(adsAt(6)).toBe(false)
  })
  it('bots never shoot without line of sight', () => {
    const w = botWorld(saltworks, { seed: 8 })
    let firing = 0
    let heard: SimEvent[] = []
    for (let t = 0; t < 60 * 60; t++) {
      const frames = thinkAll(w.state, w.brains, w.map, heard)
      for (const bot of w.state.bots) {
        if (!bot.alive || (frames[bot.id]!.buttons & fire) === 0) continue
        firing++
        const sees = allActors(w.state).some((e) => e.alive && e.team !== bot.team && segmentClear(w.map.boxes, [bot.pos[0], bot.pos[1] + 1.65, bot.pos[2]], [e.pos[0], e.pos[1] + 0.9, e.pos[2]], 'sight'))
        expect(sees, `bot ${bot.id} at tick ${w.state.tick}`).toBe(true)
      }
      heard = step(w.state, { ...frames, 1: { ...w.state.player.input, seq: t } }, w.map)
    }
    expect(firing).toBeGreaterThan(0)
  })
})

describe('bots use InputFrame (BL-R7)', () => {
  it('bots.ts returns an InputFrame for each bot', () => {
    const w = botWorld(saltworks)
    const frames = thinkAll(w.state, w.brains, w.map)
    expect(Object.keys(frames).map(Number).sort((a, b) => a - b)).toEqual(w.state.bots.map((b) => b.id))
    for (const [id, f] of Object.entries(frames)) {
      expect(f.id).toBe(Number(id))
      expect([f.seq, f.buttons, f.moveX, f.moveZ, f.yaw, f.pitch].every(Number.isFinite)).toBe(true)
    }
    expect(thinkAll(w.state, w.brains, w.map)[2]!.seq).toBe(frames[2]!.seq + 1)
  })
  it('feeding a recorded bot InputFrame stream to the sim gives a sim world state (BotBrains excluded) deep-equal to the live bot run', () => {
    const player = (t: number) => ({ id: 1, seq: t, buttons: t % 50 < 25 ? fire : 0, moveX: Math.sin(t / 30), moveZ: 1, yaw: Math.sin(t / 200) * 3, pitch: 0 })
    const live = botWorld(saltworks, { seed: 11, player })
    live.tick(1800)
    expect(live.events.some((e) => e.type === 'shot' && e.actorId !== 1)).toBe(true)
    const replay = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 11 })
    spawnBots(replay, createBotBrains(11), saltworks)
    for (const frames of live.recorded) step(replay, frames, saltworks)
    expect(replay).toEqual(live.state)
  })
  it('JSON.parse(JSON.stringify(state)) deep-equals state after 600 ticks of a full match with bots', () => {
    const player = (t: number) => ({ id: 1, seq: t, buttons: t % 50 < 25 ? fire : 0, moveX: Math.sin(t / 30), moveZ: 1, yaw: Math.sin(t / 200) * 3, pitch: 0 })
    const w = botWorld(saltworks, { seed: 9, player })
    w.tick(600)
    // the new fields really are in play when the state is copied (review S2): worn armour and a part-used reserve
    const everyone = allActors(w.state)
    expect(everyone.some((a) => a.armour > 0 && a.armour < 100), 'worn armour').toBe(true)
    expect(everyone.some((a) => a.reserve.some((r, i) => r < fullReserve(a)[i]!)), 'a part-used reserve').toBe(true)
    expect(JSON.parse(JSON.stringify(w.state))).toEqual(w.state)
  })
  it('the same round trip holds while a crate lies on the ground (review S2)', () => {
    const player = (t: number) => ({ id: 1, seq: t, buttons: t % 50 < 25 ? fire : 0, moveX: Math.sin(t / 30), moveZ: 1, yaw: Math.sin(t / 200) * 3, pitch: 0 })
    const w = botWorld(saltworks, { seed: 9, player })
    for (let t = 0; t < 3000 && w.state.pickups.length === 0; t++) w.tick(1)
    expect(w.state.pickups.length, 'a crate dropped').toBeGreaterThan(0)
    expect(JSON.parse(JSON.stringify(w.state))).toEqual(w.state)
    const copy = JSON.parse(JSON.stringify(w.state)) as typeof w.state
    expect(step(copy, {}, saltworks)).toEqual(step(w.state, {}, saltworks)) // and it steps the same
    expect(copy).toEqual(w.state)
  })
})

describe('performance (BL-41)', () => {
  it('a sim step with 12 actors, bot brains included, averages 2 ms or less', () => {
    const w = botWorld(saltworks, { seed: 21 })
    w.tick(120) // warm up
    const n = 200
    const means = [0, 1, 2].map(() => {
      const start = performance.now()
      w.tick(n)
      return (performance.now() - start) / n
    })
    const avg = Math.min(...means) // the best of three 200-tick batches: one busy moment on a loaded machine does not fail it (as BL-92's test)
    console.log(`BL-41 measured: ${avg.toFixed(3)} ms per tick (12 actors, bot brains included; best of 3 batches)`)
    expect(avg).toBeLessThanOrEqual(2)
  })
})

describe('glass (BL-86)', () => {
  const pane = (material: string) => ({ min: [48, 1, 40] as Vec3, max: [52, 2.4, 41] as Vec3, material })
  const beside = { min: [44, 0, 40] as Vec3, max: [48, 5, 41] as Vec3, material: 'concrete' }
  const seer = () => createActor(100, 'B', [50, 0, 50], 0) // faces north (-z)
  it('a bot sees an enemy through a glass pane and does not see one behind the wall beside it', () => {
    const map = arena([pane('glass'), beside])
    const through = createActor(1, 'A', [50, 0, 30], 0)
    const behindWall = createActor(2, 'A', [45.5, 0, 30], 0)
    expect(canSee(seer(), through, map)).toBe(true)
    expect(canSee(seer(), behindWall, map)).toBe(false)
    expect(canSee(seer(), through, arena([pane('concrete'), beside]))).toBe(false) // the same pane in concrete blocks
  })
  it("a bot's A* snap and spawn-to-waypoint checks use the solid ray: a waypoint seen only through glass is not snapped to", () => {
    const m = arena([{ min: [40, 0, 44], max: [60, 5, 45], material: 'glass' }])
    m.waypoints = [{ id: 0, pos: [50, 0, 70] }, { id: 1, pos: [50, 0, 40] }]
    m.edges = [[0, 1]]
    expect(snap(m, [50, 0, 50])).toBe(0) // waypoint 1 is nearer (10 m) but behind the glass
    expect(segmentClear(m.boxes, [50, 0.5, 50], [50, 0.5, 40], 'sight')).toBe(true) // sight would have seen it
  })
  it.todo('hearing is the same through glass and through a wall once hearShot looks at the map (BL-86)')
  it('hearShot goes by distance only: a glass box and a concrete box between shot and bot change nothing', () => {
    const heard = (material: string) => {
      const w = botWorld(arena([{ min: [40, 0, 44], max: [60, 5, 45], material }]), { bots: false })
      const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
      w.state.player.pos = [10, 0, 10]
      const shot = (d: number): SimEvent => ({ type: 'shot', tick: 1, actorId: 1, pos: [50, 1.65, 50 - d], weapon: 'kestrel', suppressed: false })
      return [hearShot(w.state, bot, [shot(39)]) !== null, hearShot(w.state, bot, [shot(41)]) !== null]
    }
    expect(heard('glass')).toEqual([true, false])
    expect(heard('concrete')).toEqual(heard('glass'))
  })
})

describe('bodyguard (BL-91)', () => {
  const walk = (moveZ: number) => (tick: number) => ({ id: 1, seq: tick, buttons: 0, moveX: 0, moveZ, yaw: 0, pitch: 0 })

  it('the bodyguard walks to within 5 m of the player and stays within 12 m while the player walks across the map', () => {
    let moving = 1
    const w = botWorld(arena(), { bots: false, player: (t) => walk(moving)(t) })
    const guard = addGuard(w, [47, 0, 54]) // a spawn beside the player's; at the same walking speed a bot that starts far behind never closes the gap
    let worst = 0
    for (let i = 0; i < 300; i++) {
      w.tick()
      if (i >= 60) worst = Math.max(worst, flat(guard.pos, w.state.player.pos))
    }
    expect(w.state.player.pos[2]).toBeLessThan(40) // the player really walked across
    expect(worst).toBeLessThan(12)
    moving = 0
    w.tick(180)
    expect(flat(guard.pos, w.state.player.pos)).toBeLessThan(5)
    expect(w.brains.bots[100]!.state).toBe('GUARD')
  })
  it('the bodyguard fights an enemy that is visible within his reach and returns when he is beyond the leash', () => {
    const w = botWorld(arena(), { bots: false })
    const guard = addGuard(w, [50, 0, 56]) // 6 m behind the player, who faces north
    addBot(w, 'B', [50, 0, 40], Math.PI, 101) // 10 m in front of the player: inside the fight range
    brain(w.state, w.brains, 100, w.map)
    expect(w.brains.bots[100]!.state).toBe('ENGAGE')

    const far = botWorld(arena(), { bots: false })
    const away = addGuard(far, [50, 0, 70]) // 20 m from the player: beyond the leash, the enemy is in view
    addBot(far, 'B', [50, 0, 40], Math.PI, 101)
    brain(far.state, far.brains, 100, far.map)
    expect(far.brains.bots[100]!.state).toBe('GUARD')
    const z0 = away.pos[2]
    far.tick(60)
    expect(away.pos[2]).toBeLessThan(z0 - 1) // heading back toward the player

    const wide = botWorld(arena(), { bots: false })
    const p10 = addGuard(wide, [50, 0, 56])
    equip(p10, 'p10', 'p10') // reach 20 m
    addBot(wide, 'B', [50, 0, 30], Math.PI, 101) // 20 m from the player and 26 m from the guard, in his view: beyond a P-10's reach
    brain(wide.state, wide.brains, 100, wide.map)
    expect(wide.brains.bots[100]!.state).toBe('GUARD')

    const kestrel = botWorld(arena(), { bots: false })
    addGuard(kestrel, [50, 0, 56]) // the same enemy with a Kestrel (reach 45)
    addBot(kestrel, 'B', [50, 0, 30], Math.PI, 101)
    brain(kestrel.state, kestrel.brains, 100, kestrel.map)
    expect(kestrel.brains.bots[100]!.state).toBe('ENGAGE')
    expect(guard.guardOf).toBe(1)
  })
  it('the bodyguard sprints when he is more than 8 m from his guard spot, stops within 3 m of it, and does not sprint for 1 s after taking damage', () => {
    const w = botWorld(arena(), { bots: false })
    const guard = addGuard(w, [50, 0, 85]) // 35 m behind a standing player
    guard.lastDamageTick = -100 // not hurt recently
    w.tick(10)
    expect(guard.sprinting).toBe(true)
    w.tick(300)
    expect(guard.sprinting).toBe(false)
    expect(flat(guard.pos, w.brains.bots[100]!.roam!)).toBeLessThan(3)

    const hurt = botWorld(arena(), { bots: false })
    const h = addGuard(hurt, [46, 0, 61]) // inside the leash, 10 m from his spot
    h.lastDamageTick = 5
    hurt.tick(30) // still inside the 60 ticks after the hit
    expect(h.sprinting).toBe(false)

    const beyond = botWorld(arena(), { bots: false })
    const b = addGuard(beyond, [50, 0, 85]) // beyond the leash: the pause does not apply (BL-101)
    b.lastDamageTick = 5
    beyond.tick(30)
    expect(b.sprinting).toBe(true)
  })
  it('after a re-plan a bot does not walk back to a waypoint behind it (BL-33)', () => {
    const w = botWorld(longshore, { bots: false })
    w.state.player.pos = [14.5, 0, 76]
    const g = addGuard(w, [13.86, 0, 63.3], 0, 2) // on the lane; the nearest waypoint (z about 60.75) is behind him, the goal lies south (+z), where the player is
    const b = w.brains.bots[2]!
    b.dest = [100, 0, 20] // an old goal far away: the new spot is a re-plan
    brain(w.state, w.brains, 2, longshore)
    const nav = navOf(longshore)
    expect(b.path.length).toBeGreaterThan(1)
    expect(nav.pos[b.path[0]!]![2], 'first waypoint is ahead of the guard, not behind him').toBeGreaterThan(g.pos[2] - 1)
  })
  it('a re-plan keeps a first node that lies behind the bot when a wall blocks the straight line to the second node (BL-33, a hairpin)', () => {
    // bot at (50, 50); node 0 at (50, 53) is behind him on the leg to node 1 at (56, 48) (dot product -15); the wall between him and node 1
    // blocks the straight line, so the walk must still go through node 0. Without the wall the node is dropped, as in the lane test.
    const replan = (wall: boolean) => {
      const map = arena(wall ? [{ min: [52, 0, 44], max: [53, 20, 52] }] : [])
      map.waypoints = [{ id: 0, pos: [50, 0, 53] }, { id: 1, pos: [56, 0, 48] }]
      map.edges = [[0, 1]]
      const w = botWorld(map, { bots: false })
      bury(w.state.player)
      addBot(w, 'A', [50, 0, 50], 0, 100)
      const b = w.brains.bots[100]!
      b.roam = [56, 0, 48]
      b.dest = null
      brain(w.state, w.brains, 100, map)
      return b.path
    }
    expect(replan(false), 'no wall: the node behind him is dropped').toEqual([1])
    expect(replan(true), 'wall in the line to node 1: the node is kept').toEqual([0, 1])
  })
  it('the guard spot is a waypoint the player can see: on Longshore a player at (14.9, 0, 65.4) with yaw 0 beside the building gets a spot outside it (BL-91, BL-94)', () => {
    const w = botWorld(longshore, { bots: false })
    w.state.player.pos = [14.9, 0, 65.4]
    w.state.player.yaw = 0
    const spot = guardSpot(longshore, w.state.player)
    const nav = navOf(longshore)
    expect([388, 389]).not.toContain(nav.pos.findIndex((p) => p[0] === spot[0] && p[1] === spot[1] && p[2] === spot[2]))
    const chest: Vec3 = [14.9, 0.9, 65.4]
    expect(segmentClear(longshore.boxes, chest, [spot[0], spot[1] + 0.9, spot[2]])).toBe(true)
  })
  it('the guard spot falls back to the level waypoints when the player sees none: a nearer waypoint on another floor is not chosen (BL-91, BL-94)', () => {
    // The player at (50, 0, 50) has a wall to the south; the only waypoint on his level (L) is behind it. A waypoint 3 m up (U) is nearer the raw spot and in clear sight.
    const m = arena([{ min: [0, 0, 60], max: [100, 20, 61] }])
    m.waypoints = [{ id: 1, pos: [50, 0, 70] }, { id: 2, pos: [52, 3, 54] }]
    const w = botWorld(m, { bots: false })
    const spot = guardSpot(m, w.state.player)
    expect(spot).toEqual([50, 0, 70])
  })
  it('the guard spot is 2 m to the right and 3 m behind the player facing, for yaw 0 and yaw 90 degrees (BL-91, C9)', () => {
    for (const yaw of [0, Math.PI / 2]) {
      const w = botWorld(arena(), { bots: false })
      w.state.player.yaw = yaw
      const spot = guardSpot(w.map, w.state.player)
      const { forward, right } = yawVectors(yaw)
      const off: [number, number] = [spot[0] - w.state.player.pos[0], spot[2] - w.state.player.pos[2]]
      expect(off[0] * right[0] + off[1] * right[1], `right at yaw ${yaw}`).toBeCloseTo(BOT.guardSide, 9)
      expect(off[0] * forward[0] + off[1] * forward[1], `forward at yaw ${yaw}`).toBeCloseTo(-BOT.guardBack, 9)
    }
  })
  it('a walking bodyguard ends on the right side of the player facing west, not the left (BL-91, C9)', () => {
    const w = botWorld(arena(), { bots: false, player: (t) => ({ id: 1, seq: t, buttons: 0, moveX: 0, moveZ: 0, yaw: Math.PI / 2, pitch: 0 }) })
    const guard = addGuard(w, [50, 0, 56]) // on the player's left (yaw 90: left is +z)
    guard.lastDamageTick = -100
    w.tick(300)
    const { forward, right } = yawVectors(Math.PI / 2)
    const off: [number, number] = [guard.pos[0] - w.state.player.pos[0], guard.pos[2] - w.state.player.pos[2]]
    expect(off[0] * right[0] + off[1] * right[1]).toBeGreaterThan(0.4) // spot is +2 right; he stops within 1.5 m of it
    expect(off[0] * forward[0] + off[1] * forward[1]).toBeLessThan(-1.4)
  })
  it('the bodyguard stops sprinting at 3 m from his spot: still sprinting at 3.5 m, the toggle press at 2.9 m (BL-91)', () => {
    const toggle = buttonMask('sprintToggle')
    const press = (z: number) => {
      const w = botWorld(arena(), { bots: false })
      const guard = addGuard(w, [52, 0, z]) // the spot is (52, 53) for a player at (50, 50) facing north
      guard.lastDamageTick = -100
      guard.sprinting = true
      return (brain(w.state, w.brains, 100, w.map).buttons & toggle) !== 0
    }
    expect(press(56.5)).toBe(false)
    expect(press(55.9)).toBe(true)
  })
  it('the bodyguard sprints when he is farther than the leash from the player even though his guard spot is within 8 m of him (BL-91)', () => {
    const map = { ...arena(), waypoints: [{ id: 0, pos: [50, 0, 60] as Vec3 }] } // the guard spot snaps to this waypoint, 3 m from the guard
    const w = botWorld(map, { bots: false })
    const guard = addGuard(w, [50, 0, 63]) // 13 m from the standing player
    guard.lastDamageTick = -100
    w.tick(10)
    expect(flat(guard.pos, w.brains.bots[100]!.roam!)).toBeLessThan(8)
    expect(guard.sprinting).toBe(true)
  })
  it('a bodyguard who starts 40 m behind a player who walks at 4.5 m/s is within 12 m of him within 18 s', () => {
    const w = botWorld(arena(), { bots: false, player: (t) => ({ id: 1, seq: t, buttons: 0, moveX: 0, moveZ: 1, yaw: (-3 * Math.PI) / 4, pitch: 0 }) })
    w.state.player.pos = [30, 0, 30]
    const guard = addGuard(w, [2, 0, 2])
    expect(flat(guard.pos, w.state.player.pos)).toBeGreaterThan(39)
    let within = -1
    for (let i = 0; i < 18 * 60 && within < 0; i++) {
      w.tick()
      if (flat(guard.pos, w.state.player.pos) <= 12) within = i
    }
    expect(within).toBeGreaterThanOrEqual(0)
  })
  it('while the player is dead the bodyguard waits where he is', () => {
    const w = botWorld(arena(), { bots: false })
    const guard = addGuard(w, [50, 0, 56])
    bury(w.state.player)
    const at = [...guard.pos]
    w.tick(60)
    expect(guard.pos).toEqual(at)
  })
  it('following draws no random number: spawning a bodyguard draws as many bot random numbers as spawning a roaming bot, and a GUARD tick draws none', () => {
    const spawned = (bodyguard: { primary: string; secondary: string } | null) => {
      const w = botWorld(saltworks, { seed: 9, bodyguard })
      return w.brains.rng
    }
    expect(spawned({ primary: 'hailstone', secondary: 'p10' })).toBe(spawned(null))
    const w = botWorld(arena(), { bots: false })
    addGuard(w, [44, 0, 62])
    const rng = w.brains.rng
    w.tick(300)
    expect(w.brains.rng).toBe(rng)
  })
})

describe('RETREAT cover and the bodyguard brain (BL-33, BL-38, BL-91)', () => {
  const press = (f: { buttons: number }, name: Parameters<typeof buttonMask>[0]) => (f.buttons & buttonMask(name)) !== 0
  const worldDir = (f: { moveX: number; moveZ: number; yaw: number }): [number, number] => {
    const { forward, right } = yawVectors(f.yaw)
    return [f.moveX * right[0] + f.moveZ * forward[0], f.moveX * right[1] + f.moveZ * forward[1]]
  }

  /** A hurt enemy-team bot (id 100) at (50,0,50) with cover P1 (50,0,46) 4 m away and P2 (56,0,50) 6 m away, all joined by waypoints. */
  function retreatWorld() {
    const m = arena()
    m.waypoints = [{ id: 0, pos: [50, 0, 50] }, { id: 1, pos: [50, 0, 46] }, { id: 2, pos: [56, 0, 50] }]
    m.edges = [[0, 1], [0, 2]]
    m.coverPoints = [{ pos: [50, 0, 46] }, { pos: [56, 0, 50] }]
    const w = botWorld(m, { bots: false })
    bury(w.state.player)
    const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
    bot.hp = 20
    return { w, bot, br: w.brains.bots[100]! }
  }

  it('a RETREAT bot whose cover a teammate holds takes the next nearest point; with every point held he has no cover and crouches (BL-38)', () => {
    const r = retreatWorld()
    addBot(r.w, 'B', [50, 0, 46], 0, 101) // holds P1
    r.br.state = 'RETREAT'
    r.br.cover = [50, 0, 46] // his old cover, taken first by the teammate
    brain(r.w.state, r.w.brains, 100, r.w.map)
    expect(r.br.cover).toEqual([56, 0, 50])

    const all = retreatWorld()
    addBot(all.w, 'B', [50, 0, 46], 0, 101)
    addBot(all.w, 'B', [56, 0, 50], 0, 102)
    all.br.state = 'RETREAT'
    all.br.cover = [50, 0, 46]
    const f = brain(all.w.state, all.w.brains, 100, all.w.map)
    expect(all.br.cover).toBeNull()
    expect(press(f, 'crouch')).toBe(true)
    expect([f.moveX, f.moveZ]).toEqual([0, 0])
  })
  it('on dropping to RETREAT beside a cover point a teammate also stands on, the bot picks the next nearest point (BL-38)', () => {
    const r = retreatWorld()
    r.bot.pos = [50, 0, 45.5] // 0.5 m from P1: inside its radius
    addBot(r.w, 'B', [50, 0, 46.5], 0, 101) // the teammate holds P1
    brain(r.w.state, r.w.brains, 100, r.w.map)
    expect(r.br.state).toBe('RETREAT')
    expect(r.br.cover).toEqual([56, 0, 50])
  })

  /** A bodyguard (id 100) for the player at (50,0,50) facing north; his guard spot is (52,0,53); not hurt recently. */
  function guardWorld(at: Vec3) {
    const w = botWorld(arena(), { bots: false })
    const guard = addGuard(w, at)
    guard.lastDamageTick = -100
    return { w, guard, br: w.brains.bots[100]!, call: () => brain(w.state, w.brains, 100, w.map) }
  }

  it('after a respawn the bodyguard is in GUARD, draws no bot random number, and never enters ROAM or SEEK across 300 ticks with enemy shots heard (BL-91)', () => {
    const g = guardWorld([52, 0, 53])
    addBot(g.w, 'B', [50, 0, 2], Math.PI, 101) // an enemy far from the player and beyond the Kestrel's reach (51 m)
    g.br.state = 'ENGAGE'
    g.guard.alive = false
    g.call()
    expect(g.br.state).toBe('GUARD')
    g.guard.alive = true
    const shot: SimEvent = { type: 'shot', tick: 0, actorId: 101, pos: [50, 0, 52], weapon: 'kestrel', suppressed: false }
    const rng = g.w.brains.rng
    for (let i = 0; i < 300; i++) {
      g.w.state.tick++
      brain(g.w.state, g.w.brains, 100, g.w.map, [shot])
      expect(g.br.state, `tick ${i}`).toBe('GUARD')
    }
    expect(g.w.brains.rng).toBe(rng)
  })
  it('the bodyguard in ENGAGE steps only to a cover point within the leash of the player (BL-91)', () => {
    const run = (cover: Vec3) => {
      const g = guardWorld([50, 0, 58]) // 8 m behind the player, inside the leash
      g.w.map.coverPoints = [{ pos: cover }]
      addBot(g.w, 'B', [50, 0, 45], Math.PI, 101) // in view and 5 m from the player
      const f = g.call()
      expect(g.br.state).toBe('ENGAGE')
      return worldDir(f)
    }
    expect(run([56, 0, 58])[0]).toBeGreaterThan(0.9) // 10 m from the player: used
    expect(Math.abs(run([50, 0, 65])[1])).toBeLessThan(0.1) // 15 m from the player, though 7 m from him: skipped, he strafes
  })
  it('the bodyguard does not press reload while he wants to sprint, and does when he is at his spot (BL-91)', () => {
    const far = guardWorld([52, 0, 85])
    far.guard.mag = 1
    const f = far.call()
    expect(press(f, 'sprintToggle')).toBe(true)
    expect(press(f, 'reload')).toBe(false)
    const near = guardWorld([52, 0, 53])
    near.guard.mag = 1
    expect(press(near.call(), 'reload')).toBe(true)
  })
  it('the bodyguard re-plans his guard spot after 30 ticks: not at 29, yes at 30 (BL-91)', () => {
    const g = guardWorld([52, 0, 53])
    g.call()
    const first = [...g.br.roam!]
    g.w.state.player.pos = [50, 0, 40]
    g.w.state.tick = BOT.guardReplan - 1
    g.call()
    expect(g.br.roam).toEqual(first)
    g.w.state.tick = BOT.guardReplan
    g.call()
    expect(g.br.roam).not.toEqual(first)
  })
  it('the catch-up sprint starts only farther than 8 m from the spot: not at 7.5 or 8.0, yes at 8.5 (BL-91)', () => {
    const toggles = (extra: number) => press(guardWorld([52, 0, 53 + extra]).call(), 'sprintToggle')
    expect(toggles(7.5)).toBe(false)
    expect(toggles(BOT.guardSprintDist)).toBe(false)
    expect(toggles(8.5)).toBe(true)
  })
  it('the catch-up sprint distance is flat: 7.5 m flat and 3 m higher (8.08 m in 3D) starts no sprint (BL-91, BL-94)', () => {
    expect(press(guardWorld([52, 3, 53 + 7.5]).call(), 'sprintToggle')).toBe(false)
  })
  it('the sprint stops at 3 m from the spot: at exactly 3.0 m he keeps sprinting, no toggle (BL-91)', () => {
    const g = guardWorld([52, 0, 53 + BOT.guardSprintStop])
    g.guard.sprinting = true
    expect(press(g.call(), 'sprintToggle')).toBe(false)
  })
  it('no catch-up sprint within 1 s of damage: 59 ticks after the hit he does not start, 60 ticks after he does (BL-91)', () => {
    const starts = (since: number) => {
      const g = guardWorld([46, 0, 61]) // 11.7 m from the player (inside the leash), 10 m from his spot
      g.w.state.tick = 100
      g.guard.lastDamageTick = 100 - since
      return press(g.call(), 'sprintToggle')
    }
    expect(starts(59)).toBe(false)
    expect(starts(60)).toBe(true)
  })
  it('beyond 12 m from the player the bodyguard starts the catch-up sprint even within 1 s of being hit; within 12 m the 1 s pause still holds', () => {
    const starts = (at: Vec3) => {
      const g = guardWorld(at)
      g.w.state.tick = 100
      g.guard.lastDamageTick = 99 // hit one tick ago
      return press(g.call(), 'sprintToggle')
    }
    expect(starts([52, 0, 85])).toBe(true) // 35 m from the player
    expect(starts([50, 0, 62.1])).toBe(true) // 12.1 m
    expect(starts([46, 0, 61])).toBe(false) // 11.7 m: the pause holds
  })
  it('a second unstick re-arms the sidestep: a bot still stuck 21 ticks after the first is turned until 30 ticks after the second (BL-33)', () => {
    const w = botWorld(arena(), { bots: false })
    bury(w.state.player)
    addBot(w, 'A', [50, 0, 50], 0, 100) // never moves: the world is not stepped
    w.brains.bots[100]!.roam = [50, 0, -1000]
    let last: [number, number] = [0, 0]
    for (let tick = 0; tick <= 60; tick++) {
      w.state.tick = tick
      last = worldDir(brain(w.state, w.brains, 100, w.map))
    }
    // the first unstick is at tick 21 (turned to 51), the second at tick 42 (turned to 72): tick 60 is still turned
    expect(w.brains.bots[100]!.sidestepUntil).toBe(42 + BOT.sidestepTicks)
    expect(last[0]).toBeCloseTo(1, 5)
    expect(last[1]).toBeCloseTo(0, 5)
  })
})

describe('bots on several floors (BL-94)', () => {
  const crouch = buttonMask('crouch')
  /** A world with the buried player, one team-B bot (id 100) at `at` facing north, and the cover points of the map. */
  function floorWorld(cover: Vec3[], at: Vec3 = [50, 0, 50]) {
    const map = arena()
    map.coverPoints = cover.map((pos) => ({ pos }))
    const w = botWorld(map, { bots: false })
    bury(w.state.player)
    addBot(w, 'B', at, 0, 100)
    return w
  }

  it('spawnBots gives 7 + 8 bots on Longshore and 5 + 6 on Saltworks with distinct spawns', () => {
    for (const [map, mine, theirs] of [[longshore, 7, 8], [saltworks, 5, 6]] as const) {
      const w = botWorld(map)
      expect(w.state.bots.filter((b) => b.team === 'A')).toHaveLength(mine)
      expect(w.state.bots.filter((b) => b.team === 'B')).toHaveLength(theirs)
      for (const team of ['A', 'B'] as const) {
        const spots = allActors(w.state).filter((a) => a.team === team).map((a) => a.pos.join())
        expect(new Set(spots).size, `${map.id} team ${team}`).toBe(spots.length)
      }
    }
    const big = botWorld(longshore)
    const names = big.state.bots.map((b) => big.brains.bots[b.id]!.name)
    expect(names).toEqual([...[2, 3, 4, 5, 6, 7, 8].map((n) => `Meridian-${n}`), ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Ashfall-${n}`)])
  })
  it('spawnBots with bodyguards null on Ridgeline makes the same 24 + 20 bots with no guardOf and no guardSlot, all ROAM, each on its own spawn pad, named Meridian-2 to Meridian-25 and Ashfall-1 to Ashfall-20 (BL-134, BL-142, BL-146)', () => {
    for (const bodyguard of [undefined, null]) {
      const w = botWorld(ridgeline, { bodyguard })
      expect(w.state.bots.filter((b) => b.team === 'A')).toHaveLength(24)
      expect(w.state.bots.filter((b) => b.team === 'B')).toHaveLength(20)
      expect(w.state.bots).toHaveLength(44)
      for (const team of ['A', 'B'] as const) {
        const spots = allActors(w.state).filter((a) => a.team === team).map((a) => a.pos.join())
        expect(new Set(spots).size, `team ${team}`).toBe(spots.length)
      }
      expect(w.state.bots.every((b) => b.guardOf === null && b.guardSlot === null && w.brains.bots[b.id]!.state === 'ROAM')).toBe(true)
      expect(w.state.bots.map((b) => w.brains.bots[b.id]!.name)).toEqual([...Array.from({ length: 24 }, (_, i) => `Meridian-${i + 2}`), ...Array.from({ length: 20 }, (_, i) => `Ashfall-${i + 1}`)])
      expect(allActors(w.state).map((a) => actorName(w.state, a.id))).toEqual(['You', ...w.state.bots.map((b) => w.brains.bots[b.id]!.name)])
    }
  })
  it('spawnBots with perSide gives N bots to team B and N - 1 ordinary bots plus the added bodyguards to team A; a perSide below 1, above teamSize(map), fractional or NaN is ignored (BL-141, BL-146 rule 3)', () => {
    const counts = (map: MapData, perSide?: number) => {
      const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
      spawnBots(state, createBotBrains(1), map, perSide)
      return [state.bots.filter((b) => b.team === 'A').length, state.bots.filter((b) => b.team === 'B').length]
    }
    expect(counts(ridgeline, 8)).toEqual([7 + 5, 8])
    expect(counts(ridgeline, 1)).toEqual([0 + 5, 1])
    expect(counts(longshore, 3)).toEqual([2, 3])
    expect(counts(saltworks, 1)).toEqual([0, 1])
    for (const bad of [0, -2, 21, 2.5, Number.NaN]) expect(counts(ridgeline, bad), String(bad)).toEqual([24, 20])
    expect(counts(longshore, 9)).toEqual([7, 8])
  })
  it('the bot RNG state after spawnBots is the same value with five picks, with null, with one pick and with none on Ridgeline and Longshore for the same seed (BL-91, BL-142 rule 2)', () => {
    for (const map of [ridgeline, longshore]) {
      const rngs = [undefined, null, { primary: 'harrier', secondary: 'p10' }].map((bodyguard) => botWorld(map, { bodyguard, seed: 3 }).brains.rng)
      expect(new Set(rngs).size, map.id).toBe(1)
    }
  })
  it('on a map with botSight 100 a bot sees an enemy at 99 m in its view cone with a clear line and does not see the same enemy at 101 m; at exactly the limit it sees it (BL-136)', () => {
    const map = arena()
    map.botSight = 100
    const bot = createActor(2, 'A', [0, 0, 0], 0)
    const enemyAt = (flat: number, feetY = 0) => createActor(3, 'B', [0, feetY, -flat], 0) // yaw 0 faces -z: straight ahead
    expect(canSee(bot, enemyAt(99), map)).toBe(true)
    expect(canSee(bot, enemyAt(101), map)).toBe(false)
    const near = enemyAt(99.5)
    const d = Math.hypot(0, 1.65 - 0.9, 99.5) // eye 1.65 m, box centre 0.9 m up: the COMPUTED 3D distance
    map.botSight = d
    expect(canSee(bot, near, map)).toBe(true)
    map.botSight = d - 1e-9
    expect(canSee(bot, near, map)).toBe(false)
  })
  it('the distance is 3D: an enemy 99 m away on the flat and 20 m higher is not seen at botSight 100; on a map without botSight a bot sees an enemy at 150 m (BL-136)', () => {
    const map = arena()
    map.botSight = 100
    const bot = createActor(2, 'A', [0, 0, 0], 0)
    expect(canSee(bot, createActor(3, 'B', [0, 20.75, -99], 0), map)).toBe(false) // sqrt(99^2 + 20^2) = 101.0
    delete map.botSight
    expect(canSee(bot, createActor(3, 'B', [0, 0, -150], 0), map)).toBe(true)
  })
  it('a bot beyond botSight is not picked as an ENGAGE target and does not leave ROAM; the same enemy on a map without the limit is engaged (BL-136)', () => {
    const run = (botSight: number | undefined): string => {
      const map = arena()
      map.bounds.max = [300, 20, 300]
      if (botSight !== undefined) map.botSight = botSight
      const w = botWorld(map, { bots: false })
      bury(w.state.player)
      addBot(w, 'A', [150, 0, 250], 0, 100)
      addBot(w, 'B', [150, 0, 130], 0, 101) // 120 m ahead
      for (let t = 0; t < 60; t++) w.tick()
      return w.brains.bots[100]!.state
    }
    expect(run(100)).toBe('ROAM')
    expect(run(undefined)).toBe('ENGAGE')
  })
  it('on a Longshore start every enemy sight test is as before: botSight is absent from Longshore and Saltworks and present (60 since PLAYTEST, 100 before) on Ridgeline', () => {
    expect([longshore.botSight, saltworks.botSight, ridgeline.botSight]).toEqual([undefined, undefined, 60])
  })
  describe('ROAM pull (BL-139 knob 1, PLAYTEST)', () => {
    const pts: Vec3[] = Array.from({ length: 100 }, (_, i) => [i * 3, 0, 10]) // x 0 to 297
    const pulled = { ...arena(), roamPull: { share: 0.5, zones: [{ x0: 100, z0: 0, x1: 200, z1: 20 }] } }
    const inZone = (p: Vec3) => p[0] >= 100 && p[0] <= 200
    it('without roamPull the goal is nav.pos[floor(r x n)], exactly as before', () => {
      for (const r of [0, 0.13, 0.5, 0.77, 0.999]) expect(roamGoal(arena(), pts, r)).toEqual(pts[Math.floor(r * 100)])
    })
    it('with roamPull a draw below the share lands in a zone, a draw at or above it spreads over every waypoint', () => {
      for (let r = 0; r < 0.5; r += 0.01) expect(inZone(roamGoal(pulled, pts, r)), String(r)).toBe(true)
      expect(roamGoal(pulled, pts, 0.5)).toEqual(pts[0])
      expect(roamGoal(pulled, pts, 0.9999)).toEqual(pts[99])
    })
    it('a ROAM pick makes exactly one draw with or without roamPull, so the stream of every other bot decision is the same', () => {
      const pick = (m: MapData) => {
        const w = botWorld(m, { bots: false })
        bury(w.state.player)
        addBot(w, 'A', [150, 0, 250], 0, 100)
        const b = w.brains.bots[100]!
        b.roam = null
        const fresh = { rng: w.brains.rng }
        random(fresh) // the RNG state after exactly one draw from the same start
        brain(w.state, w.brains, 100, w.map)
        return { rng: w.brains.rng, once: fresh.rng, roam: b.roam }
      }
      const plain = pick({ ...ridgeline, roamPull: undefined })
      const pull = pick({ ...ridgeline, roamPull: { share: 1, zones: [{ x0: 120, z0: 0, x1: 240, z1: 270 }] } })
      expect(plain.rng).toBe(plain.once)
      expect(pull.rng).toBe(pull.once)
      expect(pull.roam).not.toBeNull()
      expect(pull.roam![0]).toBeGreaterThanOrEqual(120)
      expect(pull.roam![0]).toBeLessThanOrEqual(240)
    })
  })
  it('on Longshore a bot placed on floor 1 whose goal is on floor 3 of the same building reaches floorOf 3 within 3 600 ticks (60 s)', () => {
    const threeFloors = longshore.buildings!.filter((b) => b.floors === 3)
    expect(threeFloors.length).toBeGreaterThanOrEqual(2)
    for (const bld of threeFloors) {
      const inside = (p: Vec3) => p[0] > bld.x0 && p[0] < bld.x1 && p[2] > bld.z0 && p[2] < bld.z1
      const start = longshore.waypoints.find((wp) => inside(wp.pos) && wp.pos[1] < 0.1)!.pos
      const goal = longshore.waypoints.filter((wp) => inside(wp.pos) && floorOf(wp.pos[1]) === 3).at(-1)!.pos
      const w = botWorld(longshore, { bots: false })
      bury(w.state.player)
      const bot = addBot(w, 'A', [...start], 0, 100)
      w.brains.bots[100]!.roam = [...goal] // ROAM clears it only on arrival
      let reached = -1
      for (let t = 0; t < 3600 && reached < 0; t++) {
        w.tick()
        if (floorOf(bot.pos[1]) === 3) reached = t
      }
      expect(reached, `building ${bld.id}`).toBeGreaterThanOrEqual(0)
    }
  })
  it('a bot on the ground floor does not pick a cover point on the floor above', () => {
    const w = floorWorld([[50, 3.4, 46]]) // 4 m away flat, 5.3 m in 3D: inside the 8 m range, on another level
    addBot(w, 'A', [50, 0, 40], Math.PI, 101)
    brain(w.state, w.brains, 100, w.map)
    expect(w.brains.bots[100]!.state).toBe('ENGAGE')
    expect(w.brains.bots[100]!.dest).toBeNull() // no cover goal: it strafes

    const same = floorWorld([[50, 3.4, 46], [50, 0, 56]]) // the farther point is on the bot's own level
    addBot(same, 'A', [50, 0, 40], Math.PI, 101)
    brain(same.state, same.brains, 100, same.map)
    expect(same.brains.bots[100]!.dest).toEqual([50, 0, 56])
  })
  it('a bot on the ground floor under an upper-floor cover point is not in cover', () => {
    const under = floorWorld([[50, 3.4, 50.3]])
    addBot(under, 'A', [50, 0, 40], Math.PI, 101)
    expect(brain(under.state, under.brains, 100, under.map).buttons & crouch).toBe(0)
    const beside = floorWorld([[50, 0, 50.3]])
    addBot(beside, 'A', [50, 0, 40], Math.PI, 101)
    expect(brain(beside.state, beside.brains, 100, beside.map).buttons & crouch).toBe(crouch)
  })
  it('a bot directly under its waypoint on another floor has not arrived', () => {
    const map = arena()
    map.waypoints = [{ id: 0, pos: [50, 3.4, 50] }, { id: 1, pos: [50, 0, 50] }]
    map.edges = [[0, 1]]
    const w = botWorld(map, { bots: false })
    bury(w.state.player)
    const bot = addBot(w, 'A', [50, 0, 50], 0, 100)
    const b = w.brains.bots[100]!
    b.roam = [50, 3.4, 50]
    brain(w.state, w.brains, 100, w.map)
    expect(b.path).toEqual([0]) // flat distance 0, but 3.4 m below the waypoint: still on its way
    bot.pos = [50, 3.0, 50] // 0.4 m below: the same level
    brain(w.state, w.brains, 100, w.map)
    expect(b.path).toEqual([])
  })
  it('the nearest enemy is by 3D distance', () => {
    const w = botWorld(arena(), { bots: false })
    bury(w.state.player)
    addBot(w, 'B', [50, 0, 50], 0, 100)
    addBot(w, 'A', [50, 8, 47], Math.PI, 101) // 3 m away flat, 8.5 m in 3D
    addBot(w, 'A', [50, 0, 44], Math.PI, 102) // 6 m away, the same level
    brain(w.state, w.brains, 100, w.map)
    expect(w.brains.bots[100]!.state).toBe('ENGAGE')
    expect(w.brains.bots[100]!.target).toBe(102)
  })
  it('a shot one floor above within 40 m is heard', () => {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
    w.state.player.pos = [10, 0, 10]
    const shot = (flatD: number, up: number): SimEvent => ({ type: 'shot', tick: 1, actorId: 1, pos: [50, up, 50 - flatD], weapon: 'kestrel', suppressed: false })
    expect(hearShot(w.state, bot, [shot(39, 3.4)])).not.toBeNull() // 39.15 m in 3D
    expect(hearShot(w.state, bot, [shot(39.9, 3.4)])).toBeNull() // 40.05 m in 3D, though only 39.9 m flat
  })
  it('on Longshore the bodyguard follows the player to the 3rd floor', () => {
    const bld = longshore.buildings!.find((b) => b.floors === 3)!
    const inside = (p: Vec3) => p[0] > bld.x0 && p[0] < bld.x1 && p[2] > bld.z0 && p[2] < bld.z1
    const start = longshore.waypoints.find((wp) => inside(wp.pos) && wp.pos[1] < 0.1)!.pos
    const top = longshore.waypoints.filter((wp) => inside(wp.pos) && floorOf(wp.pos[1]) === 3).at(-1)!.pos
    const w = botWorld(longshore, { bots: false })
    w.state.player.pos = [...top]
    const guard = addGuard(w, [...start])
    let reached = -1
    for (let t = 0; t < 3600 && reached < 0; t++) {
      w.tick()
      if (floorOf(guard.pos[1]) === 3) reached = t
    }
    expect(reached).toBeGreaterThanOrEqual(0)
    w.tick(300)
    expect(floorOf(guard.pos[1])).toBe(3)
    expect(Math.hypot(...([0, 1, 2].map((i) => guard.pos[i]! - w.state.player.pos[i]!) as Vec3))).toBeLessThan(BOT.guardLeash)
  })
  it('a bot on an upper floor shoots at an enemy on the ground floor in line of sight and not through the slab', () => {
    const slab = { min: [30, 3.2, 30] as Vec3, max: [70, 3.4, 51] as Vec3 } // a floor over z 30..51, its edge at z 51
    const shots = (enemyAt: Vec3, botYaw: number) => {
      const w = botWorld(arena([slab]), { bots: false, difficulty: 'veteran' })
      bury(w.state.player)
      const bot = addBot(w, 'B', [50, 3.4, 50.5], botYaw, 100)
      addBot(w, 'A', enemyAt, botYaw, 101) // faces the same way as the bot, so it looks away from it and never answers
      w.tick(1)
      const state = w.brains.bots[100]!.state // before the enemy can be shot dead
      let pitch = 0
      for (let i = 0; i < 89 && !w.events.some((e) => e.type === 'shot' && e.actorId === 100); i++) w.tick()
      pitch = bot.pitch // at its first shot
      w.tick(1)
      return { shots: w.events.filter((e) => e.type === 'shot' && e.actorId === 100).length, pitch, state }
    }
    const open = shots([50, 0, 56], Math.PI) // past the edge of the slab: the line runs above it
    expect(open.state).toBe('ENGAGE')
    expect(open.shots).toBeGreaterThan(0)
    expect(open.pitch).toBeLessThan(-0.3) // aimed down at the enemy
    const under = shots([50, 0, 45], 0) // under the slab: the line crosses it
    expect(under.state).toBe('ROAM')
    expect(under.shots).toBe(0)
  })
  // wall-clock test: the best of three 200-tick batches counts (BL-92), so a busy moment of a loaded machine does not fail it; no retry; N is never raised without the owner
  it('perf: the whole bot think of an 8 v 8 Longshore match stays under 4 ms per tick', { timeout: 60_000 }, () => {
    const w = botWorld(longshore, { seed: 1 })
    const idle = emptyFrame(w.state.player.id, w.state.player.yaw)
    let heard: SimEvent[] = []
    const batch = 200 // three batches of 200 ticks after 120 warm-up ticks; the best mean counts, so one busy moment of a loaded machine does not fail it
    const think = [0, 0, 0]
    for (let i = 0; i < 120 + 3 * batch; i++) {
      const t0 = performance.now()
      const frames = thinkAll(w.state, w.brains, w.map, heard)
      if (i >= 120) think[Math.floor((i - 120) / batch)]! += performance.now() - t0
      frames[w.state.player.id] = { ...idle, seq: w.state.tick }
      heard = step(w.state, frames, w.map)
    }
    const means = think.map((t) => t / batch)
    const mean = Math.min(...means)
    console.log(`BL-92 measured: ${means.map((m) => m.toFixed(3)).join(', ')} ms per tick for the whole bot think (15 bots, Longshore), three batches`)
    expect(mean).toBeLessThan(4) // N = 3 x the measured 1.25 ms (seed 1, 2026-12-06), rounded up; never raised without the owner (BL-92)
  })
})

describe('upstairs roles (BL-94)', () => {
  const upstairsIds = (w: ReturnType<typeof botWorld>, team: 'A' | 'B') => w.state.bots.filter((b) => b.team === team && w.brains.bots[b.id]!.role === 'upstairs').map((b) => b.id)
  const highest = (w: ReturnType<typeof botWorld>, team: 'A' | 'B') => w.state.bots.filter((b) => b.team === team && b.guardOf === null).map((b) => b.id).sort((p, q) => q - p).slice(0, 2).sort((p, q) => p - q)

  it('on Longshore the two highest-id bots of each team have the upstairs role and pick roam goals on floors 2 and 3', () => {
    for (const bodyguard of [null, { primary: 'kestrel', secondary: 'p10' }]) {
      const w = botWorld(longshore, { bodyguard })
      for (const team of ['A', 'B'] as const) {
        expect(upstairsIds(w, team), `team ${team}, bodyguard ${bodyguard !== null}`).toEqual(highest(w, team))
        expect(upstairsIds(w, team)).toHaveLength(2)
      }
      expect(w.state.bots.filter((b) => b.guardOf !== null).every((b) => w.brains.bots[b.id]!.role === null)).toBe(true)
      expect(w.state.bots.filter((b) => w.brains.bots[b.id]!.role === 'upstairs')).toHaveLength(4)
      // a roam pick: a cover point on floor 2 or 3 every time
      const up = w.state.bots.find((b) => w.brains.bots[b.id]!.role === 'upstairs')!
      const b = w.brains.bots[up.id]!
      for (let i = 0; i < 40; i++) {
        b.roam = null
        brain(w.state, w.brains, up.id, w.map)
        expect([2, 3]).toContain(floorOf(b.roam![1]))
        expect(longshore.coverPoints.some((c) => c.pos.join() === b.roam!.join())).toBe(true)
      }
    }
  })
  it('on Saltworks no bot has the upstairs role', () => {
    const w = botWorld(saltworks, { bodyguard: { primary: 'kestrel', secondary: 'p10' } })
    expect(w.state.bots.some((b) => w.brains.bots[b.id]!.role !== null)).toBe(false)
  })
  it('an upstairs bot seeks the upper-floor cover point nearest the last known enemy', () => {
    const w = botWorld(longshore, { bots: false })
    bury(w.state.player)
    addBot(w, 'B', [...longshore.spawns.find((s) => s.team === 'B')!.pos], 0, 100)
    const b = w.brains.bots[100]!
    b.role = 'upstairs'
    b.state = 'SEEK'
    b.lastKnown = [0, 0, 0]
    b.seekUntil = 1e9
    const upper = longshore.coverPoints.map((c) => c.pos).filter((p) => floorOf(p[1]) >= 2)
    const d3 = (p: Vec3) => Math.hypot(p[0] - b.lastKnown![0], p[1] - b.lastKnown![1], p[2] - b.lastKnown![2])
    const nearest = upper.reduce((p, q) => (d3(q) < d3(p) ? q : p))
    brain(w.state, w.brains, 100, w.map)
    expect(b.dest).toEqual(nearest)
    b.role = null // a plain bot walks to the enemy position itself
    b.dest = null
    brain(w.state, w.brains, 100, w.map)
    expect(b.dest).toEqual([0, 0, 0])
  })

  /** An upstairs bot standing on an upper-floor cover point `p`, and the point `q` of another upper cover point it sees across a clear sight line. */
  function holder(far = false, mid = false) { // `far`: the enemy stands at a waypoint 40 to 70 m from the holder (BL-178 to BL-180 tests), else on another upper-floor cover point within 30 m (`mid`: the upper-floor waypoint 20 to 28 m away nearest to 25 m)
    const upper = longshore.coverPoints.map((c) => c.pos).filter((p) => floorOf(p[1]) >= 2)
    const gapOf = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
    const pairs = upper.flatMap((p) => (far || mid ? longshore.waypoints.map((wp) => wp.pos) : upper).map((q): [Vec3, Vec3] => [p, q]))
      .filter(([p, q]) => p !== q && (far ? gapOf(p, q) >= 40 && gapOf(p, q) <= 70 : mid ? gapOf(p, q) >= 20 && gapOf(p, q) <= 28 && floorOf(q[1]) >= 2 : gapOf(p, q) <= 30))
    if (mid) pairs.sort((x, y) => Math.abs(gapOf(...x) - 25) - Math.abs(gapOf(...y) - 25))
    for (const [p, q] of pairs) {
      const w = botWorld(longshore, { bots: false })
      bury(w.state.player)
      const bot = addBot(w, 'B', [...p], 0, 100)
      const enemy = addBot(w, 'A', [...q], 0, 101)
      bot.yaw = Math.atan2(-(q[0] - p[0]), -(q[2] - p[2]))
      if (!canSee(bot, enemy, w.map)) continue
      w.brains.bots[100]!.role = 'upstairs'
      return { w, bot, enemy, p }
    }
    throw new Error('no pair of upper-floor cover points that see each other')
  }
  it('an upstairs bot that reaches an upper-floor cover point holds it for 20 s while an enemy is in view', () => {
    const { w, p } = holder()
    const b = w.brains.bots[100]!
    const t0 = w.state.tick
    for (let i = 0; i < ticks(BOT.upstairsHold) - 1; i++) {
      w.state.tick = t0 + i
      const f = brain(w.state, w.brains, 100, w.map)
      expect(b.state).toBe('ENGAGE')
      expect([f.moveX, f.moveZ]).toEqual([0, 0]) // fights in place, no move to other cover
      expect(b.holdAt).toEqual(p)
    }
    expect(b.holdUntil).toBe(t0 + ticks(BOT.upstairsHold))
  })
  /** `holder()` with the bot told to walk on from the point it stands on to another upper-floor goal `g` (ROAM, nothing held). */
  function onTheWay(far = false, mid = false) {
    const h = holder(far, mid)
    const b = h.w.brains.bots[100]!
    b.holdAt = [...h.p] // no hold at the point it starts on
    const upper = longshore.coverPoints.map((c) => c.pos).filter((q) => floorOf(q[1]) >= 2)
    for (const g of upper) {
      if (Math.hypot(g[0] - h.p[0], g[1] - h.p[1], g[2] - h.p[2]) < 5 || g.join() === h.p.join()) continue
      b.roam = [...g]
      b.dest = null
      b.blocked = false
      const f = brain(h.w.state, h.w.brains, 100, h.w.map)
      if (!b.blocked) return { ...h, b, g, f }
    }
    throw new Error('no reachable upper-floor goal')
  }
  it('an upstairs bot that sees an enemy on the way keeps moving to its upper-floor goal and fires', () => {
    const { w, bot, b, g, f } = onTheWay()
    expect(b.state).toBe('ENGAGE')
    expect(b.roam).toEqual(g) // the goal is kept; no ground cover is chosen
    expect(b.dest).toEqual(g)
    expect(Math.hypot(f.moveX, f.moveZ)).toBeGreaterThan(0.5) // walking while it fights
    let fired = false
    for (let i = 0; i < 300 && !fired; i++) {
      w.state.tick++
      const frame = brain(w.state, w.brains, 100, w.map)
      expect(b.state).toBe('ENGAGE')
      expect(b.dest).toEqual(g)
      bot.yaw = frame.yaw // the sim would turn it
      bot.pitch = frame.pitch
      fired = (frame.buttons & fire) !== 0
    }
    expect(fired).toBe(true)
  })
  it('an upstairs bot with low health still retreats to cover on its own level', () => {
    const { w, bot, b, enemy } = onTheWay()
    bury(enemy) // out of sight: with the enemy 5.8 m away the bot would be cornered (BL-179 (e)) and fight
    bot.hp = 20
    w.state.tick++
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('RETREAT')
    expect(b.roam).toBeNull()
    expect(b.cover).not.toBeNull()
    expect(Math.abs(b.cover![1] - bot.pos[1])).toBeLessThan(1)
  })
  it('18 holders and trippers are not moved: (i) an upstairs bot in its window hold (BL-94, the fixture of the test above) with an enemy in view 45 m away, and with one 25 m away, stays within BOT.coverRadius of `holdAt` for 900 ticks and its `stand` is null; (ii) an upstairs bot ON ITS TRIP (the `onTheWay()` fixture), with an enemy in view 45 m away and with one 25 m away, has `stand` null on every tick of 300 ticks, keeps its `roam` goal, and its positions over those ticks are within 0.5 m of those of the same 300 ticks with `BOT.fireRange` and `BOT.holdCap` at 1e9 by cast (the walk-in and the advance do not move it)', () => {
    const tripRun = (far: boolean, off: boolean) => withBot(off ? { fireRange: 1e9, holdCap: 1e9 } : {}, () => {
      const { w, bot, b, g, enemy } = onTheWay(far, !far)
      const gap = Math.hypot(bot.pos[0] - enemy.pos[0], bot.pos[1] - enemy.pos[1], bot.pos[2] - enemy.pos[2])
      expect(far ? gap >= 40 : gap >= 20 && gap <= 28, `the fixture is ${far ? 'at least 40' : '20 to 28'} m apart (${gap.toFixed(1)})`).toBe(true)
      const pos: Vec3[] = []
      let engaged = 0
      drive(w, 300, { bot: 100, post: (i) => {
        if (b.state === 'ENGAGE') engaged++
        expect(b.stand, `tick ${i}`).toBeNull()
        if (b.state === 'ENGAGE' && w.state.tick >= b.holdUntil) expect(b.roam, `tick ${i}: the goal is kept while it fights, until the hold at the goal starts`).toEqual(g)
        pos.push([...bot.pos])
      } })
      expect(engaged, `trip, ${far ? '45' : '25'} m${off ? ', levers off' : ''}: the bot fought on its trip (${engaged} ticks)`).toBeGreaterThanOrEqual(100)
      return pos
    })
    for (const far of [true, false]) {
      const { w, bot, enemy } = holder(far, !far)
      const b = w.brains.bots[100]!
      const gap = Math.hypot(bot.pos[0] - enemy.pos[0], bot.pos[1] - enemy.pos[1], bot.pos[2] - enemy.pos[2])
      expect(far ? gap >= 40 : gap >= 20 && gap <= 28, `the fixture is ${far ? 'at least 40' : '20 to 28'} m apart (${gap.toFixed(1)})`).toBe(true)
      let [worst, engaged] = [0, 0]
      drive(w, 900, { bot: 100, post: () => {
        if (b.state === 'ENGAGE') engaged++
        expect(b.stand).toBeNull()
        if (b.holdAt) worst = Math.max(worst, Math.hypot(bot.pos[0] - b.holdAt[0], bot.pos[1] - b.holdAt[1], bot.pos[2] - b.holdAt[2]))
      } })
      expect(b.holdAt, `${far ? '45' : '25'} m: it holds`).not.toBeNull()
      expect(engaged, `${far ? '45' : '25'} m: it fought from the hold (600 ticks is the hold cap)`).toBeGreaterThanOrEqual(600)
      expect(worst, `${far ? '45' : '25'} m: stays within coverRadius of holdAt`).toBeLessThanOrEqual(BOT.coverRadius)
      const [on, off] = [tripRun(far, false), tripRun(far, true)]
      for (let i = 0; i < 300; i++) expect(Math.hypot(on[i]![0] - off[i]![0], on[i]![1] - off[i]![1], on[i]![2] - off[i]![2]), `trip, ${far ? '45' : '25'} m, tick ${i}`).toBeLessThanOrEqual(0.5)
    }
  })
  it("22 an upstairs holder in SEEK leaves it at `seekUntil` as before and its `deafUntil` stays 0 (the hold branch is not changed)", () => {
    const { w } = holder()
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy
    const b = w.brains.bots[100]!
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map) // ROAM: the hold starts
    b.state = 'SEEK'
    b.lastKnown = [0, 0, 0]
    b.seekUntil = 400 // far ahead: an arrival rule applied to the hold branch (t + 120) would end SEEK about tick 135
    w.state.tick = 15
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('SEEK')
    w.state.tick = 140 // 130 ticks after the hold branch started
    brain(w.state, w.brains, 100, w.map)
    expect(b.state, 'the hold branch has no arrival rule').toBe('SEEK')
    w.state.tick = 400
    brain(w.state, w.brains, 100, w.map)
    expect([b.state, b.deafUntil]).toEqual(['ROAM', 0])
  })
  it('an upstairs bot that is not holding retreats to cover on its own level even where a cover on another floor is nearer by path (BL-94)', () => {
    const upper = longshore.coverPoints.map((c) => c.pos).filter((p) => floorOf(p[1]) >= 2)
    const spot = longshore.waypoints.map((wp) => wp.pos).find((p) => {
      if (floorOf(p[1]) < 2 || upper.some((c) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) <= BOT.coverRadius)) return false // not on a hold point
      const c = nearestCover(longshore, p)
      const own = nearestCover(longshore, p, (q) => Math.abs(q[1] - p[1]) >= 1)
      return c !== null && Math.abs(c[1] - p[1]) >= 1 && own !== null
    })
    expect(spot, 'a waypoint upstairs whose shortest-path cover is on another floor and that has a cover on its own floor').toBeDefined()
    const w = botWorld(longshore, { bots: false })
    bury(w.state.player)
    const bot = addBot(w, 'B', [...spot!], 0, 100)
    const b = w.brains.bots[100]!
    b.role = 'upstairs'
    bot.hp = 20
    w.state.tick++
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('RETREAT')
    expect(b.cover).not.toBeNull()
    expect(Math.abs(b.cover![1] - bot.pos[1])).toBeLessThan(1)
  })
  it('an upstairs bot holding a window reloads a half-empty magazine (BL-94)', () => {
    const { w, bot } = holder()
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy: ROAM holding
    bot.mag = 4
    w.state.tick = 10 // reload is asked on even ticks
    const f = brain(w.state, w.brains, 100, w.map)
    expect(w.brains.bots[100]!.holdUntil).toBeGreaterThan(10) // holding
    expect(f.buttons & buttonMask('reload')).not.toBe(0)
  })
  it('a hold ends when the bot dies', () => {
    const { w, bot } = holder()
    const b = w.brains.bots[100]!
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBeGreaterThan(0)
    bot.alive = false
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBe(0)
    expect(b.holdAt).toBeNull()
  })
  it('a hold ends when the bot is more than 1 m from the held point', () => {
    const { w, bot } = holder()
    const b = w.brains.bots[100]!
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBeGreaterThan(0)
    bot.pos = [bot.pos[0] + 1.5, bot.pos[1], bot.pos[2]]
    w.state.tick++
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBe(0)
  })
  it('a holder in SEEK stays put, faces out, and goes back to ROAM after seekUntil while still holding', () => {
    const { w } = holder()
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy
    const b = w.brains.bots[100]!
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map) // ROAM: the hold starts
    const until = b.holdUntil
    b.state = 'SEEK'
    b.lastKnown = [0, 0, 0]
    b.seekUntil = 20
    w.state.tick = 15
    const f = brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('SEEK')
    expect([f.moveX, f.moveZ]).toEqual([0, 0])
    w.state.tick = 20
    brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ROAM')
    expect(b.holdUntil).toBe(until)
  })
  it('a holder in SEEK reloads a half-empty magazine (BL-94)', () => {
    const { w, bot } = holder()
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy
    const b = w.brains.bots[100]!
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map) // ROAM: the hold starts
    b.state = 'SEEK'
    b.lastKnown = [0, 0, 0]
    b.seekUntil = 40
    bot.mag = 4
    w.state.tick = 16 // reload is asked on even ticks
    const f = brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('SEEK')
    expect(f.buttons & buttonMask('reload')).not.toBe(0)
  })
  it('the ROAM pick after a hold never returns the point just held (BL-94)', () => {
    const { w, p } = holder()
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy: ROAM
    const b = w.brains.bots[100]!
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map) // the hold starts
    const spent = b.holdUntil
    for (let i = 0; i < 200; i++) { // 18 upper points: without the rule p comes up about 11 times in 200 picks
      w.state.tick = spent + i
      b.roam = null
      b.dest = null
      brain(w.state, w.brains, 100, w.map)
      expect(b.roam).not.toBeNull()
      expect(b.roam).not.toEqual(p)
    }
  })
  it('the upper-floor goal survives ENGAGE to SEEK to ENGAGE: no oscillation, the bot keeps walking to it', () => {
    const { w, b, g } = onTheWay()
    const enemies = [...w.state.bots]
    for (let round = 0; round < 3; round++) {
      w.state.bots = enemies
      w.state.tick++
      const f = brain(w.state, w.brains, 100, w.map)
      expect(b.state).toBe('ENGAGE')
      expect(b.roam).toEqual(g)
      expect(Math.hypot(f.moveX, f.moveZ)).toBeGreaterThan(0.5)
      w.state.bots = enemies.filter((o) => o.id === 100) // the enemy is lost
      w.state.tick++
      brain(w.state, w.brains, 100, w.map)
      expect(b.state).toBe('SEEK')
      expect(b.roam).toEqual(g)
    }
  })
  it('when the hold ends while it still fights at the point, the bot gets the next upper-floor goal (never the held point) and walks to it', () => {
    const { w, p } = holder()
    const b = w.brains.bots[100]!
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdAt).toEqual(p)
    w.state.tick = b.holdUntil
    const f = brain(w.state, w.brains, 100, w.map)
    expect(b.state).toBe('ENGAGE')
    expect(floorOf(b.roam![1])).toBeGreaterThanOrEqual(2)
    expect(b.roam).not.toEqual(p)
    expect(b.holdUntil).toBe(10 + ticks(BOT.upstairsHold)) // no new hold at the spent point
    expect(Math.hypot(f.moveX, f.moveZ)).toBeGreaterThan(0.5)
  })
  it('after the 20 s hold the upstairs bot picks a new upper-floor cover point', () => {
    const { w, p } = holder()
    const b = w.brains.bots[100]!
    w.state.bots = w.state.bots.filter((o) => o.id === 100) // no enemy: ROAM
    w.state.tick = 10
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBe(10 + ticks(BOT.upstairsHold))
    brain(w.state, w.brains, 100, w.map) // still holding: no roam goal yet
    expect(b.roam).toBeNull()
    w.state.tick = b.holdUntil
    brain(w.state, w.brains, 100, w.map)
    expect(b.holdUntil).toBe(10 + ticks(BOT.upstairsHold)) // no new hold at the point just held
    expect(floorOf(b.roam![1])).toBeGreaterThanOrEqual(2)
    expect(b.roam).not.toEqual(p)
  })
})

describe('nearestCover speed (BL-33, BL-39)', () => {
  /** The search before the Dijkstra: a snap and an A* for each cover point. */
  function perPointAstar(map: MapData, from: Vec3, skip?: (p: Vec3) => boolean): Vec3 | null {
    const nav = navOf(map)
    const start = snap(map, from)
    let best: Vec3 | null = null
    let bestLen = Infinity
    for (const c of map.coverPoints) {
      if (skip?.(c.pos)) continue
      const path = astar(nav, start, snap(map, c.pos))
      if (!path) continue
      const len = pathLength(nav, path)
      if (len < bestLen) [best, bestLen] = [c.pos, len]
    }
    return best
  }
  const spots = (map: MapData): Vec3[] => [...map.spawns.map((s) => s.pos), ...map.waypoints.filter((_, i) => i % 40 === 0).map((w) => w.pos), ...map.coverPoints.slice(0, 3).map((c) => c.pos)]

  it('nearestCover returns the same cover as the per-point A* search on both maps', () => {
    for (const map of [longshore, saltworks]) {
      for (const from of spots(map)) {
        expect(nearestCover(map, from), `${map.id} ${from.join()}`).toEqual(perPointAstar(map, from))
        const skipHalf = (p: Vec3) => (p[0] + p[2]) % 2 > 1 // drops about half of the points
        expect(nearestCover(map, from, skipHalf), `${map.id} ${from.join()} with skip`).toEqual(perPointAstar(map, from, skipHalf))
      }
    }
  }, 120_000)
  it('one nearestCover call on Longshore takes under 5 ms', () => {
    nearestCover(longshore, longshore.spawns[0]!.pos) // the first call fills the snap cache
    const n = 10
    const means = [0, 1, 2].map(() => {
      const t0 = performance.now()
      for (let i = 0; i < n; i++) nearestCover(longshore, longshore.spawns[i % longshore.spawns.length]!.pos)
      return (performance.now() - t0) / n
    })
    expect(Math.min(...means)).toBeLessThan(5) // the best of three runs: one busy moment on a loaded machine does not fail it
  })
})

describe('bodyguard: reach, threat, watch, leash (BL-101)', () => {
  const yawTo = (from: Vec3, to: Vec3) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))

  /** The player is at (50,0,50) facing north and standing; the bodyguard (id 100, Kestrel) is at `at`, not hurt recently; his guard spot is (52,0,53). */
  function world(at: Vec3, opts: { yaw?: number; weapon?: string; map?: MapData } = {}) {
    const w = botWorld(opts.map ?? arena(), { bots: false })
    const guard = addGuard(w, at, opts.yaw ?? 0)
    guard.lastDamageTick = -100
    if (opts.weapon) equip(guard, opts.weapon, 'p10')
    const br = w.brains.bots[100]!
    return {
      w, guard, br,
      call: () => brain(w.state, w.brains, 100, w.map),
      /** Runs n ticks with only the bodyguard thinking (the other actors keep their input). */
      go: (n: number) => { for (let i = 0; i < n; i++) step(w.state, { 100: brain(w.state, w.brains, 100, w.map) }, w.map) },
      hit: (from: number, tick = w.state.tick) => w.state.player.damageLog.push({ from, tick, amount: 10 }),
    }
  }
  /** Turn of the bodyguard's next frame: positive to the left (the enemy at the west), negative to the right. */
  const turn = (g: ReturnType<typeof world>) => g.call().yaw - g.guard.yaw
  /** A threat world with a P-10 guard AT his spot and an out-of-reach shooter (id 101) 30 m to the west: a threat only turns him (positive); the back-watch turns him negative. */
  function lookWorld() {
    const g = world([52, 0, 53], { weapon: 'p10' })
    g.w.state.tick = 100
    addBot(g.w, 'B', [22, 0, 53], 0, 101)
    g.call() // plans the guard spot
    return g
  }

  it('reach, exact cases: with the Hornet (reach 25) an enemy 25.0 m from the guard in his view is fought and one at 25.1 m is not; an enemy 30 m from the guard is fought with the Kestrel (45) and not with the Hornet', () => {
    const state = (weapon: string, d: number) => {
      const g = world([50, 0, 56], { weapon })
      addBot(g.w, 'B', [50, 0, 56 - d], Math.PI, 101)
      g.call()
      return g.br.state
    }
    expect(state('hornet', 25)).toBe('ENGAGE')
    expect(state('hornet', 25.1)).toBe('GUARD')
    expect(state('kestrel', 30)).toBe('ENGAGE')
    expect(state('hornet', 30)).toBe('GUARD')
  })
  it('guardReach is 80 for rangeFar 0, else rangeFar clamped to 20..80, 20 for no gun: Longwatch 80, Hailstone 80, Harrier 60, Kestrel 45, P-10 20, Breaker-12 20', () => {
    expect([guardReach('longwatch'), guardReach('hailstone'), guardReach('harrier'), guardReach('kestrel'), guardReach('p10'), guardReach('breaker12')]).toEqual([80, 80, 60, 45, 20, 20])
    expect([guardReach('hornet'), guardReach('petrel'), guardReach(null), guardReach('no-such-gun')]).toEqual([25, 20, 20, 20])
    expect(guardReach('ak47')).toBe(50) // BL-96, BL-176: rangeFar 40 before
  })
  it('an enemy in view but beyond the guard\'s reach is not fought', () => {
    const g = world([50, 0, 56])
    addBot(g.w, 'B', [50, 0, 6], Math.PI, 101) // 50 m from the guard, Kestrel reach 45
    g.call()
    expect(g.br.state).toBe('GUARD')
  })
  it('reach is 3D: an enemy 20 m away horizontally and 20 m above (28.3 m) is out of reach for a P-10 and inside it for a Kestrel', () => {
    const state = (weapon: string) => {
      const g = world([50, 0, 56], { weapon })
      addBot(g.w, 'B', [50, 20, 36], Math.PI, 101)
      g.call()
      return g.br.state
    }
    expect(state('p10')).toBe('GUARD')
    expect(state('kestrel')).toBe('ENGAGE')
  })
  it('reach is not capped below 80: a Longwatch guard fights an enemy in view 70 m away', () => {
    const g = world([50, 0, 92], { weapon: 'longwatch' })
    g.w.state.player.pos = [50, 0, 90] // the guard stays within the leash
    addBot(g.w, 'B', [50, 0, 22], Math.PI, 101)
    g.call()
    expect(g.br.state).toBe('ENGAGE')
  })
  it('with the player dead the guard\'s reach is his gun\'s range from himself', () => {
    const state = (weapon: string, d: number) => {
      const g = world([50, 0, 56], { weapon })
      bury(g.w.state.player)
      addBot(g.w, 'B', [50, 0, 56 - d], Math.PI, 101)
      g.call()
      return g.br.state
    }
    expect(state('kestrel', 40)).toBe('ENGAGE') // 46 m from the dead player, inside the leash rule of "from himself"
    expect(state('kestrel', 50)).toBe('GUARD')
    expect(state('p10', 25)).toBe('GUARD')
    expect(state('p10', 19)).toBe('ENGAGE')
  })
  it('no fight when the guard is 13 m from the player, whatever the reach', () => {
    const far = world([50, 0, 63])
    addBot(far.w, 'B', [50, 0, 48], Math.PI, 101) // 15 m from the guard, in view
    const f = far.call()
    expect(far.br.state).toBe('GUARD')
    expect(f.moveZ).toBeGreaterThan(0) // walks toward the player (north)
    const near = world([50, 0, 61]) // 11 m from the player
    addBot(near.w, 'B', [50, 0, 46], Math.PI, 101)
    near.call()
    expect(near.br.state).toBe('ENGAGE')
  })
  it('in ENGAGE the bodyguard\'s cover is within the leash of the player and he returns to GUARD at 13 m', () => {
    const g = world([50, 0, 58])
    g.w.map.coverPoints = [{ pos: [50, 0, 65] }] // 7 m from him, 15 m from the player
    addBot(g.w, 'B', [50, 0, 30], Math.PI, 101)
    const f = g.call()
    expect(g.br.state).toBe('ENGAGE')
    expect(f.moveZ).toBeLessThan(0.1) // not walking south to the far cover: he strafes (sideways or still)
    expect(Math.abs(f.moveX)).toBeGreaterThan(0.9)
    g.guard.pos = [50, 0, 63] // 13 m: the fight set is empty, he returns at once (no grace beyond the leash)
    g.call()
    expect(g.br.state).toBe('GUARD')
  })
  it('a bodyguard beyond the leash goes to GUARD at once, without the lose-sight grace; within the leash the grace applies', () => {
    const beyond = world([50, 0, 56])
    addBot(beyond.w, 'B', [50, 0, 30], Math.PI, 101)
    beyond.call()
    expect(beyond.br.state).toBe('ENGAGE')
    beyond.w.state.player.pos = [50, 0, 80] // 24 m from the guard: beyond the leash
    beyond.call()
    expect(beyond.br.state).toBe('GUARD')
    const within = world([50, 0, 56])
    const enemy = addBot(within.w, 'B', [50, 0, 30], Math.PI, 101)
    within.call()
    expect(within.br.state).toBe('ENGAGE')
    enemy.pos = [50, 0, 0] // 56 m: beyond his gun's reach, so he loses the target while still next to the player
    within.call()
    expect(within.br.state).toBe('ENGAGE') // grace runs
    within.w.state.tick += BOT.loseSightTicks - 1
    within.call()
    expect(within.br.state).toBe('ENGAGE')
    within.w.state.tick += 1
    within.call()
    expect(within.br.state).toBe('GUARD')
  })
  it('after a hit on the player from behind the bodyguard faces the shooter within 60 ticks and is in ENGAGE with him as target', () => {
    const run = (difficulty: 'regular' | 'recruit', limit: number) => {
      const w = botWorld(arena(), { bots: false, difficulty })
      const guard = addGuard(w, [50, 0, 56], Math.PI) // faces south, 180 degrees off
      guard.lastDamageTick = -100
      addBot(w, 'B', [50, 0, 31], 0, 101) // 25 m north in a clear line
      w.state.tick = 100
      w.state.player.damageLog.push({ from: 101, tick: 100, amount: 10 })
      let first = -1
      for (let i = 1; i <= limit && first < 0; i++) {
        step(w.state, { 100: brain(w.state, w.brains, 100, w.map) }, w.map)
        if (w.brains.bots[100]!.state === 'ENGAGE' && w.brains.bots[100]!.target === 101) first = i
      }
      return { first, yawErr: Math.abs(wrap(yawTo(guard.pos, [50, 0, 31]) - guard.yaw)) }
    }
    const regular = run('regular', 60)
    expect(regular.first).toBeGreaterThan(0)
    expect(regular.yawErr).toBeLessThan(rad(55))
    const recruit = run('recruit', 130)
    expect(recruit.first).toBeGreaterThan(0)
    expect(recruit.yawErr).toBeLessThan(rad(55))
  })
  it('a hit from a shooter outside the view cone: he turns toward him, then fights; a shooter beyond his reach: he turns and does not fight', () => {
    const west = (weapon: string, x: number) => {
      const g = world([50, 0, 56], { weapon })
      addBot(g.w, 'B', [x, 0, 56], Math.PI / 2, 101)
      g.w.state.tick = 100
      g.hit(101)
      g.go(1)
      expect(g.br.state, 'not yet in view').toBe('GUARD')
      let engaged = false // he may kill the shooter within the 120 ticks, so the fight is noted when it starts
      for (let i = 0; i < 120; i++) {
        g.go(1)
        engaged ||= g.br.state === 'ENGAGE' && g.br.target === 101
      }
      return { ...g, engaged }
    }
    expect(west('kestrel', 20).engaged).toBe(true) // 30 m, inside the Kestrel's 45 m
    const far = west('p10', 20) // 30 m, beyond the P-10's 20 m
    expect(far.engaged).toBe(false)
    expect(Math.abs(wrap(yawTo(far.guard.pos, [20, 0, 56]) - far.guard.yaw))).toBeLessThan(rad(3))
  })
  it('the threat lasts 4 s: 239 ticks after the hit it is a threat and at 240 it has ended, and a dead shooter ends it at once', () => {
    const at = (age: number, dead = false) => {
      const g = lookWorld()
      g.hit(101, 100)
      g.w.state.tick = 100 + age
      if (dead) g.w.state.bots.find((b) => b.id === 101)!.alive = false
      return turn(g)
    }
    expect(at(239)).toBeGreaterThan(0)
    expect(at(240)).toBeLessThan(0) // the back-watch again
    expect(at(10, true)).toBeLessThan(0)
  })
  it('the shooter of the player is picked over a nearer enemy while he is in view', () => {
    const target = (shooter: number | null) => {
      const g = world([50, 0, 56])
      addBot(g.w, 'B', [50, 0, 40], Math.PI, 101) // nearer
      addBot(g.w, 'B', [56, 0, 30], Math.PI, 102) // the shooter, farther, in view
      g.w.state.tick = 100
      if (shooter) g.hit(shooter)
      g.call()
      return g.br.target
    }
    expect(target(null)).toBe(101)
    expect(target(102)).toBe(102)
  })
  it('self-damage and damage from a dead shooter give no threat; a shooter who died and respawned after the entry\'s tick gives none', () => {
    const turned = (setup: (g: ReturnType<typeof lookWorld>) => void) => {
      const g = lookWorld()
      g.w.state.tick = 150
      setup(g)
      return turn(g)
    }
    expect(turned((g) => g.hit(101, 100))).toBeGreaterThan(0) // the control: a threat
    expect(turned((g) => g.hit(1, 100))).toBeLessThan(0) // the player's own damage
    expect(turned((g) => { addBot(g.w, 'A', [22, 0, 53], 0, 103); g.hit(103, 100) })).toBeLessThan(0) // a team-mate
    expect(turned((g) => { g.w.state.bots.find((b) => b.id === 101)!.alive = false; g.hit(101, 100) })).toBeLessThan(0)
    expect(turned((g) => { g.w.state.bots.find((b) => b.id === 101)!.deathTick = 120; g.hit(101, 100) })).toBeLessThan(0) // died and came back after the entry
    expect(turned((g) => { g.w.state.bots.find((b) => b.id === 101)!.deathTick = 80; g.hit(101, 100) })).toBeGreaterThan(0) // died before the entry: still a shooter
  })
  it('a newer hit replaces the threat, and an older entry does not revive a threat when the newest one is gone: the newest shooter dead (or the newest entry self-damage) and an older shooter alive and within 4 s gives no threat', () => {
    const target = (setup: (g: ReturnType<typeof world>) => void) => {
      const g = world([50, 0, 56])
      addBot(g.w, 'B', [56, 0, 30], Math.PI, 101) // the older shooter, far
      addBot(g.w, 'B', [44, 0, 38], Math.PI, 102) // the newer shooter, middle
      addBot(g.w, 'B', [50, 0, 44], Math.PI, 103) // nearest, never a shooter
      g.w.state.tick = 160
      setup(g)
      g.call()
      return g.br.target
    }
    expect(target((g) => { g.hit(101, 100); g.hit(102, 150) })).toBe(102)
    expect(target((g) => { g.hit(101, 150); g.hit(102, 150) })).toBe(102) // a tie on the tick: the last entry
    expect(target((g) => { g.hit(101, 100); g.hit(102, 150); g.w.state.bots.find((b) => b.id === 102)!.alive = false })).toBe(103)
    expect(target((g) => { g.hit(101, 100); g.hit(1, 150) })).toBe(103)
  })
  it('no turn on the shooter when the guard is beyond the leash, when he is sprinting, or when the player is dead', () => {
    const turned = (at: Vec3, setup: (g: ReturnType<typeof world>) => void = () => {}) => {
      const g = world(at, { weapon: 'p10' })
      addBot(g.w, 'B', [at[0] - 30, 0, at[2]], 0, 101) // west, beyond the P-10's reach: a look only
      g.w.state.tick = 100
      g.hit(101, 100)
      setup(g)
      return turn(g)
    }
    expect(turned([50, 0, 56])).toBeGreaterThan(0) // the control
    expect(turned([50, 0, 64])).toBeLessThanOrEqual(0) // 14 m from the player
    expect(turned([44, 0, 59])).toBeLessThan(0) // 8 m+ from his spot inside the leash: sprinting, he looks along his walk
    expect(turned([50, 0, 56], (g) => bury(g.w.state.player))).toBe(0) // the player dead: he keeps his yaw
  })
  it('no turn on the shooter when the guard is 14 m from the player even if he does not sprint (hit within 1 s)', () => {
    // Beyond the leash he always wants to sprint, so "not sprinting" is the state of a bot that sprinted to his old spot (he is within 3 m of it, kept 30 ticks) while the player moved 14 m away.
    const g = lookWorld()
    g.hit(101, 100)
    expect(turn(g)).toBeGreaterThan(0) // the control: within the leash the threat turns him
    g.guard.lastDamageTick = 100
    g.guard.sprinting = true
    g.w.state.player.pos = [50, 0, 39] // 14.1 m from the guard at (52,0,53)
    expect(turn(g)).toBe(0)
  })
  it('not at his guard spot (beyond `BOT.holdDist`) means no back-watch, and a player speed of exactly 0.5 m/s is not "still"', () => {
    const away = world([58, 0, 55]) // 6.3 m from his spot, no sprint
    expect(turn(away)).toBeGreaterThan(0) // walks west: his walk direction, not the watch (which is negative)
    const still = (speed: number) => {
      const g = world([52, 0, 53])
      g.call()
      g.w.state.player.vel = [speed, 0, 0]
      return turn(g)
    }
    expect(still(0.49)).toBeLessThan(0)
    expect(still(0.5)).toBe(0)
  })
  it('the leash boundary: standing on the 12 m boundary for 120 ticks with the same enemy in view, the reaction time is paid once (`target` and `engageStart` are kept across the GUARD flips of the 12.5 m ticks; beyond the leash he goes to GUARD at once, BL-32 grace does not apply)', () => {
    const g = world([50, 0, 62])
    addBot(g.w, 'B', [50, 0, 30], Math.PI, 101)
    const starts = new Set<number>()
    const states = new Set<string>()
    for (let i = 0; i < 120; i++) {
      g.w.state.tick++
      g.guard.pos = [50, 0, i % 2 === 0 ? 61.5 : 62.5] // 11.5 m and 12.5 m from the player
      brain(g.w.state, g.w.brains, 100, g.w.map)
      states.add(g.br.state)
      expect(g.br.target, `tick ${i}`).toBe(101)
      starts.add(g.br.engageStart)
    }
    expect([...states].sort()).toEqual(['ENGAGE', 'GUARD'])
    expect(starts.size).toBe(1)
  })
  it('where the player stops, the bodyguard at his guard spot looks at the back angle: the player at yaw 0 and still, the guard on his right at his spot, no enemy: after 120 ticks the guard\'s yaw is -135 degrees (within 5 degrees); on the left +135', () => {
    const right = world([52, 0, 53])
    right.go(120)
    expect(Math.abs(wrap(right.guard.yaw + rad(135)))).toBeLessThan(rad(5))
    const map = { ...arena(), waypoints: [{ id: 0, pos: [48, 0, 53] as Vec3 }] } // his spot snaps to the player's left
    const left = world([48, 0, 53], { map })
    left.go(120)
    expect(Math.abs(wrap(left.guard.yaw - rad(135)))).toBeLessThan(rad(5))
  })
  it('while the player walks, the bodyguard does not take the back angle: with the player moving at 4.5 m/s he faces his movement direction (or keeps his yaw), not the back angle; while sprinting he looks along his walk direction', () => {
    const walking = world([52, 0, 53])
    walking.call()
    walking.w.state.player.vel = [0, 0, -4.5]
    expect(turn(walking)).toBe(0) // at his spot: keeps his yaw
    const moving = world([58, 0, 55])
    moving.w.state.player.vel = [0, 0, -4.5]
    expect(turn(moving)).toBeGreaterThan(0) // walks toward his spot (west): turns left
    const sprint = world([44, 0, 59], { yaw: yawTo([44, 0, 59], [52, 0, 53]) }) // already looking along his walk to the spot
    expect(Math.abs(turn(sprint))).toBeLessThan(1e-9) // the back angle would turn him right
  })
  it('with the player dead he keeps his yaw and does not watch the back', () => {
    const g = world([52, 0, 53])
    bury(g.w.state.player)
    g.go(120)
    expect(g.guard.yaw).toBe(0)
  })
  it('GUARD with the new rules (reach, threat, back-watch) draws no random number: the bot RNG state is equal before and after a GUARD tick with a threat and a back angle; the draw count of ENGAGE per tick is the same as for a normal bot', () => {
    const g = lookWorld()
    g.hit(101, 100)
    const rng = g.w.brains.rng
    g.call() // a threat look
    g.w.state.bots.find((b) => b.id === 101)!.alive = false
    g.call() // the back angle
    expect(g.w.brains.rng).toBe(rng)

    const drawn = (guardian: boolean) => {
      const w = botWorld(arena(), { bots: false })
      const bot = guardian ? addGuard(w, [50, 0, 56]) : addBot(w, 'A', [50, 0, 56], 0, 100)
      bot.lastDamageTick = -100
      addBot(w, 'B', [50, 0, 30], Math.PI, 101)
      for (let i = 0; i < 60; i++) step(w.state, { 100: brain(w.state, w.brains, 100, w.map) }, w.map)
      return w.brains.rng
    }
    expect(drawn(true)).toBe(drawn(false))
  })
  it('the bodyguard\'s brain has no new field: the JSON round trip and the key list of a fresh guard brain equal those of a ROAM bot', () => {
    const g = lookWorld()
    g.hit(101, 100)
    g.go(30)
    const fresh = newBrain('x', [0, 0, 0])
    expect(Object.keys(g.br).sort()).toEqual(Object.keys(fresh).sort())
    expect(Object.keys(newBrain('y', [0, 0, 0], 'GUARD')).sort()).toEqual(Object.keys(fresh).sort())
    expect(JSON.parse(JSON.stringify(g.br))).toEqual(g.br)
  })
  it('pins the key list: a fresh ROAM brain has exactly these 29 keys (BL-101 had 27; BL-180 adds `stand` and BL-181 `deafUntil`), so a field added to newBrain for every bot turns this red (the relative key-list tests above would not)', () => {
    expect(Object.keys(newBrain('x', [0, 0, 0])).sort()).toEqual([
      'blocked', 'cover', 'deafUntil', 'dest', 'engageStart', 'errAngle', 'fireUntil', 'goalPoint', 'holdAt', 'holdUntil', 'lastKnown', 'lastPos', 'lostAt', 'moving', 'name',
      'path', 'restUntil', 'retargetAt', 'roam', 'role', 'seekUntil', 'seq', 'sidestepUntil', 'stand', 'state', 'still', 'strafe', 'strafeUntil', 'target',
    ])
  })
})

describe('reserve ammo and dry AI actors (BL-122)', () => {
  it('a bot with an empty magazine and reserve above 0 presses reload and fires again after the reload time', () => {
    const run = duel({ botAt: [50, 0, 30], botYaw: Math.PI })
    run.bot.mag = 1
    for (let t = 0; t < 60 * 12; t++) {
      run.w.state.player.hp = 100
      run.w.tick(1)
    }
    const mine = run.w.events.filter((e) => e.actorId === 100 && (e.type === 'shot' || e.type === 'reload'))
    const start = mine.find((e) => e.type === 'reload' && e.done === false)!
    const end = mine.find((e) => e.type === 'reload' && e.done === true)!
    expect(start).toBeDefined()
    expect(end.tick - start.tick).toBe(ticks(GUNS.kestrel!.reload))
    expect(mine.some((e) => e.type === 'shot' && e.tick > end.tick)).toBe(true)
    expect(run.bot.reserve[0]).toBeLessThan(GUNS.kestrel!.reserve)
  })
  const dryState = (bot: ReturnType<typeof duel>['bot'], hand: [number, number], other: [number, number]) => {
    bot.mag = hand[0]
    bot.reserve[0] = hand[1]
    bot.mags[2] = other[0]
    bot.reserve[2] = other[1]
  }
  it('an AI actor (bot or bodyguard) whose gun in hand has mag 0 and reserve 0 and whose other gun has a round presses weapon3 and switches; slot changes at that press and fire is locked 24 ticks; it never switches for any other reason', () => {
    for (const make of ['bot', 'guard'] as const) {
      const w = botWorld(arena(), { bots: false })
      const bot = make === 'bot' ? addBot(w, 'B', [50, 0, 20], 0) : addGuard(w, [50, 0, 56])
      const press = (): number => brain(w.state, w.brains, bot.id, w.map).buttons
      const key = buttonMask('weapon3')
      dryState(bot, [0, 0], [12, 0])
      expect(press() & key, `${make} dry, other has a magazine`).not.toBe(0)
      step(w.state, { [bot.id]: brain(w.state, w.brains, bot.id, w.map) }, w.map)
      expect([bot.slot, bot.weapon], make).toEqual([2, 'p10'])
      expect(bot.fireLock, make).toBeGreaterThanOrEqual(ticks(0.4) - 1)
      dryState(bot, [0, 0], [0, 6]) // only a reserve in the other gun counts as a round too
      bot.slot = 0
      bot.weapon = 'kestrel'
      expect(press() & key, `${make} other has reserve only`).not.toBe(0)
      for (const [hand, other] of [[[0, 5], [12, 36]], [[3, 0], [12, 36]], [[0, 0], [0, 0]]] as [[number, number], [number, number]][]) {
        dryState(bot, hand, other)
        const b = press()
        expect(b & (key | buttonMask('weapon1') | buttonMask('weapon2')), `${make} hand ${hand} other ${other}`).toBe(0)
      }
      // from the secondary back to the primary: weapon1
      bot.slot = 2
      bot.weapon = 'p10'
      bot.mag = 0
      bot.reserve = [0, 0, 0]
      bot.mags[0] = 5
      expect(press() & buttonMask('weapon1')).not.toBe(0)
    }
  })
  it('a dry-switched bot fires its semi-auto P-10 at the gun\'s own rate during a burst: a press edge for every shot, not one shot per burst', () => {
    const run = duel({ botAt: [50, 0, 30], botYaw: Math.PI })
    dryState(run.bot, [0, 0], [12, 0])
    for (let t = 0; t < 60 * 5; t++) {
      run.w.state.player.hp = 100
      run.w.tick(1)
    }
    expect(run.bot.slot).toBe(2)
    const shots = run.w.events.filter((e) => e.actorId === 100 && e.type === 'shot' && e.weapon === 'p10').map((e) => e.tick)
    const interval = fireInterval(GUNS.p10!)
    const gaps = shots.slice(1).map((t, i) => t - shots[i]!)
    expect(shots.length).toBeGreaterThanOrEqual(8) // one shot per burst would give about 4 in 5 s
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(interval) // never faster than the gun
    expect(gaps.filter((g) => g <= interval + 1).length).toBeGreaterThanOrEqual(5) // inside a burst the next shot follows one interval later
  })
  it('an AI actor whose two guns both have mag 0 and reserve 0 has both reserves refilled to full 300 ticks after its last shot and not at 299; its magazines stay 0 until it reloads; the player with the same state is not resupplied', () => {
    for (const make of ['bot', 'guard'] as const) {
      const w = botWorld(arena(), { bots: false })
      const bot = make === 'bot' ? addBot(w, 'B', [50, 0, 20], 0) : addGuard(w, [50, 0, 56])
      bot.mag = 0
      bot.mags = [0, 0, 0]
      bot.reserve = [0, 0, 0]
      bot.lastShotTick = w.state.tick
      const p = w.state.player
      p.mag = 0
      p.mags = [0, 0, 0]
      p.reserve = [0, 0, 0]
      w.tick(BOT.resupplyTicks - 1)
      expect(bot.reserve, `${make} at 299`).toEqual([0, 0, 0])
      w.tick(1)
      expect(bot.reserve, `${make} at 300`).toEqual([GUNS.kestrel!.reserve, 0, GUNS.p10!.reserve])
      expect([bot.mag, bot.mags[2]], make).toEqual([0, 0])
      w.tick(ticks(GUNS.kestrel!.reload) + 4)
      expect(bot.mag, `${make} reloads`).toBeGreaterThan(0)
      expect(p.reserve).toEqual([0, 0, 0])
    }
  })
})

// Smarter bodyguards (BL-172 to BL-174). The test world of BL-173: an arena that is a five-guard map, one hand-placed guard (or ordinary bot) and ONE still target 40 m away, stepped by a
// hand-written loop (thinkAll, the target's frame idle, the pre-step eye and recoil, step) so the frames, the eye and a.recoil are visible.
describe('smart bodyguards: aim floor, error step and recoil term (BL-172 to BL-174)', () => {
  type Rec = {
    t: number
    look: { yaw: number; pitch: number }
    recoil: { yaw: number; pitch: number }
    eye: Vec3
    stance: 'stand' | 'crouch' | 'slide' | 'prone' | string
    errBefore: number
    errAfter: number
    engageStart: number
    target: number | null
    burstStart: boolean
    shot: boolean
    hit: boolean
    burst: number
    draws: number
  }
  const GUARD_AT: Vec3 = [56, 0, 52]
  const TARGET_AT: Vec3 = [56, 0, 12] // 40 m north of the guard; the player stands at (50, 0, 50), out of the line of fire
  const draws = (before: number, after: number): number => {
    for (let k = 0; k < 20; k++) if (((before + k * 0x6d2b79f5) >>> 0) === after) return k
    return -1
  }
  const seeds = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

  /** The one-guard (or one-bot) rig: `kind` is a Ridgeline guard of slot `slot` (gate on), an ordinary bot, or the guard of a map with one bodyguard (Longshore, Saltworks). */
  function rig(o: { kind: 'guard' | 'ordinary' | 'one-guard'; slot?: number; seed?: number; difficulty?: 'regular' | 'veteran'; fed?: boolean; solo?: boolean; cover?: boolean; hold?: number; burst?: number; oneGuardMap?: boolean }) {
    const map: MapData = { ...arena(), bodyguards: o.kind === 'one-guard' || o.oneGuardMap ? undefined : 5 } // `oneGuardMap`: an ordinary bot on a map with one bodyguard (Longshore, Saltworks; BL-182)
    map.coverPoints = o.cover === false ? [] : [{ pos: [...GUARD_AT] }] // he stands in cover, crouched, so he does not strafe out of the leash in a long run (cover: false lets him strafe)
    const w = botWorld(map, { bots: false, seed: o.seed ?? 1, difficulty: o.difficulty ?? 'regular' })
    const g = o.kind === 'guard' || o.kind === 'one-guard' ? addGuard(w, [...GUARD_AT], 0, 100, o.slot ?? 1) : addBot(w, 'A', [...GUARD_AT], 0, 100)
    const tgt = addBot(w, 'B', [...TARGET_AT], Math.PI, 101)
    const full = { hp: tgt.hp, armour: tgt.armour }
    const br = w.brains.bots[100]!
    const empty = o.fed === false
    let heard: SimEvent[] = []
    let last = br.fireUntil
    const fill = (): void => {
      if (empty) [g.mag, g.mags, g.reserve] = [0, [0, 0, 0], [0, 0, 0]]
      else [g.mag, g.reserve] = [GUNS.kestrel.mag, [90, 0, 90]]
    }
    // an ordinary bot 40 m from its target would walk in and later advance (BL-178, BL-180): the rig keeps it where BL-173 measured it (guards have no such lever)
    const tick = (): Rec => withBot(o.kind === 'ordinary' ? { fireRange: 1e9, holdCap: 1e9 } : {}, () => {
      const t = w.state.tick
      tgt.hp = full.hp
      tgt.armour = full.armour
      fill()
      if (o.hold !== undefined) [g.recoil.yaw, g.recoil.pitch] = [rad(o.hold), rad(o.hold)] // recoil held at `hold` degrees on both axes
      if (o.burst !== undefined) g.burst = o.burst // the shot counter of the spray, so the kick of the next shot is the table entry of that number
      const errBefore = br.errAngle
      const rngBefore = w.brains.rng
      const frames = o.solo ? { [g.id]: brain(w.state, w.brains, g.id, w.map, heard) } : thinkAll(w.state, w.brains, w.map, heard) // solo: only the measured brain draws, so the draws read are his
      frames[tgt.id] = { ...emptyFrame(tgt.id, tgt.yaw), seq: t }
      frames[w.state.player.id] = { ...emptyFrame(w.state.player.id, w.state.player.yaw), seq: t }
      const f = frames[g.id]!
      const rec: Rec = {
        t,
        look: { yaw: f.yaw, pitch: f.pitch },
        recoil: { ...g.recoil },
        eye: [g.pos[0], g.pos[1] + eyeHeight(g.stance), g.pos[2]],
        stance: g.stance,
        errBefore,
        errAfter: br.errAngle,
        engageStart: br.engageStart,
        target: br.target,
        burstStart: br.fireUntil !== last,
        shot: false,
        hit: false,
        burst: g.burst,
        draws: draws(rngBefore, w.brains.rng),
      }
      last = br.fireUntil
      heard = step(w.state, frames, w.map)
      rec.shot = heard.some((e) => e.type === 'shot' && e.actorId === g.id)
      rec.hit = heard.some((e) => e.type === 'hit' && e.actorId === g.id)
      return rec
    })
    /** Ticks until `done` returns true (it sees every record); fails when the cap of 3,600 ticks is reached first. */
    const run = (done: (all: Rec[]) => boolean, cap = 3600): Rec[] => {
      const all: Rec[] = []
      while (!done(all)) {
        if (all.length >= cap) throw new Error(`the count was not reached in ${cap} ticks (${all.filter((r) => r.burstStart).length} bursts, ${all.filter((r) => r.shot).length} shots)`)
        all.push(tick())
      }
      return all
    }
    return { w, g, tgt, br, tick, run }
  }

  /** The aim point: yaw and pitch from the pre-step eye to the centre of the target. */
  function aimPoint(r: Rec, tgt: { pos: Vec3; stance: string }): { yaw: number; pitch: number } {
    const dx = tgt.pos[0] - r.eye[0]
    const dz = tgt.pos[2] - r.eye[2]
    return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(tgt.pos[1] + bodyHeight(tgt.stance as 'stand') / 2 - r.eye[1], Math.hypot(dx, dz)) }
  }
  /** (look + recoil) minus the aim point, per axis, in radians (BL-173 definition of the aim offset, BL-174 definition of the aim line). */
  function lineError(r: Rec, tgt: { pos: Vec3; stance: string }, withRecoil = true): { yaw: number; pitch: number } {
    const aim = aimPoint(r, tgt)
    return { yaw: wrap(r.look.yaw + (withRecoil ? r.recoil.yaw : 0) - aim.yaw), pitch: r.look.pitch + (withRecoil ? r.recoil.pitch : 0) - aim.pitch }
  }
  const SLOTS = [1, 2, 3, 4, 5]
  /** Ticks until `n` bursts have started (the burst-start tick is included) and, for tests of the aim line, a few ticks beyond so the last burst's shots are in. */
  const bursts = (n: number) => (all: Rec[]): boolean => all.filter((r) => r.burstStart).length >= n && all[all.length - 1]!.t - all.filter((r) => r.burstStart)[n - 1]!.t >= 60

  it("for each guardSlot 1 to 5, a Ridgeline guard's aim offset at exactly engageStart + 120 ticks of tracking a still target 40 m away is 0.35 degrees (within 0.03) and an ordinary bot's (addBot, no guardOf) is 1.05 (within 0.03), at regular", () => {
    const offsetAt120 = (r: ReturnType<typeof rig>): number => {
      const all = r.run((a) => a.length > 0 && a[a.length - 1]!.target !== null && a[a.length - 1]!.t - a[a.length - 1]!.engageStart >= 120)
      const last = all[all.length - 1]!
      expect(last.t - last.engageStart).toBe(120)
      const e = lineError(last, r.tgt)
      return Math.hypot(e.yaw, e.pitch)
    }
    for (const slot of SLOTS) expect(Math.abs((offsetAt120(rig({ kind: 'guard', slot, fed: false })) * 180) / Math.PI - 0.35), `slot ${slot}`).toBeLessThan(0.03)
    expect(Math.abs((offsetAt120(rig({ kind: 'ordinary', fed: false })) * 180) / Math.PI - 1.05)).toBeLessThan(0.03)
  })

  it("for each guardSlot 1 to 5, a guard's error angle changes at every burst start by BOT.guard.errStep: over exactly 6 observed bursts at one still target the brain's errAngle read after the thinkAll of each burst-start tick equals the value read before it plus BOT.guard.errStep modulo 2 pi (the wrapped difference atan2(sin d, cos d) within 1e-9, the constant read from BOT, not typed), and is unchanged on every other tick", () => {
    for (const slot of SLOTS) {
      const r = rig({ kind: 'guard', slot })
      const all = r.run((a) => a.filter((x) => x.burstStart).length >= 6)
      expect(all.filter((x) => x.burstStart)).toHaveLength(6)
      const started = all.findIndex((x) => x.target !== null) // the tick the target is picked redraws errAngle; the rest are the one target
      for (const x of all.slice(started + 1)) {
        if (x.burstStart) expect(Math.abs(wrap(x.errAfter - x.errBefore - BOT.guard.errStep)), `slot ${slot} tick ${x.t}`).toBeLessThan(1e-9)
        else expect(x.errAfter, `slot ${slot} tick ${x.t}`).toBe(x.errBefore)
      }
    }
  })

  it('the first shot of a burst is aimed with the old error angle and the second with the new', () => {
    const r = rig({ kind: 'guard', slot: 2 })
    const all = r.run(bursts(6))
    const starts = all.filter((x) => x.burstStart).slice(0, 6)
    expect(starts).toHaveLength(6)
    const dist = (a: number, b: number): number => Math.abs(wrap(a - b))
    for (const s of starts) {
      const shots = all.filter((x) => x.shot && x.t >= s.t).slice(0, 2)
      expect(shots).toHaveLength(2)
      expect(shots[0]!.t, 'the first shot is in the burst-start tick').toBe(s.t)
      const dir = (x: Rec) => Math.atan2(lineError(x, r.tgt).pitch, lineError(x, r.tgt).yaw)
      const [oldA, newA] = [shots[0]!.errBefore, wrap(shots[0]!.errBefore + BOT.guard.errStep)]
      expect(dist(dir(shots[0]!), oldA), 'first shot: the old angle').toBeLessThan(dist(dir(shots[0]!), newA))
      expect(shots[1]!.errBefore, 'the second shot holds the new angle').toBeCloseTo(wrap(newA) < 0 ? wrap(newA) + 2 * Math.PI : wrap(newA), 9)
      expect(dist(dir(shots[1]!), shots[1]!.errBefore), 'second shot: the new angle').toBeLessThan(dist(dir(shots[1]!), oldA))
    }
  })

  it('the same seed gives the same error-angle sequence and the same state after 1,800 ticks of a Ridgeline match with five guards, with at least 10 observed bursts; another seed gives another sequence (BL-178 to BL-181 off by cast: with them the bursts of the five fall below 10)', () => {
    const run = (seed: number) => withBot(LEVERS_OFF, () => {
      const w = botWorld(ridgeline, { bodyguards: Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' })), seed })
      const p = w.state.player
      const { forward } = yawVectors(p.yaw)
      const enemy = addBot(w, 'B', [p.pos[0] + forward[0] * 25, p.pos[1], p.pos[2] + forward[1] * 25], p.yaw + Math.PI, 500) // a still enemy 25 m in front of the five, so they fight inside 30 s
      const full = { hp: enemy.hp, armour: enemy.armour }
      const guards = w.state.bots.slice(0, 5).map((b) => b.id)
      const seq: number[] = []
      const last = new Map(guards.map((id) => [id, w.brains.bots[id]!.fireUntil]))
      let heard: SimEvent[] = []
      for (let i = 0; i < 1800; i++) {
        enemy.hp = full.hp
        enemy.armour = full.armour
        const frames = thinkAll(w.state, w.brains, w.map, heard)
        frames[500] = { ...emptyFrame(500, enemy.yaw), seq: w.state.tick }
        frames[p.id] = { ...emptyFrame(p.id, p.yaw), seq: w.state.tick }
        heard = step(w.state, frames, w.map)
        for (const id of guards) {
          const b = w.brains.bots[id]!
          if (b.fireUntil !== last.get(id)) seq.push(id, w.state.tick, b.errAngle)
          last.set(id, b.fireUntil)
        }
      }
      return { seq, state: JSON.stringify([w.state, w.brains]) }
    })
    const [a, b, c] = [run(3), run(3), run(4)]
    expect(a.seq.length / 3, 'observed bursts').toBeGreaterThanOrEqual(10)
    expect(b.seq).toEqual(a.seq)
    expect(b.state).toBe(a.state)
    expect(c.seq).not.toEqual(a.seq)
  }, 60000)

  it('the draw call sites of bots.ts are the ten of 78f5781: the source text has exactly 10 matches of random(brains) or between(brains, and no Math.random, and for an ordinary bot in the rig of BL-173 (the target 40 m away, `BOT.fireRange` and `BOT.holdCap` at their off values by cast, the bot standing in its cover point so that no strafe pick shares the tick) a burst start draws 2 random numbers and a target pick draws 1', () => {
    const src = readFileSync(new URL('./bots.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/Math\.random/)
    expect(src.match(/random\(brains\)|between\(brains,/g)).toHaveLength(10)
    for (const kind of ['guard', 'ordinary'] as const) {
      const r = rig({ kind, slot: 2, solo: true })
      const all = r.run(bursts(3))
      const pick = all.find((x) => x.target !== null)!
      expect(pick.draws, `${kind}: the target pick`).toBe(1)
      const starts = all.filter((x) => x.burstStart)
      expect(starts.length).toBeGreaterThanOrEqual(3)
      for (const s of starts) expect(s.draws, `${kind}: a burst start at ${s.t}`).toBe(2)
    }
  })

  it("no Math.random in bots.ts, guards.ts and tuning.ts, and a guard's brain has the key list of a ROAM bot", () => {
    for (const file of ['bots.ts', 'guards.ts', 'tuning.ts']) expect(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8'), file).not.toMatch(/Math\.random/)
    const r = rig({ kind: 'guard', slot: 3 })
    r.run(bursts(3))
    expect(Object.keys(r.br).sort()).toEqual(Object.keys(newBrain('x', [0, 0, 0])).sort())
  })

  it("aimErrorRad takes a third argument: aimErrorRad('regular', 1000, 0.1) is 0.1 times aimErrorRad('regular', 0) and aimErrorRad('regular', 45, 0.1) is that start value times (1 - 0.9 times 0.5), both within 1e-12; the two-argument value of aimErrorRad('regular', 1000) is still 0.3 times the start", () => {
    const start = aimErrorRad('regular', 0)
    expect(Math.abs(aimErrorRad('regular', 1000, 0.1) - 0.1 * start)).toBeLessThan(1e-12)
    expect(Math.abs(aimErrorRad('regular', 45, 0.1) - start * (1 - 0.9 * 0.5))).toBeLessThan(1e-12)
    expect(Math.abs(aimErrorRad('regular', 1000) - 0.3 * start)).toBeLessThan(1e-12)
  })

  it("the smart-guard gate on every map, in two halves. For each guardSlot 1 to 5 of a Ridgeline bodyguard with picks, and for the bodyguard of Longshore and of Saltworks (`bodyguards: 1`, slot 1): the aim floor is 0.35 degrees at regular, the error angle steps by BOT.guard.errStep at each burst start and is otherwise unchanged across at least 3 bursts at the same target, and the aim line (look plus recoil) has the recoil removed. For an ordinary bot of Ridgeline, of Longshore and of Saltworks, and for an ordinary bot of a Ridgeline match with bodyguards null: none of the three holds (floor 1.05 degrees, no step of the error angle, a look with no recoil term)", () => {
    const deg = (x: number): number => (x * 180) / Math.PI
    /** The three properties of one rig: the floor, the burst step (and its absence elsewhere) and the share of shots at burst >= 3 whose aim line is off by more than 0.2 degrees in an axis. */
    const probe = (o: Parameters<typeof rig>[0]) => {
      const floor = (() => {
        const r = rig({ ...o, fed: false })
        const all = r.run((a) => a.length > 0 && a[a.length - 1]!.target !== null && a[a.length - 1]!.t - a[a.length - 1]!.engageStart >= 120)
        const e = lineError(all[all.length - 1]!, r.tgt)
        return deg(Math.hypot(e.yaw, e.pitch))
      })()
      const r = rig(o)
      const all = r.run(bursts(3))
      const first = all.findIndex((x) => x.target !== null)
      const rest = all.slice(first + 1)
      const starts = rest.filter((x) => x.burstStart)
      const stepped = starts.every((x) => Math.abs(wrap(x.errAfter - x.errBefore - BOT.guard.errStep)) < 1e-9)
      const unchanged = rest.filter((x) => !x.burstStart).every((x) => x.errAfter === x.errBefore)
      const late = all.filter((x) => x.shot && x.burst >= 3)
      const off = late.filter((x) => {
        const aim = aimPoint(x, r.tgt)
        const err = aimErrorRad('regular', x.t - x.engageStart, o.kind === 'ordinary' ? BOT.aimShrinkTo : BOT.guard.aimShrinkTo)
        const [dy, dp] = [wrap(x.look.yaw + x.recoil.yaw - aim.yaw - err * Math.cos(x.errBefore)), x.look.pitch + x.recoil.pitch - aim.pitch - err * Math.sin(x.errBefore)]
        return Math.max(Math.abs(deg(dy)), Math.abs(deg(dp))) > 0.2
      })
      return { floor, stepped, unchanged, nSteps: starts.length, lateShots: late.length, recoilLeft: off.length / Math.max(1, late.length) }
    }
    // BL-182 test 23: the Longshore and Saltworks rows share the synthetic one-guard rig; they are tied to the maps only by bodyguardsOf(map) === 1
    expect([bodyguardsOf(longshore), bodyguardsOf(saltworks)]).toEqual([1, 1]) // the one-guard maps: the gate once read `bodyguardsOf(map) > 1`
    const smart = [...SLOTS.map((slot) => ({ name: `Ridgeline slot ${slot}`, o: { kind: 'guard', slot } as Parameters<typeof rig>[0] })), ...['Longshore', 'Saltworks'].map((name) => ({ name: `the bodyguard of ${name}`, o: { kind: 'one-guard', slot: 1 } as Parameters<typeof rig>[0] }))]
    for (const { name, o } of smart) {
      const p = probe(o)
      expect(Math.abs(p.floor - 0.35), `${name} floor`).toBeLessThan(0.03)
      expect(p.nSteps, name).toBeGreaterThanOrEqual(3)
      expect([p.stepped, p.unchanged], `${name} step`).toEqual([true, true])
      expect(p.lateShots, name).toBeGreaterThan(0)
      expect(p.recoilLeft, `${name} recoil removed`).toBe(0)
    }
    for (const { name, o } of [{ name: 'an ordinary bot of Ridgeline', o: { kind: 'ordinary' } }, { name: 'an ordinary bot of Longshore and of Saltworks', o: { kind: 'ordinary', oneGuardMap: true } }] as { name: string; o: Parameters<typeof rig>[0] }[]) {
      const p = probe(o)
      expect(Math.abs(p.floor - 1.05), `${name} floor`).toBeLessThan(0.03)
      expect(p.stepped, `${name} steps`).toBe(false)
      expect(p.unchanged, `${name} unchanged`).toBe(true)
      expect(p.lateShots, name).toBeGreaterThan(0)
      expect(p.recoilLeft, `${name} keeps its recoil`).toBe(1)
    }
    const none = botWorld(ridgeline, { bodyguards: null }) // a real Ridgeline match with no guard tags: nobody has a guardOf, so nobody is smart
    expect(none.state.bots.length).toBeGreaterThan(0)
    expect(none.state.bots.filter((x) => x.guardOf !== null)).toHaveLength(0)
    const five = botWorld(ridgeline, { bodyguards: Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' })) })
    expect(five.state.bots.filter((x) => x.guardOf !== null)).toHaveLength(5) // and the same call with picks does give five
  })

  it("for each guardSlot 1 to 5, a Ridgeline guard firing bursts at a still target commands, at the instant of each of his shots, an aim line within 0.2 degrees per axis (yaw and pitch each) of the aim point plus the error offset, for every shot of at least 6 observed bursts of a Kestrel (veteran turn rate); an ordinary bot, over the shots with a.burst of at least 3, has an aim line more than 0.2 degrees off in at least one axis", () => {
    const deg = (x: number): number => (x * 180) / Math.PI
    const axisErr = (x: Rec, r: ReturnType<typeof rig>, shrink: number): number => {
      const aim = aimPoint(x, r.tgt)
      const err = aimErrorRad('veteran', x.t - x.engageStart, shrink)
      const [dy, dp] = [wrap(x.look.yaw + x.recoil.yaw - aim.yaw - err * Math.cos(x.errBefore)), x.look.pitch + x.recoil.pitch - aim.pitch - err * Math.sin(x.errBefore)]
      return Math.max(Math.abs(deg(dy)), Math.abs(deg(dp)))
    }
    for (const slot of SLOTS) {
      const r = rig({ kind: 'guard', slot, difficulty: 'veteran' })
      const all = r.run(bursts(6))
      const shots = all.filter((x) => x.shot)
      expect(shots.length).toBeGreaterThanOrEqual(24)
      for (const x of shots) expect(axisErr(x, r, BOT.guard.aimShrinkTo), `slot ${slot} shot at ${x.t}`).toBeLessThanOrEqual(0.2)
    }
    const o = rig({ kind: 'ordinary', difficulty: 'veteran' })
    const late = o.run(bursts(6)).filter((x) => x.shot && x.burst >= 3)
    expect(late.length).toBeGreaterThan(0)
    for (const x of late) expect(axisErr(x, o, BOT.aimShrinkTo), `ordinary shot at ${x.t}`).toBeGreaterThan(0.2)
  })

  it("recoil is not a cause of a guard's misses: in 200 seeded bursts at a still target 40 m away (a burst is 4 to 8 shots, drawn, not forced; the test world of BL-173 feeds the shots, so 200 bursts are about 1,200 shots) the guard's RECOIL misses are under 3 percent of his misses", () => {
    let [misses, recoilMisses, shots, nBursts] = [0, 0, 0, 0]
    for (const seed of seeds(10)) {
      const r = rig({ kind: 'guard', slot: (seed % 5) + 1, seed })
      const all = r.run(bursts(20))
      nBursts += all.filter((x) => x.burstStart).length
      for (const x of all.filter((y) => y.shot)) {
        shots++
        if (x.hit) continue
        misses++
        const hd = Math.hypot(r.tgt.pos[0] - x.eye[0], r.tgt.pos[2] - x.eye[2])
        const H = bodyHeight(r.tgt.stance as 'stand')
        const dist = Math.hypot(hd, r.tgt.pos[1] + H / 2 - x.eye[1])
        const [tolY, tolP] = [Math.atan(0.3 / hd), Math.atan(H / 2 / dist)]
        const inBox = (y: number, p: number): boolean => Math.abs(y) <= tolY && Math.abs(p) <= tolP
        const line = lineError(x, r.tgt) // the aim line, error offset included: the box is around the centre, so the offset counts
        if (!inBox(line.yaw, line.pitch) && inBox(wrap(line.yaw - x.recoil.yaw), line.pitch - x.recoil.pitch)) recoilMisses++
      }
    }
    expect(nBursts).toBeGreaterThanOrEqual(200)
    expect(shots).toBeGreaterThan(800)
    expect(misses === 0 ? 0 : recoilMisses / misses).toBeLessThan(0.03)
  }, 60000)

  it("the guard's recoil term draws no random number and adds no brain field", () => {
    const r = rig({ kind: 'guard', slot: 4, solo: true })
    const all = r.run(bursts(4))
    const kicked = all.filter((x) => !x.burstStart && x.target !== null && x.t !== all.find((y) => y.target !== null)!.t && (x.recoil.yaw !== 0 || x.recoil.pitch !== 0))
    expect(kicked.length).toBeGreaterThan(10)
    for (const x of kicked) expect(x.draws, `tick ${x.t} with recoil ${x.recoil.pitch}`).toBe(0)
    expect(Object.keys(r.br).sort()).toEqual(Object.keys(newBrain('x', [0, 0, 0])).sort())
  })

  it('the recoil is subtracted BEFORE the aligned gate: with the guard\'s recoil held at 3 degrees on both axes every tick before his first burst, a burst starts within 90 ticks (reaction 21 ticks plus the turn of 3 degrees), because the commanded look carries the recoil and the gate reads it; with the subtraction after the gate the look sits 3 degrees off the unsubtracted aim and no burst ever starts (the gate is 2 degrees)', () => {
    for (const slot of SLOTS) {
      const r = rig({ kind: 'guard', slot, hold: 3 })
      const all = r.run((a) => a.some((x) => x.burstStart), 90)
      expect(all.filter((x) => x.burstStart), `slot ${slot}`).toHaveLength(1)
    }
  })

  it('with the spray counter held at 13 (the Kestrel yaw kick there is about -0.6 degrees a shot) the guard\'s yaw aim line is within 0.2 degrees of the aim point plus the error offset at every shot of 6 bursts, and so is the pitch; a recoil term with one axis missing or half its size leaves 0.3 degrees or more', () => {
    const deg = (x: number): number => (x * 180) / Math.PI
    for (const slot of SLOTS) {
      const r = rig({ kind: 'guard', slot, burst: 13 })
      const all = r.run(bursts(6))
      const shots = all.filter((x) => x.shot)
      expect(shots.length).toBeGreaterThanOrEqual(24)
      expect(Math.max(...shots.map((x) => Math.abs(x.recoil.yaw))), `slot ${slot} the yaw recoil is really there`).toBeGreaterThan(rad(0.3))
      for (const x of shots) {
        const aim = aimPoint(x, r.tgt)
        const err = aimErrorRad('regular', x.t - x.engageStart, BOT.guard.aimShrinkTo)
        const [dy, dp] = [wrap(x.look.yaw + x.recoil.yaw - aim.yaw - err * Math.cos(x.errBefore)), x.look.pitch + x.recoil.pitch - aim.pitch - err * Math.sin(x.errBefore)]
        expect(Math.abs(deg(dy)), `slot ${slot} shot at ${x.t}, yaw`).toBeLessThanOrEqual(0.2)
        expect(Math.abs(deg(dp)), `slot ${slot} shot at ${x.t}, pitch`).toBeLessThanOrEqual(0.2)
      }
    }
  })

  it('a guard that strafes (no cover point) still has his aim line within 0.4 degrees per axis of the aim point plus the error offset at every shot of 6 bursts (veteran, the pre-step eye of the spec), and he does move', () => {
    const deg = (x: number): number => (x * 180) / Math.PI
    const r = rig({ kind: 'guard', slot: 1, difficulty: 'veteran', cover: false })
    const all = r.run(bursts(6))
    const shots = all.filter((x) => x.shot)
    expect(shots.length).toBeGreaterThanOrEqual(24)
    expect(Math.hypot(all[all.length - 1]!.eye[0] - all[0]!.eye[0], all[all.length - 1]!.eye[2] - all[0]!.eye[2]), 'he strafed').toBeGreaterThan(1)
    for (const x of shots) {
      const aim = aimPoint(x, r.tgt)
      const err = aimErrorRad('veteran', x.t - x.engageStart, BOT.guard.aimShrinkTo)
      const [dy, dp] = [wrap(x.look.yaw + x.recoil.yaw - aim.yaw - err * Math.cos(x.errBefore)), x.look.pitch + x.recoil.pitch - aim.pitch - err * Math.sin(x.errBefore)]
      expect(Math.max(Math.abs(deg(dy)), Math.abs(deg(dp))), `shot at ${x.t}`).toBeLessThanOrEqual(0.4)
    }
  })

  it('the blind branch: after the target leaves the view cone the guard (inside the lose-sight grace) still commands look plus recoil onto the last known point plus the error offset, with the recoil held at 1.5 degrees, and fires nothing', () => {
    const deg = (x: number): number => (x * 180) / Math.PI
    const r = rig({ kind: 'guard', slot: 1, hold: 1.5 })
    r.run((a) => a.length >= 40 && a[a.length - 1]!.target !== null) // the target is picked and tracked
    r.tgt.pos = [56, 0, 80] // behind the guard, who faces north: out of the cone, so visible is empty and he is blind for the grace
    const blind = Array.from({ length: 100 }, () => r.tick())
    const settled = blind.slice(30) // after the turn of 1.5 degrees (300 degrees a second turns 1 degree a tick)
    expect(settled.every((x) => x.target !== null), 'still inside the grace, same target').toBe(true)
    expect(settled.some((x) => x.shot)).toBe(false)
    for (const x of settled) {
      const aim = aimPoint(x, { pos: [...TARGET_AT], stance: 'stand' }) // lastKnown is where the target was last seen
      const err = aimErrorRad('regular', x.t - x.engageStart, BOT.guard.aimShrinkTo)
      const [dy, dp] = [wrap(x.look.yaw + x.recoil.yaw - aim.yaw - err * Math.cos(x.errBefore)), x.look.pitch + x.recoil.pitch - aim.pitch - err * Math.sin(x.errBefore)]
      expect(Math.max(Math.abs(deg(dy)), Math.abs(deg(dp))), `blind tick ${x.t}`).toBeLessThanOrEqual(0.2)
    }
  })
})

// Smarter enemy bots (BL-177 to BL-182). The test world of BL-178: an open `arena()` with the player (team A, id 1) at (50, 0, 50), one hand-placed enemy bot id 100 by `addBot` and further bots where a
// test needs them; a hand-written loop (`drive`) where a test reads a frame or the pre-step positions: each tick the measured bot's frame comes from `brain` (the production path), the other actors
// get idle frames and their hp and armour back to full (the targets stand still), and the measured bot's magazine and reserve are refilled so that ENGAGE never presses reload. Every loop FAILS if the
// count it needs is not reached, so a loop that sees nothing cannot pass. Constants are changed by cast with `withBot` (try/finally). The "all maps" clauses use `site`: the bot at a team spawn of
// Longshore or Saltworks and the other actor on a clear line.
describe('smarter enemy bots (BL-177 to BL-182)', () => {
  type Diff = 'recruit' | 'regular' | 'veteran'
  const DIFFS: Diff[] = ['recruit', 'regular', 'veteran']
  const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const yawFrom = (from: Vec3, to: Vec3): number => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))
  const crouch = buttonMask('crouch')
  const reload = buttonMask('reload')
  const deg = (x: number): number => (x * 180) / Math.PI
  /** The number of random numbers drawn between two readings of the bot RNG (the BL-173 helper). */
  const draws = (before: number, after: number): number => {
    for (let k = 0; k < 20; k++) if (((before + k * 0x6d2b79f5) >>> 0) === after) return k
    return -1
  }
  const ridge5 = (): MapData => ({ ...arena(), bodyguards: 5 })
  const ALL_MAPS: [string, () => MapData][] = [['the open arena', () => arena()], ['Longshore', () => longshore], ['Saltworks', () => saltworks]]
  const REAL_MAPS: [string, () => MapData][] = [['Longshore', () => longshore], ['Saltworks', () => saltworks]]

  const grounded = (map: MapData, p: Vec3): boolean => p[0] > map.bounds.min[0] + 1 && p[0] < map.bounds.max[0] - 1 && p[2] > map.bounds.min[2] + 1 && p[2] < map.bounds.max[2] - 1 && (map.id === 'test' || p[1] <= 0.05 || !segmentClear(map.boxes, [p[0], p[1] + 0.3, p[2]], [p[0], p[1] - 0.2, p[2]]))
  interface Site { botAt: Vec3; enemyAt: Vec3; yawTo: number }
  /**
   * Where the bot (the team `team` spawn of a real map, (50, 0, 50 - dist) on the arena) and the other actor (`dist` m away on a clear line, the player's spot (50, 0, 50) on the arena) stand.
   * `far` searches the waypoints between `dist` and `dist + 25` m instead of a ring of `dist`. Fails when the map has no such place.
   */
  function site(map: MapData, dist: number, team: 'A' | 'B' = 'B', far = false): Site {
    if (map.id === 'test') return { botAt: [50, 0, 50 - dist], enemyAt: [50, 0, 50], yawTo: Math.PI }
    for (const s of map.spawns.filter((q) => q.team === team)) {
      const cands: Vec3[] = far ? map.waypoints.map((q) => q.pos).filter((q) => dist3(q, s.pos) >= dist && dist3(q, s.pos) <= dist + 25) : Array.from({ length: 16 }, (_, k): Vec3 => [s.pos[0] + dist * Math.sin((k * Math.PI) / 8), s.pos[1], s.pos[2] + dist * Math.cos((k * Math.PI) / 8)])
      for (const enemyAt of cands) {
        if (!grounded(map, s.pos) || !grounded(map, enemyAt)) continue
        const a = createActor(900, 'B', s.pos, yawFrom(s.pos, enemyAt))
        if (canSee(a, createActor(901, 'A', enemyAt, 0), map)) return { botAt: [...s.pos], enemyAt: [...enemyAt], yawTo: a.yaw }
      }
    }
    throw new Error(`${map.id}: no place for a pair ${dist} m apart on a clear line`)
  }
  /** An ordinary enemy bot (B, id 100) and the player `dist` m apart (see `site`), the bot facing the player turned by `yawOff` (`away`: turned round). */
  function pair(map: MapData, dist: number, o: { difficulty?: Diff; away?: boolean; yawOff?: number; far?: boolean } = {}) {
    const st = site(map, dist, 'B', o.far)
    const w = botWorld(map, { bots: false, difficulty: o.difficulty })
    w.state.player.pos = [...st.enemyAt]
    const bot = addBot(w, 'B', st.botAt, st.yawTo + (o.away ? Math.PI : 0) + (o.yawOff ?? 0), 100)
    return { w, bot, brain: w.brains.bots[100]!, enemy: w.state.player, st }
  }
  /** A bodyguard (slot `slot`, id 100) with the player beside it and an enemy bot (B, id 101) `dist` m from the guard. On the arena a five-guard map. */
  function guardPair(map: MapData, dist: number, o: { slot?: number; yawOff?: number; difficulty?: Diff } = {}) {
    const st = map.id === 'test' ? { botAt: [50, 0, 52] as Vec3, enemyAt: [50, 0, 52 - dist] as Vec3, yawTo: 0 } : site(map, dist, 'A')
    const w = botWorld(map, { bots: false, difficulty: o.difficulty })
    const beside: Vec3 = grounded(map, [st.botAt[0] + 1.5, st.botAt[1], st.botAt[2]]) ? [st.botAt[0] + 1.5, st.botAt[1], st.botAt[2]] : [st.botAt[0] - 1.5, st.botAt[1], st.botAt[2]]
    w.state.player.pos = map.id === 'test' ? [50, 0, 50] : beside
    const guard = addGuard(w, st.botAt, st.yawTo + (o.yawOff ?? 0), 100, o.slot ?? 1)
    const enemy = addBot(w, 'B', st.enemyAt, 0, 101)
    return { w, guard, brain: w.brains.bots[100]!, enemy, st }
  }

  it('1 range gate: from 45 m an ordinary bot walks in, and every frame with the fire bit has a pre-step 3D distance to the target of at most 30 m, with at least 40 fire frames in 1,800 ticks, at recruit, regular and veteran', () => {
    for (const d of DIFFS) {
      const w = botWorld(arena(), { bots: false, difficulty: d })
      const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
      let frames = 0
      drive(w, 1800, { bot: 100, post: (_, f) => {
        if ((f[100]!.buttons & fire) === 0) return
        frames++
        expect(dist3(bot.pos, w.state.player.pos), `${d} fire frame ${frames}`).toBeLessThanOrEqual(30)
      } })
      expect(frames, d).toBeGreaterThanOrEqual(40)
    }
  })

  it('2 closing in: with a still target 45 m away on an open arena an ordinary bot walks until the 3D distance is 28 m and then stays between 27.5 and 28.5 m over ticks 900 to 1,800 (it never gets to 22 m); on Longshore and on Saltworks the 3D distance falls to 28.5 m or less within 1,800 ticks, so no `bodyguardsOf(map)` gate holds the walk-in', () => {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
    const seen: number[] = []
    drive(w, 1800, { bot: 100, post: (i) => { if (i >= 900) seen.push(dist3(bot.pos, w.state.player.pos)) } })
    expect(seen).toHaveLength(900)
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(27.5)
    expect(Math.max(...seen)).toBeLessThanOrEqual(28.5)
    for (const [name, map] of REAL_MAPS) {
      const p = pair(map(), 35, { far: true })
      expect(dist3(p.bot.pos, p.enemy.pos), `${name}: the start is at least 35 m apart`).toBeGreaterThanOrEqual(35)
      let least = Infinity
      drive(p.w, 1800, { bot: 100, post: () => { least = Math.min(least, dist3(p.bot.pos, p.enemy.pos)) } })
      expect(least, name).toBeLessThanOrEqual(28.5)
    }
  })

  it('3 the edges: with the bot and the target reset every tick to 30.0 m apart the bot presses fire within 300 ticks and with 30.01 m apart never; at 28.0 m and 27.99 m apart its frame has a forward move input of at most 0.2 in absolute value (it strafes or stands), at 28.01 m it is at least 0.95 (it walks to the target)', () => {
    const edge = (d: number) => {
      const w = botWorld(arena(), { bots: false })
      const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
      const player = w.state.player
      let fired = 0
      const forward: number[] = []
      drive(w, 300, {
        bot: 100,
        pre: () => {
          ;[bot.pos, bot.vel, bot.yaw, bot.pitch, player.pos, player.vel] = [[50, 0, 50], [0, 0, 0], 0, 0, [50, 0, 50 - d], [0, 0, 0]] // the pair is axis-aligned: d is the 3D distance exactly
        },
        post: (i, f) => {
          if (f[100]!.buttons & fire) fired++
          if (i >= 1 && i <= 15) forward.push(f[100]!.moveZ) // the resets make the bot look stuck: the sidestep turns its move from about tick 21
        },
      })
      return { fired, forward }
    }
    expect(edge(30.0).fired).toBeGreaterThan(0)
    expect(edge(30.01).fired).toBe(0)
    for (const d of [28.0, 27.99]) for (const m of edge(d).forward) expect(Math.abs(m), `${d} m`).toBeLessThanOrEqual(0.2)
    for (const m of edge(28.01).forward) expect(m, '28.01 m').toBeGreaterThanOrEqual(0.95)
  })

  it('4 in the lose-sight grace (the target out of sight for 120 ticks, lastKnown 45 m away) the bot presses no fire and its distance to lastKnown falls by less than 2 m', () => {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
    const b = w.brains.bots[100]!
    let [d0, fired] = [0, 0]
    drive(w, 121, {
      bot: 100,
      pre: (i) => { if (i === 1) w.map.boxes.push({ min: [0, 0, 27], max: [100, 5, 28], material: 'concrete' }) }, // a solid wall across the sight line; the target stays alive
      post: (i, f) => {
        if (i === 0) expect(b.state).toBe('ENGAGE')
        if (i === 1) d0 = dist3(bot.pos, b.lastKnown!)
        if (i >= 1 && f[100]!.buttons & fire) fired++
      },
    })
    expect(b.state).toBe('ENGAGE')
    expect(b.lostAt).toBeGreaterThanOrEqual(0)
    expect(fired).toBe(0)
    expect(d0 - dist3(bot.pos, b.lastKnown!)).toBeLessThan(2)
  })

  it("5 with the pair reset every tick to 29 m apart, moved to 31 m apart at the first tick at or after tick 100 on which the brain's `fireUntil` is ahead of that tick, and back to 29 m 60 ticks later, the move to 31 m stops the fire bit in that tick while `fireUntil` is still ahead, `engageStart` is unchanged, and the fire bit is back within 60 ticks of the move back with no new reaction delay", () => {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 50], 0, 100)
    const b = w.brains.bots[100]!
    let [moved, engageAtMove, firedBack, firedAtMove] = [-1, -1, false, false]
    drive(w, 700, {
      bot: 100,
      pre: () => {
        const t = w.state.tick
        if (moved < 0 && t >= 100 && b.fireUntil > t) [moved, engageAtMove] = [t, b.engageStart]
        const far = moved >= 0 && t >= moved && t < moved + 60
        ;[bot.pos, bot.vel, bot.yaw, bot.pitch, w.state.player.pos] = [[50, 0, 50], [0, 0, 0], 0, 0, [50, 0, 50 - (far ? 31 : 29)]]
      },
      post: (_, f) => {
        const t = w.state.tick
        if (moved >= 0 && t === moved) {
          firedAtMove = (f[100]!.buttons & fire) !== 0
          expect(b.fireUntil, 'the burst is still under way').toBeGreaterThan(t)
        }
        if (moved >= 0 && t >= moved + 60 && t < moved + 120 && f[100]!.buttons & fire) firedBack = true
      },
    })
    expect(moved, 'a tick with `fireUntil` ahead was found').toBeGreaterThanOrEqual(100)
    expect(firedAtMove).toBe(false)
    expect(b.engageStart).toBe(engageAtMove)
    expect(firedBack).toBe(true)
  })

  it('6 cover: a bot on a cover point with its target 45 m away leaves it, presses no crouch while the distance is above 28 m, and once within 28 m, with a free cover point 2 m ahead of it and within 8 m, goes to that point and crouches there', () => {
    const m = arena()
    m.coverPoints = [{ pos: [50, 0, 5] }, { pos: [50, 0, 24] }] // the second is 2 m ahead of the spot where the walk ends (z 22, 28 m from the target)
    const w = botWorld(m, { bots: false })
    const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
    let [above, crouchedAbove] = [0, 0]
    drive(w, 900, { bot: 100, post: (_, f) => {
      if (dist3(bot.pos, w.state.player.pos) > 28) {
        above++
        if (f[100]!.buttons & crouch) crouchedAbove++
      }
    } })
    expect(above).toBeGreaterThan(60) // it really walked above 28 m
    expect(crouchedAbove).toBe(0)
    expect(flat(bot.pos, [50, 0, 5])).toBeGreaterThan(10)
    expect(flat(bot.pos, [50, 0, 24])).toBeLessThanOrEqual(BOT.coverRadius)
    expect(bot.stance).toBe('crouch')
  })

  it('7 on Longshore and on Saltworks with no bodyguard (the hash script setup, seed 1, 3,600 ticks) no fire frame of an ordinary bot has its brain target farther than 30 m, and at least 30 fire frames are seen', () => {
    for (const [name, map] of REAL_MAPS) {
      const w = botWorld(map(), { seed: 1, bodyguard: null })
      const idle = emptyFrame(w.state.player.id, w.state.player.yaw)
      let [heard, seen]: [SimEvent[], number] = [[], 0]
      for (let t = 0; t < 3600; t++) {
        const frames = thinkAll(w.state, w.brains, w.map, heard)
        frames[w.state.player.id] = { ...idle, seq: w.state.tick }
        for (const a of w.state.bots) {
          if (a.guardOf !== null || (frames[a.id]!.buttons & fire) === 0) continue
          const target = allActors(w.state).find((x) => x.id === w.brains.bots[a.id]!.target)!
          seen++
          expect(dist3(a.pos, target.pos), `${name} tick ${t} bot ${a.id}`).toBeLessThanOrEqual(30)
        }
        heard = step(w.state, frames, w.map)
      }
      expect(seen, `${name}: fire frames of ordinary bots seen`).toBeGreaterThanOrEqual(30)
      console.log(`BL-178 test 7: ${name} ${seen} fire frames of ordinary bots, none beyond 30 m`)
    }
  })

  it('8 revert: with BOT.fireRange set to 1e9 by cast the bot of test 1 (the target 45 m away) presses fire while its target is more than 30 m away (at least 40 such fire frames in 1,800 ticks) and does not walk in: the 3D distance to the target stays at least 44 m through all 1,800 ticks', () => {
    withBot({ fireRange: 1e9 }, () => {
      const w = botWorld(arena(), { bots: false })
      const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
      let [far, least] = [0, Infinity]
      drive(w, 1800, { bot: 100, post: (_, f) => {
        const d = dist3(bot.pos, w.state.player.pos)
        least = Math.min(least, d)
        if (f[100]!.buttons & fire && d > 30) far++
      } })
      expect(far).toBeGreaterThanOrEqual(40)
      expect(least).toBeGreaterThanOrEqual(44)
    })
  })

  it("25 an unreachable visible target does not freeze the bot: on an arena with no cover point, `materials` extended by 'glass', a glass box across the arena between the bot and the target (a `sight` ray passes glass, C8) and two waypoints, one on each side, joined by no edge, the target 45 m away is visible, `b.blocked` is true after the first tick, over ticks 60 to 600 the bot's flat position moves by at least 3 m in total (it strafes), its frames carry no fire bit, and the 3D distance to the target never falls below 44 m", () => {
    const m = arena([{ min: [0, 0, 27], max: [100, 5, 28], material: 'glass' }])
    m.materials = [...m.materials, 'glass']
    m.waypoints = [{ id: 0, pos: [50, 0, 5] }, { id: 1, pos: [50, 0, 45] }]
    m.edges = []
    const w = botWorld(m, { bots: false })
    const bot = addBot(w, 'B', [50, 0, 5], Math.PI, 100)
    const b = w.brains.bots[100]!
    let [moved, last, least, fired]: [number, Vec3, number, number] = [0, [...bot.pos], Infinity, 0]
    drive(w, 600, { bot: 100, post: (i, f) => {
      if (i === 0) {
        expect(b.state).toBe('ENGAGE')
        expect(b.blocked).toBe(true)
      }
      if (i >= 60) {
        moved += flat(bot.pos, last)
        least = Math.min(least, dist3(bot.pos, w.state.player.pos))
        if (f[100]!.buttons & fire) fired++
      }
      last = [...bot.pos]
    } })
    expect(moved).toBeGreaterThanOrEqual(3)
    expect(fired).toBe(0)
    expect(least).toBeGreaterThanOrEqual(44)
  })

  it("26 Control: no lever exempts a bot by its capture radius, and none pulls it off a point except by engaging, as C9 says (`state.mode` 'control' and `state.points` set by hand with the `control()` fixture of the 'Control rules (BL-32, C9)' tests, because Control is not built and a match never has points): with no enemy in sight the bot holds inside the radius of its point for 900 ticks and its `stand` stays null; with the bot turned toward an enemy that appears 45 m away on a clear line it goes to ENGAGE and walks in (the stay ends because it engages: no exemption by radius); with that enemy buried again the bot is back inside the radius of the same point within 1,200 ticks and its `goalPoint` is unchanged", () => {
    const d = control({ A: 'B', B: 'B', C: 'B' }) // all three owned by the bot's own team B: it goes to the nearest one (A) and holds, nothing is captured meanwhile
    const point: Vec3 = [20, 0, 50]
    drive(d.w, 900, { bot: 100 })
    expect(d.brain.goalPoint).toBe('A')
    expect(flat(d.bot.pos, point)).toBeLessThanOrEqual(4)
    expect(d.brain.stand).toBeNull()
    // an enemy appears 45 m away (+x) on a clear line and the bot is turned toward him
    const enemy = addBot(d.w, 'A', [d.bot.pos[0] + 45, 0, d.bot.pos[2]], 0, 101)
    d.bot.yaw = yawFrom(d.bot.pos, enemy.pos)
    let [engaged, left] = [false, false]
    drive(d.w, 600, { bot: 100, post: () => {
      if (d.brain.state === 'ENGAGE') engaged = true
      if (flat(d.bot.pos, point) > 4) left = true
    } })
    expect(engaged).toBe(true)
    expect(left, 'the bot was pulled off the point by engaging').toBe(true)
    bury(enemy)
    drive(d.w, 1200, { bot: 100 })
    expect(flat(d.bot.pos, point)).toBeLessThanOrEqual(4)
    expect(d.brain.goalPoint).toBe('A')
  })

  it('9 the near view: an ordinary bot in ROAM facing away with an enemy 6.0 m behind it and a clear line is in ENGAGE within 2 ticks, and at exactly 8.0 m; at 8.5 m, or behind a wall at 6 m, it stays in ROAM; a Ridgeline bodyguard and the bodyguard of Longshore with an enemy 6 m behind him do not leave GUARD; canSee with three arguments is false for the enemy 6 m behind', () => {
    // the bot's ROAM goal is 40 m straight ahead, away from the enemy, so it walks off and never turns toward him
    const away = (map: MapData, dist: number) => {
      const p = pair(map, dist, { away: true })
      if (map.id === 'test') p.brain.roam = [50, 0, p.bot.pos[2] - 40]
      return p
    }
    for (const [name, map] of ALL_MAPS) {
      const p = away(map(), 6)
      expect(canSee(p.bot, p.enemy, p.w.map), `${name}: canSee with three arguments is false for the enemy behind`).toBe(false)
      drive(p.w, 2, { bot: 100 })
      expect(p.brain.state, `${name}: 6 m`).toBe('ENGAGE')
    }
    const exact = away(arena(), 8)
    drive(exact.w, 2, { bot: 100 })
    expect(exact.brain.state, 'exactly 8.0 m').toBe('ENGAGE')
    const far = away(arena(), 8.5)
    drive(far.w, 30, { bot: 100 })
    expect(far.brain.state, '8.5 m').toBe('ROAM')
    const walled = away(arena([{ min: [40, 0, 46], max: [60, 5, 47] }]), 6)
    drive(walled.w, 30, { bot: 100 })
    expect(walled.brain.state, 'behind a wall at 6 m').toBe('ROAM')
    // the bodyguards have no near view: the enemy 6 m behind one of them is not seen
    for (const [name, map] of [['a Ridgeline bodyguard', ridge5], ['the bodyguard of Longshore', () => longshore]] as [string, () => MapData][]) {
      const g = guardPair(map(), 6, { yawOff: Math.PI })
      drive(g.w, 3, { bot: 100 })
      expect(g.brain.state, name).toBe('GUARD')
    }
  })

  it("10 the near reaction: facing an enemy 6 m away an ordinary bot's first fire frame is at tick 9 (ticks(0.15)) within 1 at recruit, regular and veteran; at exactly 10.0 m it is at ticks of the difficulty's reaction within 1; a Ridgeline bodyguard and the bodyguard of Longshore at 6 m first fire at ticks(0.35) within 1", () => {
    const firstFire = (w: World, bot: number, n = 90): number => {
      let first = -1
      drive(w, n, { bot, post: (i, f) => { if (first < 0 && f[bot]!.buttons & fire) first = i } })
      return first
    }
    for (const d of DIFFS) {
      expect(Math.abs(firstFire(pair(arena(), 6, { difficulty: d }).w, 100) - ticks(0.15)), `${d} at 6 m`).toBeLessThanOrEqual(1)
      expect(Math.abs(firstFire(pair(arena(), 10, { difficulty: d }).w, 100) - ticks(BOT.difficulty[d].reaction)), `${d} at 10.0 m`).toBeLessThanOrEqual(1)
    }
    for (const [name, map] of REAL_MAPS) expect(Math.abs(firstFire(pair(map(), 6).w, 100) - ticks(0.15)), name).toBeLessThanOrEqual(1)
    for (const [name, map] of [['a Ridgeline bodyguard', ridge5], ['the bodyguard of Longshore', () => longshore]] as [string, () => MapData][]) {
      expect(Math.abs(firstFire(guardPair(map(), 6).w, 100) - ticks(0.35)), name).toBeLessThanOrEqual(1)
    }
  })

  it('11 the near turn: at recruit (90 degrees a second) an ordinary bot with an enemy 50 degrees off its facing has turned 37.5 degrees (within 0.5) after 10 ticks at 6 m and 15 degrees (within 0.5) at 14 m; a bodyguard at 6 m turns 15 degrees', () => {
    const turned = (w: World, brain: BotBrain, bot: Actor, target: number): number => {
      brain.state = 'ENGAGE'
      brain.target = target
      brain.engageStart = w.state.tick
      const yaw0 = bot.yaw
      drive(w, 10, { bot: 100 })
      return Math.abs(deg(wrap(bot.yaw - yaw0)))
    }
    for (const [name, map] of ALL_MAPS) {
      const p = pair(map(), 6, { difficulty: 'recruit', yawOff: rad(50) })
      expect(Math.abs(turned(p.w, p.brain, p.bot, 1) - 37.5), `${name} at 6 m`).toBeLessThanOrEqual(0.5)
    }
    const p14 = pair(arena(), 14, { difficulty: 'recruit', yawOff: rad(50) })
    expect(Math.abs(turned(p14.w, p14.brain, p14.bot, 1) - 15), 'at 14 m').toBeLessThanOrEqual(0.5)
    const g = guardPair(ridge5(), 6, { difficulty: 'recruit', yawOff: rad(50) })
    expect(Math.abs(turned(g.w, g.brain, g.guard, 101) - 15), 'a bodyguard at 6 m').toBeLessThanOrEqual(0.5)
  })

  /** Test 12's places: the bot on a cover point P facing A 20 m ahead, and enemy B at 6, 7.99 and 8.0 m to the side or 12 m ahead, every line clear. The arena and the real maps alike. */
  function site12(map: MapData) {
    for (const s of map.spawns.filter((q) => q.team === 'B')) {
      for (const k of [0, 4, 8, 12, 1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15]) { // the axis-aligned yaws first: their places are exact, which the 8.0 m edge needs
        const yaw = (k * Math.PI) / 8
        const { forward, right } = yawVectors(yaw)
        const round = (v: number): number => Math.round(v * 1e9) / 1e9
        const at = (f: number, r: number): Vec3 => [round(s.pos[0] + forward[0] * f + right[0] * r), s.pos[1], round(s.pos[2] + forward[1] * f + right[1] * r)]
        const bs = { side6: at(0, 6), side799: at(0, 7.99), side8: at(0, 8), ahead12: at(12, 0) }
        const A = at(20, 0)
        const bot = createActor(900, 'B', s.pos, yaw)
        const sees = (e: Vec3, full?: number): boolean => grounded(map, e) && canSee(bot, createActor(901, 'A', e, 0), map, full)
        if (grounded(map, s.pos) && sees(A) && sees(bs.side6, 8) && sees(bs.side799, 8) && sees(bs.side8, 8) && sees(bs.ahead12)) return { P: [...s.pos] as Vec3, yaw, A, bs }
      }
    }
    throw new Error(`${map.id}: no place for test 12`)
  }

  it('12 nearest first under 8 m: with enemy A 20 m ahead as the target, the first ENGAGE tick 0 (so the periodic picks are at ticks 30 and 60), enemy B placed 6 m to the side AFTER the step of tick 30 and before the brain call of tick 31 is the target in tick 31, `engageStart` is that tick and the bot RNG advanced by exactly one draw; B at 7.99 m to the side is the same; B at exactly 8.0 m to the side is seen through the near view (inclusive) but is not strictly within 8 m, so he becomes the target only at the pick of tick 60, not in ticks 31 to 59; enemy B placed 12 m ahead after the step of tick 30 becomes the target only at the pick of tick 60. A Ridgeline bodyguard keeps A in the next tick', () => {
    const probe = (map: MapData, which: 'side6' | 'side799' | 'side8' | 'ahead12', guard = false) => {
      const st = site12(map)
      const m = { ...map, coverPoints: [...map.coverPoints, { pos: st.P }] } // the bot stands on a cover point, crouched: no strafe pick shares the tick, so "one draw" is a statement about the pick alone
      if (guard) m.bodyguards = 5
      const w = botWorld(m, { bots: false })
      const { forward } = yawVectors(st.yaw)
      if (guard) w.state.player.pos = [st.P[0] - forward[0] * 2, st.P[1], st.P[2] - forward[1] * 2]
      else bury(w.state.player) // no third enemy
      const me = guard ? addGuard(w, st.P, st.yaw, 100, 1) : addBot(w, 'B', st.P, st.yaw, 100)
      const team = guard ? 'B' : 'A'
      addBot(w, team, st.A, 0, 101)
      const B = addBot(w, team, st.bs[which], 0, 102)
      B.alive = false // B is not there until tick 31
      B.deathTick = 1e9
      const b = w.brains.bots[100]!
      const [target, engage, drawn]: [number[], number[], number[]] = [[], [], []]
      let before = 0
      drive(w, 61, {
        bot: 100,
        pre: () => {
          if (w.state.tick === 31) B.alive = true // placed after the step of tick 30, before the brain call of tick 31
          ;[me.pos, me.vel, B.pos, B.vel] = [[...st.P], [0, 0, 0], [...st.bs[which]], [0, 0, 0]] // the places are exact: a physics step may move an actor by 1e-11 m, and the 8.0 m edge is exact
          before = w.brains.rng
        },
        post: () => {
          target.push(b.target ?? -1)
          engage.push(b.engageStart)
          drawn.push(draws(before, w.brains.rng))
        },
      })
      return { target, engage, drawn }
    }
    for (const [name, map] of ALL_MAPS) {
      for (const which of ['side6', 'side799'] as const) {
        const r = probe(map(), which)
        expect(r.target[30], `${name} ${which}: A before`).toBe(101)
        expect(r.target[31], `${name} ${which}: B at tick 31`).toBe(102)
        expect(r.engage[31], `${name} ${which}: engageStart`).toBe(31)
        expect(r.drawn[31], `${name} ${which}: one draw`).toBe(1)
      }
    }
    for (const which of ['side8', 'ahead12'] as const) {
      const r = probe(arena(), which)
      for (let t = 31; t < 60; t++) expect(r.target[t], `${which}: tick ${t}`).toBe(101)
      expect(r.target[60], `${which}: the pick of tick 60`).toBe(102)
    }
    const g = probe(arena(), 'side6', true)
    expect(g.target[31], 'a Ridgeline bodyguard keeps A in the next tick').toBe(101)
  })

  it('13 RETREAT fights: a bot with hp 20 in RETREAT and an enemy in sight at 6.0 m is in ENGAGE within 2 ticks, stays in ENGAGE for 60 ticks and fires within ticks(0.15) + 3 ticks; at exactly 8.0 m it is in ENGAGE within 2 ticks and fires within ticks(0.15) + 3 ticks, read on ticks 0 to 20 only, with bot and enemy put back to their start positions at the start of every tick; with the enemy at 8.5 m it stays in RETREAT and presses no fire; a bot with hp 20 in ROAM, SEEK or ENGAGE with an enemy at 6 m is in ENGAGE and never in RETREAT while the enemy is in sight, and is in RETREAT in the tick after the enemy is removed; a Ridgeline bodyguard with hp 20 and an enemy at 6 m goes to RETREAT as before', () => {
    const run = (map: MapData, dist: number, ticksRun: number, o: { from?: 'RETREAT' | 'ROAM' | 'SEEK' | 'ENGAGE'; reset?: boolean; removeAt?: number } = {}) => {
      const p = pair(map, dist)
      p.brain.state = o.from ?? 'RETREAT'
      if (o.from === 'ENGAGE') p.brain.target = 1
      if (o.from === 'SEEK') [p.brain.lastKnown, p.brain.seekUntil] = [[...p.st.enemyAt], 1e9]
      const [states, fires]: [string[], number[]] = [[], []]
      drive(p.w, ticksRun, {
        bot: 100,
        pre: (i) => {
          p.bot.hp = 20 // so that the HP rule would fire again if it could
          if (o.reset) [p.bot.pos, p.bot.yaw, p.enemy.pos] = [[...p.st.botAt], p.st.yawTo, [...p.st.enemyAt]]
          if (i === o.removeAt) bury(p.enemy)
        },
        post: (i, f) => {
          states.push(p.brain.state)
          if (f[100]!.buttons & fire) fires.push(i)
        },
      })
      return { states, fires }
    }
    for (const [name, map] of ALL_MAPS) {
      const r = run(map(), 6, 60)
      expect(r.states[1], `${name}: 6 m, ENGAGE within 2 ticks`).toBe('ENGAGE')
      expect(r.states.every((s, i) => i < 1 || s === 'ENGAGE'), `${name}: stays in ENGAGE for 60 ticks`).toBe(true)
      expect(r.fires[0], `${name}: fires`).toBeLessThanOrEqual(ticks(0.15) + 3)
    }
    const edge = run(arena(), 8, 21, { reset: true })
    expect(edge.states[1], 'exactly 8.0 m').toBe('ENGAGE')
    expect(edge.fires[0], 'exactly 8.0 m fires').toBeLessThanOrEqual(ticks(0.15) + 3)
    const out = run(arena(), 8.5, 60)
    expect(out.states.every((s) => s === 'RETREAT'), '8.5 m stays in RETREAT').toBe(true)
    expect(out.fires, '8.5 m presses no fire').toHaveLength(0)
    for (const from of ['ROAM', 'SEEK', 'ENGAGE'] as const) {
      const r = run(arena(), 6, 33, { from, removeAt: 30 })
      for (let i = 1; i < 30; i++) expect(r.states[i], `${from}: tick ${i}`).toBe('ENGAGE')
      expect(r.states[31], `${from}: RETREAT in the tick after the enemy is removed`).toBe('RETREAT')
    }
    const g = guardPair(ridge5(), 6)
    g.guard.hp = 20
    drive(g.w, 1, { bot: 100 })
    expect(g.brain.state, 'a bodyguard goes to RETREAT').toBe('RETREAT')
  })

  it('14 the gun swap: an ordinary bot in ENGAGE with mag 0, a reserve above 0 and a loaded P-10, an enemy at 6 m, presses weapon3 and no reload in that frame and `slot` is 2 the tick after; with the enemy at 9 m it presses reload and no weapon key; with the target at 7.99 m (3D) it presses weapon3 and at exactly 8.0 m it presses reload; with the P-10 empty (`mags[2]` 0), with `switchLock` above 0, or in the grace (blind) it presses reload; a bodyguard in the same setup presses reload', () => {
    const w3 = buttonMask('weapon3')
    const frame = (map: MapData, dist: number, o: { p10?: number; lock?: number; blind?: boolean; tick?: number; reloading?: boolean } = {}) => {
      const p = pair(map, dist)
      p.w.state.tick = o.tick ?? 0
      p.bot.reloading = o.reloading ?? false
      if (o.blind) {
        p.w.map.boxes.push({ min: [40, 0, p.st.botAt[2] + 2], max: [60, 5, p.st.botAt[2] + 3], material: 'concrete' }) // a wall between the two (arena only)
        ;[p.brain.state, p.brain.target, p.brain.lastKnown] = ['ENGAGE', 1, [...p.st.enemyAt]]
      }
      ;[p.bot.mag, p.bot.reserve[0], p.bot.mags[2], p.bot.switchLock] = [0, 30, o.p10 ?? 13, o.lock ?? 0]
      const f = brain(p.w.state, p.w.brains, 100, p.w.map)
      return { f, p }
    }
    for (const [name, map] of ALL_MAPS) {
      const { f, p } = frame(map(), 6)
      expect(f.buttons & w3, `${name}: weapon3`).not.toBe(0)
      expect(f.buttons & reload, `${name}: no reload`).toBe(0)
      if (map().id === 'test') {
        p.w.tick(1)
        expect(p.bot.slot, 'slot is 2 the tick after').toBe(2)
      }
    }
    for (const [name, o] of [['an odd tick', { tick: 1 }], ['a bot with `reloading` set', { reloading: true }]] as [string, { tick?: number; reloading?: boolean }][]) {
      const f = frame(arena(), 6, o).f
      expect([f.buttons & reload, f.buttons & w3 ? 'w3' : 0], `${name}: the swap is not gated by the tick parity or by reloading`).toEqual([0, 'w3'])
    }
    const nine = frame(arena(), 9).f
    expect([nine.buttons & reload, nine.buttons & w3]).toEqual([reload, 0])
    expect(frame(arena(), 7.99).f.buttons & w3, '7.99 m').not.toBe(0)
    const eight = frame(arena(), 8).f
    expect([eight.buttons & reload, eight.buttons & w3], 'exactly 8.0 m').toEqual([reload, 0])
    for (const [name, o] of [['an empty P-10', { p10: 0 }], ['switchLock', { lock: 5 }], ['the grace', { blind: true }]] as [string, { p10?: number; lock?: number; blind?: boolean }][]) {
      const f = frame(arena(), 6, o).f
      expect([f.buttons & reload, f.buttons & w3], name).toEqual([reload, 0])
    }
    const g = guardPair(ridge5(), 6)
    ;[g.guard.mag, g.guard.reserve[0], g.guard.mags[2]] = [0, 30, 13]
    const gf = brain(g.w.state, g.w.brains, 100, g.w.map)
    expect([gf.buttons & reload, gf.buttons & w3], 'a bodyguard').toEqual([reload, 0])
  })

  it('15 revert: with BOT.nearView -1, nearReactRange 0, nearPrefer 0, cornerRange -1 and swapRange 0 by cast the cases of tests 9 to 14 behave as at 78f5781: the enemy behind stays unseen, the first fire frame is at ticks(0.35), the turn is 15 degrees, B is picked at the 30-tick pick, a RETREAT bot never fires and presses no reload, and an empty gun at 6 m in ENGAGE is reloaded, not swapped', () => {
    withBot({ nearView: -1, nearReactRange: 0, nearPrefer: 0, cornerRange: -1, swapRange: 0 }, () => {
      const behind = pair(arena(), 6, { away: true })
      behind.brain.roam = [50, 0, behind.bot.pos[2] - 40]
      drive(behind.w, 30, { bot: 100 })
      expect(behind.brain.state, 'the enemy behind stays unseen').toBe('ROAM')
      let first = -1
      drive(pair(arena(), 6).w, 60, { bot: 100, post: (i, f) => { if (first < 0 && f[100]!.buttons & fire) first = i } })
      expect(Math.abs(first - ticks(0.35)), 'the first fire frame').toBeLessThanOrEqual(1)
      const turn = pair(arena(), 6, { difficulty: 'recruit', yawOff: rad(50) })
      ;[turn.brain.state, turn.brain.target, turn.brain.engageStart] = ['ENGAGE', 1, 0]
      const yaw0 = turn.bot.yaw
      drive(turn.w, 10, { bot: 100 })
      expect(Math.abs(deg(wrap(turn.bot.yaw - yaw0))), 'the turn').toBeCloseTo(15, 0)
      // B is picked at the 30-tick pick: A 20 m ahead as the target, B 6 m ahead placed after the step of tick 30
      const m = arena()
      m.coverPoints = [{ pos: [50, 0, 50] }]
      const w = botWorld(m, { bots: false })
      bury(w.state.player)
      addBot(w, 'B', [50, 0, 50], 0, 100)
      addBot(w, 'A', [50, 0, 30], 0, 101)
      const B = addBot(w, 'A', [50, 0, 99], 0, 102)
      const picked: number[] = []
      drive(w, 61, { bot: 100, pre: () => { if (w.state.tick === 31) B.pos = [50, 0, 44] }, post: () => picked.push(w.brains.bots[100]!.target ?? -1) })
      expect([picked[31], picked[59], picked[60]], 'B at the pick of tick 60').toEqual([101, 101, 102])
      // a RETREAT bot never fires and presses reload
      const r = pair(arena(), 6)
      r.brain.state = 'RETREAT'
      ;[r.bot.mag, r.bot.reserve[0], r.bot.mags[2]] = [0, 30, 13]
      let [fired, reloaded] = [0, 0]
      drive(r.w, 20, { bot: 100, refill: false, pre: () => { r.bot.hp = 20 }, post: (_, f) => { fired += f[100]!.buttons & fire ? 1 : 0; reloaded += f[100]!.buttons & reload ? 1 : 0 } }) // a RETREAT bot is in no ENGAGE branch: no fire, no reload press, no swap
      expect([r.brain.state, fired, reloaded]).toEqual(['RETREAT', 0, 0])
      // an empty gun at 6 m is reloaded, not swapped, in ENGAGE
      const e = pair(arena(), 6)
      ;[e.bot.mag, e.bot.reserve[0], e.bot.mags[2]] = [0, 30, 13]
      const f = brain(e.w.state, e.w.brains, 100, e.w.map)
      expect([f.buttons & reload, f.buttons & buttonMask('weapon3')], 'reload, no swap').toEqual([reload, 0])
    })
  })

  /** Test 16's world: an ordinary bot crouched on a cover point under its feet, ENGAGE from tick 0, 25 m from a still target. The real maps get a copy of the map with the cover point added under the spawn spot. */
  function holdWorld(map: MapData) {
    const st = site(map, 25)
    const m = { ...map, coverPoints: [...map.coverPoints, { pos: st.botAt }] }
    const w = botWorld(m, { bots: false })
    w.state.player.pos = [...st.enemyAt]
    const bot = addBot(w, 'B', st.botAt, st.yawTo, 100)
    return { w, bot, b: w.brains.bots[100]!, start: [...st.botAt] as Vec3, enemy: w.state.player }
  }

  it('16 the hold cap: an ordinary bot crouched on a cover point 25 m from a still target stays within 1.5 m of its start through tick 599 of ENGAGE and from tick 600 walks to the target until the distance is 15 m (at most 15.5 by tick 960 and never below 14.5), then stops walking (it strafes: no cover point lies within 8 m of the 15 m spot); the same on Longshore and Saltworks (it advances from tick 600); a Ridgeline bodyguard on a cover point has `stand` null throughout and is not moved toward the target', () => {
    const h = holdWorld(arena())
    const [held, later]: [number[], number[]] = [[], []]
    let at960 = Infinity
    drive(h.w, 1000, { bot: 100, post: (i) => {
      const t = i
      if (t <= 599) held.push(flat(h.bot.pos, h.start))
      if (t >= 600 && t <= 960) later.push(dist3(h.bot.pos, h.enemy.pos))
      if (t === 960) at960 = dist3(h.bot.pos, h.enemy.pos)
    } })
    expect(Math.max(...held), 'through tick 599').toBeLessThanOrEqual(1.5)
    expect(Math.min(...later), 'never below 14.5').toBeGreaterThanOrEqual(14.5)
    expect(at960, 'at most 15.5 by tick 960').toBeLessThanOrEqual(15.5)
    for (const [name, map] of REAL_MAPS) {
      const r = holdWorld(map())
      let kept = 0
      drive(r.w, 780, { bot: 100, post: (i) => { if (i <= 599) kept = Math.max(kept, flat(r.bot.pos, r.start)) } })
      expect(kept, `${name}: held through tick 599`).toBeLessThanOrEqual(1.5)
      expect(flat(r.bot.pos, r.start), `${name}: advanced from tick 600`).toBeGreaterThanOrEqual(3)
    }
    const g = guardPair(ridge5(), 25)
    g.w.map.coverPoints = [{ pos: [50, 0, 52] }]
    g.w.state.player.pos = [50, 0, 53]
    let [moved, stood, engaged] = [0, 0, 0]
    drive(g.w, 900, { bot: 100, post: () => {
      moved = Math.max(moved, flat(g.guard.pos, [50, 0, 52]))
      if (g.brain.stand !== null) stood++
      if (g.brain.state === 'ENGAGE') engaged++
    } })
    expect([moved <= 1.5, stood], 'a bodyguard is not moved, `stand` stays null').toEqual([true, 0])
    expect(engaged, 'the bodyguard engaged for most of the 900 ticks').toBeGreaterThanOrEqual(600)
  })

  it('17 the hold cap restarts: a bot moved 2 m at tick 500 (its cover point is 2 m away, so it walks back and stands again) restarts its count: with S the last tick at which `stand.since` was reset (read from the brain every tick; S above 500) the advance (`stand.until` ahead of the tick) starts no earlier than tick S + 600 and no later than S + 620; `stand` is null after any change of state; every advance start in 3,600 ticks of the test 16 geometry is at least 600 ticks after the last tick before it at which `stand.since` was reset', () => {
    // 2 m is the spec's displacement: the walk back ends 1 m from the cover point (coverRadius), 1.06 m from where the count was moved to, so the last reset is tick 500 itself; 3.5 m makes the walk back a move of more than 1.5 m, so the last reset (S) is after tick 500
    for (const move of [2, 3.5]) {
      const h = holdWorld(arena())
      let [reset, advanceAt, lastReset] = [-1, -1, -1]
      drive(h.w, 1400, {
        bot: 100,
        pre: (i) => { if (i === 500) h.bot.pos = [h.start[0] + move, h.start[1], h.start[2]] },
        post: (i) => {
          const s = h.b.stand
          if (s && s.since === i && i >= 500) reset = i
          if (s && s.until > i && advanceAt < 0) [advanceAt, lastReset] = [i, reset]
        },
      })
      expect(reset, `${move} m: the count was restarted at or after tick 500`).toBeGreaterThanOrEqual(500)
      if (move > 2) expect(lastReset, 'S is above 500').toBeGreaterThan(500)
      expect(advanceAt - lastReset, `${move} m: the advance comes S + 600 .. S + 620`).toBeGreaterThanOrEqual(600)
      expect(advanceAt - lastReset, `${move} m`).toBeLessThanOrEqual(620)
    }
    // every advance start of 3,600 ticks of the test 16 geometry is at least 600 ticks after the last reset before it
    const g = holdWorld(arena())
    let [starts, lastSince, prevUntil] = [0, -1, 0]
    drive(g.w, 3600, { bot: 100, post: (i) => {
      const s = g.b.stand
      if (!s) return
      if (s.since === i) lastSince = i
      if (s.until > i && prevUntil <= i) {
        starts++
        expect(i - lastSince, `advance start ${starts} at tick ${i}`).toBeGreaterThanOrEqual(600)
      }
      prevUntil = s.until
    } })
    expect(starts, 'at least one advance occurs').toBeGreaterThan(0)
    console.log(`BL-180 test 17: ${starts} advance starts seen in 3,600 ticks`)
    // `stand` is null after any change of state
    const k = holdWorld(arena())
    k.b.stand = { x: 1, z: 2, since: 3, until: 0 }
    k.bot.hp = 20
    bury(k.w.state.player)
    k.w.state.tick++
    brain(k.w.state, k.w.brains, 100, k.w.map)
    expect([k.b.state, k.b.stand]).toEqual(['RETREAT', null])
  })

  it('19 revert: with BOT.holdCap 1e9 by cast the bot of test 16 stays within 1.5 m of its start for 1,800 ticks', () => {
    withBot({ holdCap: 1e9 }, () => {
      const h = holdWorld(arena())
      let worst = 0
      drive(h.w, 1800, { bot: 100, post: () => { worst = Math.max(worst, flat(h.bot.pos, h.start)) } })
      expect(worst).toBeLessThanOrEqual(1.5)
    })
  })

  it('20 SEEK arrival: an ordinary bot in SEEK with lastKnown 10 m away and `seekUntil` 300 ticks ahead goes to ROAM exactly 120 ticks after the first tick it has no walk direction (still in SEEK after the step of the tick before, in ROAM at 120), not at 119 and not at 300; with BOT.seekArrive 1e9 by cast it goes to ROAM at `seekUntil`; on Longshore and on Saltworks (the bot at a team B spawn, `lastKnown` 10 m away on a clear line, the player buried) it goes to ROAM exactly 120 ticks after the first tick it has no walk direction', () => {
    const seek = (map: MapData) => {
      const p = pair(map, 10)
      bury(p.enemy)
      ;[p.brain.state, p.brain.lastKnown, p.brain.seekUntil] = ['SEEK', [...p.st.enemyAt], 300]
      const [arrived, roam] = [{ at: -1 }, { at: -1 }]
      drive(p.w, 320, { bot: 100, post: (i, f) => {
        if (arrived.at < 0 && f[100]!.moveX === 0 && f[100]!.moveZ === 0) arrived.at = i
        if (roam.at < 0 && p.brain.state === 'ROAM') roam.at = i
      } })
      return { arrived: arrived.at, roam: roam.at }
    }
    for (const [name, map] of ALL_MAPS) {
      const r = seek(map())
      expect(r.arrived, `${name}: it arrived`).toBeGreaterThan(0)
      expect(r.roam - r.arrived, `${name}: ROAM exactly 120 ticks after the first tick with no walk direction`).toBe(120)
      expect(r.roam, `${name}: not at 300`).toBeLessThan(300)
    }
    withBot({ seekArrive: 1e9 }, () => expect(seek(arena()).roam, 'with the arrival rule off').toBe(300))
  })

  it('21 deaf after SEEK: after SEEK ends, by arrival and by time, a shot event 20 m away in each of the next 179 ticks leaves the ordinary bot in ROAM, and in the 180th tick after it sends it to SEEK; a bot that was never in SEEK hears at once; a visible enemy still sends a deaf bot to ENGAGE; with BOT.seekDeaf 0 by cast the first shot sends it to SEEK; on Longshore and on Saltworks (the bot at a team B spawn, the player buried) the 179 and the 180 ticks are the same', () => {
    const shotNear = (a: Actor): SimEvent => ({ type: 'shot', tick: 1, actorId: 1, pos: [a.pos[0] + 20, a.pos[1] + 1.65, a.pos[2]], weapon: 'kestrel', suppressed: false })
    /** SEEK ends by `how` ('arrival': lastKnown 10 m away; 'time': `seekUntil` 40 ticks ahead, lastKnown 10 m away); then a shot in every tick; returns the ticks after the end at which the bot was in SEEK. */
    const run = (map: MapData, how: 'arrival' | 'time', visible = false) => {
      const p = pair(map, 10)
      if (!visible) bury(p.enemy)
      else p.enemy.pos = [50, 0, 5] // behind the bot (arena only), out of its view until tick ended + 5
      ;[p.brain.state, p.brain.lastKnown, p.brain.seekUntil] = ['SEEK', [...p.st.enemyAt], how === 'time' ? 40 : 1e9]
      let ended = -1
      const seekAfter: number[] = []
      const states: string[] = []
      drive(p.w, 600, {
        bot: 100,
        pre: (i) => {
          if (visible && ended >= 0 && i === ended + 5) [p.enemy.pos, p.bot.yaw] = [[...p.st.enemyAt], p.st.yawTo]
        },
        hear: () => (ended >= 0 ? [shotNear(p.bot)] : []),
        post: (i) => {
          if (ended >= 0 && i > ended) {
            states.push(p.brain.state)
            if (p.brain.state === 'SEEK') seekAfter.push(i - ended)
          }
          if (ended < 0 && p.brain.state === 'ROAM') ended = i
        },
      })
      return { ended, seekAfter, states }
    }
    for (const [name, map] of ALL_MAPS) {
      for (const how of ['arrival', 'time'] as const) {
        const r = run(map(), how)
        expect(r.ended, `${name} ${how}: SEEK ended`).toBeGreaterThan(0)
        expect(r.seekAfter[0], `${name} ${how}: the first shot that sends it to SEEK is in the 180th tick after`).toBe(180)
      }
    }
    // a bot that was never in SEEK hears at once
    const fresh = pair(arena(), 10)
    bury(fresh.enemy)
    drive(fresh.w, 1, { bot: 100, hear: () => [shotNear(fresh.bot)] })
    expect(fresh.brain.state).toBe('SEEK')
    // a visible enemy still sends a deaf bot to ENGAGE
    const v = run(arena(), 'arrival', true)
    expect(v.states.includes('ENGAGE')).toBe(true)
    expect(v.seekAfter.filter((x) => x < 180).length, 'a visible enemy: no SEEK while deaf').toBe(0)
    // with seekDeaf 0 the first shot sends it to SEEK
    withBot({ seekDeaf: 0 }, () => expect(run(arena(), 'arrival').seekAfter[0]).toBe(1))
  })

  it('the same seed gives the same state and the same bot RNG after 2,400 ticks (the spec says 1,800: the first shot of an ordinary bot is at tick 1,830 to 2,010 with the walk-in, so 1,800 ticks hold no fire frame) of a Ridgeline match with every lever on (at least 20 fire frames of ordinary bots and 3 target changes of ordinary bots to another living enemy seen: the test fails below either, and the build reports both counts); another seed gives another; the brains survive a JSON round trip with `stand` and `deafUntil` set', () => {
    const run = (seed: number) => {
      const w = botWorld(ridgeline, { seed })
      const ordinary = w.state.bots.filter((x) => x.guardOf === null).map((x) => x.id)
      const last = new Map<number, number | null>()
      let [fireFrames, changes] = [0, 0]
      for (let i = 0; i < 2400; i++) {
        w.tick(1)
        const frames = w.recorded[w.recorded.length - 1]!
        for (const id of ordinary) {
          if ((frames[id]!.buttons & fire) !== 0) fireFrames++
          const target = w.brains.bots[id]!.target
          const prev = last.get(id)
          if (prev !== undefined && prev !== null && target !== null && target !== prev && allActors(w.state).some((x) => x.id === prev && x.alive)) changes++
          last.set(id, target)
        }
      }
      return { state: JSON.stringify([w.state, w.brains]), rng: w.brains.rng, fireFrames, changes, w }
    }
    const [a, b, c] = [run(3), run(3), run(4)]
    expect(a.fireFrames, 'fire frames of ordinary bots').toBeGreaterThanOrEqual(20)
    expect(a.changes, 'target changes of ordinary bots to another living enemy seen').toBeGreaterThanOrEqual(3)
    console.log(`BL-177 same-seed test: ${a.fireFrames} fire frames of ordinary bots, ${a.changes} target changes`)
    expect([b.state, b.rng]).toEqual([a.state, a.rng])
    expect(c.state).not.toBe(a.state)
    const brains = a.w.brains
    const some = Object.values(brains.bots)[0]!
    some.stand = { x: 1.5, z: -2, since: 700, until: 1060 }
    some.deafUntil = 1234
    expect(JSON.parse(JSON.stringify(brains))).toEqual(brains)
  }, 60000)

  it('with every lever constant set to its off value (by cast, in try/finally) the Longshore 8 v 8 seed 1 regular 3,600-tick run with no bodyguard hashes to 1242:2f51b3be (events) and 2f9d7845 (actors), the values of 78f5781, with the seven bot-carried guns and the Gannet hip spread cast back to their numbers of that commit (BL-176 changed them: the test is about the levers, not the guns)', () => {
    const fnv = (text: string): string => {
      let h = 0x811c9dc5
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
      return h.toString(16).padStart(8, '0')
    }
    const OLD_GUNS: Record<string, Record<string, number>> = {
      hornet: { damageFar: 16 },
      breaker12: { damageNear: 18, rangeNear: 6, rangeFar: 12, coneDeg: 6 },
      longwatch: { damageNear: 100, damageFar: 100 },
      gannet: { damageNear: 28, damageFar: 21 },
      wren: { damageNear: 26, damageFar: 16 },
      aug: { damageNear: 26, damageFar: 19, reload: 3.8 },
      p90: { damageFar: 15 },
    }
    const kept = Object.fromEntries(Object.keys(OLD_GUNS).map((id) => [id, { ...GUNS[id]! }]))
    const keptGannetSpread = SPREAD.hipDeg.gannet!
    const keptJumpSpeed = MOVE.jumpSpeed
    let played
    try {
     for (const [id, old] of Object.entries(OLD_GUNS)) Object.assign(GUNS[id]!, old)
     SPREAD.hipDeg.gannet = 2.8
     Object.assign(MOVE, { jumpSpeed: 6.32 }) // the jump of that commit: a stuck bot hops (raised 2026-12-29, BL-7)
     played = withBot(LEVERS_OFF, () => {
      const state = createState(longshore, { mode: 'tdm', difficulty: 'regular', seed: 1, bodyguard: null })
      const brains = createBotBrains(1)
      spawnBots(state, brains, longshore)
      const idle = emptyFrame(state.player.id, state.player.yaw)
      let heard: SimEvent[] = []
      const events: SimEvent[] = []
      for (let t = 0; t < 3600; t++) {
        const frames = thinkAll(state, brains, longshore, heard)
        frames[state.player.id] = { ...idle, seq: state.tick }
        heard = step(state, frames, longshore)
        events.push(...heard)
      }
      const actors = [state.player, ...state.bots].map((x) => [x.id, x.pos, x.hp, x.alive])
      return { events: `${events.length}:${fnv(JSON.stringify(events))}`, actors: fnv(JSON.stringify(actors)) }
     })
    } finally {
      for (const [id, row] of Object.entries(kept)) Object.assign(GUNS[id]!, row)
      SPREAD.hipDeg.gannet = keptGannetSpread
      Object.assign(MOVE, { jumpSpeed: keptJumpSpeed })
    }
    expect(played).toEqual({ events: '1242:2f51b3be', actors: '2f9d7845' })
  })
})

describe('bots and dropped guns (BL-207 rule 8)', () => {
  const interact = buttonMask('interact')
  const keys = buttonMask('weapon1') | buttonMask('weapon2') | buttonMask('weapon3')
  /** A bot whose gun in hand is dry (its pistol is full), with a gun `distance` m from it; `enemyAt` puts the player in its view. */
  const rig = (o: { distance?: number; gun?: Partial<{ weapon: string; mag: number; reserve: number }>; mag?: number; enemy?: boolean; none?: boolean } = {}) => {
    const w = botWorld(arena(), { bots: false })
    const bot = addBot(w, 'B', [50, 0, 47], Math.PI)
    if (!o.enemy) bury(w.state.player)
    bot.mag = o.mag ?? 0
    bot.reserve[0] = 0
    if (!o.none) w.state.guns.push({ id: 1, weapon: 'ak47', mag: 30, reserve: 90, pos: [50 + (o.distance ?? 1), 0, 47], dropTick: 0, ...o.gun })
    return { w, bot, think: () => brain(w.state, w.brains, bot.id, w.map) }
  }
  it('a bot with a dry gun in hand and a usable gun in reach presses interact and no weapon key (neither the dry switch of 8a nor the close-range swap of 8a2); it does not with a round left, for a missile launcher, for a gun with no round, or at 1.3 m, and it never walks to a gun', () => {
    for (const enemy of [false, true]) {
      const f = rig({ enemy }).think()
      expect([f.buttons & interact, f.buttons & keys], `enemy ${enemy}`).toEqual([interact, 0])
      expect(rig({ enemy, none: true }).think().buttons & keys, 'without a gun it switches').toBe(buttonMask('weapon3'))
    }
    for (const [name, o] of [['a round left', { mag: 1 }], ['launcher', { gun: { weapon: 'petrel', mag: 2, reserve: 4 } }], ['empty gun', { gun: { mag: 0, reserve: 0 } }], ['1.3 m', { distance: 1.3 }]] as const) {
      expect(rig(o).think().buttons & interact, name).toBe(0)
    }
    const held = rig()
    held.bot.input.buttons = interact
    expect(held.think().buttons & interact, 'the previous frame held it').toBe(0)
    const near = rig({ distance: 1.3 }).think()
    const none = rig({ none: true }).think()
    expect([near.moveX, near.moveZ, near.yaw]).toEqual([none.moveX, none.moveZ, none.yaw])
  })
})
