// Draw-call tally of the Foundry draft on the real scene code (src/testing/scenes.ts), FX off like render.test.ts: the roof, the roofless copy, Ridgeline for comparison.
import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { validateMap } from '../../../src/map/map'
import { ridgeline } from '../../../src/map/ridgeline'
import { FX } from '../../../src/render/fx'
import { MOTION } from '../../../src/render/motion'
import { createPickupViews } from '../../../src/render/pickups'
import { EFFECTS_BUDGET, fullScene, stubTextures, tally } from '../../../src/testing/scenes'
import type { MapData } from '../../../src/map/map'

const dir = new URL('./', import.meta.url).pathname // the measurement files are written next to the tests

function scenes(map: MapData) {
  FX.enabled = false
  MOTION.enabled = false
  const t0 = performance.now()
  const s = fullScene(map, 45, stubTextures())
  const build = performance.now() - t0
  s.state.pickups = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, pos: [10 + i, 0, 10] as [number, number, number], dropTick: 0 }))
  const crates = createPickupViews()
  crates.update(s.state)
  s.scene.add(crates.group)
  const t = tally(s.scene)
  const objects = t.main + t.shadow + EFFECTS_BUDGET
  return { main: t.main, shadow: t.shadow, objects, base: objects - 45 * 2 - 16, buildMs: +build.toFixed(0) }
}

it('draw calls', () => {
  const fo = validateMap(JSON.parse(readFileSync(dir + 'foundry.draft.json', 'utf8')))
  const open = structuredClone(fo)
  open.boxes = open.boxes.filter((b) => !(b.min[1] === 6.8 && b.max[0] - b.min[0] === 140))
  const capped = structuredClone(fo)
  capped.id = 'ridgeline' // stands for the near-figure cap of BL-188 (src/render/actors.ts keys on the map id 'ridgeline' today)
  const res = { foundry: scenes(fo), foundryNoRoof: scenes(open), foundryWithNearCap: scenes(capped), ridgeline: scenes(ridgeline) }
  writeFileSync(dir + 'draw.json', JSON.stringify(res, null, 1))
  console.log(JSON.stringify(res))
})
