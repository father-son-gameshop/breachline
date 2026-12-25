// Wall-clock budgets: gated by BREACHLINE_PERF (npm run test:perf) and meant to run alone, so a loaded machine does not fail the normal suite (fix-1: review 1 sim SHOULD 2 declined, they are already gated).
import { describe, expect, it } from 'vitest'
import { foundry } from '../map/foundry'
import { longshore } from '../map/longshore'
import type { MapData, Vec3 } from '../map/map'
import { ridgeline } from '../map/ridgeline'
import { createBotBrains, spawnBots, thinkAll } from './bots'
import { guardSpots } from './guards'
import { chooseSpawn } from './match'
import { stepMovement } from './movement'
import { astar, distancesFrom, navOf, snap } from './nav'
import { type SimEvent, type SimState, allActors, createState, emptyFrame, random } from './state'
import { step } from './step'
import { MATCH, ticks } from './tuning'

/**
 * BL-135 rule 6: the sim budgets at 45 actors on Ridgeline. Timing depends on the machine, so this file runs only with BREACHLINE_PERF set
 * (`npm run test:perf`, or `BREACHLINE_PERF=1 npx vitest run src/sim/perf.test.ts`); `npm test` and CI skip it. It prints the measured numbers and asserts
 * a loose ceiling of 2 times each budget. The 1 times budgets are checked by hand on the reference machine (Apple M2 Max, Node 22) from the printed numbers.
 * PERF_TICKS shortens the long match (default 36,000 ticks, the 10-minute match of the spec).
 */
const PERF = Boolean(process.env.BREACHLINE_PERF)
const LONG_TICKS = Number(process.env.PERF_TICKS ?? 36_000)
const now = (): number => performance.now()
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
const percentile = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!
const say = (label: string, value: string): void => console.log(`PERF ${label}: ${value}`)

/** A seeded match: createState, spawnBots and a loop of `thinkAll` plus `step` with the player idle, as in the measure (the default bodyguard picks, regular, seed 1). */
function match(map: MapData) {
  const seed = 1
  const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed, bodyguard: { primary: 'kestrel', secondary: 'p10' } })
  const brains = createBotBrains(seed)
  spawnBots(state, brains, map)
  const idle = emptyFrame(state.player.id, state.player.yaw)
  let heard: SimEvent[] = []
  return {
    state,
    brains,
    /** One tick; returns its wall time in ms. */
    tick(): number {
      const t0 = now()
      const frames = thinkAll(state, brains, map, heard)
      frames[state.player.id] = { ...idle, seq: state.tick }
      heard = step(state, frames, map)
      return now() - t0
    },
  }
}

const point = (map: MapData, r: () => number): Vec3 => {
  const w = map.waypoints[Math.floor(r() * map.waypoints.length)]!.pos
  return [w[0] + (r() - 0.5) * 8, w[1], w[2] + (r() - 0.5) * 8]
}

