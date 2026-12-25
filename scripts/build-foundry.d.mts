/** The seed of the committed Foundry map (BL-185). */
export const FOUNDRY_SEED: number
/** The extra tall blocks [x0, z0, x1, z1, class] found by the offline sightline repair (BL-185 rule 6); painted with their half turn. */
export const PATCHES: number[][]
/** The layout the tests read (BL-185 rule 1): `rooms` ({ id, rect }, the half turns named `T:<id>`), `doors` (the opening), `baffles` ([x0, z0, x1, z1]) and `stairZones` ([x, z, radius]). */
export interface FoundryPlan {
  rooms: { id: string; rect: [number, number, number, number] }[]
  doors: { vert: boolean; x0: number; z0: number; x1: number; z1: number }[]
  baffles: [number, number, number, number][]
  stairZones: [number, number, number][]
}
/** The generated Foundry map: `json` is maps/foundry.json and `snapshot` is maps/foundry.boxes.json, both as exact file text. */
export function build(seed?: number): { json: string; snapshot: string; plan: FoundryPlan }
