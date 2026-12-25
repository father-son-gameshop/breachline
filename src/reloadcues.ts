// The reload cue sounds as pure data (BL-156): the 28 recipes, the class tone rows and the extra layers of three classes. No audio API here (the BL-112 content test keeps
// every use of it in src/audio.ts, which builds the nodes in `synthCue`); the numbers are the starting values of the research (task 20261219 reload, recipes.py), judged by ear at the gate.
import type { GunClass } from './render/guns'
import type { CueKind } from './render/reload'

/** The rise of every oscillator, modal partial and noise layer, in seconds (BL-167): no layer starts on a step from silence. */
export const ATTACK = 0.0005
/** A modal partial rings for this many time constants after its last strike (BL-167); `modalEnvelope` and `layerEnd` read it. */
export const MODAL_TAIL = 4
/** A strike inside the previous strike's tail cuts it this many seconds before the new strike (BL-167). */
export const STRIKE_CUT = 0.0005

/**
 * A noise layer is a filtered slice of the shared noise buffer; an oscillator layer is a sine or a square with a frequency path; a modal layer (BL-167) is up to six decaying
 * sine partials struck once or several times, ONE entry of a recipe's layers.
 */
export interface Layer {
  src: 'noise' | 'sine' | 'square' | 'modal'
  /** Modal layers only (1 to 6): `[Hz, level in (0, 1], tau]`, tau the seconds to fall to 37 percent. */
  partials?: [number, number, number][]
  /** Modal layers only: `[seconds from the layer's start, level in (0, 1]]` of every strike, at least 2 ms apart (default `[[0, 1]]`). */
  strikes?: [number, number][]
  /** Noise layers only: the filter and its frequency path from `f0` to `f1` over the layer's length. An omitted `Q` is 1 for a bandpass and 0 dB for a lowpass or a highpass. */
  filter?: { type: 'bandpass' | 'lowpass' | 'highpass'; f0: number; f1?: number; Q?: number }
  /** Oscillator layers only: the frequency, or the path `[f0, f1]` over the layer's length. */
  f?: number | [number, number]
  /** Start offset in seconds from the cue's start (default 0). */
  at?: number
  /** Exactly one of: gain points `[seconds, gain]` (ascending, from 0, ending at gain 0), a length (peak 1 at the start falling linearly to 0) or a pulse train on one source. */
  env?: [number, number][]
  len?: number
  /** `gaps` is the silence between two pulses (n pulses, n - 1 gaps, n peaks). */
  pulses?: { len: number; gaps: number[]; peaks: number[] }
  share: number
}
export interface Recipe {
  /** Seconds from the cue's start to its main transient (the contact is at `at + hit / T`, BL-153). */
  hit: number
  layers: Layer[]
}

/**
 * The gain points `[seconds from the layer's start, value]` of one modal partial (BL-167), pure: one merged polyline over all strikes. A strike at `ts` with amplitude `a`
 * (`amp` times the strike's level) gives `[ts, 0]`, `[ts + ATTACK, a]`, `[ts + tau, 0.37 a]`, `[ts + 3 tau, 0.05 a]`, `[ts + MODAL_TAIL tau, 0]`; a later strike truncates the earlier
 * polyline at `ts - STRIKE_CUT` (its value there kept) or, when that polyline has already ended, stays at 0 until then.
 */
export function modalEnvelope(partial: { amp: number; tau: number }, strikes: [number, number][] = [[0, 1]]): [number, number][] {
  const pts: [number, number][] = []
  let prev = -Infinity
  for (const [ts, level] of strikes) {
    // data, not input: a bad strike list is a recipe bug, so it fails loudly instead of building a polyline with a negative step
    if (ts - prev < ATTACK - 1e-9) throw new Error(`modalEnvelope: strikes out of order or closer than ATTACK (partial ${JSON.stringify(partial)}, strike times ${JSON.stringify(strikes.map(([t]) => t))})`)
    prev = ts
    const a = partial.amp * level
    const cut = ts - STRIKE_CUT
    const last = pts[pts.length - 1]
    if (last && last[0] > cut + 1e-9) {
      // read the earlier polyline's value at the cut, keep the points before it
      const i = pts.findIndex(([t]) => t >= cut - 1e-9)
      const hit = pts[i]!
      let v: number
      if (Math.abs(hit[0] - cut) <= 1e-9) v = hit[1]
      else {
        const [t0, v0] = pts[i - 1]!
        v = v0 + ((hit[1] - v0) * (cut - t0)) / (hit[0] - t0)
      }
      pts.length = i
      pts.push([cut, v])
    } else if (last && last[0] < cut - 1e-9) pts.push([cut, 0])
    pts.push([ts, 0], [ts + ATTACK, a], [ts + partial.tau, 0.37 * a], [ts + 3 * partial.tau, 0.05 * a], [ts + MODAL_TAIL * partial.tau, 0])
  }
  return pts
}

