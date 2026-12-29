// Generator of the Foundry map (BL-185 to BL-189): a factory floor of rooms and corridors, a machine hall in the middle, four lofts, one roof.
// Same pattern as scripts/build-ridgeline.mjs: `build(seed)` returns { json, snapshot, plan }: the exact text of maps/foundry.json and maps/foundry.boxes.json and the layout the tests read;
// deterministic (own 32-bit generator, no clock, no environment, no file read); every coordinate rounds to 0.01 m. Axes (C3): +x east, +y up, -z north. Team A (Meridian) spawns in the west wing, team B (Ashfall) in the east wing.
// The plan is symmetric under a half turn about (70, 50): everything painted at (x, z) is also painted at (140 - x, 100 - z), so the sides are fair and no door lines up with its twin.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const FOUNDRY_SEED = 20261225
const W = 140
const D = 100
const RES = 2 // raster cells per metre: walls, machines and door edges lie on a 0.5 m grid
const NX = W * RES
const NZ = D * RES
const FLOOR = 3.4
const WALL_H = 6.8 // two floors: the shell is 6.8 m; the roof slab lies on it (ROOF)
const DOOR_W = 4
const STEP = 0.35
const HALF = 0.3
const EYE = 1.65
const EPS = 1e-6
const RISER = 0.34
const TREAD = 0.4
const BOUNDS = { min: [0, 0, 0], max: [W, 7.2, D] }
const MATERIALS = ['concrete', 'metal', 'wood', 'water', 'container', 'glass']
const ATTEMPTS = 12 // sub-attempts: the first layout that passes the generator's own checks is kept
const FIRST_ATTEMPT = 1 // attempt 0 builds another layout (other doors and furniture) that the sightline PATCHES below were not found for; the committed map is attempt 1's
const LAT = 4 // waypoint lattice (m) on each level; fill nodes on a finer lattice cover the narrow places
const FILL = 1
const THR = 2.4 // a fill point with a reachable node closer than this gets none
const LINK = 5.7 // longest edge (m) outside stairs
const LX0 = 2 // the lattice origin, so that the node set is symmetric under the half turn
const LZ0 = 2
const CRATE_GAP = 2.4 // free plan-view lane (m) kept around every low crate (BL-185 rule 14); 1.0 left lanes two soldiers could not pass
const ROOF = [6.8, 7.2] // the roof slab over the whole map: a lobbed grenade cannot fly over a wall into another room
/** Extra tall blocks [x0, z0, x1, z1, class] found by the sightline check (repair.mjs); painted with their half turn after the furniture. */
export const PATCHES = [[8,39,10.5,41.5,3],[124,59,126.5,61.5,3],[124,30,126.5,32.5,3],[13.5,68,16,70.5,3],[13.5,76,16,78.5,3],[124,17,126.5,19.5,3],[61.5,48.5,64,51,3],[76,48.5,78.5,51,3]]

// raster classes: [material, y0, y1]
const CLS = {
  1: ['concrete', 0, WALL_H], // wall
  2: ['concrete', 2.8, WALL_H], // door header
  3: ['metal', 0, 3.0], // machine: 3.0 m, so that a player on a 1.1 m crate (eye 2.75 m) cannot see over it
  4: ['container', 0, 3.0], // store block
  6: ['wood', 0, 1.1], // low crates
  11: ['metal', 0, 3.0], // tall machine
  12: ['concrete', 0, 3.0], // gantry pillar
  13: ['concrete', 0, 2.8], // door baffle: 2.8 m (eye 2.75 m on a crate stays under it)
  21: ['metal', 3.0, 3.4], // gantry slab (layer 1)
  22: ['metal', 3.4, 4.5], // gantry rail (layer 1)
}
const r = (v) => Math.round(v * 100) / 100
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const turn = (c) => [W - c[2], D - c[3], W - c[0], D - c[1]] // half turn of a rect [x0, z0, x1, z1]

// ---- the room grid, west half (the half turn paints the east half) --------------------------------------------------
const XL = [[1, 17], [17.5, 30.5], [31, 44], [44.5, 56.5]] // columns: spawn bays, then three rooms
const ZR = [[1, 12], [12.5, 24.5], [25, 37], [37.5, 49.5], [50, 62], [62.5, 74.5], [75, 87], [87.5, 99]] // eight rows of about 12 m
function cellsOf() {
  const cells = []
  for (let c = 0; c < 4; c++)
    for (let rr = 0; rr < 8; rr++) {
      if (c === 2 && rr === 4) continue // merged into (2, 3): the room of the capture point
      const z1 = c === 2 && rr === 3 ? ZR[4][1] : ZR[rr][1]
      cells.push({ id: `c${c}r${rr}`, rect: [XL[c][0], ZR[rr][0], XL[c][1], z1], bay: c === 0 })
    }
  // the hall column: a north chamber of four cells and the hall; the south chamber is the half turn of the north one
  cells.push({ id: 'NL0', rect: [57, 1, 69.5, 12] }, { id: 'NL1', rect: [57, 12.5, 69.5, 24.5] }, { id: 'NR0', rect: [70, 1, 83, 12] }, { id: 'NR1', rect: [70, 12.5, 83, 24.5] })
  cells.push({ id: 'hall', rect: [57, 25, 83, 75], hall: true })
  return cells
}

