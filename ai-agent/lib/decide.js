// Heuristic player for the playtest agent (BL-49): one decision from a state() snapshot, no model, no paid calls.
// Pure apart from the explicit memory object, so the same seed gives the same match.
import { bfsPath, nearestWaypoint, sameLevel, segmentClear } from './geom.js'

const DEG = Math.PI / 180
export const EYE = 1.65
const SIGHT_RANGE = 60
// Human-like limits (one decision is 0.1 s): 0.3 s to react to a new target, 250 degrees per second of turning, aim error in degrees (full width).
const REACTION_DECISIONS = 3
const TURN_PER_DECISION = 25
const AIM_ERROR_YAW = 4
const AIM_ERROR_PITCH = 3
const BUTTONS = ['fire', 'ads', 'sprintToggle', 'crouch', 'jump', 'reload', 'weapon1', 'weapon2', 'weapon3', 'interact']

const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const yawTo =(from, to) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))

/** Decision memory: plain data, seeded. */
export function newMemory(seed) {
  return {
    n: 0,
    rng: (seed >>> 0) || 1,
    strafe: 1,
    strafeUntil: 0,
    burstUntil: 0,
    restUntil: 0,
    goal: null,
    path: [],
    lastJump: -100,
    lastSlide: -100,
    unstickUntil: 0,
    trail: [],
    target: null,
    acquiredAt: 0,
    reloadPressed: false, // the reload key was pressed at the last decision (see `wantsReload`)
    crateId: null, // BL-132: the crate being walked to, the decisions spent on it (cumulative) and its stuck count
    crateTicks: 0,
    crateStuck: 0,
    skipCrates: [], // ids of crates given up on for the rest of this life
    interactPressed: false, // E was pressed at the last decision (BL-208: never two in a row)
  }
}

function rand(mem) {
  mem.rng = (Math.imul(mem.rng, 1664525) + 1013904223) >>> 0
  return mem.rng / 4294967296
}

/** The nearest living enemy with a clear line from the player's eye to its chest, within sight range; null when none. */
export function nearestVisibleEnemy(player, bots, boxes) {
  const eye = [player.pos[0], player.pos[1] + EYE, player.pos[2]]
  let best = null
  let bestD = SIGHT_RANGE
  for (const b of bots) {
    if (!b.alive || b.team === (player.team ?? 'A')) continue
    const d = Math.hypot(b.pos[0] - eye[0], b.pos[1] - eye[1], b.pos[2] - eye[2])
    if (d >= bestD) continue
    if (!segmentClear(boxes, eye, [b.pos[0], b.pos[1] + 1.1, b.pos[2]])) continue
    ;[best, bestD] = [b, d]
  }
  return best ? { bot: best, dist: bestD } : null
}

/** Picks a roam goal at least 20 m away (3D, BL-94) and plans a waypoint path to it. */
function replan(mem, player, nav) {
  const ids = [...nav.pos.keys()].filter((id) => Math.hypot(...nav.pos.get(id).map((v, i) => v - player.pos[i])) > 20)
  const goal = ids[Math.floor(rand(mem) * ids.length)] ?? null
  mem.goal = goal
  mem.path = goal === null ? [] : bfsPath(nav, nearestWaypoint(nav, player.pos), goal)
}

/** The robot's copy of the magazine size of each gun in `GUNS` of src/sim/tuning.ts; `decide.test.js` compares them. */
export const MAG = { kestrel: 30, hornet: 32, breaker12: 6, longwatch: 5, p10: 12, harrier: 15, gannet: 60, wren: 20, hailstone: 100, ak47: 50, glock18: 20, deagle: 7, awp: 5, aug: 30, p90: 50, xm1014: 7, m249: 100, petrel: 2 }

/** The guns with `pellets` in `GUNS` (they reload one shell at a time, BL-53); `decide.test.js` compares the list. */
export const PER_SHELL = ['breaker12', 'xm1014']

/** The robot's copy of the starting reserve of each gun in `GUNS` of src/sim/tuning.ts (BL-122, BL-132); `decide.test.js` compares them. */
export const RESERVE = { kestrel: 90, hornet: 96, breaker12: 24, longwatch: 15, p10: 36, harrier: 45, gannet: 120, wren: 60, hailstone: 200, ak47: 150, glock18: 60, deagle: 21, awp: 10, aug: 90, p90: 100, xm1014: 32, m249: 200, petrel: 4 }
const CRATE_RANGE = 15 // metres, 3D
const CRATE_GIVE_UP = 120 // decisions of walking to one crate: 12 s (a decision is 6 ticks, so 720 ticks)

/**
 * BL-132: the ammo crate to walk to, or null. Wanted when the reserve of the gun in hand is at most a quarter of its starting reserve and a crate
 * lies within 15 m. Gives up on a crate after 120 decisions of walking to it (the count is cumulative per crate) or when the stuck rule fired twice.
 */
