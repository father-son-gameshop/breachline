// Generator of the Sandgate map (BL-209 to BL-212): a 5 a side desert town with two sites, a long lane, a middle with gates, a short raised lane and
// tunnels, on three floor heights joined by steps. THE only author of maps/sandgate.json and maps/sandgate.boxes.json: never edit those by hand. Run
// `node scripts/build-sandgate.mjs` to write both; `build()` returns { json, snapshot, plan }, as for Foundry. Original layout and sizes, drawn by hand:
// no random source, no clock, no file read. Axes (C3): +x east, +y up, -z north. Attackers (team A) start in the south, defenders (team B) in the north.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const W = 90
const D = 80
const WALL = 6 // top of every wall
const HANG = 5.4 // top of everything that hangs over a way through (roofs, headers), 0.6 m under the wall tops, so the map box shows it in its own shade
const LOW = 1.1 // height of cover and rails above the floor they stand on
const RISE = 0.3 // one step up; MOVE.stepUp is 0.35
const RUN = 0.5 // depth of a step
const [LO, MID, HI] = [0, 1.2, 2.4] // the three floor heights: 4 steps apart
const LINK = 7.9 // longest edge (m)
const APART = 2.8 // least distance between two waypoints that see each other
const HALF = 0.3 // body half-width
const ROOM = 0.42 // half-width an edge keeps clear: a body plus slack, so a bot that cuts a corner does not hang on it
const STEP_UP = 0.35
const EPS = 1e-6
const r = (v) => Math.round(v * 100) / 100

