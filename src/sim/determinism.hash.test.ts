import { describe, expect, it } from 'vitest'
import { longshore } from '../map/longshore'
import type { MapData } from '../map/map'
import { saltworks } from '../map/saltworks'
import { createBotBrains, spawnBots, thinkAll } from './bots'
import { type SimEvent, buttonMask, createState, emptyFrame } from './state'
import { step } from './step'

/**
 * BL-135 rule 6: the recorded event stream. A 3,600-tick TDM match on Longshore (8 v 8) and on Saltworks (6 v 6), seed 1, regular, the player idle,
 * played with no bodyguard and with the default bodyguard (Kestrel and P-10). The four pairs of values below were recorded on the code of commit
 * 11bd040, before the spatial index, and must stay the same: the grid, the heap and every later change give identical results.
 * The test uses no helper that later work changes: only `createState`, `spawnBots`, `thinkAll` and `step`.
 */
const TICKS = 3600

/** FNV-1a (32 bit) over a string, as 8 hex digits. */
function fnv(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

function play(map: MapData, guard: boolean): { events: string; actors: string } {
  const bodyguard = guard ? { primary: 'kestrel', secondary: 'p10' } : null
  const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1, bodyguard })
  const brains = createBotBrains(1)
  spawnBots(state, brains, map)
  const idle = emptyFrame(state.player.id, state.player.yaw)
  let heard: SimEvent[] = []
  const events: SimEvent[] = []
  for (let t = 0; t < TICKS; t++) {
    const frames = thinkAll(state, brains, map, heard)
    frames[state.player.id] = { ...idle, seq: state.tick }
    heard = step(state, frames, map)
    events.push(...heard)
  }
  const actors = [state.player, ...state.bots].map((a) => [a.id, a.pos, a.hp, a.alive])
  return { events: `${events.length}:${fnv(JSON.stringify(events))}`, actors: fnv(JSON.stringify(actors)) }
}

/**
 * Fix-1 (review 1 sim SHOULD 3): the same recording with a PLAYER who plays: he walks, sprints, fires the Kestrel, switches to the P-10 and fires it, then
 * switches to a Petrel (slot 2) and fires it once, 1,200 ticks with the bots thinking. The values were recorded on the code of 11bd040 by running this very
 * script there. The ONLY allowed difference between 11bd040 and now is the `radius` field the `explosion` event carries since BL-55 rule 7, so that key is
 * stripped from every event before hashing, in both worlds. Any other difference is a regression, not a new expected value.
 */
const PLAYER_TICKS = 1200
function playPlayer(map: MapData): { events: string; actors: string; shots: string } {
  const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1, loadout: { primary: 'kestrel', secondary: 'p10', primary2: 'petrel' } })
  const brains = createBotBrains(1)
  spawnBots(state, brains, map)
  let heard: SimEvent[] = []
  const events: SimEvent[] = []
  for (let t = 0; t < PLAYER_TICKS; t++) {
    let buttons = t === 3 ? buttonMask('sprintToggle') : t % 211 === 0 ? buttonMask('jump') : 0
    if (t >= 20 && t < 140 && t % 40 < 25) buttons |= buttonMask('fire') // Kestrel bursts
    if (t >= 200 && t < 205) buttons |= buttonMask('weapon3') // the P-10
    if (t >= 210 && t < 330 && t % 30 < 3) buttons |= buttonMask('fire')
    if (t >= 400 && t < 405) buttons |= buttonMask('weapon2') // the Petrel
    if (t >= 420 && t < 470) buttons |= buttonMask('fire') // one missile (the next is 200 ticks later)
    if (t >= 700 && t < 705) buttons |= buttonMask('weapon1')
    if (t >= 720 && t < 800 && t % 40 < 20) buttons |= buttonMask('fire')
    const walking = t < 160 || (t >= 300 && t < 600)
    const frames = thinkAll(state, brains, map, heard)
    frames[state.player.id] = { id: state.player.id, seq: t, buttons, moveX: walking ? Math.sin(t / 50) : 0, moveZ: walking ? 1 : 0, yaw: 0.15 * Math.sin(t / 90), pitch: -0.05 }
    heard = step(state, frames, map)
    events.push(...heard)
  }
  const stripped = events.map((e) => {
    const { radius: _radius, ...rest } = e as SimEvent & { radius?: number }
    return rest
  })
  const actors = [state.player, ...state.bots].map((a) => [a.id, a.pos, a.hp, a.alive])
  const shots: Record<string, number> = {} // the player's own shots by gun: the script really fires all three
  for (const e of events) if (e.type === 'shot' && e.actorId === state.player.id) shots[e.weapon ?? '?'] = (shots[e.weapon ?? '?'] ?? 0) + 1
  return { events: `${events.length}:${fnv(JSON.stringify(stripped))}`, actors: fnv(JSON.stringify(actors)), shots: JSON.stringify(shots) }
}