describe.skipIf(!PERF)('sim budgets at 45 actors on Ridgeline (BL-135, tagged BREACHLINE_PERF)', () => {
  const r = ((): (() => number) => {
    const h = { rng: 99 }
    return () => random(h)
  })()

  it('match start (createState, spawnBots, the cover snaps) takes at most 2 s, 1 s is the budget', () => {
    const t0 = now()
    const m = match(ridgeline) // the first call in this process: the grids and the cover snaps are built here
    const ms = now() - t0
    say('match start (cold)', `${ms.toFixed(1)} ms`)
    expect(allActors(m.state)).toHaveLength(45)
    expect(ms).toBeLessThan(2000)
  })

  it('snap, A* and Dijkstra take at most 2 ms mean over 1,000 random queries (1 ms is the budget; p99 at most 2 ms is the budget)', () => {
    const nav = navOf(ridgeline)
    const time = (f: () => void): number[] => Array.from({ length: 1000 }, () => (t0 => (f(), now() - t0))(now()))
    const snaps = time(() => snap(ridgeline, point(ridgeline, r)))
    const paths = time(() => astar(nav, Math.floor(r() * nav.pos.length), Math.floor(r() * nav.pos.length)))
    const dijkstras = time(() => distancesFrom(nav, Math.floor(r() * nav.pos.length)))
    for (const [name, xs] of [['snap', snaps], ['astar', paths], ['distancesFrom', dijkstras]] as const) {
      say(name, `mean ${mean(xs).toFixed(3)} ms, p99 ${percentile(xs, 0.99).toFixed(3)} ms, max ${Math.max(...xs).toFixed(3)} ms`)
      expect(mean(xs), name).toBeLessThan(2)
    }
  })

  it('chooseSpawn takes at most 0.8 ms (0.4 ms is the budget) and stepMovement at most 30 microseconds an actor (15 is the budget) in a running 45-actor match', () => {
    const m = match(ridgeline)
    for (let i = 0; i < 300; i++) m.tick() // warm up and spread the actors
    const dead = m.state.bots.filter((b) => b.team === 'B')
    const spawn = Array.from({ length: 400 }, (_, i) => (t0 => (chooseSpawn(m.state, dead[i % dead.length]!, ridgeline), now() - t0))(now()))
    say('chooseSpawn', `mean ${mean(spawn).toFixed(3)} ms, p99 ${percentile(spawn, 0.99).toFixed(3)} ms`)
    expect(mean(spawn)).toBeLessThan(0.8)
    const everyone = allActors(m.state)
    const walk = { ...emptyFrame(1, 0), moveZ: 1 }
    const moves: number[] = []
    for (let round = 0; round < 200; round++) {
      for (const a of everyone) {
        const frame = { ...walk, id: a.id, yaw: a.yaw + 0.01 * round }
        const t0 = now()
        stepMovement(a, frame, everyone, ridgeline)
        moves.push(now() - t0)
      }
    }
    say('stepMovement', `mean ${(mean(moves) * 1000).toFixed(1)} us an actor, p99 ${(percentile(moves, 0.99) * 1000).toFixed(1)} us`)
    expect(mean(moves) * 1000).toBeLessThan(30)
  })

  it('a tick in which 20 actors respawn takes at most 24 ms (12 ms is the budget)', () => {
    const m = match(ridgeline)
    for (let i = 0; i < 300; i++) m.tick()
    const team = m.state.bots.filter((b) => b.team === 'B')
    for (const b of team) {
      b.alive = false
      b.hp = 0
      b.deathTick = m.state.tick
    }
    const spent: number[] = []
    for (let i = 0; i <= ticks(MATCH.respawn) + 1; i++) spent.push(m.tick())
    const worst = Math.max(...spent)
    say('20-actor respawn tick', `${worst.toFixed(2)} ms (mean of the other ticks ${mean(spent.filter((x) => x !== worst)).toFixed(2)} ms)`)
    expect(team.every((b) => b.alive)).toBe(true)
    expect(worst).toBeLessThan(24)
  })

  it('guardSpots stays under 3 ms and a tick in which the player and five bodyguards respawn stays under 24 ms (2 times 1.5 ms and 12 ms)', () => {
    const m = match(ridgeline)
    for (let i = 0; i < 300; i++) m.tick()
    const spots = Array.from({ length: 400 }, () => (t0 => (guardSpots(ridgeline, m.state.player), now() - t0))(now()))
    say('guardSpots', `mean ${mean(spots).toFixed(3)} ms, p99 ${percentile(spots, 0.99).toFixed(3)} ms`)
    expect(mean(spots)).toBeLessThan(3)
    const six = [m.state.player, ...m.state.bots.slice(0, 5)]
    for (const a of six) {
      a.alive = false
      a.hp = 0
      a.deathTick = m.state.tick
    }
    const spent: number[] = []
    for (let i = 0; i <= ticks(MATCH.respawn) + 1; i++) spent.push(m.tick())
    const worst = Math.max(...spent)
    say('player and five bodyguards respawn tick', `${worst.toFixed(2)} ms`)
    expect(six.every((a) => a.alive)).toBe(true)
    expect(worst).toBeLessThan(24)
  })

  it('Longshore 8 v 8 mean tick is at most 2 times 0.9 ms', { timeout: 120_000 }, () => {
    const m = match(longshore)
    const spent = Array.from({ length: 3600 }, () => m.tick())
    say('Longshore 8 v 8 tick', `mean ${mean(spent).toFixed(3)} ms, p99 ${percentile(spent, 0.99).toFixed(3)} ms, max ${Math.max(...spent).toFixed(3)} ms`)
    expect(mean(spent)).toBeLessThan(1.8)
  })

  it('the five animals add at most 0.3 ms a tick (mean) to the 45-actor match with the Raker hunting beside the player (BL-148 rule 13; 0.1 ms is expected)', { timeout: 300_000 }, () => {
    const ticksRun = Math.min(LONG_TICKS, 12_000)
    const bare = match({ ...ridgeline, animals: [], animalZone: undefined, roamers: [] } as MapData)
    const full = match(ridgeline)
    const raker = full.state.animals[4]!
    raker.pos = [full.state.player.pos[0] + 8, 0, full.state.player.pos[2]] // among team A's start: it locks and scratches from tick 30
    const [a, b]: number[][] = [[], []]
    for (let i = 0; i < ticksRun; i++) {
      a.push(bare.tick())
      b.push(full.tick())
    }
    const extra = mean(b) - mean(a)
    say('five animals, extra per tick', `${extra.toFixed(3)} ms (bare ${mean(a).toFixed(3)} ms, with animals ${mean(b).toFixed(3)} ms over ${ticksRun} ticks; the Raker ends with target ${String(raker.targetId)}, nextScratchTick ${raker.nextScratchTick})`)
    expect(extra).toBeLessThan(0.3)
  })

  it('a 50 m grenade blast with 45 actors and 5 animals on Ridgeline adds at most 3 ms to its tick (BL-55, BL-134 rule 10)', () => {
    const m = match(ridgeline)
    for (let i = 0; i < 600; i++) m.tick()
    const base = mean(Array.from({ length: 120 }, () => m.tick()))
    const player = m.state.player
    expect(player.alive).toBe(true)
    const foes = m.state.bots.filter((b) => b.team === 'B')
    foes.forEach((b, i) => {
      b.pos = [player.pos[0] + 6 * Math.cos(i), player.pos[1], player.pos[2] + 6 * Math.sin(i)] // the worst case: all 20 enemies in the open beside the thrower
      b.vel = [0, 0, 0]
    })
    player.grenadeFuse = 1 // explodes in hand at the eye in the next tick (BL-55 rule 3)
    const blastTick = m.tick()
    const boom = m.state.events.filter((e) => e.type === 'explosion' && e.weapon === 'frag')
    say('50 m blast tick', `${blastTick.toFixed(3)} ms against a mean tick of ${base.toFixed(3)} ms: adds ${(blastTick - base).toFixed(3)} ms (${m.state.events.filter((e) => e.type === 'hit' && e.weapon === 'frag').length} frag hits, ${foes.filter((b) => !b.alive).length} of ${foes.length} enemies dead)`)
    expect(boom).toHaveLength(1)
    expect(foes.some((b) => !b.alive)).toBe(true)
    expect(blastTick - base).toBeLessThan(3)
  })

  it('the Ridgeline 45-actor tick (a seeded match) has a mean under 6 ms, a p99 under 12 ms and a max under 24 ms (3, 6 and 12 ms are the budgets)', { timeout: 900_000 }, () => {
    const m = match(ridgeline)
    const spent: number[] = []
    for (let i = 0; i < LONG_TICKS; i++) spent.push(m.tick())
    const sorted = [...spent].sort((a, b) => a - b)
    say('Ridgeline 45-actor tick', `mean ${mean(spent).toFixed(3)} ms, p99 ${percentile(spent, 0.99).toFixed(3)} ms, max ${sorted.at(-1)!.toFixed(3)} ms over ${LONG_TICKS} ticks (kills ${m.state.score.A + m.state.score.B})`)
    expect(mean(spent)).toBeLessThan(6)
    expect(percentile(spent, 0.99)).toBeLessThan(12)
    expect(sorted.at(-1)!).toBeLessThan(24)
    const s: SimState = m.state
    expect(allActors(s)).toHaveLength(45)
  })
})

