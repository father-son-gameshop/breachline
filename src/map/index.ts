// The bundled maps (BL-97): static imports, no fetch.
import { foundry } from './foundry'
import { longshore } from './longshore'
import type { MapData } from './map'
import { ridgeline } from './ridgeline'
import { saltworks } from './saltworks'
import { sandgate } from './sandgate'

export const MAP_IDS = ['saltworks', 'longshore', 'ridgeline', 'foundry', 'sandgate'] as const
export type MapId = (typeof MAP_IDS)[number]

export const MAPS: Record<MapId, MapData> = { saltworks, longshore, ridgeline, foundry, sandgate }

/** `?map=saltworks|longshore|ridgeline|foundry|sandgate` (BL-97, BL-138, BL-185, BL-212): anything else, or no parameter, gives Sandgate. */
export function parseMapParam(search: string): MapId {
  const id = new URLSearchParams(search).get('map')
  return MAP_IDS.find((m) => m === id) ?? 'sandgate'
}