/** The end of a layer in seconds from the cue's start. */
export function layerEnd(l: Layer): number {
  const at = l.at ?? 0
  if (l.src === 'modal') {
    if (!l.partials!.length) return at // no partials, no sound: the layer ends where it starts
    return at + (l.strikes?.[l.strikes.length - 1]?.[0] ?? 0) + MODAL_TAIL * Math.max(...l.partials!.map(([, , tau]) => tau))
  }
  if (l.pulses) return at + l.pulses.peaks.length * l.pulses.len + l.pulses.gaps.reduce((a, b) => a + b, 0)
  if (l.env) return at + l.env[l.env.length - 1]![0]
  return at + (l.len ?? 0)
}
/** The length of a cue: its longest layer. */
export const recipeDur = (r: { layers: Layer[] }): number => Math.max(...r.layers.map(layerEnd))

/** The start of every pulse of a pulse train, in seconds from the layer's start (the sum of the earlier pulse lengths and gaps): belt_rattle's and hammer_cock's modal strikes are these. */
const pulseStarts = (p: { len: number; gaps: number[]; peaks: number[] }): number[] => p.peaks.map((_, i) => i * p.len + p.gaps.slice(0, i).reduce((a, b) => a + b, 0))

const BELT_PULSES = { len: 0.008, gaps: [0.022, 0.031, 0.018, 0.027, 0.02], peaks: [0.5, 0.42, 0.36, 0.29, 0.22, 0.15] }
const HAMMER_PULSES = { len: 0.006, gaps: [0.018, 0.018], peaks: [1, 1, 1] }
/** `rack_fwd`'s layers; `bolt_fwd` is the same with every share times 1.1 (BL-170). */
const RACK_FWD_LAYERS: Layer[] = [
  { src: 'sine', f: [160, 90], len: 0.04, share: 0.1 },
  { src: 'modal', partials: [[1611, 0.9, 0.032], [1799, 0.8, 0.028], [1863, 0.7, 0.026], [4541, 0.5, 0.014]], share: 0.37 },
  { src: 'noise', filter: { type: 'bandpass', f0: 1600, Q: 2 }, len: 0.018, share: 0.08 },
]