function crateGoal(p, view, mem) {
  if (!((p.reserve ?? [])[p.slot] <= 0.25 * RESERVE[p.weapon])) return null // `?? []`: a build whose state() has no reserve has no crates to want
  let best = null
  let bestD = CRATE_RANGE
  for (const c of view.pickups ?? []) {
    if (mem.skipCrates.includes(c.id)) continue
    const d = Math.hypot(c.pos[0] - p.pos[0], c.pos[1] - p.pos[1], c.pos[2] - p.pos[2])
    if (d <= bestD) [best, bestD] = [c, d]
  }
  if (!best) return null
  if (mem.crateId !== best.id) [mem.crateId, mem.crateTicks, mem.crateStuck] = [best.id, 0, 0]
  if (mem.crateTicks >= CRATE_GIVE_UP || mem.crateStuck >= 2) {
    mem.skipCrates.push(best.id)
    return null
  }
  mem.crateTicks += 1
  return best
}

/**
 * BL-208 robot rule: press E for one decision when the reserve of the gun in hand is at most a quarter of its starting reserve and the gun E would
 * take (the nearest within 1.2 m, a tie to the lowest id) has more rounds than the gun in hand. It does not walk to a gun.
 */
function wantsGun(p, view, mem) {
  let best = null
  let bestD = 1.2 + 1e-9
  for (const g of view.guns ?? []) {
    const d = Math.hypot(g.pos[0] - p.pos[0], g.pos[1] - p.pos[1], g.pos[2] - p.pos[2])
    if (best ? d < bestD : d <= bestD) [best, bestD] = [g, d]
  }
  const reserve = (p.reserve ?? [])[p.slot]
  mem.interactPressed = !mem.interactPressed && !(p.switchLock > 0) && best !== null && reserve <= 0.25 * RESERVE[p.weapon] && best.mag + best.reserve > p.mag + reserve
  return mem.interactPressed
}

/**
 * BL-122 robot rule: reload when the magazine of the gun in hand is empty or at most a quarter of its effective size (in a fight too), and the
 * reserve of that slot is above 0 and no reload is under way. The Extended mag (+50 percent, slot 1 only) is part of the effective size.
 * The sim reloads on a press edge only and ignores a press during the 24-tick switch lock, so the robot does not press then, and after a press that
 * started no reload it lets go of the key for one decision (`mem.reloadPressed`) so the next press is a new edge.
 */
function wantsReload(p, mem, inView) {
  const size = p.attachment === 'extmag' && p.slot === 0 && (!p.ownLoadout || p.ownLoadout.primary === p.weapon) ? Math.floor(MAG[p.weapon] * 1.5) : MAG[p.weapon]
  // a per-shell gun in a fight is reloaded only when empty: a started reload is cut short by the next shot (BL-53), so the robot fired and interrupted itself
  const low = !p.reloading && (p.reserve ?? [])[p.slot] > 0 && (p.mag === 0 || (p.mag <= size / 4 && !(inView && PER_SHELL.includes(p.weapon))))
  if (!low || p.switchLock > 0) {
    if (!low) mem.reloadPressed = false
    return false
  }
  if (mem.reloadPressed) {
    mem.reloadPressed = false // the last press did not start a reload: release for this decision
    return false
  }
  mem.reloadPressed = true
  return true
}

