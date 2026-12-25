import raw from '../../maps/ridgeline.json'
import { type MapData, validateMap } from './map'

/** The bundled Ridgeline map (BL-138), validated against the C8 schema. */
export const ridgeline: MapData = validateMap(raw)
