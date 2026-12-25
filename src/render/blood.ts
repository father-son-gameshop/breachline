// BL-184: the pure part of the blood spray. No three.js, no look.ts (it imports only ./fxflag); fx.ts spawns what this returns and draws it in the
// ONE particle pool. Render side only (H2): nothing here reads or writes the sim.
import { BLOOD } from './fxflag'

type Vec3 = [number, number, number]

/** The 3-line `hash` of look.ts, copied so this file stays free of `three` (a test pins the two equal). */
export const hash = (i: number): number => {
  const x = Math.sin(i * 12.9898 + 4.1) * 43758.5453
  return x - Math.floor(x)
}
const lerp = (r: [number, number], t: number): number => r[0] + (r[1] - r[0]) * t
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

export interface BloodInput {
  kind: 'soldier' | 'animal'
  zone: 'head' | 'body' | 'limb' // ignored for an animal
  killing: boolean // for an animal: the group holds an animal_down
  seed: number
  origin: Vec3 // final: the function applies no shift
  away: [number, number] | null // unit vector, shooter to target, horizontal; null: a ring
  floorY: number
}
export interface Droplet {
  pos: Vec3
  vel: Vec3
  life: number
  size: number
}

/** The droplets of one burst (rules 3 to 7); the mist puff is built by fx.ts from `BLOOD.mist`. */
export function bloodDroplets(o: BloodInput): Droplet[] {
  const animal = o.kind === 'animal'
  const n = animal ? (o.killing ? BLOOD.animalCount.down : BLOOD.animalCount.hit) : BLOOD.count[o.zone] + (o.killing ? BLOOD.killBonus : 0)
  const out: Droplet[] = []
  for (let i = 0; i < n; i++) {
    const s = o.seed + 17.3 * i
    const back = i % BLOOD.backEvery === BLOOD.backEvery - 1
    const cone = ((back ? BLOOD.backConeDeg : BLOOD.coneDeg) * Math.PI) / 180
    const az = o.away === null ? hash(s) * Math.PI * 2 : Math.atan2(back ? -o.away[1] : o.away[1], back ? -o.away[0] : o.away[0]) + (hash(s) - 0.5) * 2 * cone
    const h = lerp(BLOOD.speed, hash(s + 1)) * (o.killing ? BLOOD.killSpeed : 1) * (back ? BLOOD.backSpeed : 1)
    const up = lerp(BLOOD.up, hash(s + 2))
    // the exact time to fall from the origin to the floor plus the gap: g/2 t^2 - up t - height = 0
    const height = Math.max(0, o.origin[1] - o.floorY - BLOOD.floorGap)
    const fall = (up + Math.sqrt(up * up + 2 * BLOOD.gravity * height)) / BLOOD.gravity
    out.push({
      pos: [...o.origin],
      vel: [Math.cos(az) * h, up, Math.sin(az) * h],
      life: Math.max(BLOOD.lifeMin, Math.min(lerp(BLOOD.lifeRange, hash(s + 3)), fall)),
      size: lerp(BLOOD.size, hash(s + 4)) * (animal ? BLOOD.animalFactor : 1),
    })
  }
  return out
}

/** The device-pixel size uniform of the blood path: the viewport height in DEVICE pixels over 2 (rule 8 a). */
export const bloodUPx = (heightPx: number, pixelRatio: number): number => 0.5 * heightPx * pixelRatio
/** A droplet's point size in device pixels (rule 8 b): a floor of 3 and a cap of 14. */
export const bloodPx = (size: number, depth: number, uPx: number): number => clamp((size * uPx) / Math.max(depth, 0.2), BLOOD.minPx, BLOOD.maxPx)
/** The mist puff's point size in device pixels: a floor of 3 and a cap of 40. */
export const mistPx = (size: number, depth: number, uPx: number): number => clamp((size * uPx) / Math.max(depth, 0.2), BLOOD.minPx, BLOOD.mist.maxPx)
/** 0 at 0.3 m or less from the camera, 1 at 1.0 m or more (rule 8 c). */
export const bloodNearFade = (depth: number): number => smoothstep(BLOOD.nearFade.from, BLOOD.nearFade.to, depth)

/** Rule 13: the area (device pixels squared) a burst of `n` droplets colours at k = 0.25, droplets at full alpha, overlap ignored. */
export function bloodArea(n: number, depth: number, heightPx: number, animal: boolean, dropSize = 0.28): number {
  const k = 0.25
  const a = animal ? BLOOD.animalFactor : 1
  const uPx = 0.5 * heightPx
  const pd = bloodPx(dropSize * a * (1 - BLOOD.shrink * k), depth, uPx)
  const pm = mistPx(BLOOD.mist.size * a * (1 + BLOOD.mist.grow * k), depth, uPx)
  return n * BLOOD.alpha * BLOOD.dropInk * pd * pd + BLOOD.mist.alpha * (1 - k) * BLOOD.mistInk * pm * pm
}