export const CUE_RECIPES: Record<CueKind, Recipe> = {
  cloth: { hit: 0.04, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 900, f1: 500, Q: 0.7 }, env: [[0, 0], [0.04, 0.9], [0.14, 0.2], [0.22, 0]], share: 0.3 },
  ] },
  // the magazine change, in the order of the owner's complaint (BL-170)
  mag_release: { hit: 0, layers: [
    { src: 'sine', f: 230, len: 0.01, share: 0.015 },
    { src: 'modal', partials: [[2400, 0.5, 0.012], [3280, 0.9, 0.01], [4170, 1, 0.009]], share: 0.2 },
    { src: 'noise', filter: { type: 'bandpass', f0: 3200, Q: 1 }, len: 0.008, share: 0.11 },
  ] },
  mag_out: { hit: 0.03, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 1300, f1: 2800, Q: 1.5 }, env: [[0, 0], [0.03, 1], [0.15, 0]], share: 0.55 },
    { src: 'modal', partials: [[2310, 0.8, 0.01], [3280, 0.6, 0.01]], at: 0.02, share: 0.25 },
    { src: 'noise', filter: { type: 'bandpass', f0: 3000, Q: 1 }, at: 0.12, len: 0.006, share: 0.17 },
  ] },
  mag_drop: { hit: 0.002, layers: [
    { src: 'sine', f: [260, 150], len: 0.045, share: 0.1 },
    { src: 'modal', partials: [[430, 0.6, 0.03], [900, 1, 0.026], [2100, 0.7, 0.018], [3400, 0.5, 0.012]], strikes: [[0, 1], [0.08, 0.5]], share: 0.36 },
    { src: 'noise', filter: { type: 'bandpass', f0: 1800, Q: 0.4 }, env: [[0, 0], [0.001, 1], [0.012, 0], [0.079, 0], [0.08, 0.5], [0.092, 0]], share: 0.48 },
  ] },
  mag_hook: { hit: 0, layers: [
    { src: 'modal', partials: [[2650, 0.9, 0.01], [3900, 0.6, 0.008]], share: 0.15 },
    { src: 'noise', filter: { type: 'bandpass', f0: 3000, Q: 1 }, len: 0.005, share: 0.03 },
  ] },
  mag_in: { hit: 0.002, layers: [
    { src: 'sine', f: [260, 160], env: [[0, 0], [0.0015, 1], [0.055, 0]], share: 0.14 },
    { src: 'modal', partials: [[1240, 0.7, 0.034], [2310, 0.4, 0.026], [3280, 0.8, 0.022], [4170, 0.8, 0.017], [4570, 0.6, 0.014]], share: 0.43 },
    { src: 'noise', filter: { type: 'bandpass', f0: 800, Q: 0.6 }, env: [[0, 0], [0.0005, 1], [0.007, 0]], share: 0.18 },
  ] },
  mag_seat: { hit: 0.001, layers: [
    { src: 'sine', f: [150, 100], len: 0.035, share: 0.06 },
    { src: 'modal', partials: [[900, 0.5, 0.0175], [1650, 0.9, 0.0175], [2300, 0.6, 0.012]], share: 0.26 },
    { src: 'noise', filter: { type: 'bandpass', f0: 1400, Q: 1.2 }, len: 0.025, share: 0.15 },
  ] },
  rack_back: { hit: 0.06, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 700, f1: 3000, Q: 3 }, env: [[0, 0], [0.015, 0.6], [0.06, 0.4], [0.09, 0]], share: 0.95 },
    { src: 'noise', filter: { type: 'highpass', f0: 3500 }, pulses: { len: 0.006, gaps: [0.018, 0.018, 0.018], peaks: [0.8, 0.8, 0.8, 0.8] }, share: 0.4 },
    { src: 'sine', f: [160, 100], at: 0.06, len: 0.035, share: 0.2 },
  ] },
  rack_fwd: { hit: 0.002, layers: RACK_FWD_LAYERS },
  slide_fwd: { hit: 0.001, layers: [
    { src: 'sine', f: [200, 120], len: 0.035, share: 0.15 },
    { src: 'modal', partials: [[1611, 0.9, 0.03], [1799, 0.8, 0.026], [1863, 0.7, 0.024], [4541, 0.5, 0.014]], share: 0.34 },
    { src: 'noise', filter: { type: 'bandpass', f0: 2200, f1: 1400, Q: 2 }, len: 0.02, share: 0.33 },
  ] },
  bolt_lift: { hit: 0.002, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 2000, f1: 1200, Q: 3 }, env: [[0, 0], [0.002, 1], [0.035, 0]], share: 0.38 },
    { src: 'modal', partials: [[1611, 0.9, 0.012], [1863, 0.7, 0.009]], share: 0.23 },
  ] },
  bolt_back: { hit: 0.12, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 600, f1: 2400, Q: 2.5 }, env: [[0, 0], [0.03, 0.5], [0.12, 0]], share: 0.4 },
    { src: 'sine', f: [240, 130], at: 0.12, env: [[0, 0], [0.002, 1], [0.05, 0]], share: 0.19 },
    { src: 'modal', partials: [[1611, 0.9, 0.02], [1734, 0.7, 0.016], [1863, 0.6, 0.014]], at: 0.12, share: 0.35 },
  ] },
  bolt_fwd: { hit: 0.002, layers: RACK_FWD_LAYERS.map((l) => ({ ...l, share: l.share * 1.1 })) },
  bolt_lock: { hit: 0, layers: [
    { src: 'modal', partials: [[2200, 0.9, 0.008], [3100, 0.6, 0.006]], share: 0.18 },
    { src: 'noise', filter: { type: 'highpass', f0: 2000 }, len: 0.02, share: 0.18 },
  ] },
  round_in: { hit: 0, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 4200, Q: 5 }, pulses: { len: 0.012, gaps: [0.048, 0.041, 0.052, 0.044], peaks: [0.35, 0.3, 0.27, 0.23, 0.2] }, share: 0.7 },
    { src: 'sine', f: [1900, 1500], pulses: { len: 0.008, gaps: [0.052, 0.045, 0.056, 0.048], peaks: [0.35, 0.3, 0.27, 0.23, 0.2] }, share: 0.4 },
  ] },
  shell_pick: { hit: 0.002, layers: [
    { src: 'noise', filter: { type: 'highpass', f0: 4500 }, env: [[0, 0], [0.002, 1], [0.012, 0]], share: 0.3 },
    { src: 'modal', partials: [[4200, 0.9, 0.006], [6300, 0.6, 0.005]], share: 0.2 },
  ] },
  shell_in: { hit: 0, layers: [
    { src: 'modal', partials: [[1300, 0.9, 0.016], [2900, 0.6, 0.012], [4400, 0.4, 0.009]], share: 0.26 },
    { src: 'noise', filter: { type: 'bandpass', f0: 2400, Q: 3 }, len: 0.025, share: 0.2 },
    { src: 'sine', f: [170, 110], len: 0.035, share: 0.13 },
  ] },
  cover_latch: { hit: 0, layers: [
    { src: 'noise', filter: { type: 'highpass', f0: 3000 }, len: 0.025, share: 0.24 },
    { src: 'modal', partials: [[2800, 0.9, 0.008], [3900, 0.6, 0.006]], share: 0.17 },
  ] },
  cover_open: { hit: 0.07, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 1600, f1: 700, Q: 2 }, env: [[0, 0], [0.001, 1], [0.07, 0]], share: 0.65 },
    { src: 'modal', partials: [[620, 0.9, 0.03], [940, 0.7, 0.024], [1380, 0.5, 0.018]], at: 0.07, share: 0.33 },
    { src: 'sine', f: [200, 120], at: 0.07, len: 0.04, share: 0.12 },
  ] },
  cover_slam: { hit: 0.001, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 1200, f1: 500, Q: 1.5 }, env: [[0, 0], [0.001, 1], [0.11, 0]], share: 0.4 },
    { src: 'sine', f: [180, 90], len: 0.1, share: 0.25 },
    { src: 'modal', partials: [[600, 0.9, 0.03], [980, 0.7, 0.024], [1400, 0.5, 0.02], [2300, 0.3, 0.01]], at: 0.02, share: 0.36 },
  ] },
  belt_rattle: { hit: 0, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 4800, Q: 4 }, pulses: BELT_PULSES, share: 0.43 },
    { src: 'modal', partials: [[4800, 0.9, 0.008], [6100, 0.6, 0.006]], strikes: pulseStarts(BELT_PULSES).map((t, i) => [t, BELT_PULSES.peaks[i]! / BELT_PULSES.peaks[0]!] as [number, number]), share: 0.16 },
    { src: 'noise', filter: { type: 'lowpass', f0: 600 }, env: [[0, 0], [0.05, 0.3], [0.25, 0]], share: 0.11 },
  ] },
  box_release: { hit: 0, layers: [
    { src: 'modal', partials: [[2200, 0.9, 0.009], [3000, 0.6, 0.007]], share: 0.19 },
    { src: 'noise', filter: { type: 'highpass', f0: 2000 }, len: 0.02, share: 0.25 },
    { src: 'noise', filter: { type: 'bandpass', f0: 250, Q: 1 }, len: 0.04, share: 0.13 },
  ] },
  box_drop: { hit: 0.002, layers: [
    { src: 'noise', filter: { type: 'lowpass', f0: 400, f1: 150 }, env: [[0, 0], [0.002, 1], [0.14, 0]], share: 0.38 },
    { src: 'modal', partials: [[600, 0.9, 0.03], [980, 0.7, 0.022], [1400, 0.5, 0.016]], share: 0.34 },
    { src: 'noise', filter: { type: 'highpass', f0: 5000 }, pulses: { len: 0.01, gaps: [0.02, 0.03, 0.015, 0.025, 0.02, 0.03, 0.02], peaks: [0.8, 0.6, 0.7, 0.5, 0.45, 0.35, 0.3, 0.2] }, share: 0.23 },
  ] },
  box_seat: { hit: 0.002, layers: [
    { src: 'sine', f: [140, 70], env: [[0, 0], [0.002, 1], [0.09, 0]], share: 0.15 },
    { src: 'noise', filter: { type: 'lowpass', f0: 900, f1: 300 }, env: [[0, 0], [0.001, 1], [0.08, 0]], share: 0.2 },
    { src: 'modal', partials: [[600, 0.9, 0.031], [980, 0.7, 0.024], [1400, 0.5, 0.018]], at: 0.012, share: 0.46 },
  ] },
  link_seat: { hit: 0, layers: [
    { src: 'modal', partials: [[3300, 0.9, 0.006], [4400, 0.6, 0.005]], share: 0.22 },
    { src: 'noise', filter: { type: 'bandpass', f0: 6000, Q: 1 }, len: 0.015, share: 0.18 },
  ] },
  rocket_slide: { hit: 0.15, layers: [
    { src: 'noise', filter: { type: 'bandpass', f0: 600, f1: 900, Q: 1.2 }, env: [[0, 0], [0.15, 0.4], [0.35, 0]], share: 0.55 },
    { src: 'modal', partials: [[1100, 0.9, 0.04], [2400, 0.6, 0.03]], at: 0.15, share: 0.12 },
  ] },
  rocket_seat: { hit: 0.002, layers: [
    { src: 'sine', f: 90, env: [[0, 0], [0.002, 1], [0.1, 0]], share: 0.15 },
    { src: 'modal', partials: [[450, 0.9, 0.032], [900, 0.7, 0.026], [1700, 0.5, 0.018]], share: 0.45 },
  ] },
  hammer_cock: { hit: 0, layers: [
    { src: 'square', f: 2400, pulses: HAMMER_PULSES, share: 0.09 },
    { src: 'modal', partials: [[2400, 0.9, 0.004], [3600, 0.6, 0.0035]], strikes: pulseStarts(HAMMER_PULSES).map((t) => [t, 1] as [number, number]), share: 0.14 },
  ] },
}

