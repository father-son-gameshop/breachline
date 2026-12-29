// Sound (BL-112): Web Audio with 64 CC0 recordings and synthesis. Reads state and events; never writes state (H2, H3). `createAudio({ ctx, loader })` is the
// seam: a test passes a fake context and a stub loader. No AudioContext exists before `startAudio()` (the Start click, a user gesture). Every number marked
// "proposed" in the spec is in `AUDIO`; the owner judges how it sounds at PLAYTEST. The only file with AudioContext, decodeAudioData and the audio URLs.
import type { MapData, Vec3 } from './map/map'
import { gunClassOf, type GunClass } from './render/guns'
import { stride } from './render/motion'
import { BIG_BLAST } from './render/fxflag'
import { boltFxActive } from './render/boltcycle'
import { hash } from './render/look'
import { cuesFor, shellCues } from './render/reload'
import { ZONE_STEPS, zoneAt, zonesOf } from './render/zones'
import { ATTACK, CASING_TINK, CLASS_EXTRA, CUE_RECIPES, CUE_TONE, type Layer, layerEnd, modalEnvelope, type Recipe } from './reloadcues'
import { BOLT, boltWindow, isBoltGun } from './sim/bolt'
import { raycastBoxes, segmentClear } from './sim/raycast'
import { fuseCountdown } from './sim/selectors'
import { DEFAULT_SETTINGS, type Settings } from './settings'
import type { Actor, SimEvent, SimState } from './sim/state'
import { BODY, GUNS, HEALTH_BAR, ticks } from './sim/tuning'

/** The switch of H6: false is silence (no file is asked for, no context is made, nothing is logged). */
export const AUDIO = {
  enabled: true,
  speedOfSound: 343,
  maxVoices: 24,
  /** How many started voices `audio.voices` keeps for the tests and the console (the last ones). */
  recorded: 256,
  hrtfVoices: 6,
  panner: { refDistance: 4, rolloffFactor: 1.2 },
  fadeOut: 0.1,
  /** Muffling behind a solid box, a suppressor and a far shot (Hz, dB). */
  occluded: { hz: 900, db: -6 },
  suppressed: { hz: 2500, db: -10 },
  distant: { from: 40, hz: 4000, hzPerMetre: 25, minHz: 800, send: 0.4, nearSend: 0.15 },
  reverb: { outside: 1.0, inside: 0.4 },
  crackRadius: 2,
  casing: { delay: 0.35, range: 10 },
  footstepRange: 30,
  blast: { far: 40, ring: 8, ringSec: 1.5, lowpassSec: 1 },
  ambience: { thumpMin: 8, thumpMax: 25, thumpDb: -30, sea: { dbAtBounds: -12, silentAt: 60 } },
  /**
   * BL-157: reload cues. `lookAhead` s before its time a cue starts its voice, `overdue` s late is the most a cue may be (later: dropped), `range` m the farthest another actor's
   * cue is heard, `baseGain` the cue gain before the class tone and the cue's own gain, `cancelFade` s of the fade before a cancelled voice stops (the recorded layer's own gain
   * and length are the rows of `CUE_RECORDED`, BL-168).
   */
  reload: { lookAhead: 0.12, overdue: 0.1, range: 25, baseGain: 0.6, cancelFade: 0.01 },
}

/** BL-199: ten gun-handling recordings the owner downloads by hand. Until a file is there, its rows of `CUE_RECORDED` play their stand-in. */
const HANDLING = ['slide_a', 'slide_b', 'slide_c', 'mag_in_b', 'mag_in_c', 'mag_in_d', 'hammer_a', 'hammer_b', 'decock_a', 'decock_b'] as const
const BIG = ['shot_rifle', 'shot_smg', 'shot_pistol', 'shot_shotgun', 'blast_near', 'blast_far', 'mag_in', 'bolt', 'casing', ...HANDLING] as const
const KENNEY = ['footstep_concrete', 'footstep_wood', 'footstep_grass', 'impact_metal_light', 'impact_mining', 'impact_wood_light', 'impact_soft_medium', 'impact_punch_medium', 'impact_plate_light'] as const
export type SoundName = (typeof BIG)[number] | `${(typeof KENNEY)[number]}_00${0 | 1 | 2 | 3 | 4}`
/** The 64 files: 19 recordings of BigSoundBank and 45 Kenney clips (relative to the page, like the textures). */
export const AUDIO_URLS: string[] = [...BIG.map((n) => `audio/${n}.ogg`), ...KENNEY.flatMap((n) => [0, 1, 2, 3, 4].map((i) => `audio/kenney/${n}_00${i}.ogg`))]

/** One class, one (file, playbackRate, gain) triple (range 0.8 to 1.1 proposed); the launcher has no file (synth whoosh). */
export const SHOT_SOUND: Record<GunClass, { file: (typeof BIG)[number] | null; rate: number; gain: number }> = {
  rifle: { file: 'shot_rifle', rate: 1, gain: 1 },
  marksman: { file: 'shot_rifle', rate: 0.92, gain: 1.05 },
  sniper: { file: 'shot_rifle', rate: 0.8, gain: 1.1 },
  lmg: { file: 'shot_rifle', rate: 0.96, gain: 0.9 },
  smg: { file: 'shot_smg', rate: 1, gain: 0.9 },
  pistol: { file: 'shot_pistol', rate: 1.1, gain: 0.8 },
  shotgun: { file: 'shot_shotgun', rate: 1, gain: 1.1 },
  launcher: { file: null, rate: 1, gain: 1 },
  stamped: { file: 'shot_rifle', rate: 0.94, gain: 1.05 }, // BL-118: a little deeper and louder than the rifle
  heavypistol: { file: 'shot_pistol', rate: 0.8, gain: 1.15 }, // BL-112, BL-125: the Desert Eagle, deeper and louder than the pistol, the one gain above 1.1
  boltsniper: { file: 'shot_rifle', rate: 0.82, gain: 1.1 }, // BL-112, BL-131: the AWP, its own triple (the sniper's rate is 0.8)
}
type CueName = keyof typeof CUE_RECIPES
/** A slice of `mag_in.ogg` or `bolt.ogg`, its numbers measured (BL-168, BL-200): `from` seconds into the lead-trimmed clip (clip seconds); `delay` and `fade` on the audio clock. */
export interface Slice { file: 'mag_in' | 'bolt'; rate: number; from: number; delay: number; fade: number; gain: number }
/** A row of one of the ten new recordings: `from` and `delay` come from the decoded clip (`startPoint`); `stand` plays while the file is absent or cannot be decoded. */
export interface Take { file: (typeof HANDLING)[number]; rate: number; stroke: 1 | 2; fade: number; gain: number; stand: Slice }
export type CueRow = Slice | Take

// BL-200: the three strokes of the two old clips are the mag_in click (0.072 s), the bolt's rear stroke (0.024 s) and its closing clack (0.319 s)
const mi = (rate: number, from: number, fade: number, gain: number, delay = 0): Slice => ({ file: 'mag_in', rate, from, delay, fade, gain })
const bo = (rate: number, from: number, fade: number, gain: number, delay = 0): Slice => ({ file: 'bolt', rate, from, delay, fade, gain })
const take = (file: Take['file'], rate: number, fade: number, gain: number, stand: Slice, stroke: 1 | 2 = 1): Take => ({ file, rate, stroke, fade, gain, stand })

/**
 * BL-200: the recording inside a reload or bolt cue, by cue kind and gun class: ONE extra source beside the synth layers. A kind or class with no row is synth only.
 */
