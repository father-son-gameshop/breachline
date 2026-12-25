// Generator of the Ridgeline map (BL-138). THE only author of maps/ridgeline.json and maps/ridgeline.boxes.json:
// never edit those by hand. Run `node scripts/build-ridgeline.mjs` to write both; `build()` returns them as strings.
// Axes (C3): +x east, +y up, -z north. Team A (Meridian) spawns in the west band, team B (Ashfall) in the east band. Original layout.
// The building, stair and wall code is copied from scripts/build-longshore.mjs and adapted (not shared, so Longshore's bytes stay).
// Deterministic: its own 32-bit generator, no clock, no system random, no file or network read; every coordinate rounds to 0.01 m.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const RIDGELINE_SEED = 20261218

/** The landmarks (BL-138 rule 8): a tower or stack is tall (height 12 m or more), a ridge is long (length 40 m or more). */
export const LANDMARKS = [
  { name: 'Lantern Mast', kind: 'tower', x: 180, z: 30, height: 18, length: 8 },
  { name: 'Kiln Stack', kind: 'stack', x: 180, z: 240, height: 16, length: 8 },
  { name: 'West Ridge', kind: 'ridge', x: 108.6, z: 135, height: 8, length: 48 },
  { name: 'East Ridge', kind: 'ridge', x: 251.4, z: 135, height: 8, length: 48 },
  { name: 'Beacon Frame', kind: 'tower', x: 30, z: 15, height: 14, length: 8 },
  { name: 'Signal Frame', kind: 'tower', x: 330, z: 255, height: 14, length: 8 },
]

const FLOOR = 3.4 // WORLD.floorHeight (tuning.ts)
const SLAB = 0.2 // WORLD.slab
const T = 0.3 // outer wall thickness
const RISER = 0.34
const TREAD = 0.4
const FLIGHT_W = 1.8
const LANDING = 1.2 // flat run between two flights of one stack, so a 0.34 m step is never two in a row
const DOOR_W = 2.0
const DOOR_H = 2.4
const WIN_W = 3.0
const SILL = 1.0
const WIN_TOP = 2.4
const STEP = 0.35 // MOVE.stepUp
const HALF = 0.3 // BODY.width / 2
const EYE = 1.65
const EPS = 1e-6
const BOUNDS = { min: [0, 0, 0], max: [360, 18, 270] }
const W = 360
const CENTER = [180, 135]
const ZONE = { x0: 160, z0: 115, x1: 200, z1: 155 } // the animal zone (BL-140)
const ANIMALS = [{ x: 170, z: 135 }, { x: 180, z: 125 }, { x: 190, z: 145 }]
// BL-139 knob 1 (PLAYTEST): 60 % of the ROAM goal draws go to the central field and the two flanks (north and south strips)
const ROAM_PULL = { share: 0.6, zones: [{ x0: 120, z0: 0, x1: 240, z1: 270 }, { x0: 60, z0: 0, x1: 300, z1: 55 }, { x0: 60, z0: 215, x1: 300, z1: 270 }] }
const ROAMERS = [{ kind: 'rover', x: 180, z: 40 }, { kind: 'raker', x: 180, z: 230 }] // BL-147, BL-148: mirror images about x = 180
const CONTAINER_H = 2.4 // single containers are 2.4 m so they may stand in the low-cover middle (rule 6)
const LAT = 10 // waypoint lattice step; edges up to 14.2 m reach the diagonals
const ATTEMPTS = 12

const r = (v) => Math.round(v * 100) / 100
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
const rectDist = (a, b) => Math.hypot(Math.max(a[0] - b[2], 0, b[0] - a[2]), Math.max(a[1] - b[3], 0, b[1] - a[3]))
const pointRectDist = (x, z, a) => Math.hypot(Math.max(a[0] - x, 0, x - a[2]), Math.max(a[1] - z, 0, z - a[3]))

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296)
  }
}

// west half of the buildings [x0, z0, width, depth, floors]; the east half is the mirror image (x -> 360 - x)
const WEST_BUILDINGS = [
  [74, 22, 20, 14, 3],
  [112, 50, 18, 14, 2],
  [74, 232, 20, 14, 3],
  [112, 205, 18, 14, 2],
  [70, 100, 18, 14, 2],
  [70, 158, 18, 14, 2],
]

