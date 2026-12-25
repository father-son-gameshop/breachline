// The first-person reload as pure data and pure functions (BL-149 to BL-154, requirements/reload.md; owner words 2026-12-19).
// No three.js, no page, no sound engine and no state: every function here is deterministic. `viewgun.ts` reads RELOAD, reloadPose and shellPose;
// the sound side reads cuesFor and shellCues, so the picture and the sound share one table (BL-153).
//
// Conventions (reload.md, head): metres and degrees; gun frame x right, y up, z toward the camera. Gun channel (dip, pitch, roll) is in the camera
// frame; every other position is group-local, before the group's scale. `roll` is positive when the right edge tips DOWN (the build writes
// rotation.z = -roll), pitch is positive when the muzzle rises, a mover's `rot` is its Euler triple (rot[0] raises the front end, rot[2] = -roll).
// A mover that turns about a pivot returns a `pos` that holds the compensation P - R P, so the build only sets position and rotation.
// `pos` of a mover that is NOT visible at rest (the Longwatch's clip, the launcher's rocket, the shotgun's shell) is the ABSOLUTE group-local point
// of the part's reference point (clip and shell: centre, rocket: tail); for every other mover it is the offset from the part's rest.
// The key tables below are starting values (BL-151): the tests in reload.test.ts are the contract, the keys are tuned until they pass.
// Windows, fractions and cue instants are not tuned: BL-150 and BL-153 fix them.

import type { GunClass } from './tokens'

export type Ease = 'smoother' | 'cubicIn' | 'cubicOut'
export type Channel = 'gun' | 'support' | 'grip' | 'mag' | 'part' | 'part2'
type V3 = [number, number, number]

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t))

/** smootherstep, 6 t^5 - 15 t^4 + 10 t^3 (new, BL-151; `smooth` of motion.ts is smoothstep and stays as it is). */
export const smootherstep = (t: number): number => {
  const x = clamp01(t)
  return x * x * x * (x * (6 * x - 15) + 10)
}
/** t^3 (new, BL-151). */
export const cubicIn = (t: number): number => clamp01(t) ** 3
/** 1 - (1 - t)^3 (new, BL-151). */
export const cubicOut = (t: number): number => 1 - (1 - clamp01(t)) ** 3

const EASE: Record<Ease, (t: number) => number> = { smoother: smootherstep, cubicIn, cubicOut }

// ---------------------------------------------------------------------------------------------------------------------------------- BL-150: steps

export interface Step {
  id: string
  len: number
  /** true where a glove may touch a solid part of the gun or a mover; false only in the fetch steps (the hand is out of the picture). */
  contact: boolean
  /** Per channel, the ease of the move(s) of that channel in this step (absent: smoother); a list where the step has several moves. */
  ease: Partial<Record<Channel, Ease | Ease[]>>
  /** A part hits a stop here (a u inside the step): its velocity may drop to 0. */
  impact?: { at: number }
  /** A cubicOut move starts here (a u inside the step): the velocity jumps from 0. */
  kick?: { at: number }[]
}
export interface ReloadList {
  empty: Step[]
  partial: Step[]
}

/** 'present .10, fetch .12 -, ...' (a trailing - marks contact false). */
const stepsOf = (src: string): Step[] =>
  src.split(',').map((s) => {
    const [id, len, dash] = s.trim().split(' ')
    return { id: id!, len: Number(len), contact: dash !== '-', ease: {} }
  })

const windowsOf = (list: Step[]): Record<string, [number, number]> => {
  const out: Record<string, [number, number]> = {}
  let a = 0
  for (const s of list) {
    const b = Math.round((a + s.len) * 1e12) / 1e12
    out[s.id] = [a, b]
    a = b
  }
  return out
}

/** Set the ease, kicks and impact of one step (absolute u). */
const fx = (list: Step[], id: string, o: { ease?: Step['ease']; kick?: number[]; impact?: number }): void => {
  const s = list.find((x) => x.id === id)!
  if (o.ease) s.ease = o.ease
  if (o.kick) s.kick = o.kick.map((at) => ({ at }))
  if (o.impact !== undefined) s.impact = { at: o.impact }
}
/**
 * The rack (slide) step inside, BL-150 "The rack step inside" (starting values, windows are fractions of the step): reach, back (cubicOut, starts with the kick),
 * hold, forward (cubicIn, ends with the impact), leave. Both starts use the same windows; the lmg's are the same fractions of its step (.80 to .92).
 */
const RACK_FR: Partial<Record<GunClass, [number, number, number, number, number]>> = {
  rifle: [0.27, 0.22, 0.1, 0.21, 0.2],
  smg: [0.2, 0.26, 0.12, 0.26, 0.16],
  marksman: [0.29, 0.19, 0.09, 0.19, 0.24],
  stamped: [0.31, 0.19, 0.08, 0.19, 0.23],
  pistol: [0.21, 0.26, 0.12, 0.26, 0.15],
  heavypistol: [0.2, 0.26, 0.12, 0.26, 0.16],
  lmg: [0.25, 0.25, 0.125, 0.25, 0.125],
}
export interface RackWindows {
  reach: [number, number]
  back: [number, number]
  hold: [number, number]
  fwd: [number, number]
  leave: [number, number]
}
/** The five windows of the rack (slide) step of a list, as `u` (BL-150). */
export function rackWindows(cls: GunClass, list: Step[]): RackWindows {
  const [a, b] = windowsOf(list)[cls === 'pistol' || cls === 'heavypistol' ? 'slide' : 'rack']!
  const f = RACK_FR[cls]!
  const at = f.map((_, i) => a + (b - a) * f.slice(0, i).reduce((x, y) => x + y, 0))
  at.push(b)
  return { reach: [at[0]!, at[1]!], back: [at[1]!, at[2]!], hold: [at[2]!, at[3]!], fwd: [at[3]!, at[4]!], leave: [at[4]!, at[5]!] }
}
/**
 * The kick of the rack (BL-151 rule (f3), 2026-12-20, owner "security trigger is not clear enough"): the gun channel gets a bump of `dip` metres (down) and `pitch` degrees at the
 * forward impact of the pull and `rear` of it at the rear stop, `sin^2(pi t / span)` over `span` seconds, so the player sees and feels the clack. A secondary term of `u` and `T`,
 * scaled by `shake` like the sway; 0 in the classes without a rack.
 */
export const RACK_KICK = { dip: 0.008, pitch: 1.5, span: 0.12, rear: 0.5 }
export function rackKick(cls: GunClass, u: number, T: number, list: Step[]): { dip: number; pitch: number } {
  if (!RACK_FR[cls]) return { dip: 0, pitch: 0 }
  const w = rackWindows(cls, list)
  const bump = (at: number): number => {
    const t = (u - at) * T
    return t > 0 && t < RACK_KICK.span ? Math.sin((Math.PI * t) / RACK_KICK.span) ** 2 : 0
  }
  const k = bump(w.fwd[1]) + RACK_KICK.rear * bump(w.back[1])
  return { dip: RACK_KICK.dip * k, pitch: RACK_KICK.pitch * k }
}
const RACK_EASE: Step['ease'] = { part: ['cubicOut', 'cubicIn'], support: ['smoother', 'cubicOut', 'cubicIn', 'smoother'] }
const LMG_RACK_EASE: Step['ease'] = { part2: ['cubicOut', 'cubicIn'], support: ['smoother', 'cubicOut', 'cubicIn', 'smoother'] }
const rackFx = (cls: GunClass, list: Step[], id: string, ease: Step['ease']): void => {
  const w = rackWindows(cls, list)
  fx(list, id, { ease, kick: [w.back[0]], impact: w.fwd[1] })
}

const rifle = stepsOf('present .10, release_pull .20, fetch .12 -, insert .20, seat .06, rack .21, settle .11')
const smg = stepsOf('present .10, release_pull .18, fetch .10 -, insert .22, seat .08, rack .22, settle .10')
const marksman = stepsOf('present .09, release_pull .18, fetch .12 -, insert .21, seat .06, rack .20, settle .14')
const stamped = stepsOf('present .08, release_rock_out .20, fetch .12 -, hook .10, rock .12, seat .06, rack .20, settle .12')
const pistol = stepsOf('present .10, release .08, eject .10, fetch .14 -, insert .20, slide .27, settle .11')
const heavypistol = stepsOf('present .10, release .08, eject .10, fetch .14 -, insert .22, slide .18, settle .18')
const sniper = stepsOf('present .08, bolt_up .08, bolt_back .10, load .34, bolt_fwd .10, bolt_down .08, regrip .12, settle .10')
const boltE = stepsOf('present .07, release .06, pull .12, fetch .12 -, insert .14, seat .06, bolt_up .06, bolt_back .08, bolt_fwd .07, bolt_down .06, settle .16')
const launcher = stepsOf('present .12, fetch .20 -, bring .16, insert .22, cock .12, settle .18')
const lmg = stepsOf('present .07, cover_open .08, belt_pull .09, box_off .11, fetch .10 -, box_on .12, belt_lay .13, cover_close .10, rack .12, settle .08')
const shotgun = stepsOf('shell 1')