/** The generated Foundry map: `json` is maps/foundry.json and `snapshot` is maps/foundry.boxes.json, both as exact file text; `plan` is { rooms, doors, baffles, stairZones } (BL-185 rule 1). */
export function build(seed = FOUNDRY_SEED) {
  let last = null
  for (let tryNo = FIRST_ATTEMPT; tryNo < ATTEMPTS; tryNo++) {
    try {
      return attempt((seed ^ Math.imul(tryNo + 1, 0x9e3779b9)) >>> 0, seed, tryNo)
    } catch (e) {
      last = e
    }
  }
  throw new Error(`foundry: no attempt of ${ATTEMPTS} passed the generator checks for seed ${seed}: ${last?.message}`)
}

function attempt(sub, seed, tryNo) {
  const rng = mulberry32(sub)
  const layers = [new Uint8Array(NX * NZ), new Uint8Array(NX * NZ)]
  const rect = (a0, a1) => [Math.round(a0 * RES), Math.round(a1 * RES)]
  const paint = (x0, z0, x1, z1, cls, layer = 0) => {
    const [i0, i1] = rect(x0, x1)
    const [j0, j1] = rect(z0, z1)
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) layers[layer][j * NX + i] = cls
  }
  /** Paints a rect and its half turn. */
  const R = (x0, z0, x1, z1, cls, layer = 0) => {
    paint(x0, z0, x1, z1, cls, layer)
    const t = turn([x0, z0, x1, z1])
    paint(t[0], t[1], t[2], t[3], cls, layer)
  }

  // ---- cells, walls, doors --------------------------------------------------------------------------------------------
  const cells = cellsOf()
  const byId = new Map(cells.map((c) => [c.id, c]))
  const isBay = (id) => byId.get(id)?.bay === true
  R(0, 0, W, D, 1) // everything solid ...
  for (const c of cells) R(...c.rect, 0) // ... then the rooms are carved out
  // candidate doors: every pair of west-half cells whose rects are one wall apart
  const cand = []
  for (let i = 0; i < cells.length; i++)
    for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i].rect
      const b = cells[j].rect
      const zOv = [Math.max(a[1], b[1]), Math.min(a[3], b[3])]
      const xOv = [Math.max(a[0], b[0]), Math.min(a[2], b[2])]
      if (zOv[1] - zOv[0] >= 8) {
        const [l, rr] = a[2] <= b[0] ? [a, b] : [b, a]
        const gap = rr[0] - l[2]
        if (gap > 0 && gap <= 1.0) cand.push({ u: cells[i].id, v: cells[j].id, vert: true, c0: l[2], c1: rr[0], lo: zOv[0], hi: zOv[1] })
      }
      if (xOv[1] - xOv[0] >= 8) {
        const [l, rr] = a[3] <= b[1] ? [a, b] : [b, a]
        const gap = rr[1] - l[3]
        if (gap > 0 && gap <= 1.0) cand.push({ u: cells[i].id, v: cells[j].id, vert: false, c0: l[3], c1: rr[1], lo: xOv[0], hi: xOv[1] })
      }
    }
  // graph with both copies: a cell and its half turn ('T:id'); the hall is its own half turn
  const imgId = (id) => (id === 'hall' ? 'hall' : id.startsWith('T:') ? id.slice(2) : 'T:' + id)
  const nodes = new Set()
  for (const c of cells) (nodes.add(c.id), nodes.add(imgId(c.id)))
  const parent = new Map([...nodes].map((n) => [n, n]))
  const find = (n) => (parent.get(n) === n ? n : (parent.set(n, find(parent.get(n))), parent.get(n)))
  const join = (a, b) => parent.set(find(a), find(b))
  const chosen = []
  const addDoor = (e) => {
    const m = (e.lo + e.hi) / 2
    const bayPairE = isBay(e.u) && isBay(e.v)
    if (bayPairE) e.centre = Number(e.u.slice(3)) % 4 === 0 ? 5 : 13
    else e.centre = Math.round(m + (e.vert ? 0 : Math.round((rng() - 0.5) * 2 * 1.5))) // the middle of the shared wall (a door in a wall between rows) or within 1.5 m of it, so a baffle always fits
    chosen.push(e)
    join(e.u, e.v)
    join(imgId(e.u), imgId(e.v))
  }
  const used = new Set()
  const key = (e) => `${e.u}|${e.v}|${e.c0}`
  // forced: every bay opens to its room (east) and to the bay beside it (pairs 0-1, 2-3, 4-5, 6-7)
  for (const e of cand) {
    const bayEast = isBay(e.u) !== isBay(e.v) && e.vert
    const bayPair = isBay(e.u) && isBay(e.v) && Number(e.u.slice(3)) % 2 === 0
    if (bayEast || bayPair) (addDoor(e), used.add(key(e)))
  }
  const order = cand.filter((e) => !used.has(key(e)) && !(isBay(e.u) && isBay(e.v))).map((e) => ({ e, k: rng() })).sort((p, q) => p.k - q.k).map((p) => p.e)
  for (const e of order) if (find(e.u) !== find(e.v) || find(imgId(e.u)) !== find(imgId(e.v))) (addDoor(e), used.add(key(e)))
  for (const e of order) {
    if (used.has(key(e))) continue
    const toHall = e.u === 'hall' || e.v === 'hall'
    if (rng() < (toHall ? 0.8 : 0.3)) (addDoor(e), used.add(key(e)))
  }
  // the south chamber (the half turn of NL0..NR1) meets column 3 at rows 6 and 7: the west half's wall x = 56.5 there gets its two doors
  for (const [lo, hi] of [[75, 87], [87.5, 99]]) {
    const centre = Math.round((lo + hi) / 2 + Math.round((rng() - 0.5) * 3))
    chosen.push({ u: 'S', v: 'S', vert: true, c0: 56.5, c1: 57, lo, hi, centre })
  }
  const doors = []
  for (const e of chosen) {
    const d = e.vert
      ? { vert: true, x0: e.c0, x1: e.c1, z0: e.centre - DOOR_W / 2, z1: e.centre + DOOR_W / 2, u: e.u, v: e.v }
      : { vert: false, x0: e.centre - DOOR_W / 2, x1: e.centre + DOOR_W / 2, z0: e.c0, z1: e.c1, u: e.u, v: e.v }
    R(d.x0, d.z0, d.x1, d.z1, 0)
    R(d.x0, d.z0, d.x1, d.z1, 2)
    doors.push(d)
  }
  if (![...nodes].every((n) => find(n) === find('hall'))) throw new Error('the room graph is not connected')

  // ---- spawn pads, capture points ---------------------------------------------------------------------------------------
  const PAD_COUNT = [4, 3, 3, 3, 3, 3, 4, 3]
  const padsA = []
  ZR.forEach(([z0, z1], rr) => {
    const slots = []
    for (const x of [4, 8.5]) for (const z of [z0 + 2.5, (z0 + z1) / 2, z1 - 2.5]) slots.push([x, 0, z])
    for (const s of slots.slice(0, PAD_COUNT[rr])) padsA.push(s)
  })
  const padsB = padsA.map(([x, y, z]) => [W - x, y, D - z])
  const captures = [{ id: 'A', pos: [37.5, 0, 49.75] }, { id: 'B', pos: [70, 0, 50] }, { id: 'C', pos: [W - 37.5, 0, D - 49.75] }]
  const reserved = [...padsA, ...padsB].map((p) => [p[0], p[2], 1.8]).concat(captures.map((c) => [c.pos[0], c.pos[2], 5.2]))
  for (const [sx, sz] of [[59, 45], [59, 55], [81, 45], [81, 55]]) reserved.push([sx, sz, 4.2]) // the gantry stairs and their landings

  // ---- lofts: a 6 x 4 m platform at 3.4 m in the north-west corner of a room, a flight of 9 treads from its east end, rails on its open sides --------------
  const stairZones = []
  const flights = [] // {x0, z0, x1, z1, chain: [[x, y, z] ...]} ; chain runs from the top landing down to the ground landing
  const stairBoxes = []
  const loftCover = []
  const loftRooms = ['c1r2', 'c2r6']
  for (const id of loftRooms) {
    const [cx0, cz0] = byId.get(id).rect
    const lx0 = cx0
    const lz0 = cz0
    const lx1 = lx0 + 6
    const lz1 = lz0 + 4
    R(lx0, lz0, lx1, lz1, 21, 1)
    R(lx0, lz1 - 0.5, lx1, lz1, 22, 1) // south rail
    R(lx1 - 0.5, lz0, lx1, lz0 + 1, 22, 1) // east rail, either side of the stair opening z 1 to 3 from the room's north wall
    R(lx1 - 0.5, lz0 + 3, lx1, lz1, 22, 1)
    for (const turned of [false, true]) {
      const tx = (x) => (turned ? W - x : x)
      const tz = (z) => (turned ? D - z : z)
      for (let i = 1; i <= 9; i++) {
        const xa = lx1 + TREAD * (i - 1)
        const xb = lx1 + TREAD * i
        const top = r(FLOOR - RISER * i)
        const b0 = [xa, 0, lz0 + 1]
        const b1 = [xb, top, lz0 + 3]
        const mn = [Math.min(tx(b0[0]), tx(b1[0])), 0, Math.min(tz(b0[2]), tz(b1[2]))]
        const mx = [Math.max(tx(b0[0]), tx(b1[0])), top, Math.max(tz(b0[2]), tz(b1[2]))]
        stairBoxes.push({ min: mn, max: mx, material: 'metal' })
      }
      const zm = lz0 + 2
      const chain = [[lx1 - 0.8, FLOOR, zm]]
      for (const i of [2, 5, 8]) chain.push([lx1 + TREAD * (i - 0.5), r(FLOOR - RISER * i), zm])
      chain.push([lx1 + 9 * TREAD + 0.8, 0, zm])
      const rectF = [lx1, lz0 + 1, lx1 + 9 * TREAD, lz0 + 3]
      const rf = turned ? turn(rectF) : rectF
      flights.push({ x0: rf[0], z0: rf[1], x1: rf[2], z1: rf[3], chain: chain.map(([x, y, z]) => [tx(x), y, tz(z)]) })
    }
    for (const [cx, cz] of [[lx0 + 1.0, lz1 - 1.3], [lx1 - 1.2, lz1 - 1.3]]) loftCover.push([cx, FLOOR, cz], [W - cx, FLOOR, D - cz]) // two cover points behind the south rail, and their half turns
    reserved.push([lx1 + 2.4, lz0 + 2, 3.6]) // the stair and its landing stay clear of furniture and baffles
    stairZones.push([lx1 + 2.4, lz0 + 2, 3.6])
  }

  // ---- door baffles ------------------------------------------------------------------------------------------------------
  const free = (x0, z0, x1, z1) => {
    const [i0, i1] = rect(x0, x1)
    const [j0, j1] = rect(z0, z1)
    if (i0 < 0 || j0 < 0 || i1 > NX || j1 > NZ) return false
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) if (layers[0][j * NX + i]) return false
    for (const [cx, cz, rad] of stairZones) if (Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(z0 - cz, 0, cz - z1)) < rad) return false
    return true
  }
  const objects = []
  const baffles = [] // [x0, z0, x1, z1] with the half turns: the plan the tests read
  const BAFFLE_D = 2.0
  for (const d of doors) {
      const a = d.vert ? (d.z0 + d.z1) / 2 : (d.x0 + d.x1) / 2
      const bayDoor = isBay(d.u) || isBay(d.v)
      for (const side of [-1, 1]) {
        if (bayDoor && !d.vert) continue // bay to bay: the pads stand there
        if (bayDoor && d.vert && side < 0) continue // the pad side of a bay's door
        const [lo, hi] = [a - 3, a + 3]
        let box
        let test
        if (d.vert) {
          const o = side > 0 ? d.x1 + BAFFLE_D : d.x0 - BAFFLE_D - 1
          box = [o, lo, o + 1, hi]
          test = [o, lo - 2, o + 1, hi + 2]
        } else {
          const o = side > 0 ? d.z1 + BAFFLE_D : d.z0 - BAFFLE_D - 1
          box = [lo, o, hi, o + 1]
          test = [lo - 2, o, hi + 2, o + 1]
        }
        if (!free(...test)) continue
        R(...box, 13)
        objects.push({ min: [box[0], box[1]], max: [box[2], box[3]] })
        baffles.push(box, turn(box))
      }
    }

  // ---- furniture: seeded rejection sampling inside the rooms ----------------------------------------------------------
  const blocked = (x0, z0, x1, z1, gap) => {
    const [i0, i1] = rect(x0 - gap, x1 + gap)
    const [j0, j1] = rect(z0 - gap, z1 + gap)
    for (let j = Math.max(0, j0); j < Math.min(NZ, j1); j++) for (let i = Math.max(0, i0); i < Math.min(NX, i1); i++) if (layers[0][j * NX + i]) return true
    for (const [cx, cz, rad] of reserved) {
      const dx = Math.max(x0 - cx, 0, cx - x1)
      const dz = Math.max(z0 - cz, 0, cz - z1)
      if (Math.hypot(dx, dz) < rad) return true
    }
    return false
  }
  const SIZES = [[4, 2], [2, 4], [5, 2.5], [2.5, 5], [3, 3], [6, 2], [2, 6]]
  const KINDS = [3, 3, 11, 4]
  const furnish = (c, n, gap) => {
    const [x0, z0, x1, z1] = c.rect
    let placed = 0
    for (let t = 0; t < 400 && placed < n; t++) {
      const [w, d] = SIZES[Math.floor(rng() * SIZES.length)]
      const x = Math.round((x0 + rng() * (x1 - x0 - w)) * 2) / 2
      const z = Math.round((z0 + rng() * (z1 - z0 - d)) * 2) / 2
      if (x < x0 || z < z0 || x + w > x1 || z + d > z1) continue
      if (blocked(x, z, x + w, z + d, gap)) continue
      R(x, z, x + w, z + d, KINDS[Math.floor(rng() * KINDS.length)])
      objects.push({ min: [x, z], max: [x + w, z + d] })
      placed++
    }
  }
  const rngC = mulberry32((sub ^ 0x5bd1e995) >>> 0) // crates have their own stream, so they never move a machine
  const crate = (c) => {
    const [x0, z0, x1, z1] = c.rect
    for (let t = 0; t < 400; t++) {
      const x = Math.round((x0 + rngC() * (x1 - x0 - 1.5)) * 2) / 2
      const z = Math.round((z0 + rngC() * (z1 - z0 - 1.5)) * 2) / 2
      if (blocked(x, z, x + 1.5, z + 1.5, CRATE_GAP)) continue
      R(x, z, x + 1.5, z + 1.5, 6)
      objects.push({ min: [x, z], max: [x + 1.5, z + 1.5] })
      return
    }
  }
  // the hall: three banks of machines across the north half; banks 2 and 3 have one 3 m gap at alternating ends, bank 1 is painted from x 60 so both its ends are open and it leaves the door gaps z 29 to 33 of the hall walls (x 56.5 and x 83) unnarrowed; the south half is the half turn
  const HALL_BANKS = [[57, 29, 80, 31.5, 60], [60, 34.5, 83, 37], [57, 40, 80, 42.5]]
  const furnishHall = () => {
    for (const [x0, z0, x1, z1, from = x0] of HALL_BANKS) { // `from`: the bank is painted from there (the first bank leaves the two door gaps of the hall's west wall and their half turn open); the split below is drawn from x0 all the same, so no later draw moves
      // split a bank into machines 5 to 8 m long with a 0.0 m seam (one tall run looks like a production line); the kind changes along the bank
      let x = x0
      while (x < x1 - 0.1) {
        const w = Math.min(x1 - x, 4 + Math.floor(rng() * 4))
        const kind = KINDS[Math.floor(rng() * KINDS.length)]
        if (x + w > from) R(Math.max(x, from), z0, x + w, z1, kind)
        x += w
      }
      objects.push({ min: [from, z0], max: [x1, z1] })
    }
  }
  for (const c of cells) {
      if (c.bay) {
        furnish(c, 1, 2.6)
        continue
      }
      if (c.hall) (furnishHall(), furnish({ rect: [57, 43, 83, 50] }, 4, 2.0))
      else furnish(c, 2, 2.2)
    }

  for (const [x0, z0, x1, z1, cls] of PATCHES) {
    R(x0, z0, x1, z1, cls)
    objects.push({ min: [x0, z0], max: [x1, z1] })
  }
  for (const c of cells) if (!c.bay && !c.hall) crate(c) // one low crate a room where one fits

  // ---- boxes (greedy merge of the raster) -----------------------------------------------------------------------------
  const boxes = []
  for (let layer = 0; layer < 2; layer++) {
    const g = layers[layer]
    for (const c of [...new Set(g)].filter((v) => v).sort((a, b) => a - b)) {
      const [mat, y0, y1] = CLS[c]
      let open = new Map()
      const emit = (k, js, je) => {
        const [i0, i1] = k.split(',').map(Number)
        boxes.push({ min: [r(i0 / RES), y0, r(js / RES)], max: [r((i1 + 1) / RES), y1, r(je / RES)], material: mat })
      }
      for (let j = 0; j <= NZ; j++) {
        const runs = new Set()
        if (j < NZ) {
          for (let i = 0; i < NX; ) {
            if (g[j * NX + i] === c) {
              let k = i
              while (k + 1 < NX && g[j * NX + k + 1] === c) k++
              runs.add(`${i},${k}`)
              i = k + 1
            } else i++
          }
        }
        const next = new Map()
        for (const k of runs) next.set(k, open.has(k) ? open.get(k) : j)
        for (const [k, js] of open) if (!runs.has(k)) emit(k, js, j)
        open = next
      }
    }
  }
  for (const b of stairBoxes) boxes.push({ min: b.min.map(r), max: b.max.map(r), material: b.material })
  const plan = {
    rooms: cells.flatMap((c) => (c.hall ? [{ id: c.id, rect: c.rect }] : [{ id: c.id, rect: c.rect }, { id: 'T:' + c.id, rect: turn(c.rect) }])),
    doors: doors.flatMap((d) => [d, { ...d, x0: W - d.x1, z0: D - d.z1, x1: W - d.x0, z1: D - d.z0 }]).map((d) => ({ vert: d.vert, x0: d.x0, z0: d.z0, x1: d.x1, z1: d.z1 })),
    baffles,
    stairZones: stairZones.flatMap(([x, z, rad]) => [[x, z, rad], [W - x, D - z, rad]]), // [x, z, radius]: kept clear of baffles and furniture
  }
  const doorNodes = []
  for (const d of doors) {
    const m = d.vert ? (d.z0 + d.z1) / 2 : (d.x0 + d.x1) / 2
    const pts = d.vert ? [[d.x0 - 1, m], [(d.x0 + d.x1) / 2, m], [d.x1 + 1, m]] : [[m, d.z0 - 1], [m, (d.z0 + d.z1) / 2], [m, d.z1 + 1]]
    for (const [x, z] of pts) doorNodes.push([x, z])
  }
  const out = finish({ boxes, flights, objects, padsA, padsB, captures, seed, tryNo, doorNodes, doors, loftCover })
  out.boxes.push({ min: [0, ROOF[0], 0], max: [W, ROOF[1], D], material: 'concrete' }) // the roof: one slab over the whole map, added last (nothing below 6.8 m needs it, and it would slow every box query)
  const j = (v) => JSON.stringify(v)
  const block = (arr, pad = '    ') => `[\n${arr.map((v) => pad + j(v)).join(',\n')}\n  ]`
  const edgeRows = Array.from({ length: Math.ceil(out.edges.length / 10) }, (_, k) => '    ' + out.edges.slice(k * 10, k * 10 + 10).map(j).join(',')).join(',\n')
  const jsonText =
    `{\n  "id": "foundry",\n  "bounds": ${j(BOUNDS)},\n  "materials": ${j(MATERIALS)},\n` +
    `  "boxes": ${block(out.boxes)},\n  "spawns": ${block(out.spawns)},\n  "waypoints": ${block(out.waypoints)},\n` +
    `  "edges": [\n${edgeRows}\n  ],\n` +
    `  "coverPoints": ${block(out.coverPoints.map((pos) => ({ pos })))},\n  "capturePoints": ${block(out.captures.map((c) => ({ ...c, radius: 4 })))},\n` +
    `  "crateMax": 16,\n  "bodyguards": 5,\n  "buildings": ${block(out.buildings)}\n}\n`
  const snapshot = `[\n${out.boxes.map((b, id) => `  ${j({ id, min: b.min, max: b.max, material: b.material })}`).join(',\n')}\n]`
  stats = { ...out.stats, boxes: out.boxes.length }
  return { json: jsonText, snapshot, plan }
}