// The town is solid (6 m of house) except for these floors: [x0, z0, x1, z1, height], whole metres, later ones win; null fills a corner in again.
const FLOORS = [
  // attackers' start and the terrace in front of it
  [34, 67, 58, 79, HI], [38, 63, 54, 67, HI], [34, 77, 37, 79, null], [54, 76, 58, 79, null],
  // middle: terrace, steps, straight, steps, low end, gates, defenders' side
  [41, 56, 49, 63, HI], [40, 43, 49, 54, MID], [38, 46, 40, 51, MID], [40, 31, 48, 41, LO], [42, 29, 47, 31, LO],
  [44, 15, 56, 29, LO], [35, 18, 44, 29, LO], [35, 26, 38, 29, null], [44, 15, 47, 17, null], [56, 13, 60, 20, LO],
  // defenders' start, its door south and its alley west
  [46, 3, 58, 12, LO], [56, 10, 58, 12, null], [46, 10, 47, 12, null], [51, 12, 56, 15, LO], [40, 5, 46, 9, LO], [40, 9, 43, 18, LO],
  // long: forecourt, gate house with a gate at each end, the straight, the sunken corner
  [60, 60, 70, 76, MID], [62, 57, 70, 60, MID], [60, 73, 64, 76, null], [70, 59, 72, 62, MID], [72, 57, 77, 64, MID], [77, 58, 79, 61, MID],
  [79, 26, 88, 63, MID], [79, 40, 81, 47, null], [86, 29, 88, 34, null], [79, 30, 80, 34, null], [77, 65, 88, 75, LO],
  // site A on its platform, the door from the defenders' steps, the way in from short
  [66, 5, 87, 22, HI], [66, 5, 70, 9, null], [84, 5, 87, 7, null], [64, 14, 66, 20, HI], [60, 22, 71, 26, HI],
  // short: the doorstep off the middle, the raised walkway
  [49, 45, 51, 49, MID], [53, 45, 60, 49, HI], [54, 44, 60, 45, HI], [56, 23, 60, 44, HI],
  // tunnels: yard, upper tunnel, lower tunnel
  [14, 63, 32, 76, MID], [12, 59, 23, 63, MID], [14, 73, 18, 76, null], [28, 74, 32, 76, null], [14, 63, 15, 68, null], [28, 63, 32, 65, null],
  [14, 44, 18, 57, HI], [8, 40, 18, 44, HI], [8, 31, 12, 40, HI], [8, 27, 12, 29, MID],
  [22, 40, 31, 44, LO], [28, 36, 31, 40, LO], [28, 33, 40, 36, LO],
  // site B, the landing on the defenders' side, the door between them
  [3, 5, 26, 27, MID], [3, 5, 8, 9, null], [20, 23, 26, 27, null], [23, 5, 26, 7, null], [3, 24, 6, 27, null], [28, 8, 32, 25, MID], [26, 19, 28, 22, MID],
]
// steps: the way up is +x, -x, +z or -z; the rectangle is as long as (rise / 0.3) steps of 0.5 m, the last one level with the upper floor
const STAIRS = [
  { id: 'middle upper', x0: 42, z0: 54, x1: 48, z1: 56, low: MID, high: HI, up: '+z' },
  { id: 'middle lower', x0: 41, z0: 41, x1: 47, z1: 43, low: LO, high: MID, up: '+z' },
  { id: 'short', x0: 51, z0: 45, x1: 53, z1: 49, low: MID, high: HI, up: '+x' },
  { id: 'start east', x0: 58, z0: 67, x1: 60, z1: 71, low: MID, high: HI, up: '-x' },
  { id: 'start west', x0: 32, z0: 67, x1: 34, z1: 72, low: MID, high: HI, up: '+x' },
  { id: 'long corner', x0: 80, z0: 63, x1: 87, z1: 65, low: LO, high: MID, up: '-z' },
  { id: 'site A long', x0: 79, z0: 22, x1: 87, z1: 26, low: MID, high: HI, up: '-z', run: 1 },
  { id: 'site A defenders', x0: 60, z0: 14, x1: 64, z1: 20, low: LO, high: HI, up: '+x' },
  { id: 'tunnel yard', x0: 14, z0: 57, x1: 18, z1: 59, low: MID, high: HI, up: '-z' },
  { id: 'tunnel site B', x0: 8, z0: 29, x1: 12, z1: 31, low: MID, high: HI, up: '+z' },
  { id: 'lower tunnel', x0: 18, z0: 40, x1: 22, z1: 44, low: LO, high: HI, up: '-x' },
  { id: 'site B defenders', x0: 32, z0: 19, x1: 35, z1: 24, low: LO, high: MID, up: '-x', run: 0.75 },
]
// openings under a header; `gate` hangs a wooden leaf on each side, which leaves the clear way in the middle
const DOORS = [
  { id: 'middle gates', x0: 42, z0: 29, x1: 47, z1: 31, y: LO, gate: 1.1 },
  { id: 'long gate west', x0: 70, z0: 59, x1: 72, z1: 62, y: MID, gate: 0.2 },
  { id: 'long gate east', x0: 77, z0: 58, x1: 79, z1: 61, y: MID, gate: 0.2 },
  { id: 'site B door', x0: 26, z0: 19, x1: 28, z1: 22, y: MID },
  { id: 'site B tunnel', x0: 8, z0: 27, x1: 12, z1: 29, y: MID },
  { id: 'start B south', x0: 51, z0: 12, x1: 56, z1: 14, y: LO },
]
const DOOR_TOP = 2.6 // clear height of a door
const WINDOW = { x0: 26, z0: 10, x1: 28, z1: 14, y: MID, sill: 0.95, top: 3 } // site B's window: a sill to jump over (jump 1.0 m), and higher than the bots' 0.9 m snap line
// roofs over the tunnels: [x0, z0, x1, z1, underside]
const ROOFS = [
  [14, 44, 18, 57, 5], [8, 40, 22, 44, 5], [8, 29, 12, 40, 5], // upper tunnel and the steps at its two ends
  [22, 40, 31, 44, 2.8], [28, 36, 31, 40, 2.8], [28, 33, 40, 36, 2.8], // lower tunnel
]
// rails on every open ledge, [x0, z0, x1, z1]: nobody walks off, and no bot below takes a waypoint above for one it can walk to
const RAILS = [[56, 23, 56.4, 29]]
// cover [x0, z0, x1, z1, material], standing on the floor under it
const COVER = [
  // attackers' terrace, yard, forecourt
  [40, 65, 41.2, 66.2, 'wood'], [51, 65, 52.2, 66.2, 'wood'], [25, 68, 27.4, 69.2, 'container'], [17, 65, 18.2, 66.2, 'wood'], [21, 73, 24, 73.6, 'concrete'], [65, 65, 66.2, 67.4, 'container'], [66, 73, 67.2, 74.2, 'wood'],
  // middle
  [46.4, 59, 47.6, 60.2, 'wood'], [41, 48, 42.2, 50.4, 'container'], [46.4, 50.6, 48.4, 51.2, 'concrete'], [46, 36, 47.2, 37.2, 'wood'],
  // defenders' side of the gates
  [39, 23, 40.2, 25.4, 'container'], [48.4, 24, 50.8, 24.6, 'concrete'], [52, 19, 53.2, 20.2, 'wood'], [46, 18, 47.2, 19.2, 'wood'],
  // gate house, the straight, the sunken corner
  [73.4, 57.6, 74.6, 58.8, 'wood'], [85.8, 53, 87, 55.4, 'container'], [82, 46, 84, 46.6, 'concrete'], [85.8, 37, 87, 38.2, 'wood'], [81, 34, 82.2, 35.2, 'wood'], [79, 70, 80.2, 71.2, 'wood'], [84, 72, 86.4, 72.6, 'concrete'],
  // site A
  [71.4, 10.6, 72.6, 13, 'container'], [79, 8, 81.4, 9.2, 'container'], [83, 14, 84.2, 15.2, 'wood'], [71.4, 19.4, 74.2, 20, 'concrete'], [68, 16, 69.2, 17.2, 'wood'], [76.6, 5.6, 77.8, 6.8, 'wood'],
  // short
  [58.6, 38, 59.8, 39.2, 'wood'], [55, 47.4, 56.2, 48.6, 'wood'], [57, 29.6, 58.2, 30.2, 'concrete'],
  // tunnels
  [16.6, 50, 17.8, 51.2, 'wood'], [24.6, 40.4, 25.8, 41.6, 'wood'],
  // site B and its landing
  [9, 11, 10.2, 13.4, 'container'], [18, 8, 20.4, 9.2, 'container'], [20, 16, 21.2, 17.2, 'wood'], [12, 22, 15, 22.6, 'concrete'], [5, 19, 6.2, 20.2, 'wood'], [23, 12.4, 24.2, 13.6, 'wood'], [28.4, 16, 29.6, 17.2, 'wood'],
]
const PADS = { A: [[39, 69.5], [42.5, 72], [46, 69.5], [49.5, 72], [53, 69.5]], B: [[48, 5], [51.5, 5], [55, 5], [49.5, 8.5], [53.5, 8.5]] }
const POINTS = [['A', 77, 14], ['B', 14.5, 16.5], ['C', 44.5, 46]]