/** Returns { input, names }: the `__game.act` input for the next ticks and the action names used (for the coverage list). */
export function decide(view, mem, nav) {
  mem.n += 1
  const p = view.player
  const buttons = Object.fromEntries(BUTTONS.map((b) => [b, false]))
  const input = { moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch, buttons }
  const names = []
  if (!p.alive || view.round?.freeze > 0) return { input, names } // BL-215: held in the freeze; no trail, so no false 'stuck'
  names.push(p.weapon)
  if (p.sprinting) names.push('sprint')
  if (p.stance === 'slide') names.push('slide')
  if (p.stance === 'crouch') names.push('crouch')
  if (p.ads) names.push('ads')

  // BL-208: comes before the dry switch and the reload, and that decision presses no weapon key and no R
  const take = wantsGun(p, view, mem)
  if (take) {
    buttons.interact = true
    mem.reloadPressed = false
    names.push('interact')
  }

  // BL-75: a dry gun (magazine and reserve both 0) is put away before anything else, for another slot that still has rounds (a loaded magazine first)
  const spare = [0, 1, 2].filter((s) => s !== p.slot && ((p.mags ?? [])[s] > 0 || (p.reserve ?? [])[s] > 0))
  if (!take && p.mag === 0 && (p.reserve ?? [])[p.slot] === 0 && spare.length > 0 && !(p.switchLock > 0)) {
    buttons[`weapon${(spare.find((s) => p.mags?.[s] > 0) ?? spare[0]) + 1}`] = true
    names.push('switch')
  }

  mem.trail.push(p.pos)
  if (mem.trail.length > 8) mem.trail.shift()
  const speed = Math.hypot(p.vel[0], p.vel[2])
  const stuck = mem.trail.length === 8 && flat(mem.trail[0], p.pos) < 0.4 && mem.n >= mem.unstickUntil + 8

  const seen = nearestVisibleEnemy(p, view.bots, nav.boxes)
  if (seen) {
    const { bot, dist } = seen
    const target = [bot.pos[0], bot.pos[1] + 1.1, bot.pos[2]]
    const eye = [p.pos[0], p.pos[1] + EYE, p.pos[2]]
    // A human-like shooter, not an aimbot: a reaction time on each new target, a limited turn rate, some aim error.
    if (mem.target !== bot.id) [mem.target, mem.acquiredAt] = [bot.id, mem.n]
    const wantYaw = yawTo(eye, target) + (rand(mem) - 0.5) * AIM_ERROR_YAW * DEG
    const wantPitch = Math.atan2(target[1] - eye[1], flat(eye, target)) + (rand(mem) - 0.5) * AIM_ERROR_PITCH * DEG
    const dYaw = wrap(wantYaw - p.yaw)
    const dPitch = wantPitch - p.pitch
    const lim = TURN_PER_DECISION * DEG
    input.yaw = p.yaw + Math.max(-lim, Math.min(lim, dYaw))
    input.pitch = p.pitch + Math.max(-lim, Math.min(lim, dPitch))
    const onTarget = Math.abs(dYaw) <= lim && Math.abs(dPitch) <= lim
    const reacted = mem.n - mem.acquiredAt >= REACTION_DECISIONS
    if (!take && wantsReload(p, mem, true)) {
      buttons.reload = true
      names.push('reload')
    } else if (p.mag === 0) {
      mem.burstUntil = 0 // a dry gun: nothing to fire
    } else if (!reacted || !onTarget) {
      mem.burstUntil = 0
    } else if (mem.n < mem.burstUntil) {
      buttons.fire = true
    } else if (mem.n >= mem.restUntil) {
      mem.burstUntil = mem.n + 4 + Math.floor(rand(mem) * 5)
      mem.restUntil = mem.burstUntil + 3
      buttons.fire = true
    }
    buttons.ads = dist > 15
    buttons.crouch = dist > 25
    if (mem.n >= mem.strafeUntil) {
      mem.strafe = rand(mem) < 0.5 ? -1 : 1
      mem.strafeUntil = mem.n + 10 + Math.floor(rand(mem) * 10)
    }
    input.moveX = mem.strafe
    input.moveZ = dist > 25 ? 1 : dist < 8 ? -1 : 0
    return { input, names }
  }

  mem.target = null
  // No enemy in sight: reload if low, then walk the waypoint graph, sprinting, jumping and sliding now and then.
  if (!take && wantsReload(p, mem, false)) {
    buttons.reload = true
    names.push('reload')
  }
  // BL-132: with the reserve nearly gone and a crate near, the crate stands in for the next waypoint
  const crate = crateGoal(p, view, mem)
  if (!crate) {
    if (!mem.goal || mem.path.length === 0) replan(mem, p, nav)
    // a waypoint is reached when it is within 1.2 m flat and on the player's level (a waypoint a floor above is not reached by walking under it, BL-94)
    while (mem.path.length > 0 && flat(nav.pos.get(mem.path[0]), p.pos) < 1.2 && sameLevel(nav.pos.get(mem.path[0]), p.pos)) mem.path.shift()
  }
  const next = crate ? crate.pos : mem.path.length > 0 ? nav.pos.get(mem.path[0]) : null
  if (next) input.yaw = yawTo(p.pos, next)
  input.pitch = 0
  input.moveZ = 1
  // a toggle edge: pulse it for one decision; not while reloading (the sim rejects it and the held button would give no new edge after the reload)
  if (!p.sprinting && !p.reloading && !buttons.reload) buttons.sprintToggle = true
  if (p.sprinting && speed >= 6.4 && mem.n - mem.lastSlide > 150) {
    buttons.crouch = true // crouch while sprinting at speed starts a slide
    mem.lastSlide = mem.n
  }
  if (mem.n - mem.lastJump > 60 + rand(mem) * 60) {
    buttons.jump = true
    mem.lastJump = mem.n
    names.push('jump')
  }
  if (stuck || mem.n < mem.unstickUntil) {
    if (stuck) {
      if (crate) mem.crateStuck += 1
      mem.unstickUntil = mem.n + 8
      mem.strafe = rand(mem) < 0.5 ? -1 : 1
      mem.path = []
      mem.goal = null
    }
    buttons.jump = true
    input.moveX = mem.strafe
    names.push('jump')
  }
  return { input, names }
}
