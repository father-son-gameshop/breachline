// Quick same-level sightline check used while iterating on the draft: a fan of horizontal rays at eye height, glass see-through.
// The contract check is measure.test.ts on the real raycast of the sim; this one only has to be close and fast.
const W = 140
const D = 100
const EYE = 1.65
const CELL = 4

export function fan(allBoxes, { lim = 30, step = 2, rays = 180 } = {}) {
  const boxes = allBoxes.filter((b) => b.material !== 'glass')
  const NXC = Math.ceil(W / CELL)
  const NZC = Math.ceil(D / CELL)
  const cells = Array.from({ length: NXC * NZC }, () => [])
  boxes.forEach((b, i) => {
    for (let gx = Math.floor(b.min[0] / CELL); gx <= Math.min(NXC - 1, Math.floor(b.max[0] / CELL)); gx++)
      for (let gz = Math.floor(b.min[2] / CELL); gz <= Math.min(NZC - 1, Math.floor(b.max[2] / CELL)); gz++) cells[gz * NXC + gx].push(i)
  })
  const stamp = new Int32Array(boxes.length)
  let sid = 0
  const hit = (x, y, z, dx, dz, maxT) => {
    sid++
    let best = maxT
    for (let t = 0; t <= best; t += 1.5) {
      const px = x + dx * t
      const pz = z + dz * t
      const cx = Math.floor(px / CELL)
      const cz = Math.floor(pz / CELL)
      if (px < -1 || px > W + 1 || pz < -1 || pz > D + 1) break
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
    return best
  }
  // standable ground spots on a grid
  const near = Array.from({ length: NXC * NZC }, () => [])
  allBoxes.forEach((b, i) => {
    for (let gx = Math.max(0, Math.floor((b.min[0] - 1) / CELL)); gx <= Math.min(NXC - 1, Math.floor((b.max[0] + 1) / CELL)); gx++)
      for (let gz = Math.max(0, Math.floor((b.min[2] - 1) / CELL)); gz <= Math.min(NZC - 1, Math.floor((b.max[2] + 1) / CELL)); gz++) near[gz * NXC + gx].push(i)
  })
  const standable = (x, y, z) => {
    let top = 0
    for (const i of near[Math.floor(z / CELL) * NXC + Math.floor(x / CELL)]) {
      const b = allBoxes[i]
      if (b.min[0] < x + 0.3 && b.max[0] > x - 0.3 && b.min[2] < z + 0.3 && b.max[2] > z - 0.3) {
        if (b.min[1] < y + 1.8 && b.max[1] > y + 0.36) return false
        if (b.max[1] <= y + 0.35) top = Math.max(top, b.max[1])
      }
    }
    return Math.abs(top - y) <= 0.05
  }
  const out = { spots: 0, le20: 0, over: [], max: 0, maxAt: null, heat: [] }
  for (const y of [0, 3.4]) {
    for (let z = 1; z < D; z += step) {
      let row = ''
      for (let x = 1; x < W; x += step) {
        if (!standable(x, y, z)) {
          row += y === 0 ? '@' : ' '
          continue
        }
        let L = 0
        let Lth = 0
        for (let a = 0; a < rays; a++) {
          const th = (a * 2 * Math.PI) / rays
          const t = hit(x, y + EYE, z, Math.cos(th), Math.sin(th), 60)
          if (t > L) ((L = t), (Lth = th))
        }
        out.spots++
        if (L <= 20) out.le20++
        if (L > out.max) ((out.max = L), (out.maxAt = [x, y, z]))
        if (L > lim) out.over.push({ x, y, z, L, mx: x + Math.cos(Lth) * L * 0.5, mz: z + Math.sin(Lth) * L * 0.5 })
        row += L <= 15 ? '.' : L <= 20 ? ':' : L <= 25 ? '+' : L <= 30 ? 'o' : '#'
      }
      out.heat.push(row)
    }
  }
  out.share20 = out.le20 / out.spots
  return out
}