describe.skipIf(!PERF)('sim budgets at 45 actors on Foundry (BL-187 rule 7, BL-189 rule 2, tagged BREACHLINE_PERF)', () => {
  const r = ((): (() => number) => {
    const h = { rng: 99 }
    return () => random(h)
  })()

  it('match start takes at most 2 s, 1 s is the budget', () => {
    const t0 = now()
    const m = match(foundry)
    const ms = now() - t0
    say('Foundry match start (cold)', `${ms.toFixed(1)} ms`)
    expect(allActors(m.state)).toHaveLength(45)
    expect(ms).toBeLessThan(2000)
  })

  it('snap, A* and Dijkstra take at most 2 ms mean over 1,000 random queries after a warm-up of 200 (1 ms is a goal that is reported)', () => {
    const nav = navOf(foundry)
    const time = (f: () => void): number[] => Array.from({ length: 1000 }, () => (t0 => (f(), now() - t0))(now()))
    const kinds = [
      ['snap', () => snap(foundry, point(foundry, r))],
      ['astar', () => astar(nav, Math.floor(r() * nav.pos.length), Math.floor(r() * nav.pos.length))],
      ['distancesFrom', () => distancesFrom(nav, Math.floor(r() * nav.pos.length))],
    ] as const
    for (const [name, f] of kinds) {
      for (let i = 0; i < 200; i++) f() // the warm-up of BL-187 rule 7: the first queries of a process are cold
      const xs = time(f)
      say(`Foundry ${name}`, `mean ${mean(xs).toFixed(3)} ms, p99 ${percentile(xs, 0.99).toFixed(3)} ms, max ${Math.max(...xs).toFixed(3)} ms`)
      expect(mean(xs), name).toBeLessThan(2)
    }
  })

  it('chooseSpawn takes at most 0.8 ms (0.4 ms is the budget) and a tick in which 20 actors respawn takes at most 24 ms (12 ms is the budget)', () => {
    const m = match(foundry)
    for (let i = 0; i < 300; i++) m.tick()
    const team = m.state.bots.filter((b) => b.team === 'B')
    const spawn = Array.from({ length: 400 }, (_, i) => (t0 => (chooseSpawn(m.state, team[i % team.length]!, foundry), now() - t0))(now()))
    say('Foundry chooseSpawn', `mean ${mean(spawn).toFixed(3)} ms, p99 ${percentile(spawn, 0.99).toFixed(3)} ms`)
    expect(mean(spawn)).toBeLessThan(0.8)
    for (const b of team) {
      b.alive = false
      b.hp = 0
      b.deathTick = m.state.tick
    }
    const spent: number[] = []
    for (let i = 0; i <= ticks(MATCH.respawn) + 1; i++) spent.push(m.tick())
    const worst = Math.max(...spent)
    say('Foundry 20-actor respawn tick', `${worst.toFixed(2)} ms (mean of the other ticks ${mean(spent.filter((x) => x !== worst)).toFixed(2)} ms)`)
    expect(team.every((b) => b.alive)).toBe(true)
    expect(worst).toBeLessThan(24)
  })

  it('the Foundry 45-actor tick (a seeded match) has a mean under 6 ms, a p99 under 12 ms and a max under 24 ms (3, 6 and 12 ms are the budgets)', { timeout: 900_000 }, () => {
    const m = match(foundry)
    const n = Math.min(LONG_TICKS, 12_000)
    const spent: number[] = []
    for (let i = 0; i < n; i++) spent.push(m.tick())
    const sorted = [...spent].sort((a, b) => a - b)
    say('Foundry 45-actor tick', `mean ${mean(spent).toFixed(3)} ms, p99 ${percentile(spent, 0.99).toFixed(3)} ms, max ${sorted.at(-1)!.toFixed(3)} ms over ${n} ticks (kills ${m.state.score.A + m.state.score.B})`)
    expect(mean(spent)).toBeLessThan(6)
    expect(percentile(spent, 0.99)).toBeLessThan(12)
    expect(sorted.at(-1)!).toBeLessThan(24)
    expect(allActors(m.state)).toHaveLength(45)
  })
})