export const CUE_RECORDED: Partial<Record<CueName, Partial<Record<GunClass, CueRow>>>> = {
  mag_release: {
    rifle: take('decock_a', 1.0, 0.06, 0.28, bo(1.0, 0.023, 0.06, 1.03)),
    stamped: take('decock_b', 0.9, 0.06, 0.28, bo(0.9, 0.023, 0.06, 1.26)),
    marksman: take('decock_b', 1.0, 0.06, 0.28, bo(1.05, 0.023, 0.06, 0.96)),
    smg: take('decock_a', 1.15, 0.06, 0.28, bo(1.15, 0.023, 0.06, 0.85)),
    pistol: take('decock_a', 1.25, 0.06, 0.28, bo(1.25, 0.023, 0.06, 0.78)),
    heavypistol: take('decock_b', 0.85, 0.06, 0.28, bo(0.85, 0.023, 0.06, 1.37)),
    boltsniper: take('decock_b', 0.8, 0.06, 0.28, bo(0.8, 0.023, 0.06, 1.37)),
  },
  mag_out: {
    rifle: take('mag_in_b', 0.8, 0.14, 0.31, bo(0.7, 0.298, 0.14, 0.5)),
    stamped: take('mag_in_b', 0.7, 0.14, 0.31, bo(0.62, 0.3, 0.14, 0.5)),
    marksman: mi(0.75, 0.049, 0.14, 0.22),
    smg: mi(0.95, 0.043, 0.14, 0.22),
    pistol: mi(1.15, 0.037, 0.14, 0.22),
    heavypistol: take('mag_in_c', 0.9, 0.14, 0.31, bo(0.75, 0.296, 0.14, 0.5)),
    boltsniper: take('mag_in_b', 0.75, 0.14, 0.31, bo(0.65, 0.299, 0.14, 0.5)),
  },
  mag_hook: {
    rifle: take('hammer_a', 1.2, 0.08, 0.18, mi(1.25, 0.071, 0.06, 0.13)),
    stamped: take('hammer_b', 1.0, 0.08, 0.18, mi(1.12, 0.071, 0.06, 0.13)),
    marksman: take('hammer_a', 1.0, 0.08, 0.18, mi(1.18, 0.071, 0.06, 0.13)),
  },
  mag_in: {
    rifle: mi(1.0, 0.069, 0.2, 0.42),
    stamped: take('mag_in_c', 0.9, 0.2, 0.59, mi(0.85, 0.07, 0.2, 0.42)),
    marksman: take('mag_in_c', 1.0, 0.2, 0.59, bo(0.75, 0.317, 0.2, 0.95)),
    smg: take('mag_in_b', 1.1, 0.2, 0.59, bo(0.95, 0.317, 0.2, 0.95)),
    pistol: take('mag_in_b', 1.2, 0.2, 0.59, bo(1.05, 0.316, 0.2, 0.95)),
    heavypistol: take('mag_in_d', 1.0, 0.2, 0.59, mi(0.78, 0.07, 0.2, 0.42)),
    boltsniper: take('mag_in_d', 0.8, 0.2, 0.59, mi(0.7, 0.07, 0.2, 0.42)),
  },
  rack_back: {
    rifle: bo(1.0, 0, 0.14, 0.69, 0.036),
    stamped: take('slide_c', 0.85, 0.14, 0.4, bo(0.85, 0, 0.14, 1.12, 0.032)),
    marksman: take('slide_b', 0.9, 0.14, 0.4, bo(0.9, 0, 0.14, 0.99, 0.034)),
    smg: take('slide_a', 1.1, 0.14, 0.4, bo(1.1, 0, 0.14, 0.69, 0.038)),
    pistol: take('slide_a', 1.0, 0.14, 0.28, bo(1.2, 0, 0.14, 0.49, 0.04)),
    heavypistol: take('slide_b', 0.85, 0.14, 0.28, bo(0.8, 0, 0.14, 0.78, 0.03)),
    lmg: bo(0.75, 0, 0.14, 0.78, 0.028),
  },
  rack_fwd: {
    rifle: bo(1.0, 0.317, 0.12, 0.9),
    stamped: take('slide_c', 0.85, 0.12, 0.56, bo(0.85, 0.317, 0.12, 0.9), 2),
    marksman: take('slide_b', 0.9, 0.12, 0.56, bo(0.9, 0.317, 0.12, 0.9), 2),
    smg: take('slide_a', 1.1, 0.12, 0.56, bo(1.15, 0.316, 0.12, 0.9), 2),
    lmg: take('slide_c', 0.75, 0.12, 0.56, bo(0.75, 0.317, 0.12, 0.9)),
  },
  slide_fwd: {
    pistol: take('slide_a', 1.0, 0.12, 0.5, bo(1.2, 0.317, 0.12, 0.8), 2),
    heavypistol: take('slide_b', 0.85, 0.12, 0.5, bo(0.82, 0.318, 0.12, 0.8), 2),
  },
  bolt_lift: {
    boltsniper: take('hammer_a', 0.8, 0.08, 0.28, bo(1.1, 0.021, 0.08, 0.78)),
    sniper: take('hammer_a', 1.0, 0.08, 0.28, bo(1.2, 0.021, 0.08, 0.78)),
  },
  bolt_back: {
    boltsniper: bo(0.85, 0, 0.14, 1.26, 0.092),
    sniper: take('slide_b', 0.9, 0.14, 0.44, bo(0.95, 0, 0.14, 0.84, 0.095)),
  },
  bolt_fwd: {
    boltsniper: take('slide_c', 0.8, 0.12, 0.56, bo(0.8, 0.317, 0.12, 0.9)),
    sniper: take('slide_b', 0.9, 0.12, 0.56, bo(0.95, 0.317, 0.12, 0.9), 2),
  },
  bolt_lock: {
    boltsniper: take('decock_b', 1.0, 0.08, 0.28, mi(1.2, 0.071, 0.08, 0.2)),
    sniper: take('decock_a', 0.9, 0.08, 0.28, mi(1.25, 0.071, 0.08, 0.2)),
  },
  round_in: { sniper: take('mag_in_b', 1.15, 0.2, 0.2, mi(1.15, 0.071, 0.2, 0.14)) },
  cover_latch: { lmg: take('decock_a', 0.8, 0.08, 0.28, mi(1.25, 0.071, 0.08, 0.2)) },
  cover_open: { lmg: take('hammer_b', 0.7, 0.16, 0.44, bo(0.65, 0, 0.16, 1.23, 0.033)) },
  box_release: { lmg: take('decock_b', 0.75, 0.08, 0.28, bo(1.25, 0.023, 0.08, 0.78)) },
  box_seat: { lmg: take('mag_in_d', 0.75, 0.16, 0.56, mi(0.65, 0.07, 0.16, 0.4)) },
  cover_slam: { lmg: take('hammer_a', 0.65, 0.16, 0.56, bo(0.65, 0.318, 0.16, 0.9)) },
  rocket_seat: { launcher: take('mag_in_d', 0.65, 0.16, 0.56, mi(0.6, 0.07, 0.16, 0.4)) },
  hammer_cock: { launcher: take('hammer_b', 0.9, 0.12, 0.28, bo(0.9, 0.023, 0.12, 0.55)) },
}
/** Where a row's recording is decoded it leads, and every synth layer of the cue (the class extras too) plays at this much of its share (BL-200). */
export const SYNTH_UNDER = 0.35
/** The recorded layer falls linearly to 0 over the last this many seconds of its `fade` (BL-168). */
export const RECORDED_RAMP = 0.03

/** The bounds of the seeded variation of a reload cue (BL-169): pitch and rate as a fraction, level and partial level in dB, timing in seconds. */
export const VARIATION = { pitch: 0.03, levelDb: 1.5, rate: 0.03, timing: 0.006, partialDb: 1 }
/**
 * The draws of one cue from its seed, pure (BL-169): each is `bound x (2 x hash(seed x 1000 + k) - 1)` with a fixed `k` (1 pitch, 2 level, 3 rate, 4 timing, 5 + i partial i). `level` is a gain
 * on every layer, `pitch` and `rate` multipliers, `timing` seconds added to the cue's delay, `partial(i)` a gain on partial `i` of a modal layer.
 */
export function cueVariation(seed: number): { pitch: number; level: number; rate: number; timing: number; partial: (i: number) => number } {
  const draw = (k: number): number => 2 * hash(seed * 1000 + k) - 1
  return {
    pitch: 1 + VARIATION.pitch * draw(1),
    level: 10 ** ((VARIATION.levelDb * draw(2)) / 20),
    rate: 1 + VARIATION.rate * draw(3),
    timing: VARIATION.timing * draw(4),
    partial: (i) => 10 ** ((VARIATION.partialDb * draw(5 + i)) / 20),
  }
}
/** BL-157: a cue voice may evict none of these (a nearby blast's boom and ringing, the player's hurt and kill sounds). */
const PROTECTED = ['hurt', 'kill', 'boom', 'blast', 'ringing']
const CASING_RATE: Record<GunClass, number> = { pistol: 1.15, smg: 1.05, rifle: 1, lmg: 0.95, marksman: 0.9, shotgun: 0.8, sniper: 0.85, launcher: 1, stamped: 0.97, heavypistol: 0.9, boltsniper: 0.85 }

/** The sea-wash gain by the listener's distance to the west bounds: -12 dB at 0 m, falling linearly to silence at 60 m (Longshore only). */
export function seaGain(distanceToWest: number): number {
  const s = AUDIO.ambience.sea
  return 10 ** (s.dbAtBounds / 20) * Math.max(0, 1 - distanceToWest / s.silentAt)
}
/** Delay in seconds of the n-th far thump, render-local (a hash, no sim random): 8 to 25 s. */
export const thumpDelay = (n: number): number => AUDIO.ambience.thumpMin + (AUDIO.ambience.thumpMax - AUDIO.ambience.thumpMin) * hash(n + 31)
const db = (x: number): number => 10 ** (x / 20)

/** What one started voice was, for the tests and the console (`audio.voices`). */
export interface Voice {
  kind: string
  file?: string
  rate: number
  gain: number
  at: number // start time (context seconds)
  end: number
  dist: number
  pos: Vec3 | null
  lowpass: number | null
  send: number
  hrtf: boolean
  pan: number
  cancelled: boolean
  bus: 'play' | 'ui'
  src: AudioScheduledSourceNode | null
  /** The sources of every other layer of a synthesised cue (BL-156): started and stopped with `src`. */
  extra: AudioScheduledSourceNode[]
  /** The player's own reload cue (BL-157): it evicts a non-priority voice when the cap is full and is not evicted by one. */
  priority?: boolean
  /** The recorded layer of a cue: the buffer name and the playback rate. */
  recorded?: { file: string; rate: number }
  /** The seed of a synthesised cue (BL-169), so a test can read its variation with `cueVariation(v.seed)`. */
  seed?: number
}

export type SoundStatus = 'starting' | 'on' | 'blocked' | 'muted'

/** Output limiter between masterLp and the destination (proposed numbers, spec BL-112 "Limiter"). */
/** BL-55 rule 11 (f): the grenade's tick at 2.0, 1.5, 1.0 and 0.5 s left (ticks left in `marks`); the low tick from `highFrom` up, the high one at and under it. Synthesised, no recorded file. */
export const FUSE_TICK = { marks: [120, 90, 60, 30], highFrom: 60, low: { hz: 1000, gain: 0.3 }, high: { hz: 1600, gain: 0.35 }, seconds: 0.05 }
export const LIMITER = { threshold: -6, knee: 0, ratio: 20, attack: 0.001, release: 0.2 }

const leads = new WeakMap<AudioBuffer, number>()
/** Seconds of leading silence to skip: the first sample at or above 0.02 on any channel, minus 20 ms, never below 0 (0 when no sample is that loud). Cached per buffer. */
export function leadIn(buf: AudioBuffer): number {
  let lead = leads.get(buf)
  if (lead === undefined) {
    let first = Infinity
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch)
      for (let i = 0; i < d.length && i < first; i++) if (Math.abs(d[i]!) >= 0.02) first = i
    }
    lead = Number.isFinite(first) ? Math.max(0, first / buf.sampleRate - 0.02) : 0
    leads.set(buf, lead)
  }
  return lead
}

const strokeCache = new WeakMap<AudioBuffer, number[]>()
/**
 * BL-200: where each stroke of a clip starts, in seconds of the lead-trimmed clip: the first sample at 0.3 of the file's peak after at least 40 ms below 0.1 of it (the start of
 * the clip counts as quiet). Cached per buffer.
 */