/**
 * The tink of a bolt casing's first floor contact (BL-164, BL-170): a metal ring of inharmonic partials struck five times (the first contact and four bounces), plus a noise tick.
 * It is NOT a key of `CUE_RECIPES` (the reload pass pins 28 recipes); `synthCue` takes it as an object and skips the lookups that are keyed by a cue name.
 */
export const CASING_TINK: Recipe = {
  hit: 0.001,
  layers: [
    { src: 'modal', partials: [[4890, 0.6, 0.048], [6100, 0.8, 0.04], [10200, 0.8, 0.045]], strikes: [[0, 1], [0.012, 0.85], [0.026, 0.7], [0.04, 0.55], [0.105, 0.45]], share: 0.3 },
    { src: 'noise', filter: { type: 'bandpass', f0: 6500, Q: 2 }, len: 0.06, share: 0.44 },
  ],
}

/** The class tone rows: a multiplier of every noise-filter and oscillator frequency of a recipe and of the cue's gain. The lmg also muffles six kinds so a tin cover and a plastic box do not sound like a pistol; the layer named in `bypass` (counted from 1) skips that low-pass. */
export const CUE_TONE: Record<GunClass, { f: number; gain: number; lowpass?: { hz: number; kinds: CueKind[]; bypass: Partial<Record<CueKind, number>> } }> = {
  pistol: { f: 1.15, gain: 0.8 },
  heavypistol: { f: 0.85, gain: 0.95 },
  smg: { f: 1.1, gain: 0.85 },
  rifle: { f: 1, gain: 1 },
  stamped: { f: 0.95, gain: 1.05 },
  marksman: { f: 0.95, gain: 1 },
  shotgun: { f: 1, gain: 1 },
  sniper: { f: 0.9, gain: 1.05 },
  boltsniper: { f: 0.85, gain: 1.1 },
  lmg: { f: 0.8, gain: 1.15, lowpass: { hz: 5000, kinds: ['cover_latch', 'cover_open', 'cover_slam', 'box_release', 'box_drop', 'box_seat'], bypass: { box_drop: 3 } } },
  launcher: { f: 0.85, gain: 1.1 },
}

/** Layers added to one kind of one class, outside the three-layer cap; their frequencies are final (the tone row does not multiply them). */
export const CLASS_EXTRA: Partial<Record<GunClass, Partial<Record<CueKind, Layer[]>>>> = {
  heavypistol: { mag_in: [{ src: 'sine', f: 110, env: [[0, 0], [0.002, 1], [0.08, 0]], share: 0.15 }] },
  stamped: {
    mag_in: [{ src: 'sine', f: 2200, env: [[0, 0], [0.002, 1], [0.06, 0]], share: 0.09 }],
    rack_back: [{ src: 'sine', f: 2200, env: [[0, 0], [0.002, 1], [0.06, 0]], share: 0.05 }],
    rack_fwd: [{ src: 'sine', f: 2200, env: [[0, 0], [0.002, 1], [0.06, 0]], share: 0.09 }],
  },
}
