// The bolt cycle of the player's bolt-action snipers: the timeline after a shot, a pure function of whole ticks (BL-159, BL-160).
// No THREE, no state. `s` is the number of whole ticks since the shot: 0 on the tick of the shot.
import type { Actor } from './state'
import { GUNS, fireInterval, ticks } from './tuning'

/** The two guns that carry a bolt cycle (the Longwatch, class `sniper`, and the AWP, class `boltsniper`; bolt.test.ts checks this against `GUN_CLASS`). */
export const BOLT_GUNS: readonly string[] = ['longwatch', 'awp']

export const isBoltGun = (weapon: string | null): boolean => weapon !== null && BOLT_GUNS.includes(weapon)

/** The one place the numbers of the cycle live. Cue contacts are `v` of the window; the recipe `hit` (reloadcues.ts) is how long after its start a cue touches. */
const STEPS = { up: 0.2, back: 0.3, fwd: 0.3, down: 0.2 }
const EJECT_V = 0.425 // the rear stop of the back stroke
const CUE_ROWS: { kind: string; v: Record<string, number>; hit: number }[] = [
  { kind: 'bolt_lift', v: { longwatch: 0.1067, awp: 0.0994 }, hit: 0.002 }, // the handle has turned 10 degrees
  { kind: 'bolt_back', v: { longwatch: EJECT_V, awp: EJECT_V }, hit: 0.12 },
  { kind: 'bolt_fwd', v: { longwatch: 0.74, awp: 0.74 }, hit: 0.002 },
  { kind: 'bolt_lock', v: { longwatch: 0.91, awp: 0.91 }, hit: 0 },
]
const WINDOW_FRAC = 0.55

function need(gun: string): void {
  if (!isBoltGun(gun)) throw new RangeError(`not a bolt gun: ${gun}`)
}

/** W: the bolt window in ticks, `round(0.55 x fireInterval)`: 44 (Longwatch) and 48 (AWP). */
export function boltWindow(gun: string): number {
  need(gun)
  return Math.round(WINDOW_FRAC * fireInterval(GUNS[gun]!))
}

const perGun = <T>(f: (gun: string, W: number) => T): Record<string, T> => Object.fromEntries(BOLT_GUNS.map((g) => [g, f(g, boltWindow(g))]))

export const BOLT = {
  windowFrac: WINDOW_FRAC,
  steps: STEPS,
  dropTicks: 6,
  ejectV: EJECT_V,
  /** Per gun: the cue kind, its contact and its start in seconds from the shot (start = contact - the recipe's hit, BL-153). */
  cues: perGun((g, W) => CUE_ROWS.map((r) => ({ kind: r.kind, contact: (r.v[g]! * W) / 60, start: (r.v[g]! * W) / 60 - r.hit }))),
  /** Per gun: the tick since the shot at which the casing leaves the port. */
  eject: perGun((_g, W) => Math.round(EJECT_V * W)),
}

/** `v = s / W`, clamped to 0 to 1: the progress of the window. */
export const boltV = (gun: string, s: number): number => Math.min(1, Math.max(0, s / boltWindow(gun)))

export type BoltPhase = 'up' | 'back' | 'fwd' | 'down' | 'aim' | 'idle'

export function boltPhase(gun: string, s: number): BoltPhase {
  const W = boltWindow(gun)
  if (s < 0) return 'idle'
  const { up, back, fwd } = STEPS
  if (s < up * W) return 'up'
  if (s < (up + back) * W) return 'back'
  if (s < (up + back + fwd) * W) return 'fwd'
  if (s < W) return 'down'
  return s < W + Math.max(1, ticks(GUNS[gun]!.ads)) - 1 ? 'aim' : 'idle'
}

/** `s` while the shot of the gun in hand is the actor's own last shot and under one fire interval old, else null. Never reads `fireLock` (BL-160 item 5). */
export function ownBoltShot(tick: number, a: Actor): number | null {
  if (!a.weapon || !isBoltGun(a.weapon) || a.lastShotWeapon !== a.weapon) return null
  const s = tick - a.lastShotTick
  return s >= 0 && s < fireInterval(GUNS[a.weapon]!) ? s : null
}
