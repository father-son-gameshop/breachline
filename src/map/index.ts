// The bundled maps (BL-97): static imports, no fetch.
import { foundry } from './foundry'
import { longshore } from './longshore'
import type { MapData } from './map'
import { ridgeline } from './ridgeline'
import { saltworks } from './saltworks'

export const MAP_IDS = ['saltworks', 'longshore', 'ridgeline', 'foundry'] as const
export type MapId = (typeof MAP_IDS)[number]

export const MAPS: Record<MapId, MapData> = { saltworks, longshore, ridgeline, foundry }

/** `?map=saltworks|longshore|ridgeline|foundry` (BL-97, BL-138, BL-185): anything else, or no parameter, gives Ridgeline. */
export function parseMapParam(search: string): MapId {
  const id = new URLSearchParams(search).get('map')
  return MAP_IDS.find((m) => m === id) ?? 'ridgeline'
}
