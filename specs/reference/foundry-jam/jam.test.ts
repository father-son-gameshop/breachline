// Jam metric on the REAL sim (robot policy, harness rules), read-only. Env: JAM_MAP = a map json path or 'ridgeline'; JAM_PLAN = plan json (Foundry); JAM_SEEDS = '1,2,3'; JAM_TICKS; JAM_OUT = result json (must not exist).
/* eslint-disable */
import fs from 'node:fs'
import { it } from 'vitest'
import { decide, newMem } from './decide-copy'
import { classAt, clearance, coverClasses, laneDist } from './clearlib.mjs'
import { ridgeline } from '../../../src/map/ridgeline'
import { validateMap } from '../../../src/map/map'
import * as stateMod from '../../../src/sim/state'
import * as botsMod from '../../../src/sim/bots'
import * as navMod from '../../../src/sim/nav'
import * as rayMod from '../../../src/sim/raycast'
import * as weaponsMod from '../../../src/sim/weapons'
import * as tuningMod from '../../../src/sim/tuning'
import { step } from '../../../src/sim/step'

const m: any = {
  createState: stateMod.createState, fullReserve: stateMod.fullReserve, buttonMask: stateMod.buttonMask, PLAYER_ID: stateMod.PLAYER_ID,
  createBotBrains: botsMod.createBotBrains, spawnBots: botsMod.spawnBots, thinkAll: botsMod.thinkAll, canSee: botsMod.canSee,
  navOf: navMod.navOf, astar: navMod.astar, snap: navMod.snap, segmentClear: rayMod.segmentClear, GUNS: tuningMod.GUNS, step,
}
const env = process.env
const MAPARG = env.JAM_MAP ?? 'ridgeline'
const SEEDS = (env.JAM_SEEDS ?? '1,2,3').split(',').map(Number)
const TICKS = Number(env.JAM_TICKS ?? 18000)
const OUT = env.JAM_OUT ?? ''
if (!OUT) throw new Error('JAM_OUT required')
const SAMPLE = 10 // ticks
const WIN = 18 // samples = 3 s
const flat = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2])

