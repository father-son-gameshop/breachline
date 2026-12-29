// Map schema (C8): types and validation. The loader for the bundled map is in saltworks.ts.
import { snap } from '../sim/nav'

export type Vec3 = [number, number, number]

export interface Box {
  min: Vec3
  max: Vec3
}
export interface MapBox extends Box {
  material: string
}
/** Optional building data (C8, BL-92); written by scripts/build-longshore.mjs, read by the bots (upstairs role, face-out), the radar and the map tests. */
export interface Building {
  id: number
  x0: number
  z0: number
  x1: number
  z1: number
  floors: number
  roofY: number
  doorways: { x0: number; z0: number; x1: number; z1: number }[]
  flights: { x0: number; z0: number; x1: number; z1: number; yBottom: number; yTop: number }[]
  windows: number[]
}
export interface MapData {
  id: string
  bounds: Box
  materials: string[]
  boxes: MapBox[]
  spawns: { team: 'A' | 'B'; pos: Vec3; yaw: number }[]
  waypoints: { id: number; pos: Vec3 }[]
  edges: [number, number][]
  coverPoints: { pos: Vec3 }[]
  capturePoints: { id: 'A' | 'B' | 'C'; pos: Vec3; radius: number }[]
  buildings?: Building[]
  /** Metres a bot sees an enemy at, 20 to 400; absent = no limit (BL-136). */
  botSight?: number
  /** Cap of ammo crates, 1 to 64; absent = `PICKUPS.max` (BL-134). */
  crateMax?: number
  /** ROAM pull (BL-139 knob 1): `share` of the ROAM goal draws picks a waypoint inside one of the `zones`; absent = every waypoint equally. */
  roamPull?: { share: number; zones: { x0: number; z0: number; x1: number; z1: number }[] }
  /** Bodyguards of a match on this map, 1 or 5; absent = 1 (BL-142). */
  bodyguards?: 0 | 1 | 5
  /** BL-213: nobody respawns and the match ends when a team has no living actor. */
  elimination?: boolean
  /** BL-214: the match is rounds (needs `elimination`). */
  rounds?: boolean
  /** BL-209: the highest walkable floor of a map with raised ground, 0 to 3.2 m; the radar's walls are told apart from floors by it. */
  floorTop?: number
  /** The rectangle the animals stay in (BL-140). */
  animalZone?: { x0: number; z0: number; x1: number; z1: number }
  /** Start positions of the animals, 0 to 8, inside `animalZone` (BL-140). */
  animals?: { x: number; z: number }[]
  /** Start positions of the roaming animals, 0 to 2, at most one of each kind (BL-147, BL-148). */
  roamers?: { kind: 'rover' | 'raker'; x: number; z: number }[]
}

const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))

function fail(msg: string): never {
  throw new Error(`invalid map: ${msg}`)
}

function checkBox(box: unknown, label: string): Box {
  const b = box as Box
  if (!b || !isVec3(b.min) || !isVec3(b.max)) fail(`${label} needs numeric min and max`)
  for (let i = 0; i < 3; i++) if (b.min[i]! > b.max[i]!) fail(`${label} has min > max on axis ${i}`)
  return b
}

