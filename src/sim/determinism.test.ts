import { afterEach, describe, expect, it, vi } from 'vitest'
import { longshore } from '../map/longshore'
import { saltworks } from '../map/saltworks'
import { botWorld } from '../testing/helpers'
import { thinkAll } from './bots'
import { floorOf } from './selectors'
import { buttonMask, createActor, createState, equip, type SimEvent, type SimState } from './state'
import { step } from './step'

/**
 * 1800 ticks of a scripted match with shooting: sprint, jump, crouch, fire bursts, ADS, reloads and three weapon switches (slot 1 to 2 to 3 to 1, so `slot` and `mags` are replayed),
 * against three test enemies in front of the spawn. The same seed and the same InputFrames must give the same state and events.
 */
function run(seed: number, primary = 'kestrel', armed = false): { state: SimState; events: SimEvent[]; pickupsByTick: SimState['pickups'][]; gunsByTick: SimState['guns'][] } {
  const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed })
  equip(s.player, primary, 'p10', 'hornet')
  const spawn = s.player.pos
  for (let i = 0; i < 3; i++) s.bots.push(createActor(2 + i, 'B', [spawn[0] + (i - 1) * 0.8, spawn[1], spawn[2] - 9], 0))
  if (armed) for (const b of s.bots) equip(b, 'kestrel', 'p10') // a gun to drop (BL-207)
  const events: SimEvent[] = []
  const pickupsByTick: SimState['pickups'][] = []
  const gunsByTick: SimState['guns'][] = []
  for (let t = 0; t < 1800; t++) {
    let buttons = t === 3 ? buttonMask('sprintToggle') : t % 211 === 0 ? buttonMask('jump') : t % 300 === 150 ? buttonMask('crouch') : 0
    if (t % 120 < 50) buttons |= buttonMask('fire')
    if (t % 200 < 90) buttons |= buttonMask('ads')
    if (t % 400 === 399) buttons |= buttonMask('reload')
    if (t >= 700 && t < 705) buttons |= buttonMask('weapon2') // slot 2, then slot 3, then back to slot 1 (BL-90)
    if (t >= 800 && t < 805) buttons |= buttonMask('weapon3')
    if (t >= 900 && t < 905) buttons |= buttonMask('weapon1')
    const moving = t < 20 || t % 500 > 450
    events.push(...step(s, { 1: { id: 1, seq: t, buttons, moveX: moving ? Math.sin(t / 50) : 0, moveZ: moving ? 1 : 0, yaw: 0.15 * Math.sin(t / 90), pitch: -0.05 } }, saltworks))
    pickupsByTick.push(structuredClone(s.pickups))
    gunsByTick.push(structuredClone(s.guns))
  }
  return { state: s, events, pickupsByTick, gunsByTick }
}

afterEach(() => vi.useRealTimers())