it(`jam ${MAPARG} seeds ${SEEDS}`, () => {
  if (fs.existsSync(OUT)) throw new Error('JAM_OUT exists')
  const map: any = MAPARG === 'ridgeline' ? ridgeline : validateMap(JSON.parse(fs.readFileSync(MAPARG, 'utf8')))
  const plan: any = env.JAM_PLAN ? JSON.parse(fs.readFileSync(env.JAM_PLAN, 'utf8')) : null
  const clr = plan ? clearance(JSON.parse(fs.readFileSync(MAPARG, 'utf8')), 0) : null
  const cc = clr ? coverClasses(clr) : null
  const ld = clr && cc ? laneDist(clr, cc) : null
  const doorRects: number[][] = plan ? plan.doors.map((d: any) => [d.x0, d.z0, d.x1, d.z1]) : []
  const baffleRects: number[][] = plan ? plan.baffles : []
  const rectDist = (x: number, z: number, r: number[]) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - z, 0, z - r[3]))
  const results: any[] = []
  for (const seed of SEEDS) {
    const picks = Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' }))
    const state = m.createState(map, { mode: 'tdm', difficulty: 'regular', seed, bodyguards: picks })
    const brains = m.createBotBrains(seed)
    m.spawnBots(state, brains, map)
    const P = m.PLAYER_ID
    const mem = newMem(seed)
    const all: any[] = [state.player, ...state.bots]
    const n = all.length
    const idx = new Map<number, number>(all.map((a, i) => [a.id, i]))
    const grp = all.map((a) => (a.id === P ? 'player' : a.guardOf !== null ? 'guard' : a.team === 'A' ? 'ordA' : 'ordB'))
    // sample history per actor: position, alive, wanted-move fraction of the last SAMPLE ticks, fight fraction
    const hist: { x: number; z: number; y: number; alive: boolean; want: number; fight: number }[][] = all.map(() => [])
    const wantAcc = new Float64Array(n)
    const fightAcc = new Float64Array(n)
    const lastSide = new Float64Array(n)
    const triggers = { total: 0, byGrp: {} as any }
    const J: any[] = []
    const eligZone: any = {}
    const jamZone: any = {}
    const laneAt = (x: number, z: number) => (ld ? ld[Math.min(799, Math.max(0, Math.floor(z / 0.125))) * 1120 + Math.min(1119, Math.max(0, Math.floor(x / 0.125)))] : 99)
    const zoneOf = (x: number, z: number, nd: number, nb: number) => (x < 17.25 || x > 122.75 ? 'bay' : nd <= 1.5 ? 'door gap' : nb <= 1.5 ? 'baffle' : x >= 57 && x <= 83 && z >= 25 && z <= 75 ? 'hall' : 'room')
    let elig = 0, aliveSamples = 0, j0 = 0, jam = 0
    const eligBy: any = {}, jamBy: any = {}
    const episodeRun = new Int32Array(n)
    const episodes: any[] = [] // closed runs: [idx, samples, x, z]
    const doorOcc = new Float64Array(doorRects.length)
    const doorMax = new Int32Array(doorRects.length)
    const inDoor: any = { guard: [0, 0], player: [0, 0], ordA: [0, 0], ordB: [0, 0] } // [samples in a door zone, alive samples]
    let heard: any[] = []
    for (let t = 0; t < TICKS; t++) {
      const frames = m.thinkAll(state, brains, map, heard)
      if (t % 6 === 0) {
        const d = decide(m, map, state, mem, 'robot')
        let mask = 0
        for (const [k, v] of Object.entries(d.B)) if (v) mask |= m.buttonMask(k)
        mem.input = { id: P, seq: t, buttons: mask, moveX: d.inp.moveX, moveZ: d.inp.moveZ, yaw: d.inp.yaw, pitch: d.inp.pitch }
      }
      frames[P] = { ...mem.input, seq: t }
      for (let i = 0; i < n; i++) {
        const a = all[i]
        if (!a.alive) continue
        const f = frames[a.id]
        if (f && (f.moveX !== 0 || f.moveZ !== 0)) wantAcc[i]++
        if (i === 0) { if (mem.target >= 0) fightAcc[i]++ }
        else {
          const br = brains.bots[a.id]
          if (br.state === 'ENGAGE') fightAcc[i]++
          if (br.sidestepUntil > lastSide[i]) { triggers.total++; triggers.byGrp[grp[i]] = (triggers.byGrp[grp[i]] ?? 0) + 1 }
          lastSide[i] = br.sidestepUntil
        }
      }
      heard = m.step(state, frames, map)
      if ((t + 1) % SAMPLE === 0) {
        const now = state.tick
        const wantNow = new Array(n)
        for (let i = 0; i < n; i++) {
          const a = all[i]
          hist[i].push({ x: a.pos[0], z: a.pos[2], y: a.pos[1], alive: a.alive, want: wantAcc[i] / SAMPLE, fight: fightAcc[i] / SAMPLE })
          wantAcc[i] = 0
          fightAcc[i] = 0
        }
        const s = hist[0].length - 1
        // door occupancy and bodies in doorways (all alive actors)
        if (doorRects.length) {
          const cnt = new Int32Array(doorRects.length)
          for (let i = 0; i < n; i++) {
            const a = all[i]
            if (!a.alive || a.pos[1] > 2) continue
            inDoor[grp[i]][1]++
            let any = false
            for (let d = 0; d < doorRects.length; d++) if (rectDist(a.pos[0], a.pos[2], doorRects[d]) <= 0.75) { cnt[d]++; any = true }
            if (any) inDoor[grp[i]][0]++
          }
          for (let d = 0; d < doorRects.length; d++) { doorOcc[d] += cnt[d]; if (cnt[d] > doorMax[d]) doorMax[d] = cnt[d] }
        }
        if (s >= WIN) {
          for (let i = 0; i < n; i++) {
            const a = all[i]
            let ok = true, want = 0, fight = 0
            for (let k = s - WIN; k <= s; k++) if (!hist[i][k].alive) { ok = false; break }
            if (!ok) { episodeRun[i] = 0; continue }
            for (let k = s - WIN + 1; k <= s; k++) { want += hist[i][k].want; fight += hist[i][k].fight }
            want /= WIN; fight /= WIN
            aliveSamples++
            if (a.pos[1] > 2) { if (episodeRun[i] > 0) { episodes.push([i, episodeRun[i]]); episodeRun[i] = 0 } continue }
            const goal = want >= 0.8 && fight <= 0.2
            if (!goal) { if (episodeRun[i] > 0) { episodes.push([i, episodeRun[i], hist[i][s].x, hist[i][s].z]); episodeRun[i] = 0 } continue }
            elig++
            eligBy[grp[i]] = (eligBy[grp[i]] ?? 0) + 1
            let nd0 = 1e9, nb0 = 1e9
            if (cc) {
              for (const r of doorRects) nd0 = Math.min(nd0, rectDist(a.pos[0], a.pos[2], r))
              for (const r of baffleRects) nb0 = Math.min(nb0, rectDist(a.pos[0], a.pos[2], r))
              const zk = zoneOf(a.pos[0], a.pos[2], nd0, nb0) + '|' + classAt(cc, a.pos[0], a.pos[2])
              eligZone[zk] = (eligZone[zk] ?? 0) + 1
              const lk = 'lane' + (laneAt(a.pos[0], a.pos[2]) <= 2.5 ? 'near' : 'far')
              eligZone[lk] = (eligZone[lk] ?? 0) + 1
            }
            const moved = Math.hypot(hist[i][s].x - hist[i][s - WIN].x, hist[i][s].z - hist[i][s - WIN].z)
            let hit = false
            if (moved < 1.0) {
              j0++
              const nb: any[] = []
              for (let o = 0; o < n; o++) {
                if (o === i || !all[o].alive) continue
                if (Math.abs(all[o].pos[1] - a.pos[1]) > 1.2) continue
                if (flat(all[o].pos, a.pos) <= 1.5) {
                  const mv = hist[o][s - WIN].alive ? Math.hypot(hist[o][s].x - hist[o][s - WIN].x, hist[o][s].z - hist[o][s - WIN].z) : 99
                  nb.push([grp[o], +flat(all[o].pos, a.pos).toFixed(2), +mv.toFixed(2), o > 0 ? brains.bots[all[o].id].state : 'player'])
                }
              }
              if (nb.length) {
                hit = true
                jam++
                jamBy[grp[i]] = (jamBy[grp[i]] ?? 0) + 1
                let nd = 1e9, nbf = 1e9
                nd = nd0
                nbf = nb0
                if (cc) { const zk = zoneOf(a.pos[0], a.pos[2], nd0, nb0) + '|' + classAt(cc, a.pos[0], a.pos[2]); jamZone[zk] = (jamZone[zk] ?? 0) + 1; const lk = 'lane' + (laneAt(a.pos[0], a.pos[2]) <= 2.5 ? 'near' : 'far'); jamZone[lk] = (jamZone[lk] ?? 0) + 1 }
                const br = i > 0 ? brains.bots[a.id] : null
                J.push({ seed, tick: now, i, g: grp[i], x: +a.pos[0].toFixed(2), z: +a.pos[2].toFixed(2), w: cc ? classAt(cc, a.pos[0], a.pos[2]) : -1, dl: +laneAt(a.pos[0], a.pos[2]).toFixed(2), nd: +nd.toFixed(2), nb: +nbf.toFixed(2), st: br ? br.state : 'player', side: br ? br.sidestepUntil > now : false, moved: +moved.toFixed(2), want: +want.toFixed(2), nbrs: nb })
              }
            }
            if (hit) episodeRun[i]++
            else if (episodeRun[i] > 0) { episodes.push([i, episodeRun[i], hist[i][s].x, hist[i][s].z]); episodeRun[i] = 0 }
          }
        }
        if (hist[0].length > WIN + 2) for (let i = 0; i < n; i++) hist[i].shift()
      }
    }
    for (let i = 0; i < n; i++) if (episodeRun[i] > 0) episodes.push([i, episodeRun[i], all[i].pos[0], all[i].pos[2]])
    const secs = (run: number) => +(3 + (run - 1) * SAMPLE / 60).toFixed(1) // 3 s window plus one sample step per further positive sample
    const longest = episodes.reduce((b, e) => (e[1] > b[1] ? e : b), [0, 0, 0, 0])
    results.push({ seed, ticks: TICKS, actors: n, aliveSamples, elig, j0, jam, eligBy, jamBy, jamShare: elig ? jam / elig : 0, stuckShare: elig ? j0 / elig : 0, longestEpisodeS: secs(longest[1]), longestBy: grp[longest[0]], longestAt: [longest[2], longest[3]], episodes: episodes.map((e) => [grp[e[0]], secs(e[1]), e[2] !== undefined ? +e[2].toFixed(1) : null, e[3] !== undefined ? +e[3].toFixed(1) : null]), triggers, eligZone, jamZone, J, doorOcc: Array.from(doorOcc), doorMax: Array.from(doorMax), inDoor, score: state.score })
    console.log(`seed ${seed}: elig ${elig} jam ${jam} (${((100 * jam) / Math.max(1, elig)).toFixed(2)}%) stuck-any ${j0} longest ${secs(longest[1])} s by ${grp[longest[0]]}, sidestep triggers ${triggers.total}`)
  }
  fs.writeFileSync(OUT, JSON.stringify({ map: MAPARG, seeds: SEEDS, results }))
})