rackFx('rifle', rifle, 'rack', RACK_EASE)
rackFx('smg', smg, 'rack', RACK_EASE)
rackFx('marksman', marksman, 'rack', RACK_EASE)
rackFx('stamped', stamped, 'rack', RACK_EASE)
rackFx('pistol', pistol, 'slide', RACK_EASE)
rackFx('heavypistol', heavypistol, 'slide', RACK_EASE)
fx(sniper, 'bolt_back', { ease: { part: 'cubicOut', grip: 'cubicOut' }, kick: [0.17] })
fx(sniper, 'bolt_fwd', { ease: { part: 'cubicIn', grip: 'cubicIn' }, impact: 0.68 })
fx(boltE, 'bolt_back', { ease: { part: 'cubicOut', grip: 'cubicOut' }, kick: [0.638] })
fx(boltE, 'bolt_fwd', { ease: { part: 'cubicIn', grip: 'cubicIn' }, impact: 0.766 })
fx(launcher, 'insert', { impact: 0.667 })
fx(lmg, 'cover_open', { ease: { part: 'cubicOut' }, kick: [0.09], impact: 0.15 })
fx(lmg, 'box_off', { ease: { mag: ['smoother', 'smoother', 'cubicIn'] } })
fx(lmg, 'box_on', { ease: { mag: 'cubicOut', support: 'cubicOut' }, kick: [0.46], impact: 0.565 })
fx(lmg, 'belt_lay', { kick: [0.6] })
fx(lmg, 'cover_close', { ease: { part: 'cubicIn' }, impact: 0.79 })
rackFx('lmg', lmg, 'rack', LMG_RACK_EASE)

const same = (l: Step[]): ReloadList => ({ empty: l, partial: l })
/** The step tables (BL-150). Every class has one list for both variants (the boltsniper too since D1, 2026-12-20). */
export const RELOAD: Record<GunClass, ReloadList> = {
  rifle: same(rifle),
  smg: same(smg),
  marksman: same(marksman),
  stamped: same(stamped),
  pistol: same(pistol),
  heavypistol: same(heavypistol),
  sniper: same(sniper),
  boltsniper: same(boltE),
  launcher: same(launcher),
  lmg: same(lmg),
  shotgun: same(shotgun),
}

/** The running-sum windows of a list: id to [a, b] (BL-150). */
export const stepWindows = windowsOf

// ---------------------------------------------------------------------------------------------------------------------------------- BL-151: weights and the gun channel

export const RELOAD_WEIGHT: Record<GunClass, number> = {
  pistol: 0.6, smg: 0.7, rifle: 0.85, shotgun: 0.9, stamped: 0.95, marksman: 1.0, heavypistol: 1.0, sniper: 1.1, boltsniper: 1.1, launcher: 1.2, lmg: 1.4,
}
const FORMULA = new Set<GunClass>(['smg', 'rifle', 'stamped', 'marksman'])
const OWN_ROW: Partial<Record<GunClass, { dip: number; roll: number; pitch: number }>> = {
  pistol: { dip: -0.045, roll: 10, pitch: 4 },
  heavypistol: { dip: -0.045, roll: 10, pitch: 4 },
  shotgun: { dip: 0.06, roll: 12, pitch: 6 },
  sniper: { dip: 0.045, roll: 14, pitch: 4 },
  boltsniper: { dip: 0.045, roll: 14, pitch: 4 },
  launcher: { dip: 0.03, roll: 8, pitch: 16 },
  lmg: { dip: 0.065, roll: 8, pitch: 4 },
}
/** The class's gun channel row: weight, dip (m), roll and pitch (degrees) and wobble (degrees). */
export function gunRow(cls: GunClass): { w: number; dip: number; roll: number; pitch: number; wobble: number } {
  const w = RELOAD_WEIGHT[cls]
  const wobble = 0.5 + 0.5 * w
  if (FORMULA.has(cls)) return { w, dip: 0.04 + 0.02 * w, roll: 14 + 4 * w, pitch: 4, wobble }
  return { w, ...OWN_ROW[cls]!, wobble }
}

/** The gun channel's share g(u): smootherstep over the first TWO steps, 1, smootherstep back to 0 over the LAST step. */
function gunShare(list: Step[], u: number): number {
  const inEnd = list[0]!.len + list[1]!.len
  const last = list[list.length - 1]!.len
  const outStart = 1 - last
  if (u < inEnd) return smootherstep(u / inEnd)
  if (u > outStart) return 1 - smootherstep((u - outStart) / last)
  return 1
}

/** The lmg's three weight bumps of BL-152 as plain terms of the dip (metres, before `shake`): the box leaves, the new box seats, the settle overshoot. */
export function lmgDipTerms(u: number, T: number): { rise: number; seat: number; settle: number } {
  const rise = -0.004 * (smootherstep(((u - 0.26) * T) / 0.15) - smootherstep(((u - 0.565) * T) / 0.15))
  const t = (u - 0.565) * T
  let spring = 0
  if (t > 0) spring = t < 0.06 ? 0.005 * smootherstep(t / 0.06) : 0.005 * Math.exp(-(t - 0.06) / 0.18)
  const seat = spring * (1 - smootherstep((u - 0.8) / 0.12))
  const settle = u > 0.92 ? -0.003 * Math.sin((Math.PI * (u - 0.92)) / 0.08) ** 2 : 0
  return { rise, seat, settle }
}

// ---------------------------------------------------------------------------------------------------------------------------------- pose types

export interface Mover {
  pos: V3
  rot: V3
  visible: boolean
}
export interface ReloadPose {
  gun: { dip: number; pitch: number; roll: number }
  /** `pos` is the key minus S0 (the offset of the `support` mesh from its rest); `roll` is about the group-local z through S0 carried to the key. */
  support: { pos: V3; roll: number }
  grip: { pos: V3 }
  mag: Mover
  part: Mover | null
  part2: Mover | null
}

/** The support hand's rest point S0 of each class (the hold point of `gunparts.ts`; `viewgun.test.ts` pins this table against `supportRest`). */
export const SUPPORT_S0: Record<GunClass, V3> = {
  pistol: [-0.036, -0.08, -0.06],
  smg: [-0.036, -0.075, -0.305],
  rifle: [-0.044, -0.05, -0.43],
  shotgun: [-0.04, -0.05, -0.48],
  marksman: [-0.04, -0.02, -0.43],
  sniper: [-0.04, -0.02, -0.43],
  lmg: [-0.05, -0.04, -0.44],
  launcher: [-0.085, 0, -0.46],
  heavypistol: [-0.036, -0.085, -0.06],
  boltsniper: [-0.04, -0.02, -0.41],
  stamped: [-0.044, -0.05, -0.43],
}

/** The `support` mesh position for a pose: the key minus R S0, R the roll about z (BL-151, "Roll axis and pivot"): the glove centre stays on its key. */
export function supportMeshPosition(cls: GunClass, support: ReloadPose['support']): V3 {
  const s0 = SUPPORT_S0[cls]
  const th = (-support.roll * Math.PI) / 180
  const c = Math.cos(th)
  const s = Math.sin(th)
  return [
    support.pos[0] + s0[0] - (s0[0] * c - s0[1] * s),
    support.pos[1] + s0[1] - (s0[0] * s + s0[1] * c),
    support.pos[2],
  ]
}

const ZERO: V3 = [0, 0, 0]
const still = (visible = true): Mover => ({ pos: [0, 0, 0], rot: [0, 0, 0], visible })

// Where the clip, the rocket and the shell wait (hidden) between uses; their rest pose is this pose.
const CLIP_START: V3 = [-0.12, -0.15, -0.2]
const CLIP_TOP: V3 = [-0.04, 0.03, -0.27] // beside the receiver, left of the scope (the scope tube covers the action's top)
const ROCKET_SHOWN: V3 = [-0.25, -0.34, -0.35]
const ROCKET_HOLD: V3 = [-0.13, 0, -0.84]
const SADDLE: V3 = [-0.03, -0.06, -0.12]

