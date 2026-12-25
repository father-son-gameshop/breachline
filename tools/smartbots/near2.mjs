// smartbots2: complaint (b), onset windows of the player-as-enemy, pooled over the given policies: a table by the bot's state at the onset, view cone, reload.
// usage: node near2.mjs <dir> <minSeed> <maxSeed> <policy,policy,...> [playerOnly=1] [map=ridgeline]
import fs from 'node:fs'
const [, , dir, lo, hi, pols, playerOnly = '1', mapName = 'ridgeline'] = process.argv
const W = []
let matches = 0
for (const pol of pols.split(',')) {
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(new RegExp(`^${mapName}-${pol}-(\\d+)\\.json$`))
    if (!m || Number(m[1]) < Number(lo) || Number(m[1]) > Number(hi)) continue
    matches++
    const r = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'))
    for (const w of r.NEAR.windows) if (w.kind === 'onset' && (playerOnly === '0' || w.enemyIsPlayer)) W.push({ ...w, pol })
  }
}
const first = (w) => (w.firstShotAge < 0 ? Infinity : w.firstShotAge)
const enemyDiedFirst = (w) => w.ended === 'enemyDied' && first(w) > w.endAge
const P = W.filter((w) => !enemyDiedFirst(w))
const key = (w) => {
  if (w.st === 'RETREAT') return 'RETREAT (hp under 35)'
  if (w.st === 'ENGAGE') {
    if (!w.inCone) return w.target !== null && w.target !== w.enemy ? 'ENGAGE on another target, enemy outside the cone' : 'ENGAGE, enemy outside the cone (lost sight)'
    if (w.reloading || w.mag === 0 || w.switchLock > 0) return 'ENGAGE on him, reloading or empty or switching'
    if (w.target !== w.enemy) return 'ENGAGE on another target, enemy in the cone'
    return w.engageAgo <= 25 ? 'ENGAGE on him, inside the reaction delay' : 'ENGAGE on him, past the delay'
  }
  return `${w.st}, enemy ${w.inCone ? 'in' : 'outside'} the cone`
}
const by = {}
for (const w of P) (by[key(w)] ??= []).push(w)
console.log(`${matches} matches, policies ${pols}, onsets ${W.length}, with the enemy not killed first ${P.length}`)
console.log('| bot state at the onset | pairs | fired within 60 ticks | died with no shot | alive and silent at 60 | median latency to first shot (ticks) |')
console.log('|---|---|---|---|---|---|')
for (const [k, v] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) {
  const f = v.filter((w) => first(w) <= 60)
  const d = v.filter((w) => first(w) > 60 && w.ended === 'botDied' && w.endAge <= 60)
  const lat = f.map(first).sort((a, b) => a - b)
  console.log(`| ${k} | ${v.length} | ${f.length} | ${d.length} | ${v.length - f.length - d.length} | ${lat.length ? lat[Math.floor(lat.length / 2)] : '-'} |`)
}
const f = P.filter((w) => first(w) <= 60).length
console.log(`| all | ${P.length} | ${f} (${((100 * f) / P.length).toFixed(1)}%) | ${P.filter((w) => first(w) > 60 && w.ended === 'botDied' && w.endAge <= 60).length} | | |`)
const ages = P.filter((w) => w.ended === 'botDied').map((w) => w.endAge).sort((a, b) => a - b)
console.log(`bots that died inside the 60 ticks: ${ages.length}, median age at death ${ages[Math.floor(ages.length / 2)]} ticks`)
// survivors: pairs where the bot and the enemy were both still alive 30 ticks after the onset (the bot had the time to react): did it fire inside those 30 ticks, and inside 15 ticks (0.25 s)?
const surv = P.filter((w) => !((w.ended === 'botDied' || w.ended === 'enemyDied') && w.endAge < 30))
const f30 = surv.filter((w) => first(w) <= 30).length
const f15 = surv.filter((w) => first(w) <= 15).length
const rs = surv.filter((w) => w.st === 'RETREAT')
console.log(`SURVIVORS (bot and enemy alive 30 ticks after the onset): ${surv.length} of ${P.length} pairs; fired within 30 ticks (0.5 s): ${f30} = ${((100 * f30) / Math.max(1, surv.length)).toFixed(1)}%; within 15 ticks: ${((100 * f15) / Math.max(1, surv.length)).toFixed(1)}%; of them RETREAT bots: ${rs.length}, fired ${rs.filter((w) => first(w) <= 30).length}`)
const kd = P.filter((w) => w.ended === 'botDied' && first(w) > w.endAge).length
console.log(`bots that DIED WITHOUT HAVING FIRED within the window: ${kd} of ${P.length} pairs = ${((100 * kd) / Math.max(1, P.length)).toFixed(1)}%`)
// R17 (BL-177): of the kept pairs, the share whose bot fired at least one shot with the player as its brain target inside the 60 ticks
const r17 = P.filter((w) => w.shotsAtE > 0).length
console.log(`R17 (kept pairs whose bot fired at the player inside 60 ticks): ${r17} of ${P.length} pairs = ${((100 * r17) / Math.max(1, P.length)).toFixed(1)}%`)