export function strokes(buf: AudioBuffer): number[] {
  let out = strokeCache.get(buf)
  if (!out) {
    out = []
    const d = buf.getChannelData(0) // every recording is mono (BL-199)
    let peak = 0
    for (const x of d) peak = Math.max(peak, Math.abs(x))
    const first = Math.round(leadIn(buf) * buf.sampleRate)
    let quiet = 0
    let armed = true
    for (let i = first; i < d.length; i++) {
      const x = Math.abs(d[i]!)
      if (armed && peak > 0 && x >= 0.3 * peak) {
        out.push((i - first) / buf.sampleRate)
        armed = false
      }
      quiet = x < 0.1 * peak ? quiet + 1 : 0
      if (quiet >= 0.04 * buf.sampleRate) armed = true
    }
    strokeCache.set(buf, out)
  }
  return out
}

/**
 * BL-200: the slice of a new recording that puts its stroke on the cue's `hit`. A second stroke never takes `from` back into the first; a clip with one stroke plays it 12 percent
 * faster instead. `fade` ends before the next stroke.
 */
export function startPoint(buf: AudioBuffer, take: Pick<Take, 'rate' | 'stroke' | 'fade'>, hit: number): Pick<Slice, 'rate' | 'from' | 'delay' | 'fade'> {
  const s = strokes(buf)
  const second = take.stroke === 2 && s.length > 1
  const rate = take.stroke === 2 && !second ? take.rate * 1.12 : take.rate
  const i = second ? 1 : 0
  const onset = s[i] ?? 0
  const from = Math.max(0, onset - hit * rate, second ? onset - 0.04 : 0)
  const next = s[i + 1]
  return { rate, from, delay: Math.max(0, hit - (onset - from) / rate), fade: next === undefined ? take.fade : Math.min(take.fade, (next - from) / rate) }
}

export interface AudioOptions {
  ctx?: AudioContext
  loader?: (url: string) => Promise<ArrayBuffer>
  map?: MapData
  settings?: Settings
}

export interface Audio {
  /** Fetches the 64 files as ArrayBuffers; decodes nothing (no context yet). Never throws; one console.warn when a file fails. */
  preload(): Promise<void>
  /** In the Start click: creates (or takes) the context, resumes it, builds the graph and decodes the fetched files. */
  startAudio(): Promise<void>
  /** Once per frame after `takeEvents`, with the same events and the game state. */
  /** `watch` (BL-217): the teammate a dead player watches; the ears are then at his eyes. */
  update(state: SimState, events: SimEvent[], dtSec?: number, watch?: number | null): void
  /** A UI tick (any phase). */
  uiTick(): void
  /** BL-164: the tink of a bolt casing's first floor contact at `pos`; `cls` and `spin` are those recorded at the ejection. Silent unless the context runs and the clips are decoded. */
  casingTink(pos: Vec3, cls: GunClass, spin: number): void
  skipped: number
  voices: Voice[]
  /** The live pieces the tests read. */
  readonly graph: { master: GainNode; play: GainNode; ui: GainNode; masterLp: BiquadFilterNode; limiter: DynamicsCompressorNode; reverbSeconds: number; running: Set<string>; sea: GainNode | null } | null
  /** What the HUD shows: starting (no graph or files yet), on, blocked (the context is not running after Start), muted (volume 0). */
  soundStatus(): SoundStatus
  readonly ctx: AudioContext | null
  readonly decoded: boolean
}

/** Fetches one file. A response that is not ok, is HTML (a dev server answers a missing path with its index page) or does not start with the Ogg pattern is a missing file. */
const defaultLoader = async (url: string): Promise<ArrayBuffer> => {
  const res = await fetch(`./${url}`) // same origin, resolved against the page like the textures
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  if (/text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error(`${url}: not an audio file`)
  const bytes = await res.arrayBuffer()
  if (new TextDecoder('latin1').decode(bytes.slice(0, 4)) !== 'OggS') throw new Error(`${url}: not an Ogg file`)
  return bytes
}

/** The synthesised step of each surface while its recording is missing (BL-112, DEFAULTS): a noise burst through a filter swept from `from` to `to` Hz. */
export const STEP_SYNTH = {
  concrete: { type: 'lowpass', from: 2500, to: 500, seconds: 0.09, peak: 2.5 },
  earth: { type: 'lowpass', from: 1600, to: 400, seconds: 0.11, peak: 2.5 },
  wood: { type: 'bandpass', from: 600, to: 300, seconds: 0.1, peak: 4 },
  metal: { type: 'bandpass', from: 1800, to: 900, seconds: 0.12, peak: 3 },
} as const

/** The footstep surface under a pair of feet: the box below them, else the ground zone of BL-111 (asphalt and worn concrete give the concrete steps, the cracked earth the earth sound). */
export function surfaceAt(map: MapData, pos: Vec3): 'concrete' | 'wood' | 'metal' | 'water' | 'earth' {
  const hit = raycastBoxes([pos[0], pos[1] + 0.3, pos[2]], [0, -1, 0], map.boxes, 0.6)
  if (hit) {
    const m = map.boxes[hit.index]!.material
    return m === 'wood' ? 'wood' : m === 'metal' || m === 'container' ? 'metal' : m === 'water' ? 'water' : 'concrete'
  }
  const zones = zonesOf(map.id)
  if (!zones) return 'earth'
  const k = zoneAt(zones, pos[0], pos[2])
  return k === 0 ? ZONE_STEPS.asphalt : k === 1 ? ZONE_STEPS.apron : ZONE_STEPS.earth
}

const eyeOf = (a: Actor): Vec3 => [a.pos[0], a.pos[1] + (a.stance === 'crouch' || a.stance === 'slide' ? BODY.eyeCrouch : BODY.eyeStand), a.pos[2]]
const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const forwardOf = (yaw: number, pitch: number): Vec3 => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]
const actorOf = (s: SimState, id: number | undefined): Actor | undefined => (id === undefined ? undefined : s.player.id === id ? s.player : s.bots.find((b) => b.id === id))