/** Checks raw JSON against C8 and returns it typed; throws a clear error otherwise. */
export function validateMap(raw: unknown): MapData {
  const m = raw as MapData
  if (!m || typeof m !== 'object') fail('not an object')
  for (const key of ['id', 'bounds', 'materials', 'boxes', 'spawns', 'waypoints', 'edges', 'coverPoints', 'capturePoints']) {
    if (!(key in m)) fail(`missing key "${key}"`)
  }
  const bounds = checkBox(m.bounds, 'bounds')
  m.boxes.forEach((b, i) => {
    checkBox(b, `box ${i}`)
    if (!m.materials.includes(b.material)) fail(`box ${i} has unknown material "${b.material}"`)
    for (let a = 0; a < 3; a++) {
      if (b.min[a]! < bounds.min[a]! || b.max[a]! > bounds.max[a]!) fail(`box ${i} lies outside the bounds`)
    }
  })
  const ids = new Set(m.waypoints.map((w) => w.id))
  m.waypoints.forEach((w, i) => {
    if (!isVec3(w.pos)) fail(`waypoint ${i} needs a numeric pos`)
  })
  for (const [a, b] of m.edges) {
    if (!ids.has(a) || !ids.has(b)) fail(`edge [${a}, ${b}] refers to a missing waypoint`)
  }
  for (const s of m.spawns) if (!isVec3(s.pos) || (s.team !== 'A' && s.team !== 'B')) fail('bad spawn')
  for (const c of m.coverPoints) if (!isVec3(c.pos)) fail('bad cover point')
  for (const c of m.capturePoints) if (!isVec3(c.pos)) fail('bad capture point')
  m.buildings?.forEach((b, i) => {
    for (const key of ['x0', 'z0', 'x1', 'z1', 'floors', 'roofY'] as const) {
      if (typeof b?.[key] !== 'number' || !Number.isFinite(b[key])) fail(`building ${i} needs a numeric ${key}`)
    }
    if (!Array.isArray(b.flights)) fail(`building ${i} needs a flights array`)
  })
  validateBigBattleFields(m, bounds)
  return m
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** C8 `roamers` (BL-147, BL-148): 0 to 2 entries, at most one of each kind, inside the bounds and in no box, the C8 snap within 10 m flat, and one connected waypoint graph. */
function validateRoamers(m: MapData, bounds: Box): void {
  const roamers = m.roamers!
  if (!Array.isArray(roamers) || roamers.length > 2) fail('roamers must be an array of 0 to 2 entries')
  roamers.forEach((r, i) => {
    if (!r || (r.kind !== 'rover' && r.kind !== 'raker')) fail(`roamer ${i} needs kind "rover" or "raker"`)
    if (!isNum(r.x) || !isNum(r.z)) fail(`roamer ${i} needs numeric x and z`)
    if (roamers.findIndex((o) => o.kind === r.kind) !== i) fail(`roamers may hold at most one ${r.kind}`)
    if (r.x < bounds.min[0] || r.x > bounds.max[0] || r.z < bounds.min[2] || r.z > bounds.max[2]) fail(`roamer ${i} lies outside the bounds`)
    if (m.boxes.some((b) => r.x > b.min[0] && r.x < b.max[0] && r.z > b.min[2] && r.z < b.max[2])) fail(`roamer ${i} starts inside a box`)
    const p: Vec3 = [r.x, bounds.min[1], r.z]
    const w = m.waypoints[snap(m, p)]
    if (!w || Math.hypot(w.pos[0] - r.x, w.pos[2] - r.z) > 10) fail(`roamer ${i} has no waypoint within 10 m`)
  })
  if (roamers.length > 0) {
    const index = new Map(m.waypoints.map((w, i) => [w.id, i]))
    const adj: number[][] = m.waypoints.map(() => [])
    for (const [a, b] of m.edges) {
      adj[index.get(a)!]!.push(index.get(b)!)
      adj[index.get(b)!]!.push(index.get(a)!)
    }
    const seen = new Set<number>([0])
    const todo = [0]
    for (let n = todo.pop(); n !== undefined; n = todo.pop()) for (const o of adj[n]!) if (!seen.has(o)) (seen.add(o), todo.push(o))
    if (seen.size !== m.waypoints.length) fail('a map with roamers needs one connected waypoint graph')
  }
}

/** The optional fields of C8 added for the big battle (BL-134, BL-136, BL-140, BL-142), and the team A spawn minimum of the maps that have them. */
function validateBigBattleFields(m: MapData, bounds: Box): void {
  const { botSight, crateMax, bodyguards, animalZone, animals } = m
  if (botSight !== undefined && !(isNum(botSight) && botSight >= 20 && botSight <= 400)) fail(`botSight must be a number from 20 to 400, got ${String(botSight)}`)
  if (crateMax !== undefined && !(Number.isInteger(crateMax) && crateMax >= 1 && crateMax <= 64)) fail(`crateMax must be a whole number from 1 to 64, got ${String(crateMax)}`)
  if (bodyguards !== undefined && bodyguards !== 0 && bodyguards !== 1 && bodyguards !== 5) fail(`bodyguards must be 0, 1 or 5, got ${String(bodyguards)}`)
  if (m.elimination !== undefined && typeof m.elimination !== 'boolean') fail(`elimination must be true or false, got ${String(m.elimination)}`)
  if (m.rounds !== undefined && typeof m.rounds !== 'boolean') fail(`rounds must be true or false, got ${String(m.rounds)}`)
  if (m.rounds && !m.elimination) fail('rounds needs elimination')
  if (m.floorTop !== undefined && !(isNum(m.floorTop) && m.floorTop >= 0 && m.floorTop <= 3.2)) fail(`floorTop must be a number from 0 to 3.2, got ${String(m.floorTop)}`)
  if (animalZone !== undefined) {
    const z = animalZone
    if (!z || !isNum(z.x0) || !isNum(z.z0) || !isNum(z.x1) || !isNum(z.z1)) fail('animalZone needs numeric x0, z0, x1 and z1')
    if (!(z.x0 < z.x1 && z.z0 < z.z1)) fail('animalZone needs x0 < x1 and z0 < z1')
    if (z.x1 - z.x0 < 4 || z.z1 - z.z0 < 4) fail('animalZone must be at least 4 m wide and deep') // `wander` draws goals 1 m inside the edge (fix-2)
    if (z.x0 < bounds.min[0] || z.x1 > bounds.max[0] || z.z0 < bounds.min[2] || z.z1 > bounds.max[2]) fail('animalZone lies outside the bounds')
  }
  if (animals !== undefined) {
    if (!Array.isArray(animals) || animals.length > 8) fail('animals must be an array of 0 to 8 start positions')
    if (animals.length > 0 && animalZone === undefined) fail('animals need an animalZone')
    animals.forEach((a, i) => {
      if (!a || !isNum(a.x) || !isNum(a.z)) fail(`animal ${i} needs numeric x and z`)
      const z = animalZone!
      if (a.x < z.x0 || a.x > z.x1 || a.z < z.z0 || a.z > z.z1) fail(`animal ${i} lies outside the animalZone`)
      if (m.boxes.some((b) => a.x > b.min[0] && a.x < b.max[0] && a.z > b.min[2] && a.z < b.max[2])) fail(`animal ${i} starts inside a box`)
    })
  }
  if (animalZone !== undefined) {
    // the zone itself, at any height: no animal can wander into a wall (BL-140 rule 1)
    const z = animalZone
    const hit = m.boxes.findIndex((b) => b.min[0] < z.x1 && b.max[0] > z.x0 && b.min[2] < z.z1 && b.max[2] > z.z0)
    if (hit >= 0) fail(`animalZone overlaps box ${hit}`)
  }
  if (m.roamPull !== undefined) {
    const p = m.roamPull
    if (!p || !(isNum(p.share) && p.share > 0 && p.share <= 1)) fail('roamPull.share must be a number above 0 and at most 1')
    if (!Array.isArray(p.zones) || p.zones.length < 1 || p.zones.length > 4) fail('roamPull.zones must hold 1 to 4 zones')
    p.zones.forEach((z, i) => {
      if (!z || !isNum(z.x0) || !isNum(z.z0) || !isNum(z.x1) || !isNum(z.z1) || !(z.x0 < z.x1 && z.z0 < z.z1)) fail(`roamPull zone ${i} needs numeric x0 < x1 and z0 < z1`)
      if (z.x0 < bounds.min[0] || z.x1 > bounds.max[0] || z.z0 < bounds.min[2] || z.z1 > bounds.max[2]) fail(`roamPull zone ${i} lies outside the bounds`)
      if (!m.waypoints.some((w) => w.pos[0] >= z.x0 && w.pos[0] <= z.x1 && w.pos[2] >= z.z0 && w.pos[2] <= z.z1)) fail(`roamPull zone ${i} holds no waypoint`)
    })
  }
  if (m.roamers !== undefined) validateRoamers(m, bounds)
  // a five-guard map needs team A to hold 25 actors (BL-146): teamCount is built later, so this is the contract minimum from the data (amended fix-2: only `bodyguards` 5, not any new field)
  if (bodyguards === 5) {
    const a = m.spawns.filter((s) => s.team === 'A').length
    if (a < 25) fail(`team A has ${a} spawns, at least 25 are needed`)
  }
}
