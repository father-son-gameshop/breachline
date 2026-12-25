// Offline repair: add tall blocks (patches) where the fan check finds the longest sightlines, until the numbers have margin.
// node repair.mjs <seed> <target max (m)> <rounds>   prints the PATCHES array to paste into build-foundry.mjs
import { build } from './build-foundry.mjs'
import { fan } from './fan.mjs'

const seed = Number(process.argv[2] ?? 20261225)
const target = Number(process.argv[3] ?? 27)
const rounds = Number(process.argv[4] ?? 12)
let patches = []
const roomBlocks = Number(process.argv[5] ?? 2)
let base = build(seed, { patches, roomBlocks })
const baseTry = base.stats.tryNo
const SIZES = [[2.5, 2.5, 3], [4, 2, 3], [2, 4, 3], [3, 3, 11]]
for (let round = 0; round < rounds; round++) {
  const res = fan(base.boxes, { lim: target })
  console.log(`round ${round}: patches ${patches.length}, spots ${res.spots}, share20 ${res.share20.toFixed(3)}, over ${target}: ${res.over.length}, max ${res.max.toFixed(1)}`)
  if (res.over.length === 0) break
  res.over.sort((a, b) => b.L - a.L)
  const taken = []
  const add = []
  for (const o of res.over) {
    if (taken.some((t) => Math.hypot(t[0] - o.mx, t[1] - o.mz) < 7)) continue
    // candidates around the middle of the longest line, nearest first
    let done = false
    for (let rad = 0; rad <= 5 && !done; rad += 1)
      for (let dx = -rad; dx <= rad && !done; dx += 1)
        for (let dz = -rad; dz <= rad && !done; dz += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== rad) continue
          for (const [w, d, cls] of SIZES) {
            const x0 = Math.round((o.mx + dx - w / 2) * 2) / 2
            const z0 = Math.round((o.mz + dz - d / 2) * 2) / 2
            if (!base.canPlace(x0, z0, x0 + w, z0 + d, Number(process.env.PATCH_GAP ?? 1.8))) continue
            add.push([x0, z0, x0 + w, z0 + d, cls])
            taken.push([o.mx, o.mz])
            done = true
            break
          }
        }
    if (add.length >= 6) break
  }
  if (add.length === 0) {
    console.log('no free place for any patch')
    break
  }
  const trial = build(seed, { patches: [...patches, ...add], roomBlocks })
  if (trial.stats.tryNo !== baseTry) {
    console.log('the patches changed the attempt (graph or loft cut): stopping')
    break
  }
  patches = [...patches, ...add]
  base = trial
}
console.log('PATCHES =', JSON.stringify(patches))
