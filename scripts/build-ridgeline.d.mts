/** The seed of the committed Ridgeline map (BL-138). */
export const RIDGELINE_SEED: number
/** The landmarks (BL-138 rule 8): `height` of at least 12 m (tower, stack) or `length` of at least 40 m (ridge). */
export const LANDMARKS: { name: string; kind: 'tower' | 'stack' | 'ridge'; x: number; z: number; height: number; length: number }[]
/** The generated Ridgeline map: `json` is maps/ridgeline.json and `snapshot` is maps/ridgeline.boxes.json, both as exact file text. */
export function build(seed?: number): { json: string; snapshot: string }
