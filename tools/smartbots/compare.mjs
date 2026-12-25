// Headline comparison of result folders on the same seeds.  usage: node compare.mjs <map> <policy> <minSeed> <maxSeed> label=dir label=dir ...
import fs from 'node:fs'

const [map, policy, lo, hi, ...pairs] = process.argv.slice(2)
const sum = (xs) => xs.reduce((s, x) => s + x, 0)
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a')
const q = (xs, p) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}
const guardIds = new Set(['ridgeline', 'foundry'].includes(map) ? [2, 3, 4, 5, 6] : [2]) // the maps with five bodyguards
const rows = []
for (const p of pairs) {
  const [label, dir] = p.split('=')
  const runs = fs.readdirSync(dir).filter((f) => f.startsWith(`${map}-${policy}-`) && f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'))).filter((r) => r.seed >= +lo && r.seed <= +hi)
  const n = runs.length
  const minutes = sum(runs.map((r) => r.ticks)) / 3600
  const G = (g, k) => sum(runs.map((r) => r.G[g]?.[k] ?? 0))
  const gs = ['g1', 'g2', 'g3', 'g4', 'g5']
  const gShots = sum(gs.map((g) => G(g, 'shots')))
  const gHit = sum(gs.map((g) => G(g, 'shotsHit')))
  const gKills = sum(gs.map((g) => G(g, 'kills')))
  const gDeaths = sum(gs.map((g) => G(g, 'deaths')))
  const bucket = (b) => {
    let s = 0
    let h = 0
    for (const r of runs) for (const g of gs) {
      const v = r.ACC[g]?.[b]
      if (v) [s, h] = [s + v[0], h + v[1]]
    }
    return [s, h]
  }
  const eps = runs.flatMap((r) => r.episodes.map((e) => ({ hit: e[3], gShot: e[5], gHit: e[6], dead: e[7], killer: e[8] })))
  const hitEps = eps.filter((e) => e.hit >= 0)
  const lat = hitEps.filter((e) => e.gShot >= 0).map((e) => Math.max(0, e.gShot - e.hit))
  const quick = hitEps.filter((e) => e.gShot >= 0 && e.gShot - e.hit <= 60).length
  const killed3 = hitEps.filter((e) => e.dead >= e.hit && e.dead - e.hit <= 180).length
  const deaths = runs.flatMap((r) => r.playerDeaths)
  const st = {}
  for (const r of runs) for (const s of Object.values(r.stateTicks)) for (const [k, v] of Object.entries(s)) st[k] = (st[k] ?? 0) + v
  const stTot = sum(Object.values(st))
  const gd = { n: 0, in12: 0 }
  for (const r of runs) for (const s of Object.values(r.gd)) [gd.n, gd.in12] = [gd.n + s.n, gd.in12 + s.in12]
  const mg = {}
  for (const r of runs) for (const g of gs) for (const [c, v] of Object.entries(r.MISS[g] ?? {})) mg[c.replace('MULTI_', '')] = (mg[c.replace('MULTI_', '')] ?? 0) + v
  const mgT = sum(Object.values(mg))
  rows.push({
    label, n,
    guardAcc: pct(gHit, gShots), guardShots: (gShots / n).toFixed(0), guardKills: (gKills / n).toFixed(1), guardDeaths: (gDeaths / n).toFixed(1),
    acc2030: pct(bucket(2)[1], bucket(2)[0]), acc3045: pct(bucket(3)[1], bucket(3)[0]), acc1020: pct(bucket(1)[1], bucket(1)[0]),
    missAim: pct(mg.AIM_ERROR ?? 0, mgT), missRecoil: pct(mg.RECOIL ?? 0, mgT), missLos: pct(mg.NO_LOS ?? 0, mgT),
    deathsPerMatch: (deaths.length / n).toFixed(2), deaths3: pct(deaths.filter((d) => d.guardsAlive >= 3).length, deaths.length),
    playerDmgPerMin: (sum(runs.map((r) => r.playerDmg ?? 0)) / minutes).toFixed(0),
    hitEps: (hitEps.length / n).toFixed(1), hitEpsShot: pct(hitEps.filter((e) => e.gShot >= 0).length, hitEps.length), shotWithin1s: pct(quick, hitEps.length),
    latMedian: (q(lat, 0.5) / 60).toFixed(2), epDeadIn3s: pct(killed3, hitEps.length), epGuardHit: pct(hitEps.filter((e) => e.gHit >= 0).length, hitEps.length),
    guardKillsOnHitEps: pct(hitEps.filter((e) => e.dead >= 0 && guardIds.has(e.killer)).length, hitEps.length),
    kpm: (sum(runs.map((r) => r.teamKills.A + r.teamKills.B)) / minutes).toFixed(1), kdA: (sum(runs.map((r) => r.teamKills.A)) / Math.max(1, sum(runs.map((r) => r.teamDeaths.A)))).toFixed(2),
    scoreA: (sum(runs.map((r) => r.score.A)) / n).toFixed(1), scoreB: (sum(runs.map((r) => r.score.B)) / n).toFixed(1),
    engageShare: pct(st.ENGAGE ?? 0, stTot), within12: pct(gd.in12, gd.n), msTick: (sum(runs.map((r) => r.ms.perTick)) / n).toFixed(3),
  })
}
const keys = Object.keys(rows[0])
console.log('| metric | ' + rows.map((r) => r.label).join(' | ') + ' |')
console.log('|---|' + rows.map(() => '---|').join(''))
for (const k of keys.slice(1)) console.log(`| ${k} | ${rows.map((r) => r[k]).join(' | ')} |`)
