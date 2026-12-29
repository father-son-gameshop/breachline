// The player's frag grenade (BL-55): the press and the fuse, the throw, the flight and the blast. Pure sim, no randomness.
import type { MapData, Vec3 } from '../map/map'
import { blast } from './damage'
import { eyeHeight } from './movement'
import { raycastBoxes, rayBoxFace } from './raycast'
import { type Actor, type InputFrame, type SimEvent, type SimState, PLAYER_ID, buttonMask } from './state'
import { DT, FRAG, MISSILE, SMOKE, ticks } from './tuning'
import { dirOf } from './weapons'

type Frag = SimState['projectiles'][number]
/** How far a bouncing grenade is kept off the face it hit, and the reach of the touch test (metres). */
const TOUCH = 1e-4

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]

function explode(state: SimState, owner: Actor, centre: Vec3, actors: Actor[], map: MapData, events: SimEvent[]): void {
  blast(state, owner, centre, { weapon: 'frag', damage: FRAG.damageNear, radius: FRAG.radius, selfRadius: FRAG.selfRadius }, actors, map, events)
}

/** First contact of the segment a to a + seg with a SOLID map box (glass is skipped, BL-55 rule 4) or the ground: fraction t in [0, 1] and the face normal, or null. */
function contact(a: Vec3, seg: Vec3, map: MapData): { t: number; normal: Vec3 } | null {
  let best: { t: number; normal: Vec3 } | null = null
  const hit = raycastBoxes(a, seg, map.boxes, 1, 'sight')
  if (hit) best = rayBoxFace(a, seg, map.boxes[hit.index]!, 1, 'sight')
  const floor = map.bounds.min[1]!
  if (a[1] > floor && a[1] + seg[1] < floor) {
    const t = (a[1] - floor) / -seg[1]
    if (!best || t < best.t) best = { t, normal: [0, 1, 0] }
  }
  return best
}

const AXES: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

/** The blast centre (BL-55 rule 5): the position, moved 0.1 m along the normal of a solid box face it touches or rests on (glass is no face), so it is not on or in the face. */
function blastCentre(p: Vec3, map: MapData): Vec3 {
  for (const axis of AXES) {
    const c = contact(p, [axis[0] * 2 * TOUCH, axis[1] * 2 * TOUCH, axis[2] * 2 * TOUCH], map)
    if (c) return add(p, c.normal, MISSILE.backOff)
  }
  return [...p]
}

/** A grenade at rest (zero velocity) stays while a solid box or the ground (not glass) is within 0.15 m below it; one dropped from a wall start falls. */
const supported = (p: Vec3, map: MapData): boolean => contact(p, [0, -0.15, 0], map) !== null

const atRest = (g: Frag, map: MapData): boolean => g.vel[0] === 0 && g.vel[1] === 0 && g.vel[2] === 0 && supported(g.pos, map)

/** One flight tick of a grenade that has not exploded: gravity, then the move; a contact reflects the velocity with `FRAG.bounce` of the speed. */
function fly(g: Frag, map: MapData): void {
  if (atRest(g, map)) return
  g.vel[1] -= FRAG.gravity * DT
  const seg: Vec3 = [g.vel[0] * DT, g.vel[1] * DT, g.vel[2] * DT]
  const c = contact(g.pos, seg, map)
  if (!c) {
    g.pos = add(g.pos, seg)
    return
  }
  g.pos = add(add(g.pos, seg, c.t), c.normal, TOUCH) // a hair off the face, so the next segment does not start inside the box; `blastCentre` adds the 0.1 m
  const dot = g.vel[0] * c.normal[0] + g.vel[1] * c.normal[1] + g.vel[2] * c.normal[2]
  g.vel = add(g.vel, c.normal, -2 * dot).map((v) => v * FRAG.bounce + 0) as Vec3 // + 0 turns -0 into 0 (JSON round trip)
  if (c.normal[1] > 0.5 && Math.hypot(...g.vel) < FRAG.restSpeed) g.vel = [0, 0, 0]
}