// pad grid of one team: 4 columns by 7 rows (12 m by 30 m apart), z 45 to 225
const PAD_X = [10, 22, 34, 46]
const PAD_Z = [45, 75, 105, 135, 165, 195, 225]

/** One attempt of the build: throws an Error with the reason when a check of the generator fails (build() then tries the next attempt). */
function attempt(seed, tryNo) {
  const rng = mulberry32((seed ^ Math.imul(tryNo + 1, 0x9e3779b9)) >>> 0)
  const boxes = []
  const add = (x0, y0, z0, x1, y1, z1, material = 'concrete') => {
    boxes.push({ min: [r(x0), r(y0), r(z0)], max: [r(x1), r(y1), r(z1)], material })
    return boxes.length - 1
  }

  // ---- buildings -------------------------------------------------------------------------------------------------
  const buildings = []
  const levels = [] // walkable interior levels {xa, xb, za, zb, y} for the waypoint lattice
  const fixedWps = [] // explicit waypoints (landings, stair treads, doors): {pos, kind}
  const fixedEdges = [] // explicit edges between fixedWps indexes [a, b, 'stair' | 'flat']
  const coverObjs = [] // {min:[x,z], max:[x,z], y}

  /** One wall run: solid spans between openings; a door gets a header, a window a sill box, a glass pane and a lintel. */
  function wall(alongX, c0, c1, lo, hi, yb, yt, ops) {
    const box = (a, b, y0, y1, mat = 'concrete') => (alongX ? add(a, y0, c0, b, y1, c1, mat) : add(c0, y0, a, c1, y1, b, mat))
    let cur = lo
    for (const op of [...ops].sort((p, q) => p.a - q.a)) {
      if (op.a > cur) box(cur, op.a, yb, yt)
      if (op.kind === 'door') box(op.a, op.b, yb + DOOR_H, yt)
      else {
        box(op.a, op.b, yb, yb + SILL)
        box(op.a, op.b, yb + SILL, yb + WIN_TOP, 'glass')
        box(op.a, op.b, yb + WIN_TOP, yt)
      }
      cur = op.b
    }
    if (hi > cur) box(cur, hi, yb, yt)
  }

  function building(id, x0, z0, Wd, D, floors) {
    const x1 = x0 + Wd
    const z1 = z0 + D
    const xi0 = x0 + T
    const xi1 = x1 - T
    const zi0 = z0 + T
    const zi1 = z1 - T
    const zc = (z0 + z1) / 2
    const cx = (x0 + x1) / 2
    const doorN = x1 - T - 5
    const doorS = x0 + T + 3
    const roofY = floors * FLOOR
    const doorways = [
      { x0: doorN, z0, x1: doorN + DOOR_W, z1: z0 + T },
      { x0: doorS, z0: z1 - T, x1: doorS + DOOR_W, z1 },
    ]
    const win = [{ a: zc - WIN_W / 2, b: zc + WIN_W / 2, kind: 'win' }]
    for (let f = 1; f <= floors; f++) {
      const yb = (f - 1) * FLOOR
      const yt = yb + FLOOR
      wall(true, z0, z0 + T, x0, x1, yb, yt, f === 1 ? [{ a: doorN, b: doorN + DOOR_W, kind: 'door' }] : [])
      wall(true, z1 - T, z1, x0, x1, yb, yt, f === 1 ? [{ a: doorS, b: doorS + DOOR_W, kind: 'door' }] : [])
      wall(false, x0, x0 + T, zi0, zi1, yb, yt, win)
      wall(false, x1 - T, x1, zi0, zi1, yb, yt, win)
      levels.push({ xa: xi0 + 1.2, xb: xi1 - 1.0, za: zi0 + 1.4, zb: zi1 - 1.0, y: yb })
      // two low walls for cover on every floor, well away from the window walls
      const lw = (ax, az, bx, bz) => {
        add(ax, yb, az, bx, yb + 1.1, bz, 'wood')
        coverObjs.push({ min: [ax, az], max: [bx, bz], y: yb })
      }
      lw(cx - 5.5, zc + 0.7, cx - 2.5, zc + 1.3)
      lw(cx + 2.7, zc - 3.0, cx + 3.3, zc)
      lw(cx - 1.5, zc + 3.4, cx + 1.5, zc + 4.0) // a third one (Ridgeline only): the map needs at least 40 cover points upstairs
      // doorway waypoints: one outside, one inside, on the ground floor only
      if (f === 1) {
        for (const [dx, inZ, outZ] of [
          [doorN, z0 + T + 1.0, z0 - 1.0],
          [doorS, z1 - T - 1.0, z1 + 1.0],
        ]) {
          const a = fixedWps.push({ pos: [dx + DOOR_W / 2, 0, inZ], kind: 'door' }) - 1
          const b = fixedWps.push({ pos: [dx + DOOR_W / 2, 0, outZ], kind: 'door' }) - 1
          fixedEdges.push([a, b, 'flat'])
        }
      }
    }
    // roof slab
    add(x0, roofY - SLAB, z0, x1, roofY, z1)

    // two stacks of straight flights, one along the north inner wall (runs east) and one along the south (runs west)
    const stacks = [
      { d: 1, A: xi0 + 1.2, za: zi0, zb: zi0 + FLIGHT_W },
      { d: -1, A: xi1 - 1.2, za: zi1 - FLIGHT_W, zb: zi1 },
    ]
    const flightRun = (st, f) => {
      const s = st.A + st.d * (3.6 + LANDING) * (f - 1)
      const e = s + st.d * 9 * TREAD
      return { s, e, xmin: Math.min(s, e), xmax: Math.max(s, e), yb: (f - 1) * FLOOR }
    }
    const flights = []
    for (const st of stacks) {
      const zmid = (st.za + st.zb) / 2
      const chain = [fixedWps.push({ pos: [st.A - st.d * LANDING / 2, 0, zmid], kind: 'landing' }) - 1]
      for (let f = 1; f < floors; f++) {
        const { s, e, xmin, xmax, yb } = flightRun(st, f)
        for (let i = 1; i <= 9; i++) {
          const a = s + st.d * TREAD * (i - 1)
          const b = s + st.d * TREAD * i
          add(Math.min(a, b), yb, st.za, Math.max(a, b), yb + RISER * i, st.zb, 'metal')
        }
        for (const i of [2, 5, 8]) chain.push(fixedWps.push({ pos: [s + st.d * TREAD * (i - 0.5), yb + RISER * i, zmid], kind: 'tread' }) - 1)
        chain.push(fixedWps.push({ pos: [e + st.d * LANDING / 2, f * FLOOR, zmid], kind: 'landing' }) - 1)
        flights.push({ x0: xmin, z0: st.za, x1: xmax, z1: st.zb, yBottom: yb, yTop: f * FLOOR })
      }
      for (let k = 0; k + 1 < chain.length; k++) fixedEdges.push([chain[k], chain[k + 1], 'stair'])
    }
    // floor slabs with an opening over each flight that arrives on them
    for (let k = 2; k <= floors; k++) {
      const yk = (k - 1) * FLOOR
      const n = flightRun(stacks[0], k - 1)
      const s = flightRun(stacks[1], k - 1)
      const nz = zi0 + FLIGHT_W
      const sz = zi1 - FLIGHT_W
      add(x0, yk - SLAB, z0, n.xmin, yk, nz)
      add(n.xmax, yk - SLAB, z0, x1, yk, nz)
      add(x0, yk - SLAB, sz, s.xmin, yk, z1)
      add(s.xmax, yk - SLAB, sz, x1, yk, z1)
      add(x0, yk - SLAB, nz, x1, yk, sz)
    }
    flights.sort((p, q) => p.yBottom - q.yBottom)
    buildings.push({
      id, x0, z0, x1, z1, floors, roofY, doorways, flights,
      windows: Array.from({ length: floors }, () => 2),
    })
  }

  // perimeter walls
  add(0, 0, 0, 1, 5, 270)
  add(359, 0, 0, 360, 5, 270)
  add(1, 0, 0, 359, 5, 1)
  add(1, 0, 269, 359, 5, 270)

  // landmarks: nobody can climb them (no box step of 0.5 m or less anywhere near)
  const landRects = []
  for (const L of LANDMARKS) {
    if (L.kind === 'tower') {
      const { x: cx, z: cz, height: H } = L
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(cx + sx * 2.5 - 0.5, 0, cz + sz * 2.5 - 0.5, cx + sx * 2.5 + 0.5, H, cz + sz * 2.5 + 0.5, 'metal')
      for (const y of [H * 0.35, H * 0.65]) {
        add(cx - 3, y, cz - 3, cx + 3, y + 0.5, cz - 2.4, 'metal')
        add(cx - 3, y, cz + 2.4, cx + 3, y + 0.5, cz + 3, 'metal')
        add(cx - 3, y, cz - 2.4, cx - 2.4, y + 0.5, cz + 2.4, 'metal')
        add(cx + 2.4, y, cz - 2.4, cx + 3, y + 0.5, cz + 2.4, 'metal')
      }
      add(cx - 4, H - 0.8, cz - 4, cx + 4, H, cz + 4, 'metal')
      landRects.push([cx - 4, cz - 4, cx + 4, cz + 4])
    } else if (L.kind === 'stack') {
      const { x: cx, z: cz, height: H } = L
      add(cx - 4, 0, cz - 4, cx + 4, 3, cz + 4)
      add(cx - 2.5, 0, cz - 2.5, cx + 2.5, H, cz + 2.5, 'container')
      add(cx - 3, H - 0.8, cz - 3, cx + 3, H, cz + 3, 'metal')
      landRects.push([cx - 4, cz - 4, cx + 4, cz + 4])
    } else {
      const { x: cx, z: cz, height: H, length: len } = L
      add(cx - 0.6, 0, cz - len / 2, cx + 0.6, H, cz + len / 2)
      for (const [i, dz] of [-18, -6, 6, 18].entries()) {
        const side = i % 2 ? 1 : -1
        add(side > 0 ? cx + 0.6 : cx - 3, 0, cz + dz - 0.6, side > 0 ? cx + 3 : cx - 0.6, 4.5, cz + dz + 0.6)
      }
      landRects.push([cx - 3, cz - len / 2, cx + 3, cz + len / 2])
    }
  }

  // buildings: the west half (a few metres of seeded jitter) and its mirror image in the east
  const placed = WEST_BUILDINGS.map(([x0, z0, wd, d, fl]) => [x0 + Math.floor(rng() * 5) - 2, z0 + Math.floor(rng() * 3) - 1, wd, d, fl])
  const all = [...placed, ...placed.map(([x0, z0, wd, d, fl]) => [W - (x0 + wd), z0, wd, d, fl])]
  all.forEach(([x0, z0, wd, d, fl], id) => building(id, x0, z0, wd, d, fl))
  const bRects = buildings.map((b) => [b.x0, b.z0, b.x1, b.z1])

  // ---- pads and capture points -----------------------------------------------------------------------------------
  const padsA = PAD_Z.flatMap((z) => PAD_X.map((x) => [x, 0, z]))
  const padsB = padsA.map(([x, y, z]) => [W - x, y, z])
  const capturePoints = [[90, 135], [180, 95], [270, 135]].map(([x, z], i) => ({ id: 'ABC'[i], pos: [x, 0, z], radius: 4 }))
  const noGo = [[CENTER[0] - 30, CENTER[1] - 30, CENTER[0] + 30, CENTER[1] + 30]] // the animal zone with 6 m and room to walk around it

  // ---- cover objects: crates, barriers, containers and stacks of two, by seeded rejection sampling ------------------
  const objRects = []
  const TYPES = [
    ['crate', 0.3],
    ['barrier', 0.28],
    ['lbarrier', 0.08],
    ['container', 0.24],
    ['stack', 0.1],
  ]
  const pick = (low) => {
    const list = low ? TYPES.filter(([n]) => n !== 'stack') : TYPES
    let u = rng() * list.reduce((s, [, w]) => s + w, 0)
    for (const [n, w] of list) if ((u -= w) < 0) return n
    return list.at(-1)[0]
  }
  const wantObjects = 250
  for (let tries = 0; tries < 30000 && objRects.length < wantObjects; tries++) {
    const x = Math.round((6 + rng() * 348) * 2) / 2
    const z = Math.round((6 + rng() * 258) * 2) / 2
    const dc = Math.hypot(x - CENTER[0], z - CENTER[1])
    const inBase = x < 58 || x > W - 58
    const low = dc < 66 || inBase
    if (rng() > (dc < 80 ? 0.6 : inBase ? 0.5 : 1)) continue
    const type = pick(low)
    const along = rng() < 0.5
    const [dx, dz, h] =
      type === 'crate' ? [1.2, 1.2, 1.2]
      : type === 'barrier' ? (along ? [4, 0.4, 1.1] : [0.4, 4, 1.1])
      : type === 'lbarrier' ? (along ? [6, 0.4, 1.1] : [0.4, 6, 1.1])
      : type === 'container' ? (along ? [6, 2.4, CONTAINER_H] : [2.4, 6, CONTAINER_H])
      : along ? [6, 2.4, CONTAINER_H * 2] : [2.4, 6, CONTAINER_H * 2]
    const rect = [x, z, x + dx, z + dz]
    if (rect[0] < 3 || rect[1] < 3 || rect[2] > W - 3 || rect[3] > 267) continue
    if (h > 2.4 && pointRectDist(CENTER[0], CENTER[1], rect) < 66) continue
    if (noGo.some((n) => rectDist(rect, n) <= 0)) continue
    if (capturePoints.some((c) => pointRectDist(c.pos[0], c.pos[2], rect) < 10)) continue
    if ([...padsA, ...padsB].some((p) => pointRectDist(p[0], p[2], rect) < 6)) continue
    if (bRects.some((b) => rectDist(rect, b) < 4)) continue
    if (landRects.some((b) => rectDist(rect, b) < 6)) continue
    if (objRects.some((o) => rectDist(rect, o) < 3)) continue
    objRects.push(rect)
    const mat = type === 'crate' ? 'wood' : type === 'container' || type === 'stack' ? 'container' : 'concrete'
    add(rect[0], 0, rect[1], rect[2], Math.min(h, CONTAINER_H), rect[3], mat)
    if (type === 'stack') add(rect[0], CONTAINER_H, rect[1], rect[2], h, rect[3], mat)
    coverObjs.push({ min: [rect[0], rect[1]], max: [rect[2], rect[3]], y: 0 })
  }

  // ---- spatial index and checks ----------------------------------------------------------------------------------
  const CELL = 5
  const grid = new Map()
  boxes.forEach((b, i) => {
    for (let gx = Math.floor(b.min[0] / CELL); gx <= Math.floor(b.max[0] / CELL); gx++)
      for (let gz = Math.floor(b.min[2] / CELL); gz <= Math.floor(b.max[2] / CELL); gz++) {
        const key = gx * 1000 + gz
        if (!grid.has(key)) grid.set(key, [])
        grid.get(key).push(i)
      }
  })
  /** Calls f(box) for every box in the cells of the rectangle (a box can come twice; harmless for the tests below); stops when f returns true. */
  const anyNear = (x0, z0, x1, z1, f) => {
    for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++)
      for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) for (const i of grid.get(gx * 1000 + gz) ?? []) if (f(boxes[i])) return true
    return false
  }
  /** True when a body of half-width h standing at (x, y, z) overlaps no box above the step-up height. */
  const bodyFree = (x, y, z, h) =>
    !anyNear(x - h, z - h, x + h, z + h, (b) => b.min[0] < x + h - EPS && b.max[0] > x - h + EPS && b.min[2] < z + h - EPS && b.max[2] > z - h + EPS && b.min[1] < y + 1.8 - EPS && b.max[1] > y + STEP + 0.01 + EPS)
  /** The C8 support rule: highest box top under the footprint at or below y + 0.35 (the ground counts). */
  const support = (x, y, z) => {
    let top = BOUNDS.min[1]
    anyNear(x - HALF, z - HALF, x + HALF, z + HALF, (b) => {
      if (b.min[0] < x + HALF - EPS && b.max[0] > x - HALF + EPS && b.min[2] < z + HALF - EPS && b.max[2] > z - HALF + EPS && b.max[1] <= y + STEP + EPS) top = Math.max(top, b.max[1])
      return false
    })
    return top
  }
  const standable = (x, y, z, margin) => bodyFree(x, y, z, margin) && Math.abs(support(x, y, z) - y) <= 0.05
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
  const walkFlat = (a, b) => {
    const n = Math.ceil(dist2(a, b) / 0.25)
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n
      const z = a[2] + ((b[2] - a[2]) * k) / n
      if (!standable(x, a[1], z, 0.34)) return false
    }
    return true
  }

  // ---- waypoints -------------------------------------------------------------------------------------------------
  const wps = [] // {pos}
  const inBuilding = (x, z) => buildings.some((b) => x > b.x0 - 0.5 && x < b.x1 + 0.5 && z > b.z0 - 0.5 && z < b.z1 + 0.5)
  const fixedId = fixedWps.map((w) => wps.push({ pos: w.pos.map(r) }) - 1)
  for (let i = 0; i < 36; i++)
    for (let j = 0; j < 27; j++) {
      const x = 5 + i * LAT
      const z = 5 + j * LAT
      if (!inBuilding(x, z) && standable(x, 0, z, 0.45)) wps.push({ pos: [x, 0, z] })
    }
  for (const lv of levels)
    for (let x = lv.xa; x <= lv.xb + EPS; x += 4)
      for (let z = lv.za; z <= lv.zb + EPS; z += 4) if (standable(x, lv.y, z, 0.45)) wps.push({ pos: [r(x), lv.y, r(z)] })

  const edgeSet = new Set()
  const edges = []
  const link = (a, b) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`
    if (edgeSet.has(key)) return
    edgeSet.add(key)
    edges.push([Math.min(a, b), Math.max(a, b)])
  }
  for (const [a, b] of fixedEdges) link(fixedId[a], fixedId[b])
  // flat pairs on one level: 14.2 m between two waypoints outside every building (the 10 m lattice with diagonals), 7.9 m otherwise
  const outside = wps.map((w) => !inBuilding(w.pos[0], w.pos[2]))
  const hash = new Map()
  wps.forEach((w, i) => {
    const key = Math.floor(w.pos[0] / 16) * 1000 + Math.floor(w.pos[2] / 16)
    if (!hash.has(key)) hash.set(key, [])
    hash.get(key).push(i)
  })
  for (let i = 0; i < wps.length; i++) {
    const a = wps[i].pos
    for (let gx = Math.floor(a[0] / 16) - 1; gx <= Math.floor(a[0] / 16) + 1; gx++)
      for (let gz = Math.floor(a[2] / 16) - 1; gz <= Math.floor(a[2] / 16) + 1; gz++)
        for (const j of hash.get(gx * 1000 + gz) ?? []) {
          if (j <= i) continue
          const b = wps[j].pos
          if (Math.abs(a[1] - b[1]) > 0.01) continue
          const limit = outside[i] && outside[j] ? 14.2 : 7.9
          if (dist2(a, b) > limit) continue
          if (walkFlat(a, b)) link(i, j)
        }
  }

  // keep the largest connected part: lattice points that a container or wall cut off are dropped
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
  for (const i of fixedId) if (!remap.has(i)) throw new Error(`a landing, tread or door waypoint at ${wps[i].pos} is cut off`)
  const waypoints = keep.map((w, id) => ({ id, pos: w.pos }))
  const edgeList = edges.filter(([a, b]) => remap.has(a) && remap.has(b)).map(([a, b]) => [remap.get(a), remap.get(b)]).sort((p, q) => p[0] - q[0] || p[1] - q[1])

  // ---- cover points ----------------------------------------------------------------------------------------------
  const wpHash = new Map()
  waypoints.forEach((w, i) => {
    const key = Math.floor(w.pos[0] / 16) * 1000 + Math.floor(w.pos[2] / 16)
    if (!wpHash.has(key)) wpHash.set(key, [])
    wpHash.get(key).push(i)
  })
  const glass = boxes.filter((b) => b.material === 'glass')
  const nearGlass = (x, y, z) =>
    glass.some((g) => g.min[1] < y + 2.4 && g.max[1] > y && Math.hypot(Math.max(g.min[0] - x, 0, x - g.max[0]), Math.max(g.min[2] - z, 0, z - g.max[2])) < 1.5)
  // the line ends 5 cm above the waypoint: a waypoint on a slab would otherwise be "hit" by the slab it stands on (ray ends on its top face)
  const sees = (p, w) => rayClear([p[0], p[1] + EYE, p[2]], [w.pos[0], w.pos[1] + 0.05, w.pos[2]])
  const seesWaypoint = (p) => {
    for (let gx = Math.floor(p[0] / 16) - 1; gx <= Math.floor(p[0] / 16) + 1; gx++)
      for (let gz = Math.floor(p[2] / 16) - 1; gz <= Math.floor(p[2] / 16) + 1; gz++) for (const i of wpHash.get(gx * 1000 + gz) ?? []) if (sees(p, waypoints[i])) return true
    return false
  }
  const coverPoints = []
  for (const o of coverObjs) {
    const mx = (o.min[0] + o.max[0]) / 2
    const mz = (o.min[1] + o.max[1]) / 2
    const wide = o.max[0] - o.min[0] >= o.max[1] - o.min[1]
    const sides = wide ? [[mx, o.min[1] - 1], [mx, o.max[1] + 1]] : [[o.min[0] - 1, mz], [o.max[0] + 1, mz]]
    for (const [x0, z0] of sides) {
      const p = [r(x0), o.y, r(z0)]
      if (!standable(p[0], p[1], p[2], 0.35) || nearGlass(p[0], p[1], p[2]) || !seesWaypoint(p)) continue
      if (coverPoints.some((c) => Math.abs(c[1] - p[1]) < 1 && Math.hypot(c[0] - p[0], c[2] - p[2]) < 4.5)) continue // at most one point per 4.5 m on a level
      coverPoints.push(p)
    }
  }

  // ---- spawns -----------------------------------------------------------------------------------------------------
  const spawns = [
    ...padsA.map((pos) => ({ team: 'A', pos, yaw: -Math.PI / 2 })), // facing east (C3: forward is (-sin yaw, -cos yaw))
    ...padsB.map((pos) => ({ team: 'B', pos, yaw: Math.PI / 2 })),
  ]
  for (const p of [...spawns.map((s) => s.pos), ...capturePoints.map((c) => c.pos)]) {
    if (!standable(p[0], p[1], p[2], 0.35)) throw new Error(`no support at ${p}`)
    if (!seesWaypoint(p)) throw new Error(`no waypoint in sight of ${p}`)
  }
  const nearestWp = (p) => waypoints.reduce((b, w) => (dist2(w.pos, p) < dist2(b.pos, p) ? w : b))
  for (const s of spawns) if (!sees(s.pos, nearestWp(s.pos))) throw new Error(`the nearest waypoint of the pad at ${s.pos} is not in sight`)
  for (const c of capturePoints) for (const b of boxes) if (pointRectDist(c.pos[0], c.pos[2], [b.min[0], b.min[2], b.max[0], b.max[2]]) < 8) throw new Error(`capture point ${c.id} is within 8 m of a box`)

  // ---- graph checks (BL-138 rule 10, rule 7 routes, rule 3 budgets) -------------------------------------------------
  const nodeAdj = waypoints.map(() => [])
  for (const [a, b] of edgeList) {
    const d = Math.hypot(...[0, 1, 2].map((k) => waypoints[a].pos[k] - waypoints[b].pos[k]))
    nodeAdj[a].push([b, d])
    nodeAdj[b].push([a, d])
  }
  const dijkstra = (src, allowed = () => true) => {
    const d = waypoints.map(() => Infinity)
    const done = waypoints.map(() => false)
    d[src] = 0
    for (;;) {
      let u = -1
      for (let i = 0; i < d.length; i++) if (!done[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i
      if (u < 0) return d
      done[u] = true
      for (const [v, w] of nodeAdj[u]) if (allowed(v) && d[u] + w < d[v]) d[v] = d[u] + w
    }
  }
  const mid = nearestWp([CENTER[0], 0, CENTER[1]]).id
  const fromMid = dijkstra(mid)
  let worstZone = 0
  for (const s of spawns) {
    const p = fromMid[nearestWp(s.pos).id]
    if (!(p <= 280)) throw new Error(`the pad at ${s.pos} is ${p} m from the middle`)
    worstZone = Math.max(worstZone, p)
  }
  const bandA = nearestWp([28, 0, 135])
  const bandB = nearestWp([332, 0, 135])
  const a0 = spawns.filter((s) => s.team === 'A').reduce((b, s) => (dist2(s.pos, [28, 0, 135]) < dist2(b.pos, [28, 0, 135]) ? s : b))
  const b0 = spawns.filter((s) => s.team === 'B').reduce((b, s) => (dist2(s.pos, [332, 0, 135]) < dist2(b.pos, [332, 0, 135]) ? s : b))
  void bandA
  void bandB
  const baseToBase = dijkstra(nearestWp(a0.pos).id)[nearestWp(b0.pos).id]
  if (!(baseToBase <= 430)) throw new Error(`the base-to-base path is ${baseToBase} m`)
  const everyone = dijkstra(nearestWp(a0.pos).id)
  if (everyone.some((v) => v === Infinity)) throw new Error('the graph is not connected')
  for (const [lo, hi] of [[-1, 90], [90.001, 179.999], [180, 1e9]]) {
    const inBand = (i) => waypoints[i].pos[2] >= lo && waypoints[i].pos[2] <= hi
    const reach = spawns.filter((s) => s.team === 'A' && inBand(nearestWp(s.pos).id)).map((s) => dijkstra(nearestWp(s.pos).id, inBand))
    const ok = spawns.filter((s) => s.team === 'B' && inBand(nearestWp(s.pos).id)).some((s) => reach.some((d) => d[nearestWp(s.pos).id] < Infinity))
    if (!ok) throw new Error(`no route in the z band ${lo} to ${hi}`)
  }
  const upper = waypoints.filter((w) => w.pos[1] >= FLOOR - SLAB).length
  const upperCover = coverPoints.filter((p) => p[1] >= FLOOR - SLAB).length
  if (boxes.length < 600 || boxes.length > 2500) throw new Error(`${boxes.length} boxes`)
  if (waypoints.length < 800 || waypoints.length > 3000) throw new Error(`${waypoints.length} waypoints`)
  if (edgeList.length > 7000) throw new Error(`${edgeList.length} edges`)
  if (coverPoints.length < 300 || upperCover < 40) throw new Error(`${coverPoints.length} cover points, ${upperCover} upstairs`)
  if (upper < 60 || upper < 0.05 * waypoints.length) throw new Error(`${upper} upstairs waypoints`)

  for (const o of ROAMERS) if (boxes.some((b) => o.x > b.min[0] && o.x < b.max[0] && o.z > b.min[2] && o.z < b.max[2])) throw new Error(`the ${o.kind} start is inside a box`) // this sub-attempt fails and the next one is tried
  const j = (v) => JSON.stringify(v)
  const block = (arr, pad = '    ') => `[\n${arr.map((v) => pad + j(v)).join(',\n')}\n  ]`
  const mats = ['concrete', 'metal', 'wood', 'water', 'container', 'glass']
  const jsonText =
    `{\n  "id": "ridgeline",\n  "bounds": ${j(BOUNDS)},\n  "materials": ${j(mats)},\n` +
    `  "boxes": ${block(boxes)},\n  "spawns": ${block(spawns)},\n  "waypoints": ${block(waypoints)},\n` +
    `  "edges": [\n${Array.from({ length: Math.ceil(edgeList.length / 10) }, (_, k) => '    ' + edgeList.slice(k * 10, k * 10 + 10).map(j).join(',')).join(',\n')}\n  ],\n` +
    `  "coverPoints": ${block(coverPoints.map((pos) => ({ pos })))},\n  "capturePoints": ${block(capturePoints)},\n` +
    `  "botSight": 60,\n  "roamPull": ${j(ROAM_PULL)},\n  "crateMax": 16,\n  "bodyguards": 5,\n  "animalZone": ${j(ZONE)},\n  "animals": ${j(ANIMALS)},\n  "roamers": ${j(ROAMERS)},\n` +
    `  "buildings": ${block(buildings)}\n}\n`
  const snapshot = `[\n${boxes.map((b, id) => `  ${j({ id, min: b.min, max: b.max, material: b.material })}`).join(',\n')}\n]`
  stats = { tryNo, boxes: boxes.length, waypoints: waypoints.length, edges: edgeList.length, coverPoints: coverPoints.length, upperCover, upperWaypoints: upper, worstPadToZone: worstZone, baseToBase, objects: objRects.length }
  return { json: jsonText, snapshot }
}

let stats = null

/** The generated Ridgeline map: `json` is maps/ridgeline.json and `snapshot` is maps/ridgeline.boxes.json, both as exact file text. */
export function build(seed = RIDGELINE_SEED) {
  let last = null
  for (let tryNo = 0; tryNo < ATTEMPTS; tryNo++) {
    try {
      return attempt(seed, tryNo)
    } catch (e) {
      last = e
    }
  }
  throw new Error(`ridgeline: no attempt of ${ATTEMPTS} passed the generator checks for seed ${seed}: ${last?.message}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t0 = performance.now()
  const { json, snapshot } = build()
  const ms = Math.round(performance.now() - t0)
  writeFileSync(new URL('../maps/ridgeline.json', import.meta.url), json)
  writeFileSync(new URL('../maps/ridgeline.boxes.json', import.meta.url), snapshot)
  console.log(`ridgeline: ${JSON.stringify(stats)}, json ${json.length} B, snapshot ${snapshot.length} B, ${ms} ms`)
}
