// A quick same-level check of the draft (fan of horizontal rays at eye height, glass see-through): for iterating; the contract check is measure.test.ts on the real raycast.
import { readFileSync, writeFileSync } from 'node:fs'
const file = new URL('./foundry.draft.json', import.meta.url)
const m = JSON.parse(readFileSync(file, 'utf8'))
const boxes = m.boxes.filter((b) => b.material !== 'glass')
const W = 140
const D = 100
const EYE = 1.65
const CELL = 4
const NXC = Math.ceil(W / CELL)
const NZC = Math.ceil(D / CELL)
const cells = Array.from({ length: NXC * NZC }, () => [])
boxes.forEach((b, i) => {
  for (let gx = Math.floor(b.min[0] / CELL); gx <= Math.min(NXC - 1, Math.floor(b.max[0] / CELL)); gx++)
    for (let gz = Math.floor(b.min[2] / CELL); gz <= Math.min(NZC - 1, Math.floor(b.max[2] / CELL)); gz++) cells[gz * NXC + gx].push(i)
})
const stamp = new Int32Array(boxes.length)
let sid = 0
/** First hit distance of a horizontal ray at height y (eye) from (x, z) in direction (dx, dz) up to maxT. */
function hit(x, y, z, dx, dz, maxT) {
  sid++
  let best = maxT
  for (let t = 0; t <= best; t += 1.5) {
    const px = x + dx * t
    const pz = z + dz * t
    // check the cell of the sample and the cells 1.5 m around it
    for (const [ox, oz] of [[0, 0], [dz * 0, 0]]) void [ox, oz]
    const gx = Math.floor(px / CELL)
    const gz = Math.floor(pz / CELL)
    for (let cx = gx - 0; cx <= gx; cx++)
      for (let cz = gz - 0; cz <= gz; cz++) {
        if (cx < 0 || cz < 0 || cx >= NXC || cz >= NZC) continue
        for (const i of cells[cz * NXC + cx]) {
          if (stamp[i] === sid) continue
          stamp[i] = sid
          const b = boxes[i]
          if (y < b.min[1] || y > b.max[1]) continue
          let t0 = 0
          let t1 = best
          let ok = true
          for (const [o, d, lo, hi] of [[x, dx, b.min[0], b.max[0]], [z, dz, b.min[2], b.max[2]]]) {
            if (d === 0) {
              if (o < lo || o > hi) ok = false
            } else {
              let u = (lo - o) / d
              let v = (hi - o) / d
              if (u > v) [u, v] = [v, u]
              t0 = Math.max(t0, u)
              t1 = Math.min(t1, v)
              if (t0 > t1) ok = false
            }
          }
          if (ok && t0 < best) best = t0
        }
      }
    if (px < -1 || px > W + 1 || pz < -1 || pz > D + 1) break
  }
  return best
}
const standable = (x, y, z) => {
  let top = 0
  for (const b of m.boxes) {
    if (b.min[0] < x + 0.3 && b.max[0] > x - 0.3 && b.min[2] < z + 0.3 && b.max[2] > z - 0.3) {
      if (b.min[1] < y + 1.8 && b.max[1] > y + 0.36) return false
      if (b.max[1] <= y + 0.35) top = Math.max(top, b.max[1])
    }
  }
  return Math.abs(top - y) <= 0.05
}
for (const q of (process.env.PROBE ?? '').split(';').filter(Boolean)) {
  const [px, pz] = q.split(',').map(Number)
  const out = []
  for (let a = 0; a < 360; a++) {
    const th = (a * Math.PI) / 180
    const t = hit(px, EYE, pz, Math.cos(th), Math.sin(th), 80)
    if (t > 30) out.push(`${a}deg ${t.toFixed(0)}m -> (${(px + Math.cos(th) * t).toFixed(0)},${(pz + Math.sin(th) * t).toFixed(0)})`)
  }
  console.log('probe', q, out.length, out.slice(0, 6).join(' | '))
}
const levels = [0, 3.4]
const res = []
const rows = { 0: [], 3.4: [] }
let n = 0
let le20 = 0
let max = 0
let maxAt = null
const over = []
for (const y of levels) {
  for (let z = 1; z < D; z += 2) {
    let row = ''
    for (let x = 1; x < W; x += 2) {
      if (!standable(x, y, z)) {
        row += y === 0 ? '@' : ' '
        continue
      }
      let L = 0
      let Lth = 0
      for (let a = 0; a < 180; a++) {
        const th = (a * 2 * Math.PI) / 180
        const t = hit(x, y + EYE, z, Math.cos(th), Math.sin(th), 60)
        if (t > L) ((L = t), (Lth = th))
      }
      if (L > Number(process.env.LIM ?? 30)) console.log('long', x, y, z, L.toFixed(1), 'mid', (x + Math.cos(Lth) * L * 0.5).toFixed(1), (z + Math.sin(Lth) * L * 0.5).toFixed(1))
      n++
      if (L <= 20) le20++
      if (L > max) ((max = L), (maxAt = [x, y, z]))
      if (L > 30) over.push([x, z])
      row += L <= 15 ? '.' : L <= 20 ? ':' : L <= 25 ? '+' : L <= 30 ? 'o' : '#'
    }
    rows[y].push(row)
  }
}
writeFileSync(new URL('./fast-heat.txt', import.meta.url), `level 0\n${rows[0].join('\n')}\nlevel 3.4\n${rows[3.4].join('\n')}\n`)
const bins = {}
for (const [x, z] of over) {
  const k = `${Math.floor(x / 10) * 10},${Math.floor(z / 10) * 10}`
  bins[k] = (bins[k] ?? 0) + 1
}
console.log('over30 by 10 m cell (x,z):', JSON.stringify(Object.entries(bins).sort((a, b) => b[1] - a[1]).slice(0, 24)))
console.log(JSON.stringify({ spots: n, share20: +(le20 / n).toFixed(3), over30: over.length, max: +max.toFixed(1), maxAt }))
