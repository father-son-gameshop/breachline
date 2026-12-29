// Jam metric on the REAL sim (BL-185 rule 14.3): a scripted robot player, 5 bodyguards and the other bots run for a fixed number of ticks, and the share of
// the bot-samples that stood jammed (stuck within 1.5 m of another soldier) is counted. Test-only; nothing in src/sim changes. Reference: specs/reference/foundry-jam/.
import type { MapData } from '../map/map'
import { astar, navOf, snap } from '../sim/nav'
import { segmentClear } from '../sim/raycast'
import { step } from '../sim/step'
import { PLAYER_ID, buttonMask, createState, fullReserve } from '../sim/state'
import { spawnBots, thinkAll, createBotBrains } from '../sim/bots'
import { GUNS } from '../sim/tuning'
import { decide, newMem } from './decide-copy'

const SAMPLE = 10 // ticks per sample
const WIN = 18 // samples = 3 s
const flat = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!)

export interface JamResult {
  seed: number
  elig: number // eligible bot-samples
  jam: number // jammed ones
  longestEpisodeS: number
}

/** The jam harness of the report (section 0), one match per seed: 45 actors, `ticks` ticks (18,000 = 300 s), one sample every 10 ticks. */
export function jamRun(map: MapData, seeds: number[], ticks = 18000): JamResult[] {
  const m = { fullReserve, navOf, astar, snap, segmentClear, GUNS }
  return seeds.map((seed) => {
    const picks = Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' }))
    const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed, bodyguards: picks } as Parameters<typeof createState>[1])
    const brains = createBotBrains(seed)
    spawnBots(state, brains, map)
    const mem = newMem(seed)
    const all = [state.player, ...state.bots]
    const n = all.length
    // sample history per actor: position, alive, wanted-move fraction of the last SAMPLE ticks, fight fraction
    const hist: { x: number; z: number; alive: boolean; want: number; fight: number }[][] = all.map(() => [])
    const wantAcc = new Float64Array(n)
    const fightAcc = new Float64Array(n)
    const episodeRun = new Int32Array(n)
    let elig = 0
    let jam = 0
    let longestRun = 0
    const close = (i: number) => {
      if (episodeRun[i]! > longestRun) longestRun = episodeRun[i]!
      episodeRun[i] = 0
    }
    let heard: ReturnType<typeof step> = []
    for (let t = 0; t < ticks; t++) {
      const frames = thinkAll(state, brains, map, heard)
      if (t % 6 === 0) {
        const d = decide(m, map, state, mem, 'robot')
        let mask = 0
        for (const [k, v] of Object.entries(d.B)) if (v) mask |= buttonMask(k as Parameters<typeof buttonMask>[0])
        mem.input = { id: PLAYER_ID, seq: t, buttons: mask, moveX: d.inp.moveX, moveZ: d.inp.moveZ, yaw: d.inp.yaw, pitch: d.inp.pitch }
      }
      frames[PLAYER_ID] = { ...mem.input, seq: t }
      for (let i = 0; i < n; i++) {
        const a = all[i]!
        if (!a.alive) continue
        const f = frames[a.id]
        if (f && (f.moveX !== 0 || f.moveZ !== 0)) wantAcc[i]!++
        if (i === 0) {
          if (mem.target >= 0) fightAcc[i]!++
        } else if (brains.bots[a.id]!.state === 'ENGAGE') fightAcc[i]!++
      }
      heard = step(state, frames, map)
      if ((t + 1) % SAMPLE !== 0) continue
      for (let i = 0; i < n; i++) {
        const a = all[i]!
        hist[i]!.push({ x: a.pos[0], z: a.pos[2], alive: a.alive, want: wantAcc[i]! / SAMPLE, fight: fightAcc[i]! / SAMPLE })
        wantAcc[i] = 0
        fightAcc[i] = 0
      }
      const s = hist[0]!.length - 1
      if (s >= WIN) {
        for (let i = 0; i < n; i++) {
          const a = all[i]!
          const h = hist[i]!
          let ok = true
          let want = 0
          let fight = 0
          for (let k = s - WIN; k <= s; k++) if (!h[k]!.alive) { ok = false; break }
          if (!ok) { episodeRun[i] = 0; continue }
          for (let k = s - WIN + 1; k <= s; k++) { want += h[k]!.want; fight += h[k]!.fight }
          want /= WIN
          fight /= WIN
          if (a.pos[1] > 2) { close(i); continue } // only the ground floor is eligible
          if (!(want >= 0.8 && fight <= 0.2)) { close(i); continue }
          elig++
          const moved = Math.hypot(h[s]!.x - h[s - WIN]!.x, h[s]!.z - h[s - WIN]!.z)
          const hit = moved < 1.0 && all.some((o, k) => k !== i && o.alive && Math.abs(o.pos[1] - a.pos[1]) <= 1.2 && flat(o.pos, a.pos) <= 1.5)
          if (hit) { jam++; episodeRun[i]!++ } else close(i)
        }
      }
      if (hist[0]!.length > WIN + 2) for (let i = 0; i < n; i++) hist[i]!.shift()
    }
    for (let i = 0; i < n; i++) close(i)
    return { seed, elig, jam, longestEpisodeS: longestRun ? +(3 + ((longestRun - 1) * SAMPLE) / 60).toFixed(1) : 3 }
  })
}

/** Pooled jam share (jammed over eligible bot-samples, in percent) and the longest episode (s) of a set of matches. */
export function jamSummary(rs: JamResult[]): { sharePct: number; longestS: number } {
  const elig = rs.reduce((s, r) => s + r.elig, 0)
  const jam = rs.reduce((s, r) => s + r.jam, 0)
  return { sharePct: (100 * jam) / Math.max(1, elig), longestS: Math.max(...rs.map((r) => r.longestEpisodeS)) }
}