// Re-recorded 2026-12-22 (owner: "All maps", smarter enemy bots, BL-177): the old six values were recorded at 11bd040 and held at 78f5781; these were recorded on the src of 81cf69a
// Re-recorded 2026-12-24 (owner: "Yes, build this table", gun balance, BL-176): the six values held at 17acb11 (the enemy-bots re-record); these were recorded on the src of df653e8
// Re-recorded 2026-12-29 (owner: "jump on boxes or walls", BL-7, jump speed 6.32 -> 7.1; a stuck bot and this script's player jump): the values held with 6.32; these were recorded on the src of bcd2683.
// The Saltworks player now reaches its Petrel shot too.
const RECORDED_PLAYER = {
  longshore: { events: '408:2330b6ac', actors: '6f01f65d', shots: '{"kestrel":23,"p10":3,"petrel":1}' },
  saltworks: { events: '698:6277ea70', actors: '3df8f73f', shots: '{"kestrel":23,"p10":3,"petrel":1}' },
}

const RECORDED = {
  longshoreNone: { events: '893:eb8b6b10', actors: '59bfa7df' },
  longshoreGuard: { events: '1221:2021e6fc', actors: 'f5af13c8' },
  saltworksNone: { events: '1157:60cd3bbd', actors: '5e4e7ada' },
  saltworksGuard: { events: '947:20a32ef1', actors: '22db7228' },
}

describe('the recorded event-stream hash (BL-135 rule 6, recorded at 11bd040)', () => {
  it('Longshore 8 v 8, seed 1, 3,600 ticks, no bodyguard', { timeout: 60_000 }, () => {
    expect(play(longshore, false)).toEqual(RECORDED.longshoreNone)
  })
  it('Longshore 8 v 8, seed 1, 3,600 ticks, default bodyguard (Kestrel, P-10)', { timeout: 60_000 }, () => {
    expect(play(longshore, true)).toEqual(RECORDED.longshoreGuard)
  })
  it('Saltworks 6 v 6, seed 1, 3,600 ticks, no bodyguard', { timeout: 60_000 }, () => {
    expect(play(saltworks, false)).toEqual(RECORDED.saltworksNone)
  })
  it('Saltworks 6 v 6, seed 1, 3,600 ticks, default bodyguard (Kestrel, P-10)', { timeout: 60_000 }, () => {
    expect(play(saltworks, true)).toEqual(RECORDED.saltworksGuard)
  })
})

describe('the recorded event-stream hash with a playing player (fix-1, recorded at 11bd040, `radius` stripped)', () => {
  it('Longshore: the player walks, sprints, fires the Kestrel and the P-10 and one Petrel, 1,200 ticks', { timeout: 60_000 }, () => {
    expect(playPlayer(longshore)).toEqual(RECORDED_PLAYER.longshore)
  })
  it('Saltworks: the same script', { timeout: 60_000 }, () => {
    expect(playPlayer(saltworks)).toEqual(RECORDED_PLAYER.saltworks)
  })
  it('the script really fires the Petrel once and shoots the Kestrel and the P-10', { timeout: 60_000 }, () => {
    for (const map of [longshore, saltworks]) {
      const shots = JSON.parse(playPlayer(map).shots) as Record<string, number>
      expect(shots.petrel).toBe(1)
      expect(shots.kestrel).toBeGreaterThan(5)
      expect(shots.p10).toBeGreaterThan(2)
    }
  })
})