/** The rest pose of a class: what u 0 and u 1 (and `reloadPose('shotgun', ...)` at every u) return. */
export function restPose(cls: GunClass): ReloadPose {
  const mag: Mover =
    cls === 'sniper' ? { pos: [...CLIP_START], rot: [0, 0, 0], visible: false }
    : cls === 'launcher' ? { pos: [...ROCKET_SHOWN], rot: [-40, 0, 0], visible: false }
    : cls === 'shotgun' ? { pos: [...SADDLE], rot: [0, 90, 0], visible: false }
    : still()
  return {
    gun: { dip: 0, pitch: 0, roll: 0 },
    support: { pos: [0, 0, 0], roll: 0 },
    grip: { pos: [0, 0, 0] },
    mag,
    part: cls === 'shotgun' || cls === 'launcher' ? null : still(),
    part2: cls === 'lmg' ? still() : null,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the track machinery

interface Ctx {
  T: number
  s: number
}
/** A piece of a track over u in [a, b]; `f` gets the share t (0 to 1) of the piece. Between pieces a track holds the end of the last one. */
interface Seg {
  a: number
  b: number
  f: (t: number, c: Ctx) => number[]
}
const evalTrack = (segs: Seg[], u: number, c: Ctx): number[] => {
  let g = segs[0]!
  for (const q of segs) {
    if (u < q.a) break
    g = q
  }
  return g.f(g.b > g.a ? clamp01((u - g.a) / (g.b - g.a)) : 1, c)
}
/** A move between two keys: rest to rest for smoother, with the cubic ease where named. `ant`: the support hand's anticipation (BL-151, S8, U1). */
const mv = (a: number, b: number, p0: number[], p1: number[], ease: Ease = 'smoother', ant = false): Seg => ({
  a,
  b,
  f: (t, c) => {
    const k = EASE[ease](t)
    const p = p0.map((x, i) => x + (p1[i]! - x) * k)
    if (ant) {
      const d = Math.hypot(p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!)
      const sec = t * (b - a) * c.T
      if (d >= 0.1 && (b - a) * c.T >= 0.2 && sec < 0.1) {
        const m = (-0.005 * Math.sin((Math.PI * sec) / 0.1) ** 2) / d
        for (let i = 0; i < 3; i++) p[i]! += m * (p1[i]! - p0[i]!)
      }
    }
    return p
  },
})
const hold = (a: number, b: number, p: number[]): Seg => mv(a, b, p, p)
/** The hand (or anything) that IS another point at every u: a piece whose value is a function of u. */
const fol = (a: number, b: number, fn: (u: number, c: Ctx) => number[]): Seg => ({ a, b, f: (t, c) => fn(a + t * (b - a), c) })
/** Moves through the keys [u, pos, roll], one smoother move between each pair (every move may anticipate). */
const chain = (keys: [number, number[], number][]): Seg[] =>
  keys.slice(1).map(([u1, p1, r1], i) => {
    const [u0, p0, r0] = keys[i]!
    return mv(u0, u1, [...p0, r0], [...p1, r1], 'smoother', true)
  })

const add3 = (a: number[], b: number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!]
const sub3 = (a: number[], b: number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!]
const RAD = Math.PI / 180
/** P - R P for a turn of rx degrees about x and rz degrees about z through the point P: the `pos` that makes a mesh turn about P. */
const pivot = (P: number[], rx: number, rz: number): V3 => {
  const a = rx * RAD
  const b = rz * RAD
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b)
  const [x, y, z] = P as V3
  return [
    -(x * cb - y * sb - x),
    y - (y * ca - z * sa) - (x * sb + y * cb - y),
    z - (y * sa + z * ca),
  ]
}
/** The point `W` after a turn of rx degrees about x through P. */
const turned = (W: number[], P: number[], rx: number): V3 => {
  const a = rx * RAD
  const dy = W[1]! - P[1]!
  const dz = W[2]! - P[2]!
  return [W[0]!, P[1]! + dy * Math.cos(a) - dz * Math.sin(a), P[2]! + dy * Math.sin(a) + dz * Math.cos(a)]
}

interface Rig {
  /** Absolute group-local [x, y, z, roll] of the support hand. */
  support: (u: number, c: Ctx) => number[]
  grip: (u: number, c: Ctx) => V3
  mag: (u: number, c: Ctx) => Mover
  part: ((u: number, c: Ctx) => Mover) | null
  part2: ((u: number, c: Ctx) => Mover) | null
}
const noGrip = (): V3 => [0, 0, 0]

// ---------------------------------------------------------------------------------------------------------------------------------- magazine classes (BL-151, BL-154)

interface MagP {
  W: V3
  E: V3
  B: V3
  c: V3
  H?: V3
  hc?: V3
  p: number
  rock: number
  /** How far the old magazine falls after the hand lets go (m), and how far below B the new one is shown (below the picture edge). */
  fall: number
  far: number
  /** The pivot the magazine rocks about (its front top corner, or the front lip of the stamped one). */
  piv?: V3
  /** The point S1 the hand passes at the end of the rack step (BL-151 names the middle of the way back to the hold; tuned so the 0.11 m wide glove goes round the gun and not through it: keep-out test). */
  s1: V3
  /** A waypoint of the reach (the rack step's first move): the glove goes round the gun to the handle, not through it (tuned for the keep-out test, like `s1`). */
  rv?: V3
}
const MAG: Partial<Record<GunClass, MagP>> = {
  rifle: { W: [0, -0.139, -0.3575], E: [0, -0.075, 0], B: [0, -0.075, 0.02], c: [-0.065, 0, 0], H: [0, 0.0575, -0.212], hc: [-0.09, -0.055, -0.045], p: 0.09, rock: 14, s1: [-0.085, -0.03, -0.34], piv: [0, -0.059, -0.395], fall: 0.16, far: 0.17 },
  smg: { W: [0, -0.1015, -0.1455], E: [0, -0.07, 0], B: [0, -0.07, 0], c: [-0.06, 0, 0], H: [0, 0.058, -0.135], hc: [-0.075, -0.055, -0.045], p: 0.06, rock: 0, s1: [-0.08, -0.08, -0.185], fall: 0.16, far: 0.17 },
  marksman: { W: [0, -0.0975, -0.3025], E: [0, -0.075, 0], B: [0, -0.075, 0.02], c: [-0.065, 0, 0], H: [0, 0.067, -0.075], hc: [-0.08, -0.05, 0], p: 0.06, rock: 14, s1: [-0.075, -0.02, -0.25], piv: [0, -0.037, -0.335], fall: 0.16, far: 0.17 },
  stamped: { W: [0, -0.0835, -0.303], E: [0, -0.07, 0.02], B: [0, -0.075, -0.03], c: [-0.065, 0, 0], H: [0, 0.0315, -0.262], hc: [0.065, 0.025, 0], p: 0.09, rock: 25, s1: [-0.14, 0.055, -0.36], rv: [-0.08, 0.07, -0.28], piv: [0, -0.016, -0.415], fall: 0.16, far: 0.17 },
  pistol: { W: [0, -0.075, -0.04], E: [0, -0.07, 0], B: [0, -0.08, 0], c: [-0.035, -0.03, 0], H: [-0.02, 0.082, -0.17], hc: [-0.062, -0.08, 0], p: 0.06, rock: 0, s1: [-0.08, -0.045, -0.17], fall: 0.16, far: 0.17 },
  heavypistol: { W: [0, -0.082, -0.045], E: [0, -0.07, 0], B: [0, -0.08, 0], c: [-0.035, -0.03, 0], H: [-0.02, 0.062, -0.19], hc: [-0.058, -0.08, 0.02], p: 0.06, rock: 0, s1: [-0.08, -0.045, -0.17], fall: 0.16, far: 0.17 },
  boltsniper: { W: [0, -0.034, -0.288], E: [0, -0.12, 0], B: [0, -0.1, 0], c: [-0.04, 0, 0], p: 0, rock: 0, s1: [0, 0, 0], fall: 0.16, far: 0.17 },
}
/** The bolt turns about an axis at this height (the Longwatch's and the AWP's handle); BL-154. */
const BOLT_AXIS_Y = { sniper: 0.012, boltsniper: 0.004 }
/** The Longwatch's handle turns 40 degrees, not 90 (BL-154's starting value): the scope tube sits over the action and a handle turned to the top would sink about 38 mm into its parts; 60 degrees (the AWP's) is still 2.6 mm too deep (keep-out test, starting values of BL-151). */
const SNIPER_TURN = 40
/** The Longwatch's bolt travel: 0.07 m, not 0.075 (the stock box, 0.3 mm too deep at 0.075; keep-out test). */
const SNIPER_BACK = 0.07
/** The AWP's handle turns 60 degrees and its bolt travels 0.07 m (BL-154). */
const AWP_TURN = 60
const AWP_BACK = 0.07
/** The firing hand's keys: the Longwatch's grip point and the knob it rides, the AWP's grip point (G0) and the handle's point while the bolt works (G1), group-local metres. */
const SNIPER_KNOB: V3 = [0.074, 0.008, -0.25]
const SNIPER_G0: V3 = [0.07, 0.05, -0.035]
const AWP_G0: V3 = [0.027, 0.059, -0.004]
const AWP_G1: V3 = [-0.02, 0.108, -0.004]
/** The handle point of the AWP's hand in the SHOT CYCLE: the reload's G1 sinks 8.4 mm into the scope's keep-out box on the back stroke (BL-151's rule, sampled at 400 v); 3 mm lower and 5.5 mm further forward it is 5.4 mm (a starting value, BL-162; the reload keeps G1). */
const AWP_G1_CYCLE: V3 = [-0.02, 0.105, -0.0095]
export const BOLT_HAND = { sniper: { G0: SNIPER_G0 }, boltsniper: { G0: AWP_G0, G1: AWP_G1_CYCLE } }

/** The four moves of the bolt as windows of the progress (a step's own windows in the reload, the windows of the shot cycle in `boltPose`). */
export interface BoltWindows {
  up: [number, number]
  back: [number, number]
  fwd: [number, number]
  dn: [number, number]
}
/**
 * The bolt's tracks (BL-154, BL-162): the handle turn (degrees), the bolt's travel (m), the `part` mover they make and, for the Longwatch, the firing hand's ride on the knob.
 * The reload calls it with the windows of its steps, the shot cycle with `BOLT_CYCLE`, so both share one set of keys and eases.
 */
export function boltTracks(cls: 'sniper' | 'boltsniper', win: BoltWindows): { angle: (u: number, c: Ctx) => number; travel: (u: number, c: Ctx) => number; part: (u: number, c: Ctx) => Mover; ride: ((u: number, c: Ctx) => V3) | null } {
  const ay = BOLT_AXIS_Y[cls]
  const deg = cls === 'sniper' ? SNIPER_TURN : AWP_TURN
  const far = cls === 'sniper' ? SNIPER_BACK : AWP_BACK
  const turn: Seg[] = [mv(win.up[0], win.up[1], [0], [deg]), mv(win.dn[0], win.dn[1], [deg], [0])]
  const zs: Seg[] = [mv(win.back[0], win.back[1], [0], [far], 'cubicOut'), mv(win.fwd[0], win.fwd[1], [far], [0], 'cubicIn')]
  const angle = (u: number, c: Ctx): number => evalTrack(turn, u, c)[0]!
  const travel = (u: number, c: Ctx): number => evalTrack(zs, u, c)[0]!
  const part = (u: number, c: Ctx): Mover => {
    const rz = angle(u, c)
    const bp = pivot([0, ay, 0], 0, rz)
    return { pos: [bp[0], bp[1], travel(u, c)], rot: [0, 0, rz], visible: true }
  }
  // the right hand rides the knob: grip = G0 + the knob's move (turn about the axis) + the bolt's travel
  const ride = (u: number, c: Ctx): V3 => {
    const th = angle(u, c) * RAD
    const rx = SNIPER_KNOB[0], ry = SNIPER_KNOB[1] - ay
    return [SNIPER_G0[0] + rx * Math.cos(th) - ry * Math.sin(th) - rx, SNIPER_G0[1] + rx * Math.sin(th) + ry * Math.cos(th) - ry, SNIPER_G0[2] + travel(u, c)]
  }
  return { angle, travel, part, ride: cls === 'sniper' ? ride : null }
}

function magRig(cls: GunClass, list: Step[]): Rig {
  const P = MAG[cls]!
  const w = windowsOf(list)
  const S0 = SUPPORT_S0[cls]
  const sep = cls === 'pistol' || cls === 'heavypistol' || cls === 'boltsniper'
  const stampd = cls === 'stamped'
  const rocks = P.rock > 0
  // windows (BL-151, "Magazine moves")
  const rel = w[sep ? 'release' : stampd ? 'release_rock_out' : 'release_pull']!
  const ext = sep ? w[cls === 'boltsniper' ? 'pull' : 'eject']! : rel
  const unl: [number, number] = sep ? [rel[0] + 0.25 * (rel[1] - rel[0]), rel[0] + 0.75 * (rel[1] - rel[0])] : [rel[0] + 0.1 * (rel[1] - rel[0]), rel[0] + 0.2 * (rel[1] - rel[0])]
  const ex: [number, number] = sep ? [ext[0] + 0.1 * (ext[1] - ext[0]), ext[0] + 0.5 * (ext[1] - ext[0])] : [rel[0] + 0.3 * (rel[1] - rel[0]), rel[0] + 0.6 * (rel[1] - rel[0])]
  /** The old magazine keeps falling after the hand lets go, out of the picture (BL-151, Visibility): it is shown until `fallEnd`. */
  const fallEnd = sep ? ext[0] + 0.85 * (ext[1] - ext[0]) : rel[0] + 0.85 * (rel[1] - rel[0])
  const ins = w[stampd ? 'hook' : 'insert']!
  const li = ins[1] - ins[0]
  const pistols = cls === 'pistol' || cls === 'heavypistol'
  const rise: [number, number] = stampd ? [ins[0] + 0.1 * li, ins[1]] : pistols ? [ins[0] + 0.1 * li, ins[0] + 0.8 * li] : rocks ? [ins[0] + 0.1 * li, ins[0] + 0.7 * li] : [ins[0] + 0.1 * li, ins[1]]
  const rockWin: [number, number] = stampd ? w.rock! : [ins[0] + 0.7 * li, ins[1]]
  const seatWin: [number, number] = pistols ? [rise[1], ins[1]] : w.seat!
  const seatAmp = stampd ? 0.005 : 0.006
  const fetch = w.fetch!
  /** The new magazine is shown from the middle of the fetch step, below the picture edge, and is carried up to B (BL-151, Visibility). */
  const carry = fetch[0] + 0.5 * (fetch[1] - fetch[0])
  const BF: V3 = add3(P.B, [0, -P.far, 0])

  const trSegs: Seg[] = [
    hold(0, unl[0], ZERO),
    mv(unl[0], unl[1], ZERO, [0, -0.005, 0]),
    mv(ex[0], ex[1], [0, -0.005, 0], P.E),
    mv(ex[1], fallEnd, P.E, add3(P.E, [0, -P.fall, 0])),
    mv(carry, ins[0], BF, P.B),
    hold(ins[0], rise[0], P.B),
    mv(rise[0], rise[1], P.B, ZERO),
  ]
  const thSegs: Seg[] = stampd
    ? [hold(0, ex[0], [0]), mv(ex[0], ex[1], [0], [25]), mv(rockWin[0], rockWin[1], [25], [0])]
    : rocks
      ? [hold(0, carry, [0]), hold(carry, rockWin[0], [P.rock]), mv(rockWin[0], rockWin[1], [P.rock], [0])]
      : [hold(0, 1, [0])]
  const trAt = (u: number, c: Ctx): V3 => {
    const t = evalTrack(trSegs, u, c) as V3
    if (u > seatWin[0] && u < seatWin[1]) t[1] -= seatAmp * c.s * Math.sin((Math.PI * (u - seatWin[0]) / (seatWin[1] - seatWin[0]))) ** 2
    return t
  }
  const thAt = (u: number, c: Ctx): number => evalTrack(thSegs, u, c)[0]!
  /** The magazine's centre (the hand's reference): the rest centre moved by the travel and turned about the pivot. */
  const centre = (u: number, c: Ctx): V3 => {
    const tr = trAt(u, c)
    const W = rocks ? turned(P.W, P.piv!, thAt(u, c)) : P.W
    return add3(W, tr)
  }
  const mag = (u: number, c: Ctx): Mover => {
    const tr = trAt(u, c)
    const th = thAt(u, c)
    const pos = rocks ? add3(tr, pivot(P.piv!, th, 0)) : tr
    return { pos, rot: [th, 0, 0], visible: u < fallEnd || u >= carry }
  }

  // the support hand (BL-151, "Hand keys")
  const wc = add3(P.W, P.c)
  const followOut: Seg = fol(unl[0], ex[1], (u, c) => [...add3(centre(u, c), P.c), 40])
  const followIn: Seg = fol(carry, seatWin[1], (u, c) => [...add3(centre(u, c), P.c), 40])
  const sup: Seg[] = [
    mv(w.present![0], w.present![1], [...S0, 0], [...wc, 40], 'smoother', true),
    hold(w.present![1], unl[0], [...wc, 40]),
    followOut,
    // the exit and entry ends are the magazine's own (the `fetch` move starts where the follow stopped, not on W + E + c when the magazine rocks)
    mv(fetch[0], carry, followOut.f(1, { T: 1, s: 0 }), followIn.f(0, { T: 1, s: 0 }), 'smoother', true),
    followIn,
  ]

  const S1 = P.H ? P.s1 : S0
  let part: Rig['part'] = null
  let grip: Rig['grip'] = noGrip
  let rollLaw: ((u: number) => number) | null = null
  if (cls !== 'boltsniper') {
    const rw = rackWindows(cls, list)
    const r: [number, number] = [rw.reach[0], rw.leave[1]]
    const Hg = add3(P.H!, P.hc!)
    const hz: Seg[] = [mv(rw.back[0], rw.back[1], [0], [P.p], 'cubicOut'), mv(rw.fwd[0], rw.fwd[1], [P.p], [0], 'cubicIn')]
    const handle = (u: number, c: Ctx): number => evalTrack(hz, u, c)[0]!
    part = (u, c) => ({ pos: [0, 0, handle(u, c)], rot: [0, 0, 0], visible: true })
    // the reach, round the gun by the waypoint `rv` (the two legs share the reach window in proportion to their lengths)
    const leg = (a: V3, b: V3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    const l1 = P.rv ? leg(wc, P.rv) : 0
    const l2 = leg(P.rv ?? wc, Hg)
    const rm = P.rv ? rw.reach[0] + ((rw.reach[1] - rw.reach[0]) * l1) / (l1 + l2) : rw.reach[1]
    sup.push(
      ...(P.rv ? [mv(rw.reach[0], rm, [...wc, 40], [...P.rv, 20], 'smoother', true), mv(rm, rw.reach[1], [...P.rv, 20], [...Hg, 0], 'smoother', true)] : [mv(rw.reach[0], rw.reach[1], [...wc, 40], [...Hg, 0], 'smoother', true)]),
      // in the back, hold and forward windows the hand IS the handle point plus the part's travel
      fol(rw.back[0], rw.fwd[1], (u, c) => [Hg[0], Hg[1], Hg[2] + handle(u, c), 0]),
      mv(rw.leave[0], rw.leave[1], [...Hg, 0], [...S1, 0], 'smoother', true),
    )
    // the roll: ONE smoother 40 to 0 over [reach start, back end]; with `rv` 40 to 20 over the first l1 / (l1 + l2) of it and 20 to 0 over the rest (BL-151, RR1)
    const s1f = P.rv ? l1 / (l1 + l2) : 1
    rollLaw = (u) => {
      const t = clamp01((u - r[0]) / (rw.back[1] - r[0]))
      if (!P.rv) return 40 * (1 - smootherstep(t))
      return t < s1f ? 40 - 20 * smootherstep(t / s1f) : 20 - 20 * smootherstep((t - s1f) / (1 - s1f))
    }
    sup.push(mv(w.settle![0], w.settle![1], [...S1, 0], [...S0, 0], 'smoother', true))
  } else {
    // the AWP: the support hand leaves the seated magazine for S0 by the end of bolt_up, the right hand works the bolt (D1: both starts)
    const to = w.bolt_up!
    sup.push(mv(to[0], to[1], [...wc, 40], [...S0, 0], 'smoother', true))
    const bu = w.bolt_up
    const sea = w.seat!
    const bb = w.bolt_back!
    const bf = w.bolt_fwd!
    const bd = w.bolt_down!
    const up: [number, number] = [bu![0] + 0.15 * (bu![1] - bu![0]), bu![0] + 0.9 * (bu![1] - bu![0])]
    const back: [number, number] = [bb[0] + 0.1 * (bb[1] - bb[0]), bb[0] + 0.75 * (bb[1] - bb[0])]
    const fw: [number, number] = [bf[0] + 0.1 * (bf[1] - bf[0]), bf[0] + 0.8 * (bf[1] - bf[0])]
    const dn: [number, number] = [bd[0] + 0.1 * (bd[1] - bd[0]), bd[0] + 0.85 * (bd[1] - bd[0])]
    part = boltTracks('boltsniper', { up, back, fwd: fw, dn }).part
    const G0 = AWP_G0
    const G1 = AWP_G1
    const gs: Seg[] = [
      hold(0, sea[0], ZERO),
      mv(sea[0], sea[1], ZERO, G0),
      mv(up[0], up[1], G0, G1),
      mv(back[0], back[1], G1, [-0.02, 0.108, 0.066], 'cubicOut'),
      mv(fw[0], fw[1], [-0.02, 0.108, 0.066], G1, 'cubicIn'),
      mv(dn[0], dn[1], G1, G0),
      mv(w.settle![0], w.settle![1], G0, ZERO),
    ]
    grip = (u, c) => evalTrack(gs, u, c) as V3
  }
  // the AWP: the hand's 40 degree roll unwinds from the middle of the seat step to the end of bolt_up (a starting value tuned for the roll limit,
  // 1.875 x 40 / 13.3 frames was 5.6 degrees per frame against the table's 4.9)
  const rollFrom = cls === 'boltsniper' ? (w.seat![0] + w.seat![1]) / 2 : 2
  const rollTo = cls === 'boltsniper' ? w.bolt_up![1] : 3
  const rackFrom = rollLaw ? rackWindows(cls, list).reach[0] : 2
  const support = (u: number, c: Ctx): number[] => {
    const v = evalTrack(sup, u, c)
    if (u >= rollFrom) v[3] = 40 * (1 - smootherstep((u - rollFrom) / (rollTo - rollFrom)))
    else if (rollLaw && u >= rackFrom) v[3] = rollLaw(u)
    return v
  }
  return { support, grip, mag, part, part2: null }
}

// ---------------------------------------------------------------------------------------------------------------------------------- Longwatch (BL-154)

function sniperRig(list: Step[]): Rig {
  const w = windowsOf(list)
  const S0 = SUPPORT_S0.sniper
  const bu = w.bolt_up!, bb = w.bolt_back!, ld = w.load!, bf = w.bolt_fwd!, bd = w.bolt_down!, rg = w.regrip!
  const up: [number, number] = [bu[0] + 0.15 * (bu[1] - bu[0]), bu[0] + 0.9 * (bu[1] - bu[0])]
  const back: [number, number] = [bb[0] + 0.1 * (bb[1] - bb[0]), bb[0] + 0.75 * (bb[1] - bb[0])]
  const fw: [number, number] = [bf[0] + 0.1 * (bf[1] - bf[0]), bf[0] + 0.8 * (bf[1] - bf[0])]
  const dn: [number, number] = [bd[0] + 0.1 * (bd[1] - bd[0]), bd[0] + 0.85 * (bd[1] - bd[0])]
  const lw = ld[1] - ld[0]
  const arrive: [number, number] = [ld[0] + 0.03 * lw, ld[0] + 0.3 * lw]
  const press: [number, number] = [ld[0] + 0.4 * lw, ld[0] + 0.64 * lw]
  const away: [number, number] = [ld[1] - 0.3 * lw, ld[1]]
  const { part, ride: rideOn } = boltTracks('sniper', { up, back, fwd: fw, dn })
  const ride = rideOn!
  const G0 = SNIPER_G0
  const gs: Seg[] = [hold(0, w.present![0], ZERO), mv(w.present![0], w.present![1], ZERO, G0), fol(w.present![1], rg[0], ride), mv(rg[0], rg[1], G0, ZERO)]
  const clipPath: Seg[] = [
    hold(0, arrive[0], CLIP_START),
    mv(arrive[0], arrive[1], CLIP_START, CLIP_TOP),
    mv(press[0], press[1], CLIP_TOP, add3(CLIP_TOP, [0, -0.012, 0])),
    mv(away[0], away[1], add3(CLIP_TOP, [0, -0.012, 0]), CLIP_START),
  ]
  const clip = (u: number, c: Ctx): V3 => evalTrack(clipPath, u, c) as V3
  const cc: V3 = [-0.045, 0, 0]
  const sup: Seg[] = [
    hold(0, 0.12, [...S0, 0]),
    mv(0.12, ld[0], [...S0, 0], [...add3(CLIP_START, cc), 0], 'smoother', true),
    fol(ld[0], ld[1], (u, c) => [...add3(clip(u, c), cc), 0]),
    // the return to S0 takes from the end of the load to the end of the regrip (BL-154: smootherstep to S0 at 0.90)
    mv(ld[1], rg[1], [...add3(CLIP_START, cc), 0], [...S0, 0], 'smoother', true),
  ]
  return {
    support: (u, c) => evalTrack(sup, u, c),
    grip: (u, c) => evalTrack(gs, u, c) as V3,
    mag: (u, c) => ({ pos: clip(u, c), rot: [0, 0, 0], visible: u >= ld[0] && u < ld[1] }),
    part,
    part2: null,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- Petrel (BL-154)

function launcherRig(list: Step[]): Rig {
  const w = windowsOf(list)
  const S0 = SUPPORT_S0.launcher
  const fe = w.fetch!, br = w.bring!, ins = w.insert!, ck = w.cock!
  const li = ins[1] - ins[0]
  const push: [number, number] = [ins[0] + 0.15 * li, ins[0] + 0.85 * li]
  const nud: [number, number] = [ck[0] + 0.15 * (ck[1] - ck[0]), ck[0] + 0.85 * (ck[1] - ck[0])]
  const seated: V3 = [0, 0, -0.7]
  const pos: Seg[] = [hold(0, br[0], ROCKET_SHOWN), mv(br[0], br[1], ROCKET_SHOWN, ROCKET_HOLD), mv(push[0], push[1], ROCKET_HOLD, seated)]
  const tilt: Seg[] = [hold(0, br[0], [-40]), mv(br[0], br[1], [-40], [0])]
  const rocket = (u: number, c: Ctx): V3 => evalTrack(pos, u, c) as V3
  const cc: V3 = [-0.11, 0.07, 0.05]
  const away: V3 = [-0.36, -0.27, -0.3]
  // the hand leaves the tube in `present` (the fetch step has contact false, so the glove must already be out of every keep-out box when it starts)
  const clear: V3 = [-0.15, -0.15, -0.46]
  const sup: Seg[] = [
    mv(0, fe[0], [...S0, 0], [...clear, 0], 'smoother', true),
    mv(fe[0], fe[1], [...clear, 0], [...away, 0], 'smoother', true),
    fol(br[0], push[1], (u, c) => [...add3(rocket(u, c), cc), 0]),
    mv(ck[0], ck[1], [...add3(seated, cc), 0], [...S0, 0], 'smoother', true),
  ]
  const nudge: Seg[] = [hold(0, nud[0], ZERO), { a: nud[0], b: nud[1], f: (t) => [0, 0, 0.004 * Math.sin(Math.PI * t) ** 2] }]
  return {
    support: (u, c) => evalTrack(sup, u, c),
    grip: (u, c) => evalTrack(nudge, u, c) as V3,
    mag: (u, c) => {
      if (u >= push[1]) return { pos: [...ROCKET_SHOWN], rot: [-40, 0, 0], visible: false }
      return { pos: rocket(u, c), rot: [evalTrack(tilt, u, c)[0]!, 0, 0], visible: u >= br[0] }
    },
    part: null,
    part2: null,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- machine guns (BL-152)

/** Pure data of the lmg's moving parts, for the tests of step 6b and the pure tests here (BL-152). */
export const LMG_PARTS = {
  /** The hanging box at rest: centre and size. */
  box: { centre: [0.003, -0.0935, -0.3] as V3, size: [0.11, 0.107, 0.09] as V3 },
  /** The cover plate's footprint (x and z ranges) and the comb's top height. */
  plate: { x: [-0.026, 0.026] as [number, number], z: [-0.33, -0.2] as [number, number], combTop: 0.058 },
  /** The glove's half width (x and z), the lowest centre height over the plate, and the cupping depth against the part it works. */
  glove: { half: 0.03, overPlateY: 0.09, cup: 0.025 },
  hinge: [0, 0.052, -0.33] as V3,
  handleRest: [0, 0.06, -0.142] as V3,
}

function lmgRig(): Rig {
  const { centre: B0 } = LMG_PARTS.box
  const S0 = SUPPORT_S0.lmg
  const CL: V3 = [-0.105, 0.03, 0]
  const Bsl = add3(B0, [-0.1, -0.015, 0.03])
  const Bs = add3(B0, [0.05, -0.135, 0.03])
  const RET: V3 = [B0[0], -0.04, 0]
  // the box's travel (offset from B0), its pitch and roll; the seat bump and the swing are secondary
  const boxTr: Seg[] = [
    hold(0, 0.26, ZERO),
    mv(0.26, 0.28, ZERO, [0, -0.01, 0]),
    mv(0.28, 0.31, [0, -0.01, 0], sub3(Bsl, B0)),
    mv(0.31, 0.34, sub3(Bsl, B0), add3(sub3(Bsl, B0), [0, -0.2, 0]), 'cubicIn'),
    hold(0.4, 0.46, sub3(Bs, B0)),
    mv(0.46, 0.565, sub3(Bs, B0), ZERO, 'cubicOut'),
  ]
  const boxAng: Seg[] = [hold(0, 0.28, [0, 0]), mv(0.28, 0.31, [0, 0], [0, 6]), hold(0.4, 0.46, [4, 0]), mv(0.46, 0.565, [4, 0], [0, 0])]
  const swing = (u: number, c: Ctx): number => {
    let a = 0
    for (const [u0, amp] of [[0.565, 5], [0.6, 3]] as const) {
      const t = (u - u0) * c.T
      if (t > 0) a += amp * Math.exp(-t / 0.25) * Math.sin(2 * Math.PI * 2.2 * t)
    }
    return a * (1 - smootherstep((u - 0.7) / 0.1)) * c.s
  }
  const boxAt = (u: number, c: Ctx): V3 => {
    const tr = evalTrack(boxTr, u, c) as V3
    const t = (u - 0.565) * c.T
    if (t > 0 && t < 0.05) tr[1] -= 0.002 * c.s * Math.sin((Math.PI * t) / 0.05) ** 2
    return tr
  }
  const box = (u: number, c: Ctx): Mover => {
    const tr = boxAt(u, c)
    const [rx, roll] = evalTrack(boxAng, u, c) as [number, number]
    const sw = swing(u, c)
    const pc = pivot(B0, rx, -roll)
    const ps = pivot(RET, 0, -sw)
    return { pos: [tr[0] + pc[0] + ps[0], tr[1] + pc[1] + ps[1], tr[2] + pc[2] + ps[2]], rot: [rx, 0, -(roll + sw)], visible: u < 0.34 || u >= 0.4 }
  }
  // the cover (plate with rail strip and comb): angle a, 0 closed, positive when the rear edge rises
  const angle = (u: number, c: Ctx): number => {
    if (u < 0.09) return 0
    if (u <= 0.15) return 68 * cubicOut((u - 0.09) / 0.06)
    if (u < 0.72) {
      const t = (u - 0.15) * c.T
      return t < 0.08 ? 68 - 3 * c.s * Math.sin((Math.PI * t) / 0.08) ** 2 : 68
    }
    if (u <= 0.79) return 68 * (1 - cubicIn((u - 0.72) / 0.07))
    const t = (u - 0.79) * c.T
    return t < 0.04 ? 0.44 * c.s * Math.sin((Math.PI * t) / 0.04) ** 2 : 0
  }
  const cover = (u: number, c: Ctx): Mover => {
    const a = angle(u, c)
    return { pos: pivot(LMG_PARTS.hinge, -a, 0), rot: [-a, 0, 0], visible: true }
  }
  // the cocking handle: back 0.09 m, held, forward, on both starts (BL-152, RK1)
  const rw = rackWindows('lmg', lmg)
  const hz: Seg[] = [mv(rw.back[0], rw.back[1], [0], [0.09], 'cubicOut'), mv(rw.fwd[0], rw.fwd[1], [0.09], [0], 'cubicIn')]
  const handleZ = (u: number, c: Ctx): number => {
    const t = (u - rw.fwd[1]) * c.T
    return evalTrack(hz, u, c)[0]! + (t > 0 && t < 0.04 ? 0.001 * c.s * Math.sin((Math.PI * t) / 0.04) ** 2 : 0)
  }
  const handle = (u: number, c: Ctx): Mover => ({ pos: [0, 0, handleZ(u, c)], rot: [0, 0, 0], visible: true })
  // the support hand's keys (BL-152, starting values)
  const k = (u: number, p: number[], r: number): [number, number[], number] => [u, p, r]
  const hp = LMG_PARTS.handleRest
  const sup: Seg[] = [
    ...chain([k(0, S0, 0), k(0.04, [-0.12, 0.09, -0.34], -15), k(0.07, [-0.01, 0.105, -0.25], -25), k(0.15, [-0.01, 0.125, -0.25], -25), k(0.18, [0.05, 0.09, -0.27], -25), k(0.21, [-0.05, 0.095, -0.275], -25), k(0.2193, [-0.09, 0.07, -0.27], -10), k(0.24, [-0.09, -0.03, -0.28], 8), k(0.26, add3(B0, CL), 40)]),
    fol(0.26, 0.31, (u, c) => [...add3(add3(B0, boxAt(u, c)), CL), 40]),
    ...chain([k(0.31, add3(Bsl, CL), 40), k(0.35, [-0.17, -0.165, -0.27], 40), k(0.4, add3(Bs, CL), 40)]),
    fol(0.4, 0.565, (u, c) => [...add3(add3(B0, boxAt(u, c)), CL), 40]),
    ...chain([
      k(0.565, add3(B0, CL), 40), k(0.57, add3(B0, CL), 40), k(0.594, [-0.09, -0.2, -0.3], 25), k(0.619, [0.06, -0.2, -0.3], 15), k(0.644, [0.11, -0.06, -0.29], 10),
      k(0.68, [0.07, 0.09, -0.27], -25), k(0.7, [0.09, 0.09, -0.24], -25), k(0.79, [0.09, 0.09, -0.24], -25), k(0.8, [0.09, 0.09, -0.24], -25),
    ]),
  ]
  const hh = (u: number, c: Ctx): number[] => [hp[0] + 0.075, hp[1], hp[2] + handleZ(u, c), 0]
  sup.push(
    ...chain([k(0.8, [0.09, 0.09, -0.24], -25), k(0.83, [0.075, 0.06, -0.142], 0)]),
    // back, hold and forward: the hand IS the handle point plus the handle's travel
    fol(rw.back[0], rw.fwd[1], hh),
    ...chain([k(0.905, [0.075, 0.06, -0.142], 0), k(0.92, [0.085, 0.1, -0.22], 0)]),
  )
  sup.push(...chain([k(0.92, [0.085, 0.1, -0.22], 0), k(0.96, [-0.07, 0.1, -0.33], 0), k(1, S0, 0)]))
  return { support: (u, c) => evalTrack(sup, u, c), grip: noGrip, mag: box, part: cover, part2: handle }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the rigs

const RIGS: Record<Exclude<GunClass, 'shotgun'>, [Rig, Rig]> = {
  rifle: [magRig('rifle', rifle), magRig('rifle', rifle)],
  smg: [magRig('smg', smg), magRig('smg', smg)],
  marksman: [magRig('marksman', marksman), magRig('marksman', marksman)],
  stamped: [magRig('stamped', stamped), magRig('stamped', stamped)],
  pistol: [magRig('pistol', pistol), magRig('pistol', pistol)],
  heavypistol: [magRig('heavypistol', heavypistol), magRig('heavypistol', heavypistol)],
  boltsniper: [magRig('boltsniper', boltE), magRig('boltsniper', boltE)],
  sniper: [sniperRig(sniper), sniperRig(sniper)],
  launcher: [launcherRig(launcher), launcherRig(launcher)],
  lmg: [lmgRig(), lmgRig()],
}

/**
 * The first-person reload pose (BL-151), a pure function of the class, the progress `u` (clamped to 0..1), the reload time `T` in seconds,
 * the empty-start flag and `shake` (1, or 0.25 with `settings.reducedShake`). The shotgun's pose is the cycle's (`shellPose`): here it is the rest pose.
 */
export function reloadPose(cls: GunClass, u: number, T: number, empty: boolean, shake: number): ReloadPose {
  if (cls === 'shotgun') return restPose(cls)
  const x = clamp01(u)
  const c: Ctx = { T, s: shake }
  const rig = RIGS[cls][empty ? 0 : 1]
  const list = empty ? RELOAD[cls].empty : RELOAD[cls].partial
  const row = gunRow(cls)
  const g = gunShare(list, x)
  const sway = shake * row.wobble * g
  let dip = row.dip * g
  if (cls === 'lmg') {
    const t = lmgDipTerms(x, T)
    dip += shake * (t.rise + t.seat + t.settle)
  }
  const kick = rackKick(cls, x, T, list)
  dip += shake * kick.dip
  const sup = rig.support(x, c)
  const s0 = SUPPORT_S0[cls]
  return {
    gun: { dip, roll: row.roll * g + sway * Math.sin(Math.PI * x * T), pitch: row.pitch * g + 0.5 * sway * Math.cos(Math.PI * x * T) + shake * kick.pitch },
    support: { pos: [sup[0]! - s0[0], sup[1]! - s0[1], sup[2]! - s0[2]], roll: sup[3]! },
    grip: { pos: rig.grip(x, c) },
    mag: rig.mag(x, c),
    part: rig.part ? rig.part(x, c) : null,
    part2: rig.part2 ? rig.part2(x, c) : null,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the shot cycle of the bolt snipers (BL-162)

/** The windows of the shot cycle in `v` (starting values, BL-162): the handle turns up, the bolt goes back to the rear stop, forward to the impact, the handle turns down. */
export const BOLT_CYCLE: BoltWindows = { up: [0.06, 0.19], back: [0.22, 0.425], fwd: [0.52, 0.74], dn: [0.81, 0.91] }
/** The hand reaches the knob over `v` 0 to 0.08 and lets go over 0.91 to 1 (`smootherstep` both). */
export const BOLT_REACH = { on: 0.08, off: 0.91 }
/** The gun channel of the cycle: dip (m) and the cant (degrees, positive tips the right edge down), both times sin^2(pi v). */
export const BOLT_GUN = { dip: 0.006, roll: 2.5 }
export const boltReach = (v: number): number => (v < BOLT_REACH.off ? smootherstep(v / BOLT_REACH.on) : 1 - smootherstep((v - BOLT_REACH.off) / (1 - BOLT_REACH.off)))
const cycleTracks = { sniper: boltTracks('sniper', BOLT_CYCLE), boltsniper: boltTracks('boltsniper', BOLT_CYCLE) }
const CYCLE_CTX: Ctx = { T: 1, s: 0 }
const cycleRest = { sniper: restPose('sniper'), boltsniper: restPose('boltsniper') } // built once: the cycle shares the rest pose's support and magazine

/**
 * The first-person pose of the shot cycle of a bolt sniper (BL-162), a pure function of the class and `v`, the progress of the bolt window (clamped to 0..1). The gun cants a little,
 * the right hand reaches the knob and rides it, the bolt handle and bolt move as in the reload; the support hand, the magazine and the clip stay at rest. At `v` 0 and 1 it is the rest pose.
 */
export function boltPose(cls: 'sniper' | 'boltsniper', v: number): ReloadPose {
  const x = clamp01(v)
  const t = cycleTracks[cls]
  const k = boltReach(x)
  const s2 = Math.sin(Math.PI * x) ** 2
  let grip: V3
  if (cls === 'sniper') {
    const r = t.ride!(x, CYCLE_CTX)
    grip = [k * SNIPER_G0[0] + (r[0] - SNIPER_G0[0]), k * SNIPER_G0[1] + (r[1] - SNIPER_G0[1]), k * SNIPER_G0[2] + (r[2] - SNIPER_G0[2])]
  } else {
    const a = t.angle(x, CYCLE_CTX) / AWP_TURN
    grip = [k * AWP_G0[0] + (AWP_G1_CYCLE[0] - AWP_G0[0]) * a, k * AWP_G0[1] + (AWP_G1_CYCLE[1] - AWP_G0[1]) * a, k * AWP_G0[2] + (AWP_G1_CYCLE[2] - AWP_G0[2]) * a + t.travel(x, CYCLE_CTX)]
  }
  const rest = cycleRest[cls]
  return { gun: { dip: BOLT_GUN.dip * s2, pitch: 0, roll: BOLT_GUN.roll * s2 }, support: rest.support, grip: { pos: grip }, mag: rest.mag, part: t.part(x, CYCLE_CTX), part2: null }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the shotguns (BL-154)

const H0: V3 = [-0.016, -0.053, -0.24]
const PORT: V3 = [-0.01, -0.05, -0.28]
const PUSH: V3 = [-0.01, -0.05, -0.25]
const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
/** The pick height of shell k varies by up to 4 mm (BL-154). */
const pickDy = (k: number): number => {
  const x = Math.sin(12.9898 * k) * 43758.5453
  return 0.004 * (x - Math.floor(x))
}
/** The glove's centre relative to the shell it holds: left of it and below it, so the glove clears the stock, the wrist and the receiver (the glove is 0.11 m wide). */
const SHELL_HAND: V3 = [-0.06, -0.07, 0]
/** The shell's point in the cycle (the saddle, the port, the push); the hand is that point plus `SHELL_HAND`. */
const cycleShell = (c: number, k: number): V3 => {
  const sad: V3 = [SADDLE[0], SADDLE[1] + pickDy(k), SADDLE[2]]
  if (c < 0.22) return lerp3(H0, sad, smootherstep(c / 0.22))
  if (c < 0.3) return sad
  if (c < 0.6) return lerp3(sad, PORT, smootherstep((c - 0.3) / 0.3))
  if (c < 0.88) return lerp3(PORT, PUSH, smootherstep((c - 0.6) / 0.28))
  return lerp3(PUSH, H0, smootherstep((c - 0.88) / 0.12))
}

/**
 * One shell cycle of the Breaker-12 and the XM1014 (BL-154): `c` the cycle phase 0 to 1, `k` the shells loaded so far (0 in the first cycle),
 * `h` the head share (0 to 1, a `viewgun` function), `shake`. Returns the whole pose: support, shell (`mag`) and the gun channel.
 */
export function shellPose(c: number, k: number, h: number, shake: number): ReloadPose {
  const x = clamp01(c)
  const hand = add3(cycleShell(x, k), SHELL_HAND)
  const S0 = SUPPORT_S0.shotgun
  const blended = lerp3(S0, hand, h)
  const row = gunRow('shotgun')
  const t = (k + x) * 0.5
  const sec = (x - 0.88) * 0.5
  const breath = sec > 0 && sec < 0.05 ? 0.0005 * Math.sin((Math.PI * sec) / 0.05) ** 2 : 0
  const sway = shake * row.wobble * h
  const shown = x >= 0.22 && x < 0.88
  const turn = x < 0.3 ? 90 : x < 0.6 ? 90 * (1 - smootherstep((x - 0.3) / 0.3)) : 0
  return {
    gun: { dip: row.dip * h + shake * breath, roll: row.roll * h + sway * Math.sin(Math.PI * t), pitch: row.pitch * h + 0.5 * sway * Math.cos(Math.PI * t) },
    support: { pos: sub3(blended, S0), roll: 0 },
    grip: { pos: [0, 0, 0] },
    mag: shown ? { pos: [blended[0] - SHELL_HAND[0] * h, blended[1] - SHELL_HAND[1] * h, blended[2] - SHELL_HAND[2] * h], rot: [0, turn, 0], visible: true } : { pos: [...SADDLE], rot: [0, 90, 0], visible: false },
    part: null,
    part2: null,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- BL-153: the cue lists

export type CueKind =
  | 'cloth' | 'mag_release' | 'mag_out' | 'mag_drop' | 'mag_hook' | 'mag_in' | 'mag_seat' | 'rack_back' | 'rack_fwd' | 'slide_fwd'
  | 'bolt_lift' | 'bolt_back' | 'bolt_fwd' | 'bolt_lock' | 'round_in' | 'shell_pick' | 'shell_in' | 'cover_latch' | 'cover_open' | 'cover_slam'
  | 'belt_rattle' | 'box_release' | 'box_drop' | 'box_seat' | 'link_seat' | 'rocket_slide' | 'rocket_seat' | 'hammer_cock'
export interface Cue {
  kind: CueKind
  /** The fraction of the reload time at which the sound STARTS (its contact is at `at + hit / T`). */
  at: number
  /** The id of the step of the class's list that contains `at`. */
  step: string
  gain?: number
  /** Other actors' reloads play only the loud cues (BL-157). */
  loud?: boolean
  /** Kept only in an empty (a partial) reload. */
  empty?: boolean
  partial?: boolean
}

const CUES: Record<string, Cue[]> = {
  rifle: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.13, step: 'release_pull' },
    { kind: 'mag_out', at: 0.165, step: 'release_pull' },
    { kind: 'mag_drop', at: 0.28, step: 'release_pull', loud: true, empty: true },
    { kind: 'cloth', at: 0.335, step: 'fetch' },
    { kind: 'mag_hook', at: 0.56, step: 'insert' },
    { kind: 'mag_in', at: 0.605, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.65, step: 'seat' },
    { kind: 'rack_back', at: 0.755, step: 'rack', loud: true },
    { kind: 'rack_fwd', at: 0.845, step: 'rack', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  smg: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.125, step: 'release_pull' },
    { kind: 'mag_out', at: 0.155, step: 'release_pull' },
    { kind: 'mag_drop', at: 0.26, step: 'release_pull', loud: true, empty: true },
    { kind: 'cloth', at: 0.31, step: 'fetch' },
    { kind: 'mag_in', at: 0.575, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.64, step: 'seat' },
    { kind: 'rack_back', at: 0.755, step: 'rack', loud: true },
    { kind: 'rack_fwd', at: 0.865, step: 'rack', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  marksman: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.115, step: 'release_pull' },
    { kind: 'mag_out', at: 0.15, step: 'release_pull' },
    { kind: 'mag_drop', at: 0.25, step: 'release_pull', loud: true, empty: true },
    { kind: 'cloth', at: 0.305, step: 'fetch' },
    { kind: 'mag_hook', at: 0.535, step: 'insert' },
    { kind: 'mag_in', at: 0.585, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.63, step: 'seat' },
    { kind: 'rack_back', at: 0.735, step: 'rack', loud: true },
    { kind: 'rack_fwd', at: 0.81, step: 'rack', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  stamped: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.11, step: 'release_rock_out' },
    { kind: 'mag_out', at: 0.145, step: 'release_rock_out' },
    { kind: 'mag_drop', at: 0.26, step: 'release_rock_out', loud: true, empty: true },
    { kind: 'cloth', at: 0.315, step: 'fetch' },
    { kind: 'mag_hook', at: 0.5, step: 'hook' },
    { kind: 'mag_in', at: 0.6, step: 'rock', loud: true },
    { kind: 'mag_seat', at: 0.65, step: 'seat' },
    { kind: 'rack_back', at: 0.755, step: 'rack', loud: true },
    { kind: 'rack_fwd', at: 0.835, step: 'rack', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  pistol: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.14, step: 'release' },
    { kind: 'mag_out', at: 0.185, step: 'eject' },
    { kind: 'mag_drop', at: 0.275, step: 'eject', loud: true, empty: true },
    { kind: 'cloth', at: 0.32, step: 'fetch' },
    { kind: 'mag_in', at: 0.565, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.6, step: 'insert' },
    { kind: 'rack_back', at: 0.715, step: 'slide', loud: true },
    { kind: 'slide_fwd', at: 0.85, step: 'slide', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  heavypistol: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.14, step: 'release' },
    { kind: 'mag_out', at: 0.19, step: 'eject' },
    { kind: 'mag_drop', at: 0.275, step: 'eject', loud: true, empty: true },
    { kind: 'cloth', at: 0.32, step: 'fetch' },
    { kind: 'mag_in', at: 0.58, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.62, step: 'insert' },
    { kind: 'rack_back', at: 0.695, step: 'slide', loud: true },
    { kind: 'slide_fwd', at: 0.79, step: 'slide', loud: true },
    { kind: 'cloth', at: 0.97, step: 'settle', gain: 0.5 },
  ],
  sniper: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'bolt_lift', at: 0.105, step: 'bolt_up' },
    { kind: 'bolt_back', at: 0.195, step: 'bolt_back', loud: true },
    { kind: 'cloth', at: 0.3, step: 'load' },
    { kind: 'round_in', at: 0.395, step: 'load' },
    { kind: 'bolt_fwd', at: 0.68, step: 'bolt_fwd', loud: true },
    { kind: 'bolt_lock', at: 0.77, step: 'bolt_down' },
    { kind: 'cloth', at: 0.96, step: 'settle', gain: 0.5 },
  ],
  boltsniper: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'mag_release', at: 0.1, step: 'release' },
    { kind: 'mag_out', at: 0.15, step: 'pull' },
    { kind: 'mag_drop', at: 0.24, step: 'pull', loud: true, empty: true },
    { kind: 'cloth', at: 0.285, step: 'fetch' },
    { kind: 'mag_in', at: 0.495, step: 'insert', loud: true },
    { kind: 'mag_seat', at: 0.54, step: 'seat' },
    { kind: 'bolt_lift', at: 0.59, step: 'bolt_up' },
    { kind: 'bolt_back', at: 0.66, step: 'bolt_back', loud: true },
    { kind: 'bolt_fwd', at: 0.765, step: 'bolt_fwd', loud: true },
    { kind: 'bolt_lock', at: 0.83, step: 'bolt_down' },
    { kind: 'cloth', at: 0.96, step: 'settle', gain: 0.5 },
  ],
  launcher: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'cloth', at: 0.18, step: 'fetch' },
    { kind: 'rocket_slide', at: 0.49, step: 'insert' },
    { kind: 'rocket_seat', at: 0.665, step: 'insert', loud: true },
    { kind: 'hammer_cock', at: 0.76, step: 'cock' },
    { kind: 'cloth', at: 0.96, step: 'settle', gain: 0.5 },
  ],
  lmg: [
    { kind: 'cloth', at: 0.02, step: 'present' },
    { kind: 'cover_latch', at: 0.09, step: 'cover_open' },
    { kind: 'cover_open', at: 0.135, step: 'cover_open', loud: true },
    { kind: 'belt_rattle', at: 0.18, step: 'belt_pull' },
    { kind: 'box_release', at: 0.26, step: 'box_off' },
    { kind: 'box_drop', at: 0.345, step: 'box_off', loud: true },
    { kind: 'cloth', at: 0.4, step: 'fetch' },
    { kind: 'box_seat', at: 0.56, step: 'box_on', loud: true },
    { kind: 'belt_rattle', at: 0.6, step: 'belt_lay', gain: 0.6 },
    { kind: 'link_seat', at: 0.68, step: 'belt_lay' },
    { kind: 'cover_slam', at: 0.79, step: 'cover_close', loud: true },
    { kind: 'rack_back', at: 0.845, step: 'rack', loud: true },
    { kind: 'rack_fwd', at: 0.905, step: 'rack', loud: true },
    { kind: 'cloth', at: 0.96, step: 'settle', gain: 0.5 },
  ],
}

/** The cues of a reload, sorted by `at` (BL-153). A per-shell gun has none: its cues are `shellCues`. */
export function cuesFor(cls: GunClass, empty: boolean): Cue[] {
  if (cls === 'shotgun') return []
  return CUES[cls]!.filter((q) => (empty ? !q.partial : !q.empty)).map((q) => ({ ...q })).sort((x, y) => x.at - y.at)
}

/** The two cues of the shell cycle that loads shell number `k` (0-based, shells loaded so far); `at` is the CYCLE phase (BL-153, BL-154). */
export function shellCues(_k: number): readonly Cue[] {
  return SHELL_CUES
}
const SHELL_CUES: readonly Cue[] = [
  { kind: 'shell_pick', at: 0.26, step: 'shell' },
  { kind: 'shell_in', at: 0.88, step: 'shell', loud: true },
]
