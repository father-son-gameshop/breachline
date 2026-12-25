import raw from '../../maps/foundry.json'
import { type MapData, validateMap } from './map'

/** The bundled Foundry map (BL-185), validated against the C8 schema. */
export const foundry: MapData = validateMap(raw)
