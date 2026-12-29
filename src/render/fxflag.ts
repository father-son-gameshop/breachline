// The switch and the numbers of the shot visuals (BL-113). Kept apart from fx.ts so the HUD can read the switch without loading three.js.
import type { GunClass } from './tokens'

/** The numbers of BL-113 (all proposed; nothing measured): flashes (s), tracers (m, s, shots), particles, casings, the blast. */
export const FX = {
  enabled: true as boolean,
  flash: { sec: [0.04, 0.06] as [number, number], size: [0.45, 0.7] as [number, number] },
  tracer: { max: 32, length: [0.3, 1.5] as [number, number], sec: [0.04, 0.08] as [number, number], miss: 80, every: { smg: 3, lmg: 3 } as Partial<Record<GunClass, number>>, none: ['launcher'] as GunClass[] },
  particles: 256,
  casings: { max: 16, botRange: 15, rest: 3, life: 3.5 },
  blast: { max: 8, life: 2.5, sparks: [20, 30] as [number, number], trail: 24 },
  billboards: 128,
  blood: true as boolean, // BL-184: a bullet hit that took health sprays blood; false is today's cloth puff
}

/** BL-184 rule 11: the numbers of the blood spray. Every number is FIXED unless rule 11 gives it a range; not frozen (a browser test sets `size` and restores it). Tuned 2026-12-25 (round 1, pictures phase): count, size, colour and the mist size moved inside the ranges of rule 11. */
export const BLOOD = {
  count: { body: 18, head: 30, limb: 12 }, killBonus: 14, animalCount: { hit: 10, down: 16 }, // droplets of a burst
  colour: 0xcc1a22,
  coneDeg: 55, backConeDeg: 70, backEvery: 2, backSpeed: 0.5, // every 2nd droplet (odd index) is a back-spatter at half speed
  speed: [2.0, 5.0] as [number, number], up: [0.5, 3.0] as [number, number], killSpeed: 1.3, // m/s
  size: [0.22, 0.34] as [number, number], animalFactor: 0.75, shrink: 0.4, alpha: 0.9, // droplet; shrink: size x (1 - shrink k)
  lifeRange: [0.5, 0.8] as [number, number], lifeMin: 0.05, floorGap: 0.07, gravity: 9.8, originShift: 0.25,
  mist: { size: 0.55, grow: 1, life: 0.5, alpha: 0.55, liveMax: 24, maxPx: 40 }, // size x (1 + grow k)
  minPx: 3, maxPx: 14, // droplet device pixels (the mist has its own maxPx)
  nearFade: { from: 0.3, to: 1.0 }, edge: { drop: [0.5, 0.35] as [number, number], other: [0.5, 0.2] as [number, number] }, // smoothstep(a, b, r)
  perFrame: 64, liveMax: 160, priorityReserve: 48, cullM: 60,
  dropInk: 0.571, mistInk: 0.399,
}


/** BL-55 rule 7: an explosion event with `radius` of at least `radius` metres is a big blast (the frag, 12 m; not the Petrel, 7 m); its picture is the layered blast scaled to reach `pictureCap` metres (the Petrel's reaches `FX_BLAST_REACH`), and a frag's is heard up to `hear` metres, further than it hurts. `pictureCap` 30 m (owner 2026-12-20, "Right size, bigger picture", default number). */
export const BIG_BLAST = { radius: 10, pictureCap: 30, hear: 50 } as const
export const FX_BLAST_REACH = 4