/** Throws a frag or a smoke: from the eye, 0.5 m along the previous tick's aim; a solid wall (not glass) inside that 0.5 m puts it 0.1 m back from the face with no velocity. */
function launch(state: SimState, p: Actor, map: MapData, kind: 'frag' | 'smoke', speed: number, fuseTicks: number): void {
  const eye: Vec3 = [p.pos[0], p.pos[1] + eyeHeight(p.stance), p.pos[2]]
  const dir = dirOf(p.aimYaw, p.aimPitch)
  const seg: Vec3 = [dir[0] * MISSILE.muzzle, dir[1] * MISSILE.muzzle, dir[2] * MISSILE.muzzle]
  const c = contact(eye, seg, map)
  const pos = c ? add(add(eye, seg, c.t), c.normal, MISSILE.backOff) : add(eye, seg)
  const vel: Vec3 = c ? [0, 0, 0] : [dir[0] * speed + 0, dir[1] * speed + 0, dir[2] * speed + 0]
  state.projectiles.push({ id: state.nextId++, kind, ownerId: p.id, pos, vel, fuseTicks })
}

/**
 * A pause (the pointer lock is lost) cancels the ARMED grenade in hand and gives it back (BL-55 rule 3, fix-2): the count is +1, the fuse 0, and `grenadeHeld` is true,
 * so a G still counted as down is a release, not a press, on the first live tick: nothing is thrown and nothing explodes. Does nothing when no grenade is armed.
 */
export function cancelArmedGrenade(state: SimState): void {
  const p = state.player
  if (p.grenadeFuse === 0) return
  p.grenadeFuse = 0
  p.grenades += 1
  p.grenadeHeld = true
}

/**
 * The grenade phase of a tick, in the order of BL-55 rule 3: the timers (the fuse drops; a hand grenade at 0 explodes at the eye; a
 * dead player loses his), then the player's press or release, then the flight of every frag, which explodes at fuse 0.
 */
export function stepGrenades(state: SimState, frames: Record<number, InputFrame>, actors: Actor[], map: MapData, events: SimEvent[]): void {
  const p = state.player
  if (p.grenadeFuse > 0) {
    if (!p.alive) p.grenadeFuse = 0
    else if (--p.grenadeFuse === 0) explode(state, p, [p.pos[0], p.pos[1] + eyeHeight(p.stance), p.pos[2]], actors, map, events)
  }
  for (const g of state.projectiles) if (g.kind === 'frag' || g.kind === 'smoke') g.fuseTicks -= 1
  for (const c of state.clouds) c.ticksLeft -= 1
  state.clouds = state.clouds.filter((c) => c.ticksLeft > 0)

  // A dead player with no frame given has only a stale `input`: not read (BL-55 rule 3).
  const frame = frames[PLAYER_ID] ?? (p.alive ? p.input : undefined)
  if (frame) {
    const g = (frame.buttons & buttonMask('grenade')) !== 0
    if (p.alive && g !== p.grenadeHeld) {
      if (g) {
        if (p.grenadeFuse === 0 && p.grenades > 0 && !state.projectiles.some((f) => f.kind === 'frag' && f.ownerId === p.id)) {
          p.grenades -= 1
          p.grenadeFuse = ticks(FRAG.fuse)
        }
      } else if (p.grenadeFuse > 0) {
        launch(state, p, map, 'frag', FRAG.throwSpeed, p.grenadeFuse)
        p.grenadeFuse = 0
      }
    }
    p.grenadeHeld = g
    const s = (frame.buttons & buttonMask('smoke')) !== 0
    if (p.alive && s && !p.smokeHeld && p.smokes > 0) {
      p.smokes -= 1
      launch(state, p, map, 'smoke', SMOKE.throwSpeed, ticks(SMOKE.fuse))
    }
    p.smokeHeld = s
  }

  for (const f of [...state.projectiles]) {
    if (f.kind === 'smoke') {
      // BL-201 rule 4: never in the air — the fuse is over AND the canister has come to rest
      if (f.fuseTicks <= 0 && atRest(f, map)) {
        state.projectiles.splice(state.projectiles.indexOf(f), 1)
        const c = blastCentre(f.pos, map)
        state.clouds.push({ id: f.id, pos: [c[0], c[1] + SMOKE.lift, c[2]], ticksLeft: ticks(SMOKE.duration) })
      } else fly(f, map)
    }
    if (f.kind !== 'frag') continue
    const owner = actors.find((a) => a.id === f.ownerId)
    if (f.fuseTicks <= 0) {
      state.projectiles.splice(state.projectiles.indexOf(f), 1)
      if (owner) explode(state, owner, blastCentre(f.pos, map), actors, map, events)
    } else fly(f, map)
  }
}
