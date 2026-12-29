// The robot's map choice (BL-97, C14): an allowlist of map ids, so no file path is ever built from input.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mapsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../maps')

/** Map id to its JSON file name under maps/. Must list the ids of `MAP_IDS` in src/map/index.ts (tested). */
const FILES = { saltworks: 'saltworks.json', longshore: 'longshore.json', ridgeline: 'ridgeline.json', foundry: 'foundry.json', sandgate: 'sandgate.json' }

export const MAP_IDS = Object.keys(FILES)
export const DEFAULT_MAP_ID = 'longshore'

/** The robot's copies of WORLD in src/sim/tuning.ts (BL-95); `maps.test.js` compares them. */
export const FLOOR_HEIGHT = 3.4
export const SLAB = 0.2

/** Storey of a height, 1 on the ground floor: the same formula as `floorOf` in src/sim/selectors.ts. */
export const floorOf = (y) => Math.floor((y + SLAB) / FLOOR_HEIGHT) + 1

/** Reads a bundled map by id; an id that is not on the list throws. */
export function loadMap(id) {
  if (!Object.hasOwn(FILES, id)) throw new Error(`unknown map "${id}" (known: ${MAP_IDS.join(', ')})`)
  return JSON.parse(readFileSync(resolve(mapsDir, FILES[id]), 'utf8'))
}

/** The map a log was played on: the `mapId` of its `run` line; a log from before BL-97 has none and counts as saltworks. */
export function mapIdOfLog(lines) {
  return lines.find((l) => l.type === 'run')?.mapId ?? 'saltworks'
}

/** Ordinary fighters a side on each map, `teamSize(map)` of the game (BL-141, BL-134): the range of `--per-side` is 1 to this. `maps.test.js` compares the table with the game. */
export const TEAM_SIZES = { saltworks: 6, longshore: 8, ridgeline: 20, foundry: 20, sandgate: 5 }

/** The real match length in seconds (`MATCH.duration`, tested): a `--seconds` below it is a partial run. */
export const MATCH_SECONDS = 600

/** Default `--seconds` per map (BL-141, BL-188): the full match, except the 45-actor maps Ridgeline and Foundry, 300. */
export const DEFAULT_SECONDS = { saltworks: MATCH_SECONDS, longshore: MATCH_SECONDS, ridgeline: 300, foundry: 300, sandgate: MATCH_SECONDS }
