// Headless seeded harness core (task 20261220-133221, phase 2 INVESTIGATE). Steps the REAL sim (createState, spawnBots, thinkAll, step):
// no browser, no server. The sim functions come in through `m` so the same code runs on the repo and on a prototype copy of src/sim.
// The player is scripted like the robot (ai-agent/lib/decide.js): see `decide`. Everything measured is read from events and from the
// state BEFORE each step; nothing in the sim is changed.
/* eslint-disable */
type A = any
const DEG = Math.PI / 180
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const flat = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!)
const d3 = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const eyeH = (s: string): number => (s === 'crouch' || s === 'slide' ? 1.05 : 1.65)
const bodyH = (s: string): number => (s === 'crouch' || s === 'slide' ? 1.2 : 1.8)
const yawTo = (f: number[], t: number[]): number => Math.atan2(-(t[0]! - f[0]!), -(t[2]! - f[2]!))

// ---------- the scripted player (a TypeScript port of the robot's decide.js, run on the sim state) ----------
export function newMem(seed: number): A {
  return { n: 0, rng: (Math.imul(seed, 2654435761) >>> 0) || 1, strafe: 1, strafeUntil: 0, burstUntil: 0, restUntil: 0, goal: -1, path: [] as number[], lastJump: -100, lastSlide: -100, unstickUntil: 0, trail: [] as number[][], target: -1, acquiredAt: 0, reloadPressed: false, input: null }
}
function rand(mem: A): number {
  mem.rng = (Math.imul(mem.rng, 1664525) + 1013904223) >>> 0
  return mem.rng / 4294967296
}
/** policy 'robot': sprints, strafes, jumps, slides like agent.js. 'steady': walks, stops and stands to shoot (a careful human). */
export function decide(m: A, map: A, state: A, mem: A, policy: string): A {
  mem.n += 1
  const p = state.player
  const B: Record<string, boolean> = {}
  const inp = { moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch }
  if (!p.alive) return { inp, B }
  if (policy.endsWith('god')) { p.hp = 100; if (p.armour !== undefined) p.armour = 100 } // harness-only: a god-mode player survives the walk in, so that the bots next to him can be measured
  const full = m.fullReserve(p)
  if (p.reserve[p.slot] < 0.25 * full[p.slot]) p.reserve = full // harness: crates stand in, the player never runs dry
  const nav = m.navOf(map)
  mem.trail.push([...p.pos])
  if (mem.trail.length > 8) mem.trail.shift()
  const speed = Math.hypot(p.vel[0], p.vel[2])
  const stuck = mem.trail.length === 8 && flat(mem.trail[0], p.pos) < 0.4 && mem.n >= mem.unstickUntil + 8
  const eye = [p.pos[0], p.pos[1] + 1.65, p.pos[2]]
  let best: A = null
  let bestD = 60
  for (const b of state.bots) {
    if (!b.alive || b.team === 'A') continue
    const d = Math.hypot(b.pos[0] - eye[0], b.pos[1] - eye[1], b.pos[2] - eye[2])
    if (d >= bestD) continue
    if (!m.segmentClear(map.boxes, eye, [b.pos[0], b.pos[1] + 1.1, b.pos[2]])) continue
    ;[best, bestD] = [b, d]
  }
  const wantsReload = (inView: boolean): boolean => {
    const size = m.GUNS[p.weapon].mag
    const perShell = m.GUNS[p.weapon].pellets !== undefined
    const low = !p.reloading && p.reserve[p.slot] > 0 && (p.mag === 0 || (p.mag <= size / 4 && !(inView && perShell)))
    if (!low || p.switchLock > 0) {
      if (!low) mem.reloadPressed = false
      return false
    }
    if (mem.reloadPressed) {
      mem.reloadPressed = false
      return false
    }
    mem.reloadPressed = true
    return true
  }
  const rush = policy === 'rusher' || policy === 'brawler' || policy === 'rushgod' || policy === 'brawlgod' // 2026-12-22: walks INTO the nearest enemy; 'rusher' fires within 12 m only, 'brawler' within 30 m
  const fireRange = policy === 'rusher' || policy === 'rushgod' ? 12 : 30
  if (best && (!rush || bestD <= fireRange)) {
    const target = [best.pos[0], best.pos[1] + 1.1, best.pos[2]]
    if (mem.target !== best.id) [mem.target, mem.acquiredAt] = [best.id, mem.n]
    const wantYaw = yawTo(eye, target) + (rand(mem) - 0.5) * 4 * DEG
    const wantPitch = Math.atan2(target[1]! - eye[1]!, flat(eye, target)) + (rand(mem) - 0.5) * 3 * DEG
    const dYaw = wrap(wantYaw - p.yaw)
    const dPitch = wantPitch - p.pitch
    const lim = 25 * DEG
    inp.yaw = p.yaw + clamp(dYaw, -lim, lim)
    inp.pitch = p.pitch + clamp(dPitch, -lim, lim)
    const onTarget = Math.abs(dYaw) <= lim && Math.abs(dPitch) <= lim
    const reacted = mem.n - mem.acquiredAt >= 3
    if (wantsReload(true)) B.reload = true
    else if (p.mag === 0) mem.burstUntil = 0
    else if (!reacted || !onTarget) mem.burstUntil = 0
    else if (mem.n < mem.burstUntil) B.fire = true
    else if (mem.n >= mem.restUntil) {
      mem.burstUntil = mem.n + 4 + Math.floor(rand(mem) * 5)
      mem.restUntil = mem.burstUntil + 3
      B.fire = true
    }
    B.ads = !rush && bestD > 15
    B.crouch = !rush && bestD > 25
    if (rush) {
      inp.moveX = 0
      inp.moveZ = bestD > 2.5 ? 1 : 0
      if (p.sprinting) B.sprintToggle = true // a sprinter does not shoot
    }
    if (policy === 'robot') {
      if (mem.n >= mem.strafeUntil) {
        mem.strafe = rand(mem) < 0.5 ? -1 : 1
        mem.strafeUntil = mem.n + 10 + Math.floor(rand(mem) * 10)
      }
      inp.moveX = mem.strafe
      inp.moveZ = bestD > 25 ? 1 : bestD < 8 ? -1 : 0
    }
    return { inp, B }
  }
  mem.target = -1
  if (wantsReload(false)) B.reload = true
  if (rush) {
    // walk toward the nearest enemy (known to the script, seen or not), re-planning every 5 decisions
    let near: A = null
    let nd = 1e9
    for (const b of state.bots) {
      if (!b.alive || b.team === 'A') continue
      const d = d3(b.pos, p.pos)
      if (d < nd) [near, nd] = [b, d]
    }
    if (!near) return { inp, B }
    mem.dbg = [Math.round(nd), mem.path.length, near.id]
    if (mem.n % 20 === 0 || mem.path.length === 0) {
      mem.path = m.astar(nav, m.snap(map, p.pos), m.snap(map, near.pos)) ?? []
      // the first node may lie behind the player: skip it when the next node is nearer to him than it is
      while (mem.path.length > 1 && flat(p.pos, nav.pos[mem.path[1]]) < flat(nav.pos[mem.path[0]], nav.pos[mem.path[1]])) mem.path.shift()
    }
    while (mem.path.length > 0 && flat(nav.pos[mem.path[0]], p.pos) < 1.2 && Math.abs(nav.pos[mem.path[0]][1] - p.pos[1]) < 1.0) mem.path.shift()
    const nxt = mem.path.length > 1 && nd > 4 ? nav.pos[mem.path[0]] : near.pos
    inp.yaw = yawTo(p.pos, nxt)
    inp.pitch = 0
    inp.moveZ = nd > 2.5 ? 1 : 0
    if (nd > 30 && !p.sprinting && !p.reloading && !B.reload) B.sprintToggle = true
    else if (nd <= 30 && p.sprinting) B.sprintToggle = true
    if (stuck || mem.n < mem.unstickUntil) {
      if (stuck) { mem.unstickUntil = mem.n + 8; mem.strafe = rand(mem) < 0.5 ? -1 : 1; mem.path = [] }
      B.jump = true
      inp.moveX = mem.strafe
    }
    return { inp, B }
  }
  if (mem.goal < 0 || mem.path.length === 0) {
    const ids: number[] = []
    for (let i = 0; i < nav.pos.length; i++) if (d3(nav.pos[i], p.pos) > 20) ids.push(i)
    mem.goal = ids.length ? ids[Math.floor(rand(mem) * ids.length)]! : -1
    mem.path = mem.goal < 0 ? [] : m.astar(nav, m.snap(map, p.pos), mem.goal) ?? []
  }
  while (mem.path.length > 0 && flat(nav.pos[mem.path[0]], p.pos) < 1.2 && Math.abs(nav.pos[mem.path[0]][1] - p.pos[1]) < 1.0) mem.path.shift()
  const next = mem.path.length > 0 ? nav.pos[mem.path[0]] : null
  if (next) inp.yaw = yawTo(p.pos, next)
  inp.pitch = 0
  inp.moveZ = 1
  if (policy === 'robot') {
    if (!p.sprinting && !p.reloading && !B.reload) B.sprintToggle = true
    if (p.sprinting && speed >= 6.4 && mem.n - mem.lastSlide > 150) {
      B.crouch = true
      mem.lastSlide = mem.n
    }
    if (mem.n - mem.lastJump > 60 + rand(mem) * 60) {
      B.jump = true
      mem.lastJump = mem.n
    }
  }
  if (stuck || mem.n < mem.unstickUntil) {
    if (stuck) {
      mem.unstickUntil = mem.n + 8
      mem.strafe = rand(mem) < 0.5 ? -1 : 1
      mem.path = []
      mem.goal = -1
    }
    B.jump = true
    inp.moveX = mem.strafe
  }
  return { inp, B }
}
