// smartbots2: pooled metrics of the ORDINARY bots (team B and the non-guard bots of team A) from the result files of one or more variants.
// usage: node ord.mjs <map> <policy> <minSeed> <maxSeed> label=dir [label=dir ...]      (first variant is the reference)
import fs from 'node:fs'
const [, , map, policy, lo, hi, ...vars] = process.argv
const NAMES = ['0-10', '10-20', '20-30', '30-45', '45-60', '60+']
const ORD = ['ordA', 'B']
const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN)
const pct = (a, q) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : NaN)
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-')
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-')

export function load(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${map}-${policy}-`) && f.endsWith('.json') && !f.startsWith('proto'))
  const rs = []
  for (const f of files) {
    const seed = Number(f.replace(`${map}-${policy}-`, '').replace('.json', ''))
    if (seed >= Number(lo) && seed <= Number(hi)) rs.push(JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8')))
  }
  return rs
}

export function summarize(rs) {
  const n = rs.length
  const acc = NAMES.map(() => [0, 0])
  const kd = NAMES.map(() => 0)
  const G = {}
  const fsd = []
  const fsdp = []
  let minutes = 0
  let ms = 0
  let kA = 0, kB = 0, dA = 0, dB = 0, pDeaths = 0, pHits = 0, pDmg = 0, pKills = 0
  const states = {}
  let dry = [0, 0]
  const holds = []
  let seekRuns = 0
  const seekDurs = []
  const seekLong = []
  const chains = []
  const near = { onsets: 0, qualified: 0, windows: [], nearTicks: 0, nearLosTicks: 0, minD: 1e9 }
  for (const r of rs) {
    minutes += r.ticks / 3600
    ms += r.ms.perTick
    kA += r.teamKills.A; kB += r.teamKills.B; dA += r.teamDeaths.A; dB += r.teamDeaths.B
    pDeaths += r.G.player?.deaths ?? 0
    pKills += r.G.player?.kills ?? 0
    pHits += r.nPlayerHits
    pDmg += r.playerDmg
    for (const g of ORD) {
      for (const [k, [s, h]] of Object.entries(r.ACC[g] ?? {})) { acc[k][0] += s; acc[k][1] += h }
      for (const [k, [c]] of Object.entries(r.KILLD?.[g] ?? {})) kd[k] += c
      const x = (G[g] ??= { shots: 0, shotsHit: 0, hits: 0, kills: 0, deaths: 0, dmg: 0 })
      for (const k of Object.keys(x)) x[k] += r.G[g]?.[k] ?? 0
      for (const [s, c] of Object.entries(r.STATE_G?.[g] ?? {})) states[s] = (states[s] ?? 0) + c
      fsd.push(...(r.FSD?.[g] ?? []))
      fsdp.push(...(r.FSDP?.[g] ?? []))
    }
    if (r.DRY) { dry[0] += r.DRY.n; dry[1] += r.DRY.dry }
    for (const h of r.HOLDS ?? []) holds.push(h)
    if (r.SEEKS) { seekRuns += r.SEEKS.runs; seekDurs.push(...r.SEEKS.durs); seekLong.push(...r.SEEKS.long) }
    if (r.SEEKS?.list) {
      const byBot = {}
      for (const x of r.SEEKS.list) (byBot[x[0]] ??= []).push(x)
      for (const l of Object.values(byBot)) {
        l.sort((a, b) => a[1] - b[1])
        let cur = null
        for (const x of l) {
          if (cur && x[1] - cur.end <= 3) { cur.end = x[2]; cur.moved += x[3]; cur.n++ } else { if (cur) chains.push(cur); cur = { start: x[1], end: x[2], moved: x[3], n: 1, upper: x[4] } }
        }
        if (cur) chains.push(cur)
      }
    }
    if (r.NEAR) {
      near.onsets += r.NEAR.onsets; near.qualified += r.NEAR.qualified; near.windows.push(...r.NEAR.windows.filter((w) => (w.kind ?? 'q20') === 'q20'))
      near.nearTicks += r.NEAR.nearTicks; near.nearLosTicks += r.NEAR.nearLosTicks; near.minD = Math.min(near.minD, r.NEAR.minD)
    }
  }
  const shots = acc.reduce((a, r) => a + r[0], 0)
  const hits = acc.reduce((a, r) => a + r[1], 0)
  const far = acc.slice(3).reduce((a, r) => a + r[0], 0)
  const farHit = acc.slice(3).reduce((a, r) => a + r[1], 0)
  const sTot = Object.values(states).reduce((a, b) => a + b, 0)
  const ordTicks = sTot
  const holdsEngage = holds.filter((h) => !h.upper && (h.states.ENGAGE ?? 0) >= 0.5 * h.dur)
  return {
    n, acc, kd, shots, hits, far, farHit, G, fsd, fsdp, ms: ms / n, killsMin: (kA + kB) / minutes, kA, kB, dA, dB, pDeaths, pKills, pHits, pDmg, minutes, states, sTot, dry, holds, holdsEngage,
    seekRuns, seekDurs, seekLong, chains, near, ordTicks,
  }
}

if (process.argv[1].endsWith('ord.mjs')) {
  const S = vars.map((v) => { const [label, dir] = v.split('='); return [label, summarize(load(dir))] })
  const row = (name, f) => console.log(`| ${name} | ${S.map(([, s]) => f(s)).join(' | ')} |`)
  console.log(`| metric (${map}, ${policy}, seeds ${lo}-${hi}) | ${S.map(([l, s]) => `${l} (n=${s.n})`).join(' | ')} |`)
  console.log(`|---|${S.map(() => '---').join('|')}|`)
  row('ordinary shots a match', (s) => Math.round(s.shots / s.n))
  row('ordinary accuracy (shots with a hit / shots), %', (s) => f1((100 * s.hits) / s.shots))
  NAMES.forEach((nm, i) => row(`  accuracy ${nm} m, % (shots a match)`, (s) => (s.acc[i][0] ? `${f1((100 * s.acc[i][1]) / s.acc[i][0])} (${Math.round(s.acc[i][0] / s.n)})` : '-')))
  row('share of shots from 30 m or more, %', (s) => f1((100 * s.far) / s.shots))
  row('accuracy from 30 m or more, %', (s) => f1((100 * s.farHit) / s.far))
  row('ordinary hits a match (shots with a hit)', (s) => Math.round(s.hits / s.n))
  row('ordinary kills a match', (s) => f1((s.G.ordA.kills + s.G.B.kills) / s.n))
  row('kills by distance 0-10 / 10-20 / 20-30 / 30-45 / 45+ m, % of ordinary kills', (s) => { const t = s.kd.reduce((a, b) => a + b, 0) || 1; return [s.kd[0], s.kd[1], s.kd[2], s.kd[3], s.kd[4] + s.kd[5]].map((c) => f1((100 * c) / t)).join(' / ') })
  row('time new target -> first shot, median s (p90), ordinary', (s) => `${f2(med(s.fsd) / 60)} (${f2(pct(s.fsd, 0.9) / 60)})`)
  row('  same when the target is the player, median s (p90) [n]', (s) => `${f2(med(s.fsdp) / 60)} (${f2(pct(s.fsdp, 0.9) / 60)}) [${s.fsdp.length}]`)
  row('player deaths a match', (s) => f2(s.pDeaths / s.n))
  row('player kills a match', (s) => f1(s.pKills / s.n))
  row('player HP lost a minute', (s) => f1(s.pDmg / s.minutes))
  row('kills a minute (both teams; BL-139 target 22)', (s) => f1(s.killsMin))
  row('team A K/D (player and guards in it)', (s) => f2(s.kA / s.dA))
  row('team B K/D', (s) => f2(s.kB / s.dB))
  row('ordinary K/D (their kills / their deaths)', (s) => f2((s.G.ordA.kills + s.G.B.kills) / (s.G.ordA.deaths + s.G.B.deaths)))
  row('score A-B mean', (s) => '')
  row('tick time sim+brain, ms', (s) => f2(s.ms))
  row('ordinary state share ROAM / ENGAGE / SEEK / RETREAT, %', (s) => ['ROAM', 'ENGAGE', 'SEEK', 'RETREAT'].map((k) => f1((100 * (s.states[k] ?? 0)) / s.sTot)).join(' / '))
  row('dry AI samples (no round in either gun), %', (s) => f2((100 * s.dry[1]) / s.dry[0]))
  row('stand-stills of 15 s or more (not upstairs), a match', (s) => f1(s.holds.filter((h) => !h.upper).length / s.n))
  row('  of them mostly ENGAGE, a match (>= 40 s)', (s) => `${f1(s.holdsEngage.length / s.n)} (${f1(s.holdsEngage.filter((h) => h.dur >= 2400).length / s.n)})`)
  row('  seconds an ordinary bot stood still in ENGAGE, share of ENGAGE time, %', (s) => f1((100 * s.holdsEngage.reduce((a, h) => a + (h.states.ENGAGE ?? 0), 0)) / Math.max(1, s.states.ENGAGE ?? 0)))
  row('SEEK runs a match / mean s / 10 s or more a match', (s) => `${f1(s.seekRuns / s.n)} / ${f2(s.seekDurs.reduce((a, b) => a + b, 0) / Math.max(1, s.seekDurs.length) / 60)} / ${f1(s.seekLong.length / s.n)}`)
  row('SEEK chains (SEEK again within 3 ticks) of 10 s or more, a match / of 20 s or more / stalled (moved under 3 m) of 10 s or more', (s) => s.chains.length || s.seekRuns ? `${f1(s.chains.filter((c) => c.end - c.start >= 600).length / s.n)} / ${f1(s.chains.filter((c) => c.end - c.start >= 1200).length / s.n)} / ${f1(s.chains.filter((c) => c.end - c.start >= 600 && c.moved < 3).length / s.n)}` : '-')
  row('near windows (within 6 m, line clear 20 ticks) a match: all / with the player', (s) => `${f1(s.near.qualified / s.n)} / ${f1(s.near.windows.filter((w) => w.enemyIsPlayer).length / s.n)}`)
  row('  silent for 60 ticks / for 30 ticks, % of windows', (s) => { const w = s.near.windows.filter((x) => x.ended === 'full'); return `${f1((100 * w.filter((x) => x.shots === 0).length) / Math.max(1, w.length))} / ${f1((100 * w.filter((x) => x.shots30 === 0).length) / Math.max(1, w.length))}` })
}