const rect = ([x0, z0, x1, z1]) => ({ x0, z0, x1, z1 })

const PLAN = {
  sites: [{ id: 'A', ...rect([66, 5, 87, 22]), y: HI }, { id: 'B', ...rect([3, 5, 26, 27]), y: MID }],
  starts: [{ team: 'A', ...rect([34, 67, 58, 79]) }, { team: 'B', ...rect([46, 3, 58, 12]) }],
  // the seven narrow places every route goes through; shutting one shuts that route
  gates: [
    ['long', 70, 59, 72, 62], ['middle', 42, 29, 47, 31], ['short', 51, 45, 53, 49], ['upper tunnel', 8, 29, 12, 31], ['lower tunnel', 28, 36, 31, 40],
    ['defenders to A', 60, 14, 64, 20], ['defenders to B', 26, 19, 28, 22],
  ].map(([id, ...q]) => ({ id, ...rect(q) })),
  stairs: STAIRS.map(({ id, x0, z0, x1, z1, low, high, up }) => ({ id, x0, z0, x1, z1, low, high, up })),
  doors: DOORS.map(({ id, x0, z0, x1, z1, y }) => ({ id, x0, z0, x1, z1, y })),
  window: rect([WINDOW.x0, WINDOW.z0, WINDOW.x1, WINDOW.z1]),
  tunnels: ROOFS.map(rect),
  corner: rect([77, 65, 88, 75]),
  straight: rect([79, 26, 88, 63]),
  walkway: rect([56, 23, 60, 44]),
}

