// smartbots2: complaint (b), the near-enemy windows (an ordinary bot with an enemy within 6 m, line clear for 20 ticks in a row; then does the bot fire in the next 60 / 30 ticks?)
// usage: node near.mjs <map> <policy> <minSeed> <maxSeed> <dir> [examples=8] [onlyPlayer=0]
import fs from 'node:fs'
const [, , map, policy, lo, hi, dir, nEx = '8', onlyPlayer = '0', kind = 'q20'] = process.argv
const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${map}-${policy}-`) && f.endsWith('.json') && !f.startsWith('proto'))
const W = []
let n = 0
let nearTicks = 0
let nearLos = 0
let minD = 1e9
let onsets = 0
for (const f of files) {
  const seed = Number(f.replace(`${map}-${policy}-`, '').replace('.json', ''))
  if (seed < Number(lo) || seed > Number(hi)) continue
  const r = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'))
  n++
  W.push(...r.NEAR.windows.filter((w) => (w.kind ?? 'q20') === kind))
  nearTicks += r.NEAR.nearTicks; nearLos += r.NEAR.nearLosTicks; minD = Math.min(minD, r.NEAR.minD); onsets += r.NEAR.onsets
}
const cls = (w) => {
  if (!w.inCone) return 'outside the view cone (ROAM/SEEK/other, not alerted)'
  if (w.st === 'RETREAT') return 'RETREAT (hp under 35: never fires)'
  if (w.reloading || w.mag === 0 || w.switchLock > 0) return 'reloading, empty or switching gun'
  if (w.st === 'ENGAGE') {
    if (w.target !== null && w.target !== w.enemy && w.targetAlive) return 'busy: ENGAGE on another target'
    if (w.engageAgo <= 25) return 'in the 0.35 s reaction delay'
    return 'ENGAGE on him but not firing (turning, burst rest)'
  }
  return `state ${w.st} in view`
}
if (kind === 'onset') {
  // every first tick of 'an ordinary bot has an enemy within 6 m with a clear line': does the bot fire before the pair ends (death of either, or 60 ticks)?
  const P = W.filter((w) => onlyPlayer === '0' || w.enemyIsPlayer)
  const first = (w) => (w.firstShotAge < 0 ? Infinity : w.firstShotAge)
  const fired = (w, h) => first(w) <= h
  const botDiedFirst = (w, h) => w.ended === 'botDied' && !fired(w, h) && w.endAge <= h
  const enemyDiedFirst = (w, h) => w.ended === 'enemyDied' && !fired(w, h) && w.endAge <= h
  console.log(n + ' matches; onsets ' + P.length + (onlyPlayer === '0' ? ' (all pairs)' : ' (the player as the enemy)'))
  for (const h of [30, 60]) {
    const alive = P.filter((w) => !enemyDiedFirst(w, h)) // pairs where the enemy was still there to be shot at
    const f = alive.filter((w) => fired(w, h)).length
    const bd = alive.filter((w) => botDiedFirst(w, h)).length
    const sil = alive.filter((w) => !fired(w, h) && !botDiedFirst(w, h)).length
    console.log('  horizon ' + h + ' ticks: pairs with the enemy alive ' + alive.length + ': bot FIRED ' + f + ' (' + (100 * f / Math.max(1, alive.length)).toFixed(1) + '%), bot DIED without firing ' + bd + ' (' + (100 * bd / Math.max(1, alive.length)).toFixed(1) + '%), bot alive and SILENT ' + sil + ' (' + (100 * sil / Math.max(1, alive.length)).toFixed(1) + '%)  => did not fire: ' + (100 * (bd + sil) / Math.max(1, alive.length)).toFixed(1) + '%')
  }
  const lat = P.map(first).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  console.log('  latency onset -> first shot: median ' + lat[Math.floor(lat.length / 2)] + ' ticks, p90 ' + lat[Math.floor(lat.length * 0.9)] + ', n ' + lat.length)
  const noShot = P.filter((w) => !fired(w, 60) && !enemyDiedFirst(w, 60))
  const by = {}
  for (const w of noShot) (by[cls(w) + (w.ended === 'botDied' ? ' [bot died]' : '')] ??= []).push(w)
  console.log('  classification of the onsets where the bot did not fire within 60 ticks (state at the onset):')
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) console.log('    ' + String(v.length).padStart(4) + '  ' + k + '  (player as enemy ' + v.filter((w) => w.enemyIsPlayer).length + ')')
  const ex = [...noShot].sort((a, b) => Number(b.enemyIsPlayer) - Number(a.enemyIsPlayer) || a.seed - b.seed || a.start - b.start).slice(0, Number(nEx))
  console.log('  examples:')
  for (const w of ex) console.log('   ' + JSON.stringify({ seed: w.seed, tick: w.start, bot: w.bot, grp: w.grp, enemy: w.enemy + (w.enemyIsPlayer ? ' (player)' : w.enemyIsGuard ? ' (guard)' : ''), dist: w.dist, botPos: w.botPos, enemyPos: w.enemyPos, state: w.st, target: w.target, bearing: w.bearing, inCone: w.inCone, reloading: w.reloading, mag: w.mag, hp: w.hp, weapon: w.weapon, ended: w.ended, endAge: w.endAge, class: cls(w) }))
  process.exit(0)
}
const pool = W.filter((w) => w.ended === 'full' && (onlyPlayer === '0' || w.enemyIsPlayer))
const sil60 = pool.filter((w) => w.shots === 0)
const sil30 = pool.filter((w) => w.shots30 === 0)
const silAt60 = pool.filter((w) => w.shotsAtE === 0)
console.log(`${n} matches; windows ${W.length} (full 60 ticks ${pool.length}); onsets of near+line ${onsets}; player near ticks ${nearTicks}, with line ${nearLos}, min distance ${minD.toFixed(2)} m`)
const part = (name, f) => {
  const p = pool.filter(f)
  const s60 = p.filter((w) => w.shots === 0).length
  const s30 = p.filter((w) => w.shots30 === 0).length
  const sa = p.filter((w) => w.shotsAtE === 0).length
  console.log(`${name.padEnd(34)} windows ${String(p.length).padStart(5)}  silent 60: ${String(s60).padStart(4)} (${p.length ? ((100 * s60) / p.length).toFixed(1) : '-'}%)  silent 30: ${String(s30).padStart(4)} (${p.length ? ((100 * s30) / p.length).toFixed(1) : '-'}%)  no shot AT him in 60: ${sa} (${p.length ? ((100 * sa) / p.length).toFixed(1) : '-'}%)`)
}
part('all windows', () => true)
part('enemy is the player', (w) => w.enemyIsPlayer)
part('enemy is a bodyguard', (w) => w.enemyIsGuard)
part('enemy is another bot (not guard)', (w) => !w.enemyIsPlayer && !w.enemyIsGuard)
part('bot of team B (enemy of the player)', (w) => w.grp === 'B')
const fa = pool.map((w) => w.firstShotAge).filter((a) => a >= 0).sort((a, b) => a - b)
console.log(`first shot age in the window (ticks after the 20th tick of near+line): median ${fa[Math.floor(fa.length / 2)]}, p90 ${fa[Math.floor(fa.length * 0.9)]}, n ${fa.length}`)
console.log('\nclassification of the SILENT-60 windows (the state of the bot at the 20th tick):')
const by = {}
for (const w of sil60) (by[cls(w)] ??= []).push(w)
for (const [k, v] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) console.log(`  ${String(v.length).padStart(4)}  ${((100 * v.length) / Math.max(1, sil60.length)).toFixed(1).padStart(5)}%  ${k}   (player as enemy: ${v.filter((w) => w.enemyIsPlayer).length})`)
console.log('\nclassification of ALL windows by the same rule, and the share that stayed silent 60 ticks:')
const all = {}
for (const w of pool) (all[cls(w)] ??= []).push(w)
for (const [k, v] of Object.entries(all).sort((a, b) => b[1].length - a[1].length)) console.log(`  ${String(v.length).padStart(5)} windows  silent ${((100 * v.filter((w) => w.shots === 0).length) / v.length).toFixed(1).padStart(5)}%  ${k}`)
const ended = {}
for (const w of W) ended[w.ended] = (ended[w.ended] ?? 0) + 1
console.log('\nwindows by how they ended:', JSON.stringify(ended))
console.log(`\nexamples of silent-60 windows (player as the enemy first):`)
const ex = [...sil60].sort((a, b) => Number(b.enemyIsPlayer) - Number(a.enemyIsPlayer) || a.seed - b.seed || a.start - b.start).slice(0, Number(nEx))
for (const w of ex) console.log(JSON.stringify({ seed: w.seed, tick: w.start, bot: w.bot, grp: w.grp, enemy: w.enemy + (w.enemyIsPlayer ? ' (player)' : w.enemyIsGuard ? ' (guard)' : ''), dist: w.dist, botPos: w.botPos, enemyPos: w.enemyPos, state: w.st, target: w.target, bearing: w.bearing, inCone: w.inCone, reloading: w.reloading, switchLock: w.switchLock, mag: w.mag, engageAgo: w.engageAgo, hp: w.hp, weapon: w.weapon, class: cls(w) }))
