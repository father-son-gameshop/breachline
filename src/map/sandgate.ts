import raw from '../../maps/sandgate.json'
import { type MapData, validateMap } from './map'

/** The bundled Sandgate map (BL-209), validated against the C8 schema. */
export const sandgate: MapData = validateMap(raw)
