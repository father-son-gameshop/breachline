// Batch runner on the repo's real sim. Parameters come from the environment:
//   SB_DIFF recruit|regular|veteran (default regular, BL-177 R16)  SB_MAP ridgeline|longshore|saltworks|foundry  SB_FROM / SB_TO seeds (inclusive)  SB_TICKS (default 18000 = 300 s)  SB_POLICY robot|steady  SB_OUT result folder (required, outside the repo)
// One result file per (map, policy, seed); a seed whose file exists is skipped, so a batch can be stopped and resumed.
import fs from 'node:fs'
import { it } from 'vitest'
import { runMatch } from './core'
import { foundry } from '../../src/map/foundry'
import { ridgeline } from '../../src/map/ridgeline'
import { longshore } from '../../src/map/longshore'
import { saltworks } from '../../src/map/saltworks'
import * as stateMod from '../../src/sim/state'
import * as botsMod from '../../src/sim/bots'
import * as navMod from '../../src/sim/nav'
import * as rayMod from '../../src/sim/raycast'
import * as weaponsMod from '../../src/sim/weapons'
import * as tuningMod from '../../src/sim/tuning'
import { step } from '../../src/sim/step'

const m = {
  createState: stateMod.createState, fullReserve: stateMod.fullReserve, buttonMask: stateMod.buttonMask, PLAYER_ID: stateMod.PLAYER_ID,
  createBotBrains: botsMod.createBotBrains, spawnBots: botsMod.spawnBots, thinkAll: botsMod.thinkAll, canSee: botsMod.canSee, aimErrorRad: botsMod.aimErrorRad,
  navOf: navMod.navOf, astar: navMod.astar, snap: navMod.snap, segmentClear: rayMod.segmentClear, spreadRad: weaponsMod.spreadRad,
  GUNS: tuningMod.GUNS, BOT: tuningMod.BOT, guardReach: tuningMod.guardReach, step,
}
const maps: Record<string, unknown> = { ridgeline, longshore, saltworks, foundry }
const env = process.env
const MAP = env.SB_MAP ?? 'ridgeline'
const FROM = Number(env.SB_FROM ?? 1)
const TO = Number(env.SB_TO ?? 1)
const TICKS = Number(env.SB_TICKS ?? 18000)
const POLICY = env.SB_POLICY ?? 'robot'
const DIFF = (env.SB_DIFF ?? 'regular') as 'recruit' | 'regular' | 'veteran'
const OUT = env.SB_OUT ?? ''

if (!['recruit', 'regular', 'veteran'].includes(DIFF)) throw new Error('SB_DIFF must be recruit, regular or veteran')
if (!OUT) throw new Error('SB_OUT (result folder, outside the repo) is required')
it(`batch ${MAP} ${POLICY} seeds ${FROM}-${TO}`, { timeout: 1_800_000 }, () => {
  fs.mkdirSync(OUT, { recursive: true })
  for (let seed = FROM; seed <= TO; seed++) {
    const file = `${OUT}/${MAP}-${POLICY}-${seed}.json`
    if (fs.existsSync(file)) continue
    const t0 = Date.now()
    const r = runMatch(m, maps[MAP], { seed, ticks: TICKS, policy: POLICY, mapName: MAP, diff: DIFF })
    fs.writeFileSync(file, JSON.stringify(r))
    fs.appendFileSync(`${OUT}/progress.log`, `${MAP} ${POLICY} seed ${seed} done in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${r.ms.perTick.toFixed(3)} ms/tick, score ${r.score.A}-${r.score.B}\n`)
  }
})