let stats = null

/** Standing tests, waypoints, edges, cover points and the lists the JSON needs. */
function finish({ boxes, flights, objects, padsA, padsB, captures, seed, tryNo, doorNodes, doors, loftCover }) {
  const CELL = 5
  const grid = new Map()
  boxes.forEach((b, i) => {
    for (let gx = Math.floor(b.min[0] / CELL); gx <= Math.floor(b.max[0] / CELL); gx++)
      for (let gz = Math.floor(b.min[2] / CELL); gz <= Math.floor(b.max[2] / CELL); gz++) {
        const k = gx * 1000 + gz
        if (!grid.has(k)) grid.set(k, [])
        grid.get(k).push(i)
      }
  })
  const anyNear = (x0, z0, x1, z1, f) => {
    for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++)
      for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) for (const i of grid.get(gx * 1000 + gz) ?? []) if (f(boxes[i])) return true
    return false
  }
  const bodyFree = (x, y, z, h) => !anyNear(x - h, z - h, x + h, z + h, (b) => b.min[0] < x + h - EPS && b.max[0] > x - h + EPS && b.min[2] < z + h - EPS && b.max[2] > z - h + EPS && b.min[1] < y + 1.8 - EPS && b.max[1] > y + STEP + 0.01 + EPS)
  const support = (x, y, z) => {
    let top = 0
    anyNear(x - HALF, z - HALF, x + HALF, z + HALF, (b) => {
      if (b.min[0] < x + HALF - EPS && b.max[0] > x - HALF + EPS && b.min[2] < z + HALF - EPS && b.max[2] > z - HALF + EPS && b.max[1] <= y + STEP + EPS) top = Math.max(top, b.max[1])
      return false
    })
    return top
  }
  const standable = (x, y, z, margin) => bodyFree(x, y, z, margin) && Math.abs(support(x, y, z) - y) <= 0.05
  const walkFlat = (a, b) => {
    const n = Math.ceil(dist2(a, b) / 0.25)
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n
      const z = a[2] + ((b[2] - a[2]) * k) / n
      if (!standable(x, a[1], z, 0.31)) return false
    }
    return true
  }
  // waypoints: the stair chains, the door nodes, a 2 m lattice on each level, then fill nodes on a 1 m lattice where none is within 1.45 m
  const wps = []
  const chainNodes = []
  const fixedEdges = []
  for (const f of flights) {
    const chain = f.chain.map((pos) => wps.push({ pos }) - 1)
    chainNodes.push(...chain)
    for (let k = 0; k + 1 < chain.length; k++) fixedEdges.push([chain[k], chain[k + 1]])
  }
  for (const [x, z] of doorNodes) for (const [px, pz] of [[x, z], [W - x, D - z]]) if (standable(px, 0, pz, 0.45)) wps.push({ pos: [px, 0, pz] })
  for (const y of [0, FLOOR]) {
    for (let x = LX0; x < W; x += LAT) for (let z = LZ0; z < D; z += LAT) if (standable(x, y, z, 0.45)) wps.push({ pos: [x, y, z] })
    for (let x = FILL; x < W; x += FILL)
      for (let z = FILL; z < D; z += FILL) {
        if (!standable(x, y, z, 0.45)) continue
        if (wps.some((w) => w.pos[1] === y && Math.hypot(w.pos[0] - x, w.pos[2] - z) < THR && walkFlat([x, y, z], w.pos))) continue // a node in reach already stands there
        wps.push({ pos: [x, y, z] })
      }
  }
  const edgeSet = new Set()
  const edges = []
  const link = (a, b) => {
    const k = a < b ? `${a},${b}` : `${b},${a}`
    if (edgeSet.has(k)) return
    edgeSet.add(k)
    edges.push([Math.min(a, b), Math.max(a, b)])
  }
  for (const [a, b] of fixedEdges) link(a, b)
  const hash = new Map()
  wps.forEach((w, i) => {
    const k = Math.floor(w.pos[0] / 5) * 1000 + Math.floor(w.pos[2] / 5)
    if (!hash.has(k)) hash.set(k, [])
    hash.get(k).push(i)
  })
  for (let i = 0; i < wps.length; i++) {
    const a = wps[i].pos
    for (let gx = Math.floor(a[0] / 5) - 1; gx <= Math.floor(a[0] / 5) + 1; gx++)
      for (let gz = Math.floor(a[2] / 5) - 1; gz <= Math.floor(a[2] / 5) + 1; gz++)
        for (const j of hash.get(gx * 1000 + gz) ?? []) {
          if (j <= i) continue
          const b = wps[j].pos
          if (Math.abs(a[1] - b[1]) > 0.01 || dist2(a, b) > LINK) continue
          if (walkFlat(a, b)) link(i, j)
        }
  }
  const adj = wps.map(() => [])
  for (const [a, b] of edges) (adj[a].push(b), adj[b].push(a))
  const comp = wps.map(() => -1)
  let best = 0
  let bestSize = 0
  for (let s = 0; s < wps.length; s++) {
    if (comp[s] >= 0) continue
    const stack = [s]
    comp[s] = s
    let size = 0
    while (stack.length) {
      const n = stack.pop()
      size++
      for (const m of adj[n]) if (comp[m] < 0) (comp[m] = s, stack.push(m))
    }
    if (size > bestSize) (best = s, bestSize = size)
  }
  const remap = new Map()
  const keep = []
  wps.forEach((w, i) => {
    if (comp[i] === best) (remap.set(i, keep.length), keep.push(w))
  })
  const waypoints = keep.map((w, id) => ({ id, pos: w.pos.map(r) }))
  const edgeList = edges.filter(([a, b]) => remap.has(a) && remap.has(b)).map(([a, b]) => [remap.get(a), remap.get(b)]).sort((p, q) => p[0] - q[0] || p[1] - q[1])
  const lost = wps.length - keep.length
  const spawns0 = [...padsA, ...padsB]
  if (chainNodes.some((i) => comp[i] !== best)) throw new Error('a loft or its stair is cut off from the main graph')
  const nearestIdx = (p) => wps.reduce((bi, w, i) => (w.pos[1] === 0 && Math.hypot(w.pos[0] - p[0], w.pos[2] - p[2]) < Math.hypot(wps[bi].pos[0] - p[0], wps[bi].pos[2] - p[2]) ? i : bi), wps.findIndex((w) => w.pos[1] === 0))
  for (const s of spawns0) if (comp[nearestIdx(s)] !== best) throw new Error('a spawn pad is cut off')
  if (lost > 40) throw new Error(`${lost} waypoints are cut off from the main graph`)
  const rayClear = (a, b) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    return !anyNear(Math.min(a[0], b[0]), Math.min(a[2], b[2]), Math.max(a[0], b[0]), Math.max(a[2], b[2]), (bx) => {
      let t0 = 0
      let t1 = 1
      for (let i = 0; i < 3; i++) {
        if (d[i] === 0) {
          if (!(a[i] >= bx.min[i] && a[i] <= bx.max[i])) return false
        } else {
          let u = (bx.min[i] - a[i]) / d[i]
          let v = (bx.max[i] - a[i]) / d[i]
          if (u > v) [u, v] = [v, u]
          t0 = Math.max(t0, u)
          t1 = Math.min(t1, v)
          if (t0 > t1) return false
        }
      }
      return true
    })
  }
  const coverPoints = []
  const wpNear = (p) => waypoints.some((w) => Math.abs(w.pos[1] - p[1]) < 0.01 && dist2(w.pos, p) < 4 && rayClear([p[0], p[1] + EYE, p[2]], [w.pos[0], w.pos[1] + 0.05, w.pos[2]]))
  for (const o of objects.flatMap((q) => [q, { min: [W - q.max[0], D - q.max[1]], max: [W - q.min[0], D - q.min[1]] }])) {
    const mx = (o.min[0] + o.max[0]) / 2
    const mz = (o.min[1] + o.max[1]) / 2
    const wide = o.max[0] - o.min[0] >= o.max[1] - o.min[1]
    const sides = wide ? [[mx, o.min[1] - 1], [mx, o.max[1] + 1]] : [[o.min[0] - 1, mz], [o.max[0] + 1, mz]]
    for (const [x0, z0] of sides) {
      const p = [r(x0), 0, r(z0)]
      if (!standable(p[0], 0, p[2], 0.35) || !wpNear(p)) continue
      if (coverPoints.some((c) => Math.hypot(c[0] - p[0], c[2] - p[2]) < 3.5)) continue
      coverPoints.push(p)
    }
  }
  for (const p of loftCover) {
    if (!standable(p[0], p[1], p[2], 0.35) || !wpNear(p)) throw new Error(`loft cover point ${p} is not usable`)
    coverPoints.push(p)
  }
  const spawns = [...padsA.map((pos) => ({ team: 'A', pos, yaw: -Math.PI / 2 })), ...padsB.map((pos) => ({ team: 'B', pos, yaw: Math.PI / 2 }))]
  for (const s of spawns) if (!standable(s.pos[0], 0, s.pos[2], 0.35)) throw new Error(`no support at ${s.pos}`)
  for (const c of captures) if (!standable(c.pos[0], 0, c.pos[2], 0.35)) throw new Error(`no support at capture ${c.id}`)
  const buildings = [{ id: 0, x0: 0, z0: 0, x1: W, z1: D, floors: 2, roofY: WALL_H, doorways: [], flights: flights.map((f) => ({ x0: r(f.x0), z0: r(f.z0), x1: r(f.x1), z1: r(f.z1), yBottom: 0, yTop: FLOOR })), windows: [0, 0] }]
  const stats = { seed, tryNo, boxes: boxes.length, waypoints: waypoints.length, edges: edgeList.length, coverPoints: coverPoints.length, spawnsA: padsA.length, spawnsB: padsB.length, doors: doors.length * 2 }
  return { boxes, waypoints, edges: edgeList, coverPoints, spawns, captures, buildings, objects, stats }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t0 = performance.now()
  const { json, snapshot } = build()
  const ms = Math.round(performance.now() - t0)
  writeFileSync(new URL('../maps/foundry.json', import.meta.url), json)
  writeFileSync(new URL('../maps/foundry.boxes.json', import.meta.url), snapshot)
  console.log(`foundry: ${JSON.stringify(stats)}, json ${json.length} B, snapshot ${snapshot.length} B, ${ms} ms`)
}
