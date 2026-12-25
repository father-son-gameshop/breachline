// Graph and layout numbers of the draft for the spec: connectivity (BFS), path lengths, straight chains, clearances, counts.
import { build } from './build-foundry.mjs'
const out = build(Number(process.argv[2] ?? 20261225))
const { waypoints, edges, spawns, captures, boxes, coverPoints, stats } = out
const n = waypoints.length
const adj = waypoints.map(() => [])
for (const [a, b] of edges) {
  const d = Math.hypot(...[0, 1, 2].map((k) => waypoints[a].pos[k] - waypoints[b].pos[k]))
  adj[a].push([b, d])
  adj[b].push([a, d])
}
const flat = (p, q) => Math.hypot(p[0] - q[0], p[2] - q[2])
const nearest = (p) => waypoints.reduce((bi, w, i) => (Math.abs(w.pos[1] - p[1]) < 0.5 && flat(w.pos, p) < flat(waypoints[bi].pos, p) ? i : bi), waypoints.findIndex((w) => Math.abs(w.pos[1] - p[1]) < 0.5))
function dijkstra(src) {
  const d = new Float64Array(n).fill(Infinity)
  d[src] = 0
  const done = new Uint8Array(n)
  for (;;) {
    let u = -1
    for (let i = 0; i < n; i++) if (!done[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i
    if (u < 0) return d
    done[u] = 1
    for (const [v, w] of adj[u]) if (d[u] + w < d[v]) d[v] = d[u] + w
  }
}
const A = spawns.filter((s) => s.team === 'A')
const B = spawns.filter((s) => s.team === 'B')
const dA0 = dijkstra(nearest(A[0].pos))
const reachAll = dA0.every((v) => v < Infinity)
const padPath = (a, b) => dijkstra(nearest(a.pos))[nearest(b.pos)]
// shortest path from any team B pad to any team A pad
let minPad = Infinity
for (const a of A) {
  const d = dijkstra(nearest(a.pos))
  for (const b of B) minPad = Math.min(minPad, d[nearest(b.pos)])
}
const cx = (list) => [list.reduce((s, p) => s + p.pos[0], 0) / list.length, 0, list.reduce((s, p) => s + p.pos[2], 0) / list.length]
const cA = cx(A)
const cB = cx(B)
const capDist = captures.map((c) => ({ id: c.id, fromA: +Math.min(...A.map((s) => dijkstra(nearest(s.pos))[nearest(c.pos)])).toFixed(1), fromB: +Math.min(...B.map((s) => dijkstra(nearest(s.pos))[nearest(c.pos)])).toFixed(1), reach: dA0[nearest(c.pos)] < Infinity }))
// straight chains: follow edges whose direction stays within 4 degrees
let longest = 0
const dir = (a, b) => Math.atan2(waypoints[b].pos[2] - waypoints[a].pos[2], waypoints[b].pos[0] - waypoints[a].pos[0])
const angDiff = (p, q) => Math.abs(Math.atan2(Math.sin(p - q), Math.cos(p - q)))
function chain(from, to, len, theta, depth) {
  longest = Math.max(longest, len)
  if (depth > 40) return
  for (const [v, w] of adj[to]) {
    if (v === from) continue
    const th = dir(to, v)
    if (angDiff(th, theta) < (4 * Math.PI) / 180) chain(to, v, len + w, theta, depth + 1)
  }
}
for (const [a, b] of edges) {
  if (waypoints[a].pos[1] !== waypoints[b].pos[1]) continue
  chain(a, b, Math.hypot(waypoints[a].pos[0] - waypoints[b].pos[0], waypoints[a].pos[2] - waypoints[b].pos[2]), dir(a, b), 0)
  chain(b, a, Math.hypot(waypoints[a].pos[0] - waypoints[b].pos[0], waypoints[a].pos[2] - waypoints[b].pos[2]), dir(b, a), 0)
}
// clearance of each capture point to every box (plan distance)
const clear = captures.map((c) => +Math.min(...boxes.filter((b) => b.min[1] < 6.8).map((b) => Math.hypot(Math.max(b.min[0] - c.pos[0], 0, c.pos[0] - b.max[0]), Math.max(b.min[2] - c.pos[2], 0, c.pos[2] - b.max[2])))).toFixed(2))
const padGap = Math.min(...[...A, ...B].flatMap((p, i, all) => all.slice(i + 1).map((q) => flat(p.pos, q.pos))))
const mats = {}
for (const b of boxes) mats[b.material] = (mats[b.material] ?? 0) + 1
console.log(JSON.stringify({
  stats,
  upperWaypoints: waypoints.filter((w) => w.pos[1] >= 3.2).length,
  reachAllFromA0: reachAll,
  spawnCentroidDist: +flat(cA, cB).toFixed(1),
  pathCentroidPads: +padPath(A.reduce((b, s) => (flat(s.pos, cA) < flat(b.pos, cA) ? s : b)), B.reduce((b, s) => (flat(s.pos, cB) < flat(b.pos, cB) ? s : b))).toFixed(1),
  minPadToPadPath: +minPad.toFixed(1),
  capDist,
  capClearance: clear,
  longestStraightChain: +longest.toFixed(1),
  minPadGap: +padGap.toFixed(2),
  boxesByMaterial: mats,
  coverPoints: coverPoints.length,
  padRangeA: [Math.min(...A.map((s) => s.pos[0])), Math.max(...A.map((s) => s.pos[0]))],
}, null, 1))