/** Joins equal cells of the 1 m plan into rectangles [x0, z0, x1, z1, value]: along x first, then down while the row below is the same. */
function merge(cells) {
  const done = cells.map((row) => row.map(() => false))
  const out = []
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const v = cells[z][x]
      if (done[z][x] || v === undefined || v === 0) continue
      let x1 = x
      while (x1 < W && cells[z][x1] === v && !done[z][x1]) x1++
      let z1 = z + 1
      while (z1 < D && cells[z1].slice(x, x1).every((c, k) => c === v && !done[z1][x + k])) z1++
      for (let q = z; q < z1; q++) done[q].fill(true, x, x1)
      out.push([x, z, x1, z1, v])
    }
  }
  return out
}

/** The generated Sandgate map: `json` is maps/sandgate.json and `snapshot` is maps/sandgate.boxes.json, both as exact file text; `plan` is what the tests read. */
export function build() {
  const boxes = []
  const add = ([x0, z0, x1, z1], y0, y1, material) => boxes.push({ min: [r(x0), r(y0), r(z0)], max: [r(x1), r(y1), r(z1)], material })
  // the 1 m plan: a floor height, or WALL
  const cells = Array.from({ length: D }, () => Array(W).fill(WALL))
  const paint = ([x0, z0, x1, z1], v) => {
    for (let z = z0; z < z1; z++) cells[z].fill(v, x0, x1)
  }
  for (const [x0, z0, x1, z1, y] of FLOORS) paint([x0, z0, x1, z1], y ?? WALL)
  for (const s of STAIRS) paint([s.x0, s.z0, s.x1, s.z1], undefined) // drawn step by step below
  for (const [x0, z0, x1, z1, y] of merge(cells)) add([x0, z0, x1, z1], 0, y, 'concrete')
  const floorAt = (x, z) => cells[Math.floor(z)][Math.floor(x)]

  const landings = [] // a row of waypoints at the foot and at the head of each flight, in pairs
  for (const { id, x0, z0, x1, z1, low, high, up, run = RUN } of STAIRS) {
    const n = Math.round((high - low) / RISE)
    const alongX = up[1] === 'x'
    const [a0, a1] = alongX ? [x0, x1] : [z0, z1]
    if (Math.abs(a1 - a0 - n * run) > EPS) throw new Error(`steps "${id}": ${n} steps of ${run} m do not fill ${a1 - a0} m`)
    const dir = up[0] === '+' ? 1 : -1
    const foot = dir > 0 ? a0 : a1
    for (let k = 0; k < n; k++) {
      const [p, q] = [foot + dir * k * run, foot + dir * (k + 1) * run].sort((a, b) => a - b)
      add(alongX ? [p, z0, q, z1] : [x0, p, x1, q], 0, low + (k + 1) * RISE, 'concrete')
    }
    const [b0, b1] = alongX ? [z0, z1] : [x0, x1]
    const rows = Math.max(1, Math.round((b1 - b0 - 1) / APART))
    for (let k = 0; k < rows; k++) {
      const b = r(b0 + ((b1 - b0) * (k + 0.5)) / rows)
      for (const [a, y] of [[foot - dir * 0.6, low], [foot + dir * ((n - 1) * run + 0.4), high]]) landings.push(alongX ? [r(a), y, b] : [b, y, r(a)])
    }
  }
  for (const { x0, z0, x1, z1, y, gate } of DOORS) {
    add([x0, z0, x1, z1], y + DOOR_TOP, HANG, 'concrete')
    if (!gate) continue
    // a leaf on each side, flat across the opening, 0.3 m thick, in the middle of the wall
    const alongX = x1 - x0 > z1 - z0
    const m = alongX ? (z0 + z1) / 2 : (x0 + x1) / 2
    const leaves = alongX ? [[x0, m - 0.15, x0 + gate, m + 0.15], [x1 - gate, m - 0.15, x1, m + 0.15]] : [[m - 0.15, z0, m + 0.15, z0 + gate], [m - 0.15, z1 - gate, m + 0.15, z1]]
    for (const l of leaves) add(l, y, y + DOOR_TOP, 'wood')
  }
  const { y: wy, sill, top } = WINDOW
  const hole = [WINDOW.x0, WINDOW.z0, WINDOW.x1, WINDOW.z1]
  // the window is cut out of the wall between site B and its landing: the wall cells there become a sill and a header
  const cut = boxes.findIndex((b) => b.max[1] === WALL && b.min[0] <= hole[0] && b.max[0] >= hole[2] && b.min[2] <= hole[1] && b.max[2] >= hole[3])
  if (cut < 0) throw new Error('no single wall box holds the window')
  const [host] = boxes.splice(cut, 1)
  for (const q of [[host.min[0], host.min[2], host.max[0], hole[1]], [host.min[0], hole[3], host.max[0], host.max[2]], [host.min[0], hole[1], hole[0], hole[3]], [hole[2], hole[1], host.max[0], hole[3]]]) if (q[2] - q[0] > EPS && q[3] - q[1] > EPS) add(q, 0, WALL, 'concrete')
  add(hole, 0, wy + sill, 'concrete')
  add(hole, wy + top, HANG, 'concrete')
  for (const [x0, z0, x1, z1, y0] of ROOFS) add([x0, z0, x1, z1], y0, HANG, 'concrete')
  for (const q of RAILS) add(q, floorAt(q[0], q[1]), floorAt(q[0], q[1]) + LOW, 'concrete')
  const cover = COVER.map((c) => ({ q: c.slice(0, 4), y: floorAt(c[0], c[1]), material: c[4] }))
  for (const { q, y, material } of cover) {
    if (y >= WALL || [[q[2] - EPS, q[1]], [q[0], q[3] - EPS], [q[2] - EPS, q[3] - EPS]].some(([x, z]) => floorAt(x, z) !== y)) throw new Error(`cover ${q} does not stand on one floor`)
    add(q, y, y + LOW, material)
  }

  const over = (b, x, z, h) => b.min[0] < x + h - EPS && b.max[0] > x - h + EPS && b.min[2] < z + h - EPS && b.max[2] > z - h + EPS
  /** Floor under a body at (x, z) that comes from height y: the highest top it can stand on without a jump. */
  const support = (x, z, y) => boxes.reduce((t, b) => (over(b, x, z, HALF) && b.max[1] <= y + STEP_UP + EPS ? Math.max(t, b.max[1]) : t), 0)
  const free = (x, z, y, h = ROOM) => !boxes.some((b) => over(b, x, z, h) && b.min[1] < y + 1.8 - EPS && b.max[1] > y + STEP_UP + EPS)
  /** A body walks the straight line a to b without a jump, and the floor stays within a step of the line (C8 support rule). */
  const walk = (a, b) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.1))
    let y = a[1]
    for (let k = 0; k <= n; k++) {
      const [x, line, z] = [0, 1, 2].map((i) => a[i] + ((b[i] - a[i]) * k) / n)
      const t = support(x, z, y)
      if (Math.abs(t - y) > STEP_UP + EPS || Math.abs(t - line) > STEP_UP - 0.01 || Math.abs(support(x, z, line) - line) > STEP_UP - 0.01 || !free(x, z, t)) return false
      y = t
    }
    return Math.abs(y - b[1]) < EPS
  }

  // waypoints: the points and the steps first, then a 1 m lattice thinned to one in about 2.8 m
  const spots = [...POINTS.map(([, x, z]) => [x, floorAt(x, z), z]), ...landings, ...DOORS.map((d) => [(d.x0 + d.x1) / 2, d.y, (d.z0 + d.z1) / 2])]
  const fixed = spots.length
  for (let z = 1.5; z < D; z += 1) for (let x = 1.5; x < W; x += 1) if (floorAt(x, z) < WALL) spots.push([x, floorAt(x, z), z])
  const waypoints = []
  spots.forEach((p, i) => {
    if (!free(p[0], p[2], p[1]) || Math.abs(support(p[0], p[2], p[1]) - p[1]) > EPS) {
      if (i < fixed) throw new Error(`no room for the waypoint at ${p}`)
      return
    }
    if (i >= fixed && waypoints.some((w) => Math.hypot(w.pos[0] - p[0], w.pos[2] - p[2]) < APART && walk(w.pos, p))) return
    waypoints.push({ id: waypoints.length, pos: p })
  })
  const edges = []
  for (const a of waypoints) for (const b of waypoints.slice(a.id + 1)) if (Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]) <= LINK && walk(a.pos, b.pos)) edges.push([a.id, b.id])

  // a cover point is 0.8 m off a face of a cover box, at most one per 2 m, where a waypoint can be walked to; the fight comes from every side
  const coverPoints = []
  for (const { q: [x0, z0, x1, z1], y } of cover) {
    const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2]
    for (const [x, z] of [[mx, z0 - 0.8], [mx, z1 + 0.8], [x0 - 0.8, mz], [x1 + 0.8, mz]]) {
      const p = [r(x), y, r(z)]
      if (!free(p[0], p[2], y) || Math.abs(support(p[0], p[2], y) - y) > EPS || !waypoints.some((w) => Math.hypot(w.pos[0] - p[0], w.pos[2] - p[2]) <= 4 && walk(p, w.pos))) continue
      if (!coverPoints.some((c) => Math.hypot(c.pos[0] - p[0], c.pos[2] - p[2]) < 2)) coverPoints.push({ pos: p })
    }
  }

  const spawns = ['A', 'B'].flatMap((team) => PADS[team].map(([x, z]) => ({ team, pos: [x, floorAt(x, z), z], yaw: team === 'A' ? 0 : Math.PI }))) // A faces north, B south (C3)
  const capturePoints = POINTS.map(([id, x, z]) => ({ id, pos: [x, floorAt(x, z), z], radius: 4 }))

  const j = (v) => JSON.stringify(v)
  const block = (arr) => `[\n${arr.map((v) => '    ' + j(v)).join(',\n')}\n  ]`
  const edgeRows = Array.from({ length: Math.ceil(edges.length / 10) }, (_, k) => '    ' + edges.slice(k * 10, k * 10 + 10).map(j).join(',')).join(',\n')
  const json =
    `{\n  "id": "sandgate",\n  "bounds": ${j({ min: [0, 0, 0], max: [W, 12, D] })},\n  "materials": ${j(['concrete', 'wood', 'container'])},\n  "bodyguards": 0,\n  "elimination": true,\n  "rounds": true,\n  "floorTop": ${HI},\n` +
    `  "boxes": ${block(boxes)},\n  "spawns": ${block(spawns)},\n  "waypoints": ${block(waypoints)},\n` +
    `  "edges": [\n${edgeRows}\n  ],\n` +
    `  "coverPoints": ${block(coverPoints)},\n  "capturePoints": ${block(capturePoints)}\n}\n`
  const snapshot = `[\n${boxes.map((b, id) => `  ${j({ id, ...b })}`).join(',\n')}\n]`
  return { json, snapshot, plan: PLAN }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { json, snapshot } = build()
  writeFileSync(new URL('../maps/sandgate.json', import.meta.url), json)
  writeFileSync(new URL('../maps/sandgate.boxes.json', import.meta.url), snapshot)
  const m = JSON.parse(json)
  console.log(`sandgate: ${m.boxes.length} boxes, ${m.waypoints.length} waypoints, ${m.edges.length} edges, ${m.coverPoints.length} cover points`)
}