export function createAudio(opts: AudioOptions = {}): Audio {
  const loader = opts.loader ?? defaultLoader
  const settings = opts.settings ?? DEFAULT_SETTINGS
  const map = opts.map
  const raw = new Map<string, ArrayBuffer>()
  const buffers = new Map<string, AudioBuffer>()
  let ctx: AudioContext | null = opts.ctx ?? null
  let g: Audio['graph'] = null
  let decoded = false
  let preloaded: Promise<void> | null = null
  const api = { skipped: 0, voices: [] as Voice[] }
  const active: Voice[] = []
  const pending: { actorId: number; v: Voice }[] = []
  const hurtKeys = new Set<string>() // tick:shooter pairs that have already sounded a hurt in this update
  let noise: AudioBuffer | null = null
  let convolver: ConvolverNode | null = null
  let irOut: AudioBuffer | null = null
  let irIn: AudioBuffer | null = null
  let sendIn = false
  let lastLive = false
  let lastSlot = -1
  let lastTick = 0
  let fuseSeen: number | null = null // the ticks left the last live update saw (null: none)
  let heart: { src: AudioBufferSourceNode; gain: GainNode } | null = null
  let wind = false
  let sea: GainNode | null = null
  let nextThump = 0
  let thumps = 0
  const prev = new Map<number, { phase: number; steps: number; grounded: boolean; slot: number; alive: boolean }>()
  const lastPos = { eye: [0, 0, 0] as Vec3 }

  const base = (): number => ctx!.currentTime

  // ---- loading ----------------------------------------------------------------------------------------------------------------
  const preload = (): Promise<void> => {
    if (!AUDIO.enabled) return Promise.resolve()
    preloaded ??= (async () => {
      const failed: string[] = []
      await Promise.all(
        AUDIO_URLS.map(async (url) => {
          try {
            raw.set(url, await loader(url))
          } catch {
            failed.push(url)
          }
        }),
      )
      if (failed.length > 0) console.warn(`audio: ${failed.length} of ${AUDIO_URLS.length} files not loaded and silent (${failed[0]}${failed.length > 1 ? ', ...' : ''})`)
    })()
    return preloaded
  }

  const makeNoise = (c: AudioContext): AudioBuffer => {
    const b = c.createBuffer(1, Math.floor(c.sampleRate * 2), c.sampleRate)
    const d = b.getChannelData(0)
    let s = 12345
    for (let i = 0; i < d.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0
      d[i] = (s / 2147483648 - 1) * 0.6
    }
    return b
  }
  /** The procedural room impulse response: noise with an exponential tail and a few early echoes at 60 to 150 ms. */
  const makeImpulse = (c: AudioContext, seconds: number): AudioBuffer => {
    const n = Math.floor(c.sampleRate * seconds)
    const b = c.createBuffer(2, n, c.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch)
      let s = 777 + ch * 31
      for (let i = 0; i < n; i++) {
        s = (s * 1664525 + 1013904223) >>> 0
        d[i] = (s / 2147483648 - 1) * Math.exp((-6.9 * i) / n)
      }
      for (const [t, a] of [[0.06, 0.6], [0.09, 0.45], [0.15, 0.3]] as const) if (t * c.sampleRate < n) d[Math.floor(t * c.sampleRate)] += a
    }
    return b
  }

  const startAudio = async (): Promise<void> => {
    if (!AUDIO.enabled) return
    if (g) return void ctx?.resume().catch(() => {}) // a later click (resume) tries again
    if (!ctx) {
      const Ctor = (globalThis as unknown as { AudioContext?: new () => AudioContext; webkitAudioContext?: new () => AudioContext }).AudioContext ?? (globalThis as unknown as { webkitAudioContext?: new () => AudioContext }).webkitAudioContext
      if (!Ctor) return void console.warn('audio: this browser has no AudioContext; the game is silent') // C7 (review 2)
      ctx = new Ctor()
    }
    ctx.resume().catch(() => {}) // a refused resume (F4) is not a page error: the next click tries again
    const c = ctx
    setTimeout(() => {
      if (c.state !== undefined && c.state !== 'running') console.warn(`audio: the context is ${c.state} 1 s after Start; the game is silent until a click or key press resumes it`)
    }, 1000)
    const master = c.createGain()
    const masterLp = c.createBiquadFilter()
    masterLp.type = 'lowpass'
    masterLp.frequency.value = 22000
    const play = c.createGain()
    const ui = c.createGain()
    play.gain.value = 0 // only `live` is heard in play
    ui.gain.value = 1
    master.gain.value = settings.volume / 100
    play.connect(master)
    ui.connect(master)
    const limiter = c.createDynamicsCompressor()
    limiter.threshold.value = LIMITER.threshold
    limiter.knee.value = LIMITER.knee
    limiter.ratio.value = LIMITER.ratio
    limiter.attack.value = LIMITER.attack
    limiter.release.value = LIMITER.release
    master.connect(masterLp)
    masterLp.connect(limiter)
    limiter.connect(c.destination)
    noise = makeNoise(c)
    irOut = makeImpulse(c, AUDIO.reverb.outside)
    irIn = makeImpulse(c, AUDIO.reverb.inside)
    convolver = c.createConvolver()
    convolver.buffer = irOut
    convolver.connect(play)
    g = { master, play, ui, masterLp, limiter, reverbSeconds: AUDIO.reverb.outside, running: new Set(), sea: null }
    await preload()
    await Promise.all(
      [...raw].map(async ([url, bytes]) => {
        try {
          buffers.set(url, await c.decodeAudioData(bytes.slice(0)))
        } catch {
          console.warn(`audio: ${url} could not be decoded and is silent`)
        }
      }),
    )
    decoded = true
    raw.clear() // C3 (review 2): the fetched bytes are not needed once decoded
  }

  // ---- voices -----------------------------------------------------------------------------------------------------------------
  interface Spec {
    kind: string
    file?: string
    pos?: Vec3
    rate?: number
    gain?: number
    lowpass?: number
    highpass?: number
    send?: number
    delay?: number
    bus?: 'play' | 'ui'
    synth?: (c: AudioContext, out: AudioNode, t: number) => Synthesised
    owner?: number
    priority?: boolean
  }
  /**
   * What a synth callback returns: `src` and every `extra` source are started at the voice's start (a source in `offsets` at that buffer offset) and stopped at its start plus `dur`;
   * `nodes` are the layer gains, disconnected with the rest when `src` ends. `extra`, `offsets` and `nodes` are optional so a one-layer `osc` or `burst` returns just `{ dur, src }`.
   */
  interface Synthesised {
    dur: number
    src: AudioScheduledSourceNode
    extra?: AudioScheduledSourceNode[]
    offsets?: Map<AudioScheduledSourceNode, number>
    /** Seconds after the voice's start at which a source of `offsets` starts (the recorded layer's `delay`, BL-200). */
    delays?: Map<AudioScheduledSourceNode, number>
    recorded?: { file: string; rate: number }
    seed?: number
    nodes?: AudioNode[]
  }
  const buffer = (name: string): AudioBuffer | null => buffers.get(name.includes('/') ? name : `audio/${name}.ogg`) ?? null

  /** Starts one voice: the buffer or the synth, an optional filter, a gain, a panner for a position, the shared reverb send and the bus. Returns null when dropped or skipped. */
  const start = (s: Spec): Voice | null => {
    const c = ctx!
    const now = c.currentTime
    const bus = s.bus ?? 'play'
    const d = s.pos ? dist3(lastPos.eye, s.pos) : 0
    const at = now + (s.delay ?? 0) + (s.pos ? d / AUDIO.speedOfSound : 0)
    let gain = s.gain ?? 1
    let lowpass = s.lowpass ?? null
    if (s.pos && !segmentClear(map?.boxes ?? [], lastPos.eye, s.pos, 'sight')) {
      lowpass = Math.min(lowpass ?? Infinity, AUDIO.occluded.hz)
      gain *= db(AUDIO.occluded.db)
    }
    const buf = s.file ? buffer(s.file) : null
    if (s.file && !buf) {
      api.skipped++
      return null
    }
    for (let i = active.length - 1; i >= 0; i--) if (active[i]!.end <= now) active.splice(i, 1)
    if (active.length >= AUDIO.maxVoices) {
      // BL-157: a priority voice (the player's own reload cue) evicts the eligible voice that ends first (a non-priority play-bus voice that is not a hurt, kill, boom, blast or ringing);
      // any other newcomer follows the farthest-first rule of BL-112 but skips priority voices as candidates unless every voice is one
      let victim: Voice | undefined
      if (s.priority) {
        const eligible = active.filter((a) => !a.priority && a.bus === 'play' && !PROTECTED.includes(a.kind))
        if (eligible.length === 0) return null
        victim = eligible.reduce((a, b) => (b.end < a.end ? b : a))
      } else {
        const rest = active.filter((a) => !a.priority)
        const pool = rest.length > 0 ? rest : active
        victim = pool.reduce((a, b) => (b.dist > a.dist ? b : a))
        if (victim.dist <= d) return null // the new voice is the farthest: dropped
      }
      victim.src?.stop()
      for (const x of victim.extra) x.stop()
      active.splice(active.indexOf(victim), 1)
    }
    const out = c.createGain()
    out.gain.value = gain
    const chain: AudioNode[] = []
    if (lowpass !== null) {
      const f = c.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = lowpass
      chain.push(f)
    }
    if (s.highpass !== undefined) {
      const f = c.createBiquadFilter()
      f.type = 'highpass'
      f.frequency.value = s.highpass
      chain.push(f)
    }
    let panner: PannerNode | null = null
    if (s.pos) {
      panner = c.createPanner()
      panner.distanceModel = 'inverse'
      panner.refDistance = AUDIO.panner.refDistance
      panner.rolloffFactor = AUDIO.panner.rolloffFactor
      panner.panningModel = 'equalpower'
      panner.positionX.value = s.pos[0]
      panner.positionY.value = s.pos[1]
      panner.positionZ.value = s.pos[2]
    }
    for (let i = 0; i < chain.length; i++) chain[i]!.connect(chain[i + 1] ?? out)
    const entry = chain[0] ?? out
    let src: AudioScheduledSourceNode
    let dur: number
    let rate = s.rate ?? 1
    let lead = 0
    let made: Synthesised | undefined
    if (s.synth) {
      made = s.synth(c, entry, at)
      src = made.src
      dur = made.dur
      rate = 1
    } else {
      const b = c.createBufferSource()
      b.buffer = buf
      b.playbackRate.value = rate
      src = b
      lead = buf ? leadIn(buf) : 0
      dur = ((buf?.duration ?? 0) - lead) / rate // the offset is in the file's own seconds; the rate scales only the time it takes
      b.connect(entry)
    }
    const head: AudioNode = panner ?? out
    if (panner) out.connect(panner)
    const sendGain = c.createGain()
    const send = s.send ?? (d >= AUDIO.distant.from ? AUDIO.distant.send : AUDIO.distant.nearSend)
    sendGain.gain.value = send
    head.connect(bus === 'ui' ? g!.ui : g!.play)
    if (bus === 'play') {
      head.connect(sendGain)
      sendGain.connect(convolver!)
    }
    const extra = made?.extra ?? []
    if (made) {
      // every source of a synthesised voice starts once now and stops once at its end; a layer that begins later is silent until then by its own gain
      for (const n of [src, ...extra]) {
        const offset = made.offsets?.get(n)
        if (offset === undefined) n.start(at)
        else (n as AudioBufferSourceNode).start(at + (made.delays?.get(n) ?? 0), offset)
        n.stop(at + dur)
      }
    } else (src as AudioBufferSourceNode).start(at, lead) // a recording ends by itself
    const v: Voice = { kind: s.kind, file: s.file, rate, gain, at, end: at + dur, dist: d, pos: s.pos ? ([...s.pos] as Vec3) : null, lowpass, send: bus === 'play' ? send : 0, hrtf: false, pan: 0, cancelled: false, bus, src, extra }
    if (s.priority) v.priority = true
    if (made?.recorded) v.recorded = made.recorded
    if (made?.seed !== undefined) v.seed = made.seed
    voiceOut.set(v, out)
    active.push(v) // B2 (review 2): every voice counts toward the cap of 24; a voice with no position has distance 0, so it evicts the farthest and is evicted last
    if (panner) {
      const near = active.filter((a) => voicePanner.has(a) || a === v).sort((a, b) => a.dist - b.dist).slice(0, AUDIO.hrtfVoices)
      for (const a of active) a.hrtf = near.includes(a)
      panner.panningModel = v.hrtf ? 'HRTF' : 'equalpower'
      voicePanner.set(v, panner)
      for (const a of active) {
        const p = voicePanner.get(a)
        if (p) p.panningModel = a.hrtf ? 'HRTF' : 'equalpower'
      }
    }
    api.voices.push(v)
    if (api.voices.length > AUDIO.recorded) api.voices.splice(0, api.voices.length - AUDIO.recorded) // B2: a bounded record for the tests and the console
    if (s.owner !== undefined) pending.push({ actorId: s.owner, v })
    // B2: a finished voice lets go of its nodes and leaves `active` and `pending`
    const nodes: AudioNode[] = [src, ...extra, ...(made?.nodes ?? []), out, sendGain, ...chain, ...(panner ? [panner] : [])]
    src.onended = () => {
      for (const n of nodes) n.disconnect()
      const a = active.indexOf(v)
      if (a >= 0) active.splice(a, 1)
      const p = pending.findIndex((x) => x.v === v)
      if (p >= 0) pending.splice(p, 1)
    }
    return v
  }
  const voicePanner = new WeakMap<Voice, PannerNode>()
  const voiceOut = new WeakMap<Voice, GainNode>() // the voice's own gain node, so a cancel can fade it (BL-157)

  // ---- synthesised sounds (0 bytes) -------------------------------------------------------------------------------------------
  const osc = (type: OscillatorType, f0: number, f1: number, dur: number, peak = 1): Spec['synth'] => (c, out, t) => {
    const o = c.createOscillator()
    o.type = type
    o.frequency.setValueAtTime(f0, t)
    o.frequency.linearRampToValueAtTime(f1, t + dur)
    const e = c.createGain()
    e.gain.setValueAtTime(peak, t)
    e.gain.linearRampToValueAtTime(0, t + dur)
    o.connect(e)
    e.connect(out)
    return { dur, src: o } // start() starts and stops every source, once
  }
  /** Filtered noise: a band-pass or high-pass sweep from `f0` to `f1`. */
  const burst = (type: BiquadFilterType, f0: number, f1: number, dur: number, peak = 1): Spec['synth'] => (c, out, t) => {
    const b = c.createBufferSource()
    b.buffer = noise
    const f = c.createBiquadFilter()
    f.type = type
    f.frequency.setValueAtTime(f0, t)
    f.frequency.linearRampToValueAtTime(f1, t + dur)
    const e = c.createGain()
    e.gain.setValueAtTime(peak, t)
    e.gain.linearRampToValueAtTime(0, t + dur)
    b.connect(f)
    f.connect(e)
    e.connect(out)
    return { dur, src: b }
  }
  const tick = (pos?: Vec3, bus: 'play' | 'ui' = 'play', gain = 0.4): void => void start({ kind: 'tick', pos, bus, gain, synth: osc('square', 2500, 2500, 0.04) })
  const kinds = {
    body: (pos: Vec3) => start({ kind: 'body', pos, gain: 0.7, synth: osc('sine', 150, 45, 0.075) }),
    whoosh: (pos: Vec3) => {
      start({ kind: 'whoosh', pos, gain: 0.8, synth: burst('bandpass', 1500, 300, 0.5) })
      start({ kind: 'thump', pos, gain: 0.9, synth: osc('sine', 120, 40, 0.3) })
    },
    click: (pos?: Vec3, delay = 0) => start({ kind: 'click', pos, delay, gain: 0.5, synth: osc('square', 1800, 900, 0.02) }),
  }

  // ---- reload cues (BL-153, BL-156, BL-157) -----------------------------------------------------------------------------------------
  /**
   * The synth of one reload cue: every layer of its recipe (frequencies times the class's tone), the class's extra layers, and for the cues of `CUE_RECORDED` the recorded clip, all
   * on their own gain envelopes. `seed` (0 to 1) picks the slice of the noise buffer every noise layer starts at, so no two cues sound alike. The lmg's six muffled kinds go through
   * one 5 kHz low-pass built here (`start()` only hands over the one entry node), except the layer the table names.
   */
  const synthCue = (what: CueName | Recipe, cls: GunClass, seed: number): NonNullable<Spec['synth']> => (c, out, t) => {
    // a recipe object (the casing's tink) has no name: the lookups keyed by a cue name (the recorded layer, the class extras, the lmg's low-pass) are skipped for it (BL-164)
    const kind = typeof what === 'string' ? what : null
    const recipe = kind ? CUE_RECIPES[kind] : (what as Recipe)
    const tone = CUE_TONE[cls]
    const cut = kind && tone.lowpass?.kinds.includes(kind) ? tone.lowpass : undefined
    const nodes: AudioNode[] = []
    let sink: AudioNode = out
    if (cut) {
      const f = c.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = cut.hz
      f.connect(out)
      sink = f
      nodes.push(f)
    }
    const vary = cueVariation(seed)
    const pitched = tone.f * vary.pitch // the class tone and the pitch draw move every synthesised frequency; the class extras carry final numbers
    const layers = [...recipe.layers.map((layer, i): [Layer, number, AudioNode] => [layer, pitched, kind && cut?.bypass[kind] === i + 1 ? out : sink]), ...(kind ? CLASS_EXTRA[cls]?.[kind] ?? [] : []).map((layer): [Layer, number, AudioNode] => [layer, 1, sink])]
    const sources: AudioScheduledSourceNode[] = []
    // a clip that is not decoded (yet, or its file is not there) is skipped: the stand-in of a new recording plays, or else the synthesised layers alone at full level
    let row: CueRow | undefined = kind ? CUE_RECORDED[kind]?.[cls] : undefined
    let buf = row ? buffer(row.file) : null
    if (row && 'stand' in row) {
      if (buf) row = { ...row, ...startPoint(buf, row, recipe.hit) }
      else buf = buffer((row = row.stand).file)
    }
    const rec = buf ? (row as Slice) : undefined // a new recording's row has its `from` and `delay` by now
    const under = rec ? SYNTH_UNDER : 1
    // the cue's length first: every source stops at `at + dur`, so a noise layer must start early enough for its buffer to last that long (a shorter buffer would end the voice, and disconnect it, mid-envelope)
    const dur = Math.max(...layers.map(([l]) => layerEnd(l)), rec ? rec.delay + rec.fade : 0)
    const offsets = new Map<AudioScheduledSourceNode, number>()
    const delays = new Map<AudioScheduledSourceNode, number>()
    for (const [l, mult, to] of layers) {
      const at = t + (l.at ?? 0)
      const end = t + layerEnd(l)
      const share = l.share * under * vary.level // the level draw is a pure gain on every layer
      if (l.src === 'modal') {
        // BL-167: one sine and one gain node per partial; the partial draws are applied before the amplitudes are divided by their sum, so the layer's coherent peak is its share
        const ps = l.partials!
        const w = ps.map(([, level], k) => level * vary.partial(k))
        const total = w.reduce((x, y) => x + y, 0)
        ps.forEach(([hz, , tau], k) => {
          const o = c.createOscillator()
          o.type = 'sine'
          o.frequency.setValueAtTime(hz * mult, at)
          const e = c.createGain()
          e.gain.value = 0
          modalEnvelope({ amp: (share * w[k]!) / total, tau }, l.strikes).forEach(([dt, v], i) => (i === 0 ? e.gain.setValueAtTime(v, at + dt) : e.gain.linearRampToValueAtTime(v, at + dt)))
          o.connect(e)
          e.connect(to)
          sources.push(o)
          nodes.push(e)
        })
        continue
      }
      const e = c.createGain()
      e.gain.value = 0 // a layer that begins later, or between pulses, is silent until its own envelope says otherwise
      let src: AudioScheduledSourceNode
      if (l.src === 'noise') {
        const fl = l.filter!
        const b = c.createBufferSource()
        b.buffer = noise
        const f = c.createBiquadFilter()
        f.type = fl.type
        f.Q.value = fl.Q ?? (fl.type === 'bandpass' ? 1 : 0)
        f.frequency.setValueAtTime(fl.f0 * mult, at)
        if (fl.f1 !== undefined) f.frequency.linearRampToValueAtTime(fl.f1 * mult, end)
        b.connect(f)
        f.connect(e)
        offsets.set(b, seed * (noise!.duration - dur))
        nodes.push(f)
        src = b
      } else {
        const o = c.createOscillator()
        o.type = l.src
        const [f0, f1] = Array.isArray(l.f) ? l.f : [l.f!, l.f!]
        o.frequency.setValueAtTime(f0 * mult, at)
        o.frequency.linearRampToValueAtTime(f1 * mult, end)
        o.connect(e)
        src = o
      }
      if (l.pulses) {
        let from = at
        l.pulses.peaks.forEach((peak, i) => {
          e.gain.setValueAtTime(0, from)
          e.gain.linearRampToValueAtTime(peak * share, from + 0.001)
          e.gain.linearRampToValueAtTime(0, from + l.pulses!.len)
          from += l.pulses!.len + (l.pulses!.gaps[i] ?? 0)
        })
      } else if (l.env) {
        // a first rise shorter than ATTACK is lengthened to it (BL-167)
        l.env.forEach(([dt, v], i) => (i === 0 ? e.gain.setValueAtTime(v * share, at + dt) : e.gain.linearRampToValueAtTime(v * share, at + (i === 1 ? Math.max(dt, l.env![0]![0] + ATTACK) : dt))))
      } else {
        e.gain.setValueAtTime(0, at)
        e.gain.linearRampToValueAtTime(share, at + ATTACK)
        e.gain.linearRampToValueAtTime(0, end)
      }
      e.connect(to)
      sources.push(src)
      nodes.push(e)
    }
    let recorded: { file: string; rate: number } | undefined
    if (rec) {
      const rate = rec.rate * vary.rate
      const g = rec.gain * vary.level
      const ramp = Math.min(RECORDED_RAMP, rec.fade)
      const b = c.createBufferSource()
      b.buffer = buf
      b.playbackRate.value = rate
      const e = c.createGain()
      const t0 = t + rec.delay
      e.gain.setValueAtTime(rec.from > 0 ? 0 : g, t0) // a clip cut in mid-sound rises over ATTACK instead of stepping
      if (rec.from > 0) e.gain.linearRampToValueAtTime(g, t0 + ATTACK)
      e.gain.setValueAtTime(g, t0 + rec.fade - ramp)
      e.gain.linearRampToValueAtTime(0, t0 + rec.fade)
      b.connect(e)
      e.connect(sink)
      offsets.set(b, leadIn(buf!) + rec.from)
      delays.set(b, rec.delay)
      sources.push(b)
      nodes.push(e)
      recorded = { file: rec.file, rate }
    }
    return { dur, src: sources[0]!, extra: sources.slice(1), offsets, delays, recorded, seed, nodes }
  }

  // ---- helpers over the state --------------------------------------------------------------------------------------------------
  const variant = (tick: number, id: number): string => `_00${Math.floor(hash(tick * 7 + id) * 5)}`
  const sample = (group: string, tickN: number, id: number, o: Partial<Spec> = {}): Voice | null => start({ kind: group, file: `audio/kenney/${group}${variant(tickN, id)}.ogg`, ...o })

  const impact = (material: string, ev: SimEvent): void => {
    const pos = ev.pos!
    const id = ev.actorId ?? 0
    if (material === 'metal' || material === 'container') {
      sample('impact_metal_light', ev.tick, id, { pos, gain: 0.8 })
      if (hash(ev.tick * 3 + id) < 0.3) start({ kind: 'ricochet', pos, gain: 0.3, synth: osc('sine', 4200, 2400, 0.25) })
    } else if (material === 'wood') sample('impact_wood_light', ev.tick, id, { pos, gain: 0.8 })
    else if (material === 'concrete') sample('impact_mining', ev.tick, id, { pos, gain: 0.8 })
    else sample('impact_soft_medium', ev.tick, id, { pos, gain: 0.8 })
  }
  /** The material of the box whose face holds a hit position (a render-side lookup), 'ground' when none does. */
  const materialAt = (pos: Vec3): string => {
    for (const b of map?.boxes ?? []) {
      const near = (i: number): boolean => pos[i]! >= b.min[i]! - 0.05 && pos[i]! <= b.max[i]! + 0.05
      if (near(0) && near(1) && near(2)) return b.material
    }
    return 'ground'
  }

  const crack = (ev: SimEvent, shooter: Actor, me: Actor, hits: SimEvent[]): void => {
    if (shooter.team === me.team || !ev.pos) return
    if (hits.some((h) => h.tick === ev.tick && h.actorId === ev.actorId && h.targetId === me.id)) return
    const dir = forwardOf(shooter.aimYaw, shooter.aimPitch)
    const e = eyeOf(me)
    const rel = [e[0] - ev.pos[0], e[1] - ev.pos[1], e[2] - ev.pos[2]]
    const t = rel[0]! * dir[0] + rel[1]! * dir[1] + rel[2]! * dir[2]
    if (t <= 0) return
    const closest: Vec3 = [ev.pos[0] + dir[0] * t, ev.pos[1] + dir[1] * t, ev.pos[2] + dir[2] * t]
    if (dist3(closest, e) > AUDIO.crackRadius) return
    const right: Vec3 = [Math.cos(me.aimYaw), 0, -Math.sin(me.aimYaw)]
    const side = (closest[0] - e[0]) * right[0] + (closest[2] - e[2]) * right[2]
    const v = start({ kind: 'crack', pos: closest, gain: 0.6, synth: burst('highpass', 6000, 2500, 0.05) })
    if (v) v.pan = Math.sign(side)
  }

  const footstep = (a: Actor, tickN: number, hearer: Vec3): void => {
    const s = map ? surfaceAt(map, a.pos) : 'earth'
    // 0.1 m above the feet: a ray ending exactly on the floor box's top counts as a hit, which muffled every step taken on a box
    const pos: Vec3 = [a.pos[0], a.pos[1] + 0.1, a.pos[2]]
    if (dist3(hearer, pos) > AUDIO.footstepRange) return
    const sp = Math.hypot(a.vel[0], a.vel[2])
    const gain = Math.min(1, 0.4 + sp / 12)
    if (s === 'water') return void start({ kind: 'splash', pos, gain: 0.5, synth: burst('lowpass', 2500, 400, 0.25) })
    const group = s === 'metal' ? 'impact_metal_light' : s === 'earth' ? 'footstep_grass' : s === 'wood' ? 'footstep_wood' : 'footstep_concrete'
    // the Kenney clips are not in the repo yet: without its clip a step is synthesised, never silent
    if (buffer(`audio/kenney/${group}${variant(tickN, a.id)}.ogg`)) sample(group, tickN, a.id, { pos, gain, rate: s === 'metal' ? 0.7 : 1, highpass: s === 'earth' ? 800 : undefined })
    else {
      const t = STEP_SYNTH[s]
      const f = 0.85 + 0.3 * hash(tickN * 7 + a.id) // no two steps quite alike
      start({ kind: group, pos, gain, synth: burst(t.type, t.from * f, t.to * f, t.seconds, t.peak) })
    }
  }

  const loops = (): void => {
    const c = ctx!
    const gr = g!
    if (!wind) {
      wind = true
      gr.running.add('wind')
      const w = c.createBufferSource()
      w.buffer = noise
      w.loop = true
      const f = c.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = 400
      const lfo = c.createOscillator()
      lfo.frequency.value = 0.1
      const lg = c.createGain()
      lg.gain.value = 0.03
      const out = c.createGain()
      out.gain.value = 0.06
      lfo.connect(lg)
      lg.connect(out.gain)
      w.connect(f)
      f.connect(out)
      out.connect(gr.play)
      w.start()
      lfo.start()
      if (map?.id === 'longshore') {
        const s = c.createBufferSource()
        s.buffer = noise
        s.loop = true
        const sf = c.createBiquadFilter()
        sf.type = 'bandpass'
        sf.frequency.value = 450
        sea = gr.sea = c.createGain()
        sea.gain.value = 0
        // B3 (review 2): the swell is its own stage (1 plus or minus 0.08) before the distance gain `sea`, so the distance gain is the true output and 0 is silence
        const swell = c.createGain()
        swell.gain.value = 1
        const sl = c.createOscillator()
        sl.frequency.value = 0.1
        const slg = c.createGain()
        slg.gain.value = 0.08
        sl.connect(slg)
        slg.connect(swell.gain)
        s.connect(sf)
        sf.connect(swell)
        swell.connect(sea)
        sea.connect(gr.play)
        s.start()
        sl.start()
        gr.running.add('sea')
      }
      nextThump = base() + thumpDelay(0)
    }
    if (sea && map) sea.gain.value = seaGain(lastPos.eye[0] - map.bounds.min[0])
    if (base() >= nextThump && buffers.size > 0) {
      thumps++
      nextThump = base() + thumpDelay(thumps)
      start({ kind: 'thump', file: 'blast_far', gain: db(AUDIO.ambience.thumpDb) })
    }
  }

  const heartbeat = (me: Actor): void => {
    const c = ctx!
    const low = me.alive && me.hp < HEALTH_BAR.lowHp
    if (low && !heart) {
      const b = c.createBuffer(1, Math.floor(c.sampleRate * 0.9), c.sampleRate)
      const d = b.getChannelData(0)
      for (const t0 of [0, 0.22]) for (let i = 0; i < c.sampleRate * 0.12; i++) d[Math.floor(t0 * c.sampleRate) + i] += Math.sin((2 * Math.PI * 55 * i) / c.sampleRate) * Math.exp(-i / (c.sampleRate * 0.03)) * 0.9
      const src = c.createBufferSource()
      src.buffer = b
      src.loop = true
      const gain = c.createGain()
      gain.gain.value = 0.8
      src.connect(gain)
      gain.connect(g!.play)
      src.start()
      heart = { src, gain }
      g!.running.add('heartbeat')
      api.voices.push({ kind: 'heartbeat', rate: 1, gain: 0.8, at: base(), end: Infinity, dist: 0, pos: null, lowpass: null, send: 0, hrtf: false, pan: 0, cancelled: false, bus: 'play', src, extra: [] })
    } else if (!low && heart) {
      heart.src.stop()
      heart = null
      g!.running.delete('heartbeat')
    }
  }

  /**
   * Stops the live reload cue voices of an actor (a switch, its death, a dropped queue), or of everyone when the phase leaves `live` (the sim stands still then, so they would play into
   * the muted bus). A stop is a 10 ms fade of the voice's own gain and a timed stop of every source (no click, BL-157).
   */
  const cancelPending = (actorId?: number): void => {
    const now = base()
    for (let i = pending.length - 1; i >= 0; i--) {
      const { actorId: id, v } = pending[i]!
      if (actorId !== undefined && id !== actorId) continue
      v.cancelled = true
      const out = voiceOut.get(v)
      if (out) {
        out.gain.setValueAtTime(out.gain.value, now)
        out.gain.linearRampToValueAtTime(0, now + AUDIO.reload.cancelFade)
      }
      for (const n of [v.src, ...v.extra]) n?.stop(now + AUDIO.reload.cancelFade) // (a voice still in its look-ahead ends at its own start: the Web Audio rule for a stop before the start)
      pending.splice(i, 1)
      const a = active.indexOf(v)
      if (a >= 0) active.splice(a, 1) // it is silent within 10 ms: its slot is free
    }
  }

  /** One actor's reload in progress (BL-157): the cues still to start. `sched` holds the context time each started cue was scheduled for (-Infinity: dropped or never heard), so a pause can rewind `next`. */
  interface Queue {
    weapon: string
    cls: GunClass
    T: number
    N: number
    mag0: number
    shell: boolean // a per-shell gun: `next` counts the two cues of the current cycle `k`
    cues: ReturnType<typeof cuesFor>
    next: number
    sched: number[]
    k: number
  }
  const queues = new Map<number, Queue>()
  /** BL-164: the player's shot cycle in progress: the cues of `BOLT.cues[gun]` still to start; `sched` is the context time each started cue was scheduled for (-Infinity: dropped), so a pause can rewind `next`. */
  interface BoltQueue {
    gun: string
    cls: GunClass
    tick0: number
    next: number
    sched: number[]
  }
  let boltQueue: BoltQueue | null = null
  const dropBolt = (actorId: number): void => {
    boltQueue = null
    cancelPending(actorId)
  }
  /** Starts every bolt cue inside the look-ahead of the cycle's progress in the state (a pause keeps the queue, as the reload's), and closes the queue (BL-164 path 5). */
  const runBolt = (state: SimState): void => {
    const q = boltQueue
    if (!q) return
    const me = state.player
    const s = state.tick - q.tick0
    const cues = BOLT.cues[q.gun]!
    while (q.next < cues.length) {
      const cue = cues[q.next]!
      const ahead = cue.start - s / 60
      if (ahead > AUDIO.reload.lookAhead) break
      if (ahead < -AUDIO.reload.overdue) q.sched[q.next] = -Infinity // late (a frame hitch): dropped without a sound
      else {
        const seed = hash(state.tick * 7 + me.id + q.next)
        const v = start({ kind: cue.kind, pos: me.pos as Vec3, delay: Math.max(0, ahead + cueVariation(seed).timing), gain: AUDIO.reload.baseGain * CUE_TONE[q.cls].gain, synth: synthCue(cue.kind as CueName, q.cls, seed), owner: me.id, priority: true })
        q.sched[q.next] = v ? v.at : -Infinity
      }
      q.next++
    }
    // every cue has begun sounding (or the window is over): the queue ends; a cue already sounding is not cut
    if (s >= boltWindow(q.gun) || (q.next >= cues.length && q.sched[cues.length - 1]! <= base())) boltQueue = null
  }
  /** A fresh queue for the reload of `weapon` that actor `a` is in: a start event opens it, and so does the state of a reload whose event was missed. */
  const newQueue = (weapon: string, a: Actor): Queue => {
    const row = GUNS[weapon]!
    const cls = gunClassOf(weapon)
    const shell = row.pellets !== undefined
    return { weapon, cls, T: row.reload, N: ticks(row.reload), mag0: a.mag, shell, cues: shell ? [] : cuesFor(cls, a.mag === 0), next: 0, sched: [], k: 0 }
  }
  /** Ends the queue and stops its live voices. */
  const dropQueue = (actorId: number): void => {
    queues.delete(actorId)
    cancelPending(actorId)
  }
  /** Starts the voice of one cue (the player hears every cue, another actor only loud cues within 25 m of the listener now); returns the time it is scheduled for, -Infinity when none is. */
  const scheduleCue = (state: SimState, q: Queue, a: Actor, cue: ReturnType<typeof cuesFor>[number], index: number, ahead: number): number => {
    if (ahead < -AUDIO.reload.overdue) return -Infinity // late (a frame hitch, a background tab): dropped without a sound
    const mine = a.id === state.player.id
    if (!mine && (!cue.loud || dist3(lastPos.eye, a.pos) > AUDIO.reload.range)) return -Infinity
    const seed = hash(state.tick * 7 + a.id + index)
    const v = start({ kind: cue.kind, pos: a.pos as Vec3, delay: Math.max(0, ahead + cueVariation(seed).timing), gain: AUDIO.reload.baseGain * CUE_TONE[q.cls].gain * (cue.gain ?? 1), synth: synthCue(cue.kind, q.cls, seed), owner: a.id, priority: mine })
    return v ? v.at : -Infinity
  }
  /** Starts every cue that is within the look-ahead, from the progress the actor's own state gives (the same `u` the picture reads, so a pause cannot desynchronise them). */
  const runQueues = (state: SimState): void => {
    for (const [id, q] of queues) {
      const a = actorOf(state, id)!
      if (!a.reloading) continue // the sim ended it in this frame's ticks (a switch, a death): the next frame's early pass closes the queue, no stray cue starts
      let list: readonly ReturnType<typeof cuesFor>[number][] = q.cues
      if (q.shell) {
        const k = Math.max(0, a.mag - q.mag0)
        if (k !== q.k) [q.k, q.next, q.sched] = [k, 0, []] // the counter of the cue of this cycle restarts with each shell
        list = shellCues(k)
      }
      const phase = Math.min(1, Math.max(0, 1 - a.reloadTicks / q.N))
      while (q.next < list.length) {
        const ahead = (list[q.next]!.at - phase) * q.T
        if (ahead > AUDIO.reload.lookAhead) break
        q.sched[q.next] = scheduleCue(state, q, a, list[q.next]!, q.next, ahead)
        q.next++
      }
    }
  }
  /** A pause: the cues that had a voice scheduled but not yet sounding start again on return (their voices are stopped with the rest). */
  const rewindQueues = (): void => {
    const now = base()
    for (const q of boltQueue ? [...queues.values(), boltQueue] : queues.values()) {
      const i = q.sched.findIndex((t) => t > now)
      if (i >= 0) [q.next, q.sched.length] = [i, i]
    }
  }

  const onEvent = (ev: SimEvent, state: SimState, hits: SimEvent[]): void => {
    const me = state.player
    const shooter = actorOf(state, ev.actorId)
    switch (ev.type) {
      case 'shot': {
        if (!ev.pos || !shooter) return
        const ownBolt = shooter.id === me.id && isBoltGun(ev.weapon ?? null) && boltFxActive() // BL-164: the player's own bolt shot has the cycle's cues and its casing's tink, not the recorded clip
        if (ownBolt && me.alive && me.weapon === ev.weapon) { // a shot in the frame of a death or a switch opens no queue (the clip stays suppressed)
          if (boltQueue) dropBolt(me.id) // a second shot after a sprint replaces the queue (path 7)
          boltQueue = { gun: ev.weapon!, cls: gunClassOf(ev.weapon ?? null), tick0: ev.tick, next: 0, sched: [] }
        }
        if (GUNS[ev.weapon ?? '']?.pellets !== undefined) dropQueue(ev.actorId!) // only the interrupting shot of a per-shell gun ends its reload sounds; any other gun's reload sounds (the bolt tail of an AK reload) play on (review 2 R2)
        const cls = gunClassOf(ev.weapon ?? null)
        const row = SHOT_SOUND[cls]
        const d = dist3(lastPos.eye, ev.pos)
        const far = d >= AUDIO.distant.from
        const lowpass = ev.suppressed ? AUDIO.suppressed.hz : far ? Math.max(AUDIO.distant.minHz, AUDIO.distant.hz - (d - AUDIO.distant.from) * AUDIO.distant.hzPerMetre) : undefined
        const gain = row.gain * (ev.suppressed ? db(AUDIO.suppressed.db) : 1)
        if (row.file) start({ kind: 'shot', file: row.file, pos: ev.pos, rate: row.rate, gain, lowpass })
        else kinds.whoosh(ev.pos)
        if (!far) kinds.body(ev.pos)
        if (ev.suppressed) kinds.click(ev.pos)
        if (!ownBolt && (shooter.id === me.id || d <= AUDIO.casing.range)) start({ kind: 'casing', file: 'casing', pos: [shooter.pos[0], shooter.pos[1] + 0.1, shooter.pos[2]], rate: CASING_RATE[cls], delay: AUDIO.casing.delay, gain: 0.5 })
        crack(ev, shooter, me, hits)
        return
      }
      case 'hit': {
        if (!ev.pos) return
        if (ev.targetId === undefined) return impact(materialAt(ev.pos), ev)
        if (ev.targetId === me.id) {
          // F6: a blast that hurts the player is a hurt too; F2: the pellets of one shot (one tick, one shooter) are one hurt sound
          const key = `${ev.tick}:${ev.actorId}`
          if (!hurtKeys.has(key)) {
            hurtKeys.add(key)
            start({ kind: 'hurt', file: 'audio/kenney/impact_punch_medium' + variant(ev.tick, ev.actorId ?? 0) + '.ogg', gain: 0.9, lowpass: 1200 })
          }
          return
        }
        if (!ev.zone) return // a blast hit on someone else: the explosion row sounds it
        // B1 (review 2): the pellets of one shot are one hitmarker tick and one impact per target
        const tickKey = `tick:${ev.tick}:${ev.actorId}`
        if (ev.actorId === me.id && !hurtKeys.has(tickKey)) {
          hurtKeys.add(tickKey)
          tick(undefined, 'play', 0.4)
        }
        const impactKey = `impact:${ev.tick}:${ev.actorId}:${ev.targetId}`
        if (hurtKeys.has(impactKey)) return
        hurtKeys.add(impactKey)
        sample(ev.zone === 'head' ? 'impact_plate_light' : 'impact_punch_medium', ev.tick, ev.actorId ?? 0, { pos: ev.pos, gain: 0.8 })
        return
      }
      case 'kill':
        if (ev.actorId === me.id && ev.targetId !== me.id) {
          start({ kind: 'kill', gain: 0.4, synth: osc('sine', 1500, 1500, 0.1) })
          start({ kind: 'kill', gain: 0.4, delay: 0.1, synth: osc('sine', 900, 900, 0.14) })
        }
        return
      case 'explosion': {
        if (!ev.pos) return
        // BL-55 rule 7 (d): a big blast (a frag) is heard up to `BIG_BLAST.hear` at gain 1.0 with NO travel delay (the voices carry no position, so no distance delay,
        // fall-off or wall muffling) and rings a listener inside its damage radius; one beyond `hear` hears nothing. The Petrel (7 m) is as it was.
        const big = ev.weapon === 'frag' && (ev.radius ?? 0) >= BIG_BLAST.radius
        if (ev.weapon !== 'petrel' && !big) return
        const d = dist3(lastPos.eye, ev.pos)
        if (big && d >= BIG_BLAST.hear) return
        const at = big ? undefined : ev.pos
        start({ kind: 'blast', file: d >= AUDIO.blast.far ? 'blast_far' : 'blast_near', pos: at, gain: 1 })
        start({ kind: 'boom', pos: at, gain: 0.9, synth: osc('sine', 60, 40, 0.8) })
        start({ kind: 'debris', pos: at, delay: 0.1, gain: 0.3, synth: burst('highpass', 5000, 3000, 0.5) })
        if (big ? d < ev.radius! : d <= AUDIO.blast.ring) {
          start({ kind: 'ringing', gain: 0.15, synth: osc('sine', 4000, 4000, AUDIO.blast.ringSec) })
          const t = base()
          g!.masterLp.frequency.setValueAtTime(1000, t)
          g!.masterLp.frequency.linearRampToValueAtTime(22000, t + AUDIO.blast.lowpassSec)
        }
        return
      }
      case 'animal_hit': // BL-140 rule 12: the "hit on a soldier" row at the hit and a short grunt (110 Hz sawtooth through a 600 Hz low-pass, 0.15 s, gain 0.5), built with the synth helpers
        if (!ev.pos) return
        sample('impact_punch_medium', ev.tick, ev.targetId ?? 0, { pos: ev.pos, gain: 0.8 })
        start({ kind: 'grunt', pos: ev.pos, gain: 0.5, lowpass: 600, synth: osc('sawtooth', 110, 110, 0.15) })
        return
      case 'animal_down': // a lower, longer grunt (80 Hz, 0.3 s); `animal_up` is silent
        if (ev.pos) start({ kind: 'grunt', pos: ev.pos, gain: 0.5, lowpass: 600, synth: osc('sawtooth', 80, 80, 0.3) })
        return
      case 'scratch': // BL-148 rule 10: the Raker's scratch plays the "hit on a soldier" voice at its position
        if (ev.pos) sample('impact_punch_medium', ev.tick, ev.targetId ?? 0, { pos: ev.pos, gain: 0.8 })
        return
      case 'reload': {
        if (!ev.actorId || !shooter) return
        const row = GUNS[ev.weapon ?? '']
        if (!row) return
        if (ev.done) {
          // BL-157: `done` closes the queue (no later cue) and lets the sounding voices, the last cloth included, finish; the click follows the 25 m rule for another actor
          queues.delete(ev.actorId)
          if (shooter.id === me.id || dist3(lastPos.eye, shooter.pos) <= AUDIO.reload.range) kinds.click(shooter.pos as Vec3)
          return
        }
        // the start event opens the queue (it replaces the actor's old one); the cues start lazily from `runQueues`, as the reload's progress in the state reaches them
        if (ev.actorId === me.id) dropBolt(me.id) // path 1: before the reload's own queue opens, so its cues are not cancelled; also after the queue closed, so a bolt_lock still sounding is cut
        if (queues.has(ev.actorId)) dropQueue(ev.actorId)
        queues.set(ev.actorId, newQueue(ev.weapon!, shooter))
        return
      }
      case 'pickup': // BL-132, BL-112: the magazine-seated sound at the crate, only for the player's pickup
        if (ev.actorId === me.id && ev.pos) start({ kind: 'pickup', file: 'mag_in', pos: ev.pos, rate: 1.0, gain: 0.8 })
        return
      case 'gun_pickup': // BL-208: the player's take drops the old gun's queued bolt cues and sounds as a crate does; a bot's take is silent
        if (ev.actorId !== me.id || !ev.pos) return
        dropBolt(me.id)
        start({ kind: 'pickup', file: 'mag_in', pos: ev.pos, rate: 1.0, gain: 0.8 })
        return
      case 'refill': // BL-133: the free refill of the player's dry gun reuses the pickup sound, heard at the player (the event has no position)
        if (ev.actorId === me.id) start({ kind: 'pickup', file: 'mag_in', pos: me.pos, rate: 1.0, gain: 0.8 })
        return
      case 'spawn':
        if (ev.actorId === me.id) start({ kind: 'spawn', gain: 0.3, synth: osc('sine', 500, 900, 0.18) })
        return
      case 'capture':
        start({ kind: 'capture', gain: 0.3, synth: osc('triangle', 660, 880, 0.3) })
        return
      case 'streak':
        start({ kind: 'streak', gain: 0.3, synth: osc('triangle', 440, 1320, 0.4) })
        return
      default:
    }
  }

  const update = (state: SimState, events: SimEvent[], dtSec = 1 / 60, watch: number | null = null): void => {
    if (!AUDIO.enabled || !g || !ctx) return
    const me = state.player
    const gr = g
    const c = ctx
    if (!decoded || (c.state !== undefined && c.state !== 'running')) { // B6 (review 2): a suspended clock would queue every voice for the instant of the resume
      api.skipped += events.filter((e) => e.type === 'shot' || e.type === 'explosion' || e.type === 'hit').length
      return
    }
    gr.master.gain.value = settings.volume / 100
    const ear = state.bots.find((b) => b.id === watch) ?? me
    lastPos.eye = eyeOf(ear)
    const l = c.listener
    const f = forwardOf(ear.aimYaw, ear.aimPitch)
    l.positionX.value = lastPos.eye[0]
    l.positionY.value = lastPos.eye[1]
    l.positionZ.value = lastPos.eye[2]
    l.forwardX.value = f[0]
    l.forwardY.value = f[1]
    l.forwardZ.value = f[2]
    l.upX.value = 0
    l.upY.value = 1
    l.upZ.value = 0
    const inside = !!map?.buildings?.some((b) => lastPos.eye[0] >= b.x0 && lastPos.eye[0] <= b.x1 && lastPos.eye[2] >= b.z0 && lastPos.eye[2] <= b.z1 && lastPos.eye[1] < b.roofY)
    if (inside !== sendIn && convolver) {
      sendIn = inside
      convolver.buffer = inside ? irIn : irOut
      gr.reverbSeconds = inside ? AUDIO.reverb.inside : AUDIO.reverb.outside
    }
    // the phase gate: only `live` is heard in play; leaving it fades the bus out within 0.1 s
    const live = state.phase === 'live'
    if (live !== lastLive) {
      const t = base()
      gr.play.gain.setValueAtTime(live ? 0 : 1, t)
      gr.play.gain.linearRampToValueAtTime(live ? 1 : 0, t + (live ? 0 : AUDIO.fadeOut))
      lastLive = live
      if (!live) {
        rewindQueues()
        cancelPending()
      }
    }
    for (const ev of events) if (ev.type === 'match_end') start({ kind: 'match_end', bus: 'ui', gain: 0.4, synth: osc('triangle', 440, 220, 0.8) })
    if (live) {
      const hits = events.filter((e) => e.type === 'hit')
      hurtKeys.clear()
      // BL-157: the cancel detection runs BEFORE the events, so an actor that switched and started a new reload in one frame keeps the new queue
      if (state.tick < lastTick) {
        queues.clear() // a new match
        boltQueue = null // path 6: no stray cue when the tick catches up
        cancelPending()
      }
      lastTick = state.tick
      const actors = [me, ...state.bots]
      for (const a of actors) {
        const st = prev.get(a.id) ?? { phase: 0, steps: 0, grounded: a.grounded, slot: a.slot, alive: a.alive }
        if (a.slot !== st.slot || (st.alive && !a.alive)) dropQueue(a.id) // a switch or a death ends the reload, finishing voices included
        st.slot = a.slot
        st.alive = a.alive
        prev.set(a.id, st)
      }
      let done: Set<number | undefined> | null = null // the actors whose reload finished in this frame, built when a queue needs it
      for (const [id, q] of queues) {
        const a = actorOf(state, id)
        if (!a || a.weapon !== q.weapon) dropQueue(id)
        else if (!a.reloading) {
          done ??= new Set(events.filter((e) => e.type === 'reload' && e.done).map((e) => e.actorId))
          if (done.has(id)) queues.delete(id) // finished: no later cue, the sounding ones play out
          else dropQueue(id) // cancelled by anything else
        }
      }
      // a reload whose start event was missed (a suspended context, a frame that was not live) still gets its sounds, from the state
      for (const a of actors) if (a.reloading && a.alive && a.weapon && !queues.has(a.id)) queues.set(a.id, newQueue(a.weapon, a))
      if (boltQueue && (me.weapon !== boltQueue.gun || !me.alive)) dropBolt(me.id) // paths 2 and 3: a switch, a death
      for (const ev of events) onEvent(ev, state, hits)
      runQueues(state)
      runBolt(state)
      // BL-55 rule 11 (f): one tick per frame at most, for the lowest mark crossed from above; a press (150) and the blast (0) make none
      const fuseLeft = fuseCountdown(state)?.left ?? null
      if (fuseLeft !== null) {
        const crossed = FUSE_TICK.marks.filter((m) => fuseLeft <= m && m < (fuseSeen ?? 150))
        if (crossed.length) {
          const t = Math.min(...crossed) > FUSE_TICK.highFrom ? FUSE_TICK.low : FUSE_TICK.high
          start({ kind: 'fuse', bus: 'play', gain: t.gain, synth: osc('sine', t.hz, t.hz, FUSE_TICK.seconds) })
        }
      }
      fuseSeen = fuseLeft
      // render-side detection (the BL-69 amendment): footsteps from the swing phase, landing, weapon switch, the heartbeat
      for (const a of actors) {
        const st = prev.get(a.id) ?? { phase: 0, steps: 0, grounded: a.grounded, slot: a.slot, alive: a.alive }
        const speed = Math.hypot(a.vel[0], a.vel[2])
        const crouched = a.stance === 'crouch' || a.stance === 'slide'
        const walking = a.alive && a.grounded && speed >= 0.5 && (a.id === me.id || !crouched)
        if (walking) st.phase += (speed / stride(speed)) * dtSec
        const steps = Math.floor(2 * st.phase + 1e-9)
        if (walking && steps > st.steps) footstep(a, state.tick, lastPos.eye)
        st.steps = steps
        if (a.alive && a.grounded && !st.grounded && dist3(lastPos.eye, a.pos) <= AUDIO.footstepRange) {
          footstep(a, state.tick, lastPos.eye)
          start({ kind: 'land', pos: a.pos as Vec3, gain: 0.5, synth: osc('sine', 90, 40, 0.12) })
        }
        st.grounded = a.grounded
        prev.set(a.id, st)
      }
      if (lastSlot >= 0 && me.slot !== lastSlot) {
        start({ kind: 'switch', gain: 0.3, synth: burst('bandpass', 2000, 800, 0.12) })
        kinds.click()
      }
      lastSlot = me.slot
      heartbeat(me)
      loops()
    } else {
      lastSlot = me.slot
    }
  }

  const casingTink = (pos: Vec3, cls: GunClass, spin: number): void => {
    if (!AUDIO.enabled || !g || !ctx) return
    if (!decoded || (ctx.state !== undefined && ctx.state !== 'running')) return // the guard of update(): never queue a voice on a suspended clock
    // a world sound: priority, and NO owner, so no per-actor cancel and no pause cancel touches it (BL-164)
    start({ kind: 'casing_tink', pos, gain: AUDIO.reload.baseGain * CUE_TONE[cls].gain * 0.7, synth: synthCue(CASING_TINK, cls, hash(spin + 4)), priority: true })
  }

  const uiTick = (): void => {
    if (AUDIO.enabled && g && ctx) tick(undefined, 'ui', 0.3)
  }

  return {
    preload,
    startAudio,
    update,
    uiTick,
    casingTink,
    get skipped() {
      return api.skipped
    },
    set skipped(n: number) {
      api.skipped = n
    },
    voices: api.voices,
    get graph() {
      return g
    },
    soundStatus(): SoundStatus {
      if (settings.volume <= 0) return 'muted'
      if (!g || !ctx) return 'starting'
      if (ctx.state !== undefined && ctx.state !== 'running') return 'blocked'
      return decoded ? 'on' : 'starting'
    },
    get ctx() {
      return ctx
    },
    get decoded() {
      return decoded
    },
  }
}