describe('determinism (BL-R2, BL-R3)', () => {
  it('same seed and same inputs twice give equal states after 1800 ticks', () => {
    expect(run(7)).toEqual(run(7))
  })
  it('the script really shoots: shots, hits, a kill, reloads, and the gun RNG moves', () => {
    const { state, events } = run(7)
    const types = new Set(events.map((e) => e.type))
    for (const t of ['shot', 'hit', 'kill', 'reload']) expect(types.has(t as SimEvent['type']), t).toBe(true)
    expect(state.rng).not.toBe(7)
  })
  it('the same seed and inputs with Petrel shots give equal states after 1800 ticks', () => {
    const a = run(7, 'petrel')
    expect(a).toEqual(run(7, 'petrel'))
    expect(a.events.filter((e) => e.type === 'explosion' && e.weapon === 'petrel').length).toBeGreaterThan(0) // the script really launches missiles
  })
  it('two runs of a match with the Breaker-12 give the same sim world state', () => {
    const a = run(7, 'breaker12')
    expect(a).toEqual(run(7, 'breaker12'))
    expect(a.events.filter((e) => e.type === 'hit' && e.weapon === 'breaker12').length).toBeGreaterThan(8) // the script really fires pellets
  })
  it('two matches with the same seed and the same inputs have equal pickups arrays at every tick over 1,800 ticks, and the script really drops crates (BL-132)', () => {
    const a = run(7)
    expect(run(7).pickupsByTick).toEqual(a.pickupsByTick)
    expect(a.pickupsByTick.some((p) => p.length > 0)).toBe(true)
  })
  it('two matches with the same seed and inputs have equal guns arrays at every tick over 1,800 ticks', () => {
    const a = run(7, 'kestrel', true)
    expect(run(7, 'kestrel', true).gunsByTick).toEqual(a.gunsByTick)
    expect(a.gunsByTick.some((g) => g.length > 0)).toBe(true) // the script really drops guns
  })
  it('a different seed gives a different state', () => {
    expect(run(7).state).not.toEqual(run(8).state)
    expect(run(7).events).not.toEqual(run(8).events)
  })
  it('bot decisions do not change the gun-spread stream', () => {
    const w = botWorld(saltworks, { seed: 7 })
    const gun0 = w.state.rng
    const brain0 = w.brains.rng
    const before = structuredClone(w.state)
    thinkAll(w.state, w.brains, w.map) // thinking reads the world and changes only the brains
    expect(w.state).toEqual(before)
    expect(w.brains.rng).not.toBe(brain0)
    let heard: SimEvent[] = []
    for (let t = 0; t < 900; t++) {
      const frames = thinkAll(w.state, w.brains, w.map, heard)
      for (const f of Object.values(frames)) f.buttons &= ~buttonMask('fire') // the bots decide, but nobody pulls a trigger
      frames[1] = { ...w.state.player.input, seq: t }
      heard = step(w.state, frames, w.map)
    }
    expect(w.state.rng).toBe(gun0)
  })
  it('a match with a bodyguard replays identically (seed 12: with the bots of BL-178 to BL-182 the bodyguard and the player of seed 11 no longer die in this Saltworks match)', { timeout: 30_000 }, () => {
    const play = () => {
      const w = botWorld(saltworks, { seed: 12, bodyguard: { primary: 'harrier', secondary: 'p10' }, player: (t) => ({ id: 1, seq: t, buttons: t % 90 < 30 ? buttonMask('fire') : 0, moveX: Math.sin(t / 40), moveZ: 1, yaw: 0.3 * Math.sin(t / 70), pitch: 0 }) })
      w.tick(3600)
      return { state: w.state, events: w.events, brains: w.brains }
    }
    const a = play()
    expect(play()).toEqual(a)
    expect(a.state.bots[0]!.guardOf).toBe(1)
    expect(a.state.bots[0]!.deaths + a.state.player.deaths).toBeGreaterThan(0) // the match really fights
  })
  it('a match in which two bots start dry replays identically: the dry switch and the resupply are in the replay (BL-122 item 8, review S2)', { timeout: 30_000 }, () => {
    const play = () => {
      const w = botWorld(saltworks, { seed: 11, player: (t) => ({ id: 1, seq: t, buttons: t % 90 < 30 ? buttonMask('fire') : 0, moveX: Math.sin(t / 40), moveZ: 1, yaw: 0.3 * Math.sin(t / 70), pitch: 0 }) })
      const [switcher, resupplied] = w.state.bots.filter((b) => b.team === 'B')
      switcher!.mag = 0 // no round in hand, a loaded second gun: it switches
      switcher!.reserve = [0, 0, switcher!.reserve[2]]
      resupplied!.mag = 0 // no round anywhere: both reserves are refilled after BOT.resupplyTicks without a shot
      resupplied!.mags = [0, 0, 0]
      resupplied!.reserve = [0, 0, 0]
      const trace: [number, number][] = []
      for (let t = 0; t < 700; t++) {
        w.tick(1)
        trace.push([switcher!.slot, resupplied!.reserve.reduce((a, b) => a + b, 0)])
      }
      return { state: w.state, events: w.events, brains: w.brains, trace }
    }
    const a = play()
    expect(play()).toEqual(a)
    expect(a.trace.some(([slot]) => slot === 2), 'the dry bot switched to its other gun').toBe(true)
    expect(a.trace[0]![1]).toBe(0)
    expect(a.trace.some(([, reserve]) => reserve > 0), 'the dry bot was resupplied').toBe(true)
  })
  it('a Longshore match replays identically', () => {
    const play = () => {
      const w = botWorld(longshore, { seed: 5, player: (t) => ({ id: 1, seq: t, buttons: t % 90 < 30 ? buttonMask('fire') : 0, moveX: Math.sin(t / 40), moveZ: 1, yaw: 0.3 * Math.sin(t / 70), pitch: 0 }) })
      // the upstairs bots start on upper-floor cover points, so a window hold (BL-94) is part of the replay
      const upper = longshore.coverPoints.filter((c) => floorOf(c.pos[1]) >= 2)
      w.state.bots.filter((b) => w.brains.bots[b.id]!.role === 'upstairs').forEach((b, i) => {
        b.pos = [...upper[i * 5]!.pos]
        w.brains.bots[b.id]!.lastPos = [...b.pos]
      })
      w.tick(1800)
      return { state: w.state, events: w.events, brains: w.brains }
    }
    const a = play()
    expect(play()).toEqual(a)
    expect(a.state.bots.length).toBeGreaterThan(0)
    expect(a.events.some((e) => e.type === 'shot')).toBe(true) // the match really fights
    expect(Object.values(a.brains.bots).some((b) => b.holdAt !== null), 'a window hold was replayed').toBe(true)
  }, 30000) // two 8 v 8 runs of 1 800 ticks: about 5 s on a laptop, over vitest's default 5 s
  it('the result does not change when the test clock is faked to a different time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
    const a = run(7)
    vi.setSystemTime(new Date('2041-06-06T12:34:56Z'))
    expect(run(7)).toEqual(a)
  })
})
