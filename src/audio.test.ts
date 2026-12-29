import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUDIO, AUDIO_URLS, CUE_RECORDED, FUSE_TICK, RECORDED_RAMP, SHOT_SOUND, SYNTH_UNDER, VARIATION, createAudio, cueVariation, leadIn, seaGain, startPoint, strokes, thumpDelay, type Audio, type CueRow, type Slice, type Voice } from './audio'
import { createGame, debugState, startMatch, stepTicks, takeEvents } from './game'
import { longshore } from './map/longshore'
import type { MapData } from './map/map'
import { saltworks } from './map/saltworks'
import { type GunClass, gunClassOf } from './render/guns'
import { BOLT_FX, boltFxActive } from './render/boltcycle'
import { FX } from './render/fxflag'
import { hash } from './render/look'
import { MOTION } from './render/motion'
import { cuesFor, shellCues } from './render/reload'
import { ATTACK, CASING_TINK, CLASS_EXTRA, CUE_RECIPES, CUE_TONE, MODAL_TAIL, type Layer, type Recipe, layerEnd, modalEnvelope, recipeDur } from './reloadcues'
import { DEFAULT_SETTINGS, type Settings } from './settings'
import { BOLT, boltWindow } from './sim/bolt'
import { type Actor, type Phase, type SimEvent, type SimState, createActor, createState, equip } from './sim/state'
import { GUNS, HEALTH_BAR, ticks } from './sim/tuning'
import { arena } from './testing/helpers'

// ---- a fake AudioContext: records what the module asks for ---------------------------------------------------------------------
class Param {
  value = 0
  calls: [string, number, number][] = []
  setValueAtTime(v: number, t: number): void {
    this.value = v
    this.calls.push(['set', v, t])
  }
  linearRampToValueAtTime(v: number, t: number): void {
    this.value = v
    this.calls.push(['ramp', v, t])
  }
}
class FakeNode {
  to: FakeNode[] = []
  wired: FakeNode[] = [] // every link ever made: `disconnect` empties `to`, the tests that read the graph of a finished voice read this
  connect(n: FakeNode): FakeNode {
    this.to.push(n)
    this.wired.push(n)
    return n
  }
  disconnect(): void {
    this.to = []
  }
}
class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null
  offset: number | undefined
  loop = false
  playbackRate = new Param()
  frequency = new Param()
  type = ''
  startedAt: number | null = null
  stopped = false
  stopAt: number | undefined // the last timed stop
  stops: (number | undefined)[] = [] // every stop call: a source is stopped once, then a cancel may move it
  onended: (() => void) | null = null
  start(when = 0, offset?: number): void {
    if (this.startedAt !== null) throw new Error('InvalidStateError: cannot call start more than once')
    this.startedAt = when
    this.offset = offset
  }
  stop(when?: number): void {
    if (this.startedAt === null) throw new Error('InvalidStateError: cannot call stop without calling start first')
    this.stops.push(when)
    if (when === undefined) this.stopped = true
    else this.stopAt = when
  }
}
interface Fake {
  currentTime: number
  sampleRate: number
  destination: FakeNode
  listener: Record<string, Param>
  resumed: number
  suspended: number
  decoded: number
  made: { gains: (FakeNode & { gain: Param })[]; panners: (FakeNode & { panningModel: string; positionX: Param })[]; sources: FakeSource[]; filters: (FakeNode & { type: string; frequency: Param; Q: Param })[]; buffers: { duration: number }[]; convolvers: (FakeNode & { buffer: { duration: number } | null })[]; compressors: (FakeNode & Record<'threshold' | 'knee' | 'ratio' | 'attack' | 'release', Param>)[] }
  [k: string]: unknown
}
/** A decoded file: 1 s at 8 kHz, loud from the first sample, or silent for the first `quiet` seconds. */
const loudBuffer = (quiet = 0, seconds = 1) => {
  const data = new Float32Array(8000 * seconds).fill(0.5)
  data.fill(0, 0, Math.round(quiet * 8000))
  return { duration: seconds, sampleRate: 8000, numberOfChannels: 1, getChannelData: () => data }
}
function makeCtx(decodeFails = false): Fake & AudioContext {
  const made: Fake['made'] = { gains: [], panners: [], sources: [], filters: [], buffers: [], convolvers: [], compressors: [] }
  const listener: Record<string, Param> = {}
  for (const k of ['positionX', 'positionY', 'positionZ', 'forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ']) listener[k] = new Param()
  const ctx = {
    currentTime: 0,
    sampleRate: 8000,
    destination: new FakeNode(),
    listener,
    made,
    resumed: 0,
    suspended: 0,
    decoded: 0,
    state: 'running',
    resume() {
      ctx.resumed++
      return Promise.resolve()
    },
    suspend() {
      ctx.suspended++
      return Promise.resolve()
    },
    decodeAudioData(_b: ArrayBuffer) {
      ctx.decoded++
      return decodeFails ? Promise.reject(new Error('bad')) : Promise.resolve(loudBuffer())
    },
    createDynamicsCompressor() {
      const n = Object.assign(new FakeNode(), { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() })
      made.compressors.push(n)
      return n
    },
    createGain() {
      const n = Object.assign(new FakeNode(), { gain: new Param() })
      n.gain.value = 1
      made.gains.push(n)
      return n
    },
    createPanner() {
      const n = Object.assign(new FakeNode(), { panningModel: 'equalpower', positionX: new Param(), positionY: new Param(), positionZ: new Param(), distanceModel: '', refDistance: 0, rolloffFactor: 0 })
      made.panners.push(n)
      return n
    },
    createBiquadFilter() {
      const n = Object.assign(new FakeNode(), { type: '', frequency: new Param(), Q: new Param() })
      made.filters.push(n)
      return n
    },
    createConvolver() {
      const n = Object.assign(new FakeNode(), { buffer: null as { duration: number } | null })
      made.convolvers.push(n)
      return n
    },
    createBufferSource() {
      const s = new FakeSource()
      made.sources.push(s)
      return s
    },
    createOscillator() {
      const s = new FakeSource()
      made.sources.push(s)
      return s
    },
    createBuffer(ch: number, len: number, sr: number) {
      const b = { duration: len / sr, getChannelData: () => new Float32Array(len), channels: ch }
      made.buffers.push(b)
      return b
    },
  }
  return ctx as unknown as Fake & AudioContext
}

const loaderOk = (urls: string[] = []) => (u: string): Promise<ArrayBuffer> => {
  urls.push(u)
  return Promise.resolve(new ArrayBuffer(8))
}
/** A started audio on `map`, decoded, with every file present (a 1 s buffer each). */
async function boot(map: MapData = arena(), settings: Settings = { ...DEFAULT_SETTINGS }) {
  const ctx = makeCtx()
  const audio = createAudio({ ctx, loader: loaderOk(), map, settings })
  await audio.startAudio()
  return { ctx, audio }
}
const world = (map: MapData = arena(), phase: Phase = 'live'): SimState => {
  const s = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 }, phase)
  s.player.pos = [50, 0, 50]
  return s
}
const bot = (s: SimState, id: number, pos: [number, number, number], team: 'A' | 'B' = 'B', weapon = 'kestrel'): Actor => {
  const a = createActor(id, team, pos, 0)
  equip(a, weapon, 'p10')
  s.bots.push(a)
  return a
}
const shot = (o: Partial<SimEvent> = {}): SimEvent => ({ type: 'shot', tick: 1, actorId: 2, pos: [50, 1.65, 10], weapon: 'kestrel', suppressed: false, ...o })
it('a spectator hears from the watched teammate, not from his own body (BL-217)', async () => {
  const { ctx, audio } = await boot()
  const s = world()
  bot(s, 2, [10, 0, 20], 'A')
  audio.update(s, [], 1 / 60, 2)
  expect([ctx.listener.positionX.value, ctx.listener.positionZ.value]).toEqual([10, 20])
  audio.update(s, [])
  expect([ctx.listener.positionX.value, ctx.listener.positionZ.value]).toEqual([50, 50])
})
const voicesOf = (a: Audio, kind: string): Voice[] => a.voices.filter((v) => v.kind === kind)
const stopped = (v: Voice): boolean => (v.src as unknown as FakeSource).stopped
const activeVoices = (a: Audio, now: number): Voice[] => a.voices.filter((v) => v.end > now && !stopped(v) && !v.cancelled && v.pos !== null)

// ---- reload helpers (BL-153, BL-156, BL-157): the sim's side of a reload, one tick and one audio frame at a time ---------------------------
const asSrc = (n: unknown): FakeSource => n as FakeSource
/** A voice of a reload cue: its kind is one of the 28 recipes. */
const isCue = (v: Voice): boolean => v.kind in CUE_RECIPES
const cuesOf = (a: Audio): Voice[] => a.voices.filter(isCue)
/** The gain node the layer of a source ends in: an oscillator goes straight to it, a noise layer through its filter (`wired` keeps every link made, after `disconnect` too). */
const layerGain = (n: FakeSource): FakeNode & { gain: Param } => {
  let x: FakeNode = n
  while (!('gain' in x)) x = x.wired[0]!
  return x as FakeNode & { gain: Param }
}
// ---- helpers of the reload-sound build (BL-167, BL-169) ---------------------------------------------------------------------------
type CueName = keyof typeof CUE_RECIPES
/** The recipe a voice was built from: its kind's, or the casing tink's. */
const recipeOf = (v: Voice): Recipe => (v.kind === 'casing_tink' ? CASING_TINK : CUE_RECIPES[v.kind as CueName])
/** The number of sources a layer makes: one, or one a partial for a modal layer. */
const nSrc = (l: Layer): number => (l.src === 'modal' ? l.partials!.length : 1)
/**
 * BL-167: the slice of a voice's sources `[v.src, ...v.extra]` that is recipe layer `i` (one source, or one a partial for a modal layer). The order of the sources is the recipe's layers
 * (a modal layer's partials contiguous, in partial order), then the class extras, then the recorded layer last.
 */
function layerSources(v: Voice, i: number): FakeSource[] {
  const layers = recipeOf(v).layers
  const from = layers.slice(0, i).reduce((n, l) => n + nSrc(l), 0)
  return [v.src, ...v.extra].slice(from, from + nSrc(layers[i]!)).map(asSrc)
}
/**
 * Every synthesised source of a voice with the layer it belongs to and the layer's index: the recipe's layers (a modal layer's partials each), then the class extras (the recorded layer,
 * always last, is left out). Amended 2026-12-20 (reload sounds), BL-167: the tests that picked a layer by its position in `[v.src, ...v.extra]` read this.
 */
function layerPairs(v: Voice, cls: GunClass): { l: Layer; n: FakeSource; i: number }[] {
  const extras = v.kind === 'casing_tink' ? [] : CLASS_EXTRA[cls]?.[v.kind as CueName] ?? []
  const srcs = [v.src, ...v.extra].map(asSrc)
  let at = 0
  return [...recipeOf(v).layers, ...extras].flatMap((l, i) => {
    const out = srcs.slice(at, at + nSrc(l)).map((n) => ({ l, n, i }))
    at += nSrc(l)
    return out
  })
}
/** The number of sources of a cue: the recipe's layers (a modal layer's partials), the class's extras and, with a recorded layer, one more. */
const sourceCount = (cls: GunClass, kind: CueName, recorded: boolean): number => [...CUE_RECIPES[kind].layers, ...(CLASS_EXTRA[cls]?.[kind] ?? [])].reduce((n, l) => n + nSrc(l), 0) + (recorded ? 1 : 0)
/**
 * BL-169 (the exact-call rule): the multipliers of a voice's seed. They are re-derived here by hand from `hash` and the spec's bounds, checked against `cueVariation(seed)` itself, and
 * at least one is not 1, so a test cannot pass on a variation weakened to neutral.
 */
function varied(seed: number) {
  const v = cueVariation(seed)
  const d = (k: number): number => 2 * hash(seed * 1000 + k) - 1
  expect(v.pitch).toBeCloseTo(1 + 0.03 * d(1), 12)
  expect(v.level).toBeCloseTo(10 ** ((1.5 * d(2)) / 20), 12)
  expect(v.rate).toBeCloseTo(1 + 0.03 * d(3), 12)
  expect(v.timing).toBeCloseTo(0.006 * d(4), 12)
  for (let i = 0; i < 6; i++) expect(v.partial(i)).toBeCloseTo(10 ** (d(5 + i) / 20), 12)
  expect([v.pitch, v.level, v.rate].some((x) => x !== 1)).toBe(true)
  return v
}
/** The amplitudes of a modal layer's partials at a seed (BL-167): `level x share x (level_k x p_k) / sum`, written out here a second time. */
function modalAmps(l: Layer, seed: number, under = 1): number[] {
  const V = varied(seed)
  const w = l.partials!.map(([, level], k) => level * V.partial(k))
  const total = w.reduce((a, b) => a + b, 0)
  return w.map((x) => (V.level * l.share * under * x) / total)
}
/** The gain calls a modal partial must make: the points of `modalEnvelope` from `t0`, the first a set and the rest ramps. */
const modalCalls = (amp: number, tau: number, strikes: [number, number][] | undefined, t0: number): [string, number, number][] =>
  modalEnvelope({ amp, tau }, strikes).map(([dt, val], i) => [i === 0 ? 'set' : 'ramp', val, t0 + dt])
/** Equal gain or frequency calls: the same operations, values and times within 1e-9. */
function expectCalls(got: [string, number, number][], want: [string, number, number][], label = ''): void {
  expect(got.length, label).toBe(want.length)
  want.forEach((w, i) => {
    expect(got[i]![0], `${label} call ${i}`).toBe(w[0])
    expect(got[i]![1], `${label} call ${i}`).toBeCloseTo(w[1], 9)
    expect(got[i]![2], `${label} call ${i}`).toBeCloseTo(w[2], 9)
  })
}
/** Runs `fn` with the layers of `recipe` replaced (a recipe is a plain object); the layers come back afterwards. */
async function withLayers<T>(recipe: Recipe, layers: Layer[], fn: () => Promise<T>): Promise<T> {
  const old = recipe.layers
  recipe.layers = layers
  try {
    return await fn()
  } finally {
    recipe.layers = old
  }
}
/** A modal layer of six partials struck twice: a STAND-IN for the tests of the engine's limits (no recipe has six partials; the real recipes are read by their own tests). */
const MODAL6: Layer = { src: 'modal', partials: [[600, 1, 0.03], [980, 0.8, 0.024], [1400, 0.6, 0.018], [2300, 0.5, 0.01], [3100, 0.4, 0.008], [4200, 0.3, 0.006]], strikes: [[0, 1], [0.05, 0.5]], share: 0.4 }
/**
 * BL-167: every layer of a voice starts at gain 0 (the recorded layer too when it starts mid-clip, `from` above 0), reaches its peak no sooner than ATTACK after its start and ends on a
 * ramp to 0, never on a step. Returns the number of layers read and how many of them were recorded layers with a `from` above 0.
 */
function expectNoClick(v: Voice, label: string): { layers: number; midClip: number } {
  let midClip = 0
  const sources = [v.src, ...v.extra]
  sources.forEach((src, i) => {
    const calls = layerGain(asSrc(src)).gain.calls
    const recorded = v.recorded && i === sources.length - 1
    const from = recorded ? asSrc(src).offset! : undefined
    const where = `${label} ${v.kind} source ${i}`
    if (from === undefined || from > 0) {
      expect(calls[0]![0], where).toBe('set')
      expect(calls[0]![1], where).toBe(0)
      const peak = Math.max(...calls.map((c) => c[1]))
      const first = calls.find((c) => c[1] >= peak - 1e-12)!
      expect(first[2] - calls[0]![2], `${where} peak`).toBeGreaterThanOrEqual(ATTACK - 1e-9)
    }
    if (from !== undefined && from > 0) midClip++
    const last = calls[calls.length - 1]!
    expect(last[0], `${where} ends on a ramp`).toBe('ramp')
    expect(last[1], `${where} ends at 0`).toBe(0)
  })
  return { layers: sources.length, midClip }
}

const CLASS_GUN: Record<GunClass, string> = { rifle: 'kestrel', smg: 'hornet', marksman: 'harrier', stamped: 'ak47', pistol: 'p10', heavypistol: 'deagle', sniper: 'longwatch', boltsniper: 'awp', launcher: 'petrel', lmg: 'hailstone', shotgun: 'breaker12' }
/** The most cue voices of one actor alive at once, by class (BL-157, normal frames; informational, no slack). */
const MAX_ALIVE: Record<GunClass, number> = { rifle: 3, smg: 3, marksman: 3, stamped: 3, pistol: 3, heavypistol: 3, sniper: 2, boltsniper: 2, lmg: 2, launcher: 1, shotgun: 1 }
type Harness = { ctx: Fake & AudioContext; audio: Audio }
const fired = new WeakSet<Voice>()
/** What a real context does by itself: a source whose end the clock has passed ends, which removes its voice from the engine's lists. */
function endVoices(audio: Audio, now: number): void {
  for (const v of audio.voices) {
    if (v.end > now || fired.has(v) || !v.src) continue
    fired.add(v)
    asSrc(v.src).onended?.()
  }
}
/** The sim starts a reload: `reloading`, the ticks left and the start event (BL-122). */
function reloadStart(audio: Audio, s: SimState, a: Actor, extra: SimEvent[] = []): void {
  a.reloading = true
  a.reloadTicks = ticks(GUNS[a.weapon!]!.reload)
  audio.update(s, [{ type: 'reload', tick: s.tick, actorId: a.id, weapon: a.weapon!, done: false }, ...extra], 1 / 60)
}
/** One sim tick of the reload (a per-shell gun loads a shell each 0.5 s, the others fill at the end) and one audio frame; true when the reload finished this tick. */
function reloadTick(h: Harness, s: SimState, a: Actor, extra: SimEvent[] = []): boolean {
  const spec = GUNS[a.weapon!]!
  const shell = spec.pellets !== undefined
  s.tick++
  h.ctx.currentTime += 1 / 60
  const events = [...extra]
  let finished = false
  if (a.reloading && --a.reloadTicks <= 0) {
    const take = shell ? Math.min(1, a.reserve[a.slot]!) : Math.min(spec.mag - a.mag, a.reserve[a.slot]!)
    a.mag += take
    a.reserve[a.slot] = a.reserve[a.slot]! - take
    if (shell && a.mag < spec.mag && a.reserve[a.slot]! > 0) a.reloadTicks = ticks(0.5)
    else {
      a.reloading = false
      a.reloadTicks = 0
      finished = true
      events.push({ type: 'reload', tick: s.tick, actorId: a.id, weapon: a.weapon!, done: true })
    }
  }
  h.audio.update(s, events, 1 / 60)
  endVoices(h.audio, h.ctx.currentTime)
  return finished
}
/** Runs the reload to its end; the number of ticks it took. */
function reloadRun(h: Harness, s: SimState, a: Actor): number {
  for (let i = 1; i <= 3000; i++) if (reloadTick(h, s, a)) return i
  throw new Error('the reload never finished')
}
/** The player reloads `gun` from `mag` rounds, start to finish, on a fresh audio. */
async function playerReload(gun: string, mag: number, reserve?: number) {
  const h = await boot()
  const s = world()
  const a = s.player
  equip(a, gun, 'p10')
  a.mag = mag
  if (reserve !== undefined) a.reserve[a.slot] = reserve
  reloadStart(h.audio, s, a)
  const n = reloadRun(h, s, a)
  return { ...h, s, a, n, kinds: (): string[] => cuesOf(h.audio).map((v) => v.kind) }
}
/** The player's reload of `gun`, stopped `after` ticks in. */
async function midReload(gun: string, mag: number, after: number) {
  const h = await boot()
  const s = world()
  const a = s.player
  equip(a, gun, 'p10')
  a.mag = mag
  reloadStart(h.audio, s, a)
  for (let i = 0; i < after; i++) reloadTick(h, s, a)
  return { ...h, s, a }
}
/** Every class's reload by the player, both variants (empty: mag 0; partial: one shell or round gone), played once and shared by the tests that read the voices. */
interface Run { cls: GunClass; gun: string; empty: boolean; h: Harness; voices: Voice[] }
let runsCache: Promise<Run[]> | null = null
const allRuns = (): Promise<Run[]> =>
  (runsCache ??= (async () => {
    const out: Run[] = []
    for (const cls of Object.keys(CLASS_GUN) as GunClass[]) {
      for (const empty of [true, false]) {
        const gun = CLASS_GUN[cls]
        const spec = GUNS[gun]!
        const p = await playerReload(gun, empty ? 0 : Math.max(1, spec.mag - 3))
        out.push({ cls, gun, empty, h: p, voices: cuesOf(p.audio) })
      }
    }
    return out
  })())

/** The slice a row really plays on the fake's buffers (every file present, loud from its first sample): a new recording's `from` and `delay` come from the clip (BL-200). */
const sliceOf = (cls: GunClass, kind: CueName): Slice => {
  const row: CueRow = CUE_RECORDED[kind]![cls]!
  return 'stand' in row ? { ...row.stand, gain: row.gain, ...startPoint(loudBuffer() as unknown as AudioBuffer, row, CUE_RECIPES[kind].hit), file: row.file as Slice['file'] } : row
}
const underOf = (v: Voice): number => (v.recorded ? SYNTH_UNDER : 1)

afterEach(() => {
  AUDIO.enabled = true
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('sound (BL-112)', () => {
  it('no AudioContext exists after import and after createAudio({ loader }) with a stub loader (a spy on the global constructor); with no ctx option, startAudio() creates and resumes one, and the context is never suspended in any phase; with a fake ctx passed, the fake is used', async () => {
    const made: (Fake & AudioContext)[] = []
    class Spy {
      constructor() {
        const c = makeCtx()
        made.push(c)
        return c as unknown as Spy
      }
    }
    vi.stubGlobal('AudioContext', Spy)
    const audio = createAudio({ loader: loaderOk(), map: arena() })
    await audio.preload()
    expect(made).toHaveLength(0)
    await audio.startAudio()
    expect(made).toHaveLength(1)
    expect(made[0]!.resumed).toBeGreaterThan(0)
    for (const phase of ['menu', 'loadout', 'live', 'paused', 'ended'] as Phase[]) audio.update(world(arena(), phase), [], 0.1)
    expect(made[0]!.suspended).toBe(0)
    const fake = makeCtx()
    const b = createAudio({ ctx: fake, loader: loaderOk(), map: arena() })
    await b.startAudio()
    expect(made).toHaveLength(1) // the fake was used, no second real one
    expect(fake.resumed).toBeGreaterThan(0)
    expect(b.ctx).toBe(fake)
  })

  it('preload() asks the stub loader for each of the 64 URLs once and decodes none; startAudio() then decodes all 64 with the fake context; a shot event before the decode ended starts no voice and raises audio.skipped by 1 with no console.warn, one after it starts a voice', async () => {
    const urls: string[] = []
    const ctx = makeCtx()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const audio = createAudio({ ctx, loader: loaderOk(urls), map: arena() })
    await audio.preload()
    expect(urls).toHaveLength(64)
    expect(new Set(urls).size).toBe(64)
    expect(urls).toEqual(AUDIO_URLS)
    expect(ctx.decoded).toBe(0)
    const started = audio.startAudio() // the graph is built at once, the decoding takes a moment
    const s = world()
    bot(s, 2, [50, 0, 10])
    audio.update(s, [shot({ pos: [50, 1.65, 40] })], 1 / 60) // 10 m away: the body layer would start at once
    expect(audio.voices).toHaveLength(0)
    expect(audio.skipped).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    await started
    expect(ctx.decoded).toBe(64)
    audio.update(s, [shot({ tick: 2 })], 1 / 60)
    expect(audio.voices.length).toBeGreaterThan(0)
    expect(audio.skipped).toBe(1)
  })

  it('in phases menu, loadout, paused and ended no in-play voice (shot, step, impact, ambience, crack, heartbeat) starts and the in-play bus gain is 0, a voice playing at the phase change is faded out within 0.1 s, while the UI tick and the match_end sound start in every phase; in live all of them start', async () => {
    for (const phase of ['menu', 'loadout', 'paused', 'ended'] as Phase[]) {
      const { audio } = await boot(arena([{ min: [48, 0, 25], max: [52, 3, 26], material: 'concrete' }]))
      const s = world(arena([{ min: [48, 0, 25], max: [52, 3, 26] }]), phase)
      bot(s, 2, [50, 0, 30])
      s.player.hp = 20
      s.bots[0]!.vel = [0, 0, -4.5]
      const events = [shot(), { type: 'hit', tick: 1, actorId: 2, pos: [50, 1, 25], normal: [0, 0, 1], weapon: 'kestrel' } as SimEvent, { type: 'match_end', tick: 1, winner: 'A', scores: { A: 1, B: 0 } } as SimEvent]
      for (let i = 0; i < 30; i++) audio.update(s, i === 0 ? events : [], 1 / 60)
      expect(audio.voices.filter((v) => v.bus === 'play'), phase).toHaveLength(0)
      expect(audio.graph!.play.gain.value, phase).toBe(0)
      expect(audio.graph!.running.size, phase).toBe(0)
      expect(voicesOf(audio, 'match_end'), phase).toHaveLength(1)
      audio.uiTick()
      expect(voicesOf(audio, 'tick').filter((v) => v.bus === 'ui'), phase).toHaveLength(1)
    }
    const map = arena([{ min: [48, 0, 25], max: [52, 3, 26], material: 'concrete' }])
    const { ctx, audio } = await boot(map)
    const s = world(map)
    bot(s, 2, [50, 0, 30])
    s.player.hp = 20
    s.bots[0]!.vel = [0, 0, -4.5]
    s.bots[0]!.aimYaw = 0.02
    audio.update(s, [shot(), { type: 'hit', tick: 1, actorId: 2, pos: [50, 1, 25], normal: [0, 0, 1], weapon: 'kestrel' } as SimEvent, { type: 'match_end', tick: 1, winner: 'A', scores: { A: 1, B: 0 } } as SimEvent], 1 / 60)
    for (let i = 0; i < 30; i++) audio.update(s, [], 1 / 60)
    for (const k of ['shot', 'impact_mining', 'heartbeat', 'match_end']) expect(voicesOf(audio, k).length, k).toBeGreaterThan(0)
    expect(audio.graph!.running.has('wind')).toBe(true)
    expect(audio.voices.some((v) => v.kind.startsWith('footstep'))).toBe(true)
    expect(audio.graph!.play.gain.value).toBe(1)
    ctx.currentTime = 5
    s.phase = 'paused'
    audio.update(s, [], 1 / 60)
    const last = (audio.graph!.play.gain as unknown as Param).calls.at(-1)!
    expect(last[0]).toBe('ramp')
    expect(last[1]).toBe(0)
    expect(last[2] - 5).toBeLessThanOrEqual(0.1 + 1e-9)
  })

  it('with AUDIO.enabled false createAudio asks the loader for no file, startAudio() creates no AudioContext, no voice starts for any event and nothing is logged', async () => {
    AUDIO.enabled = false
    const urls: string[] = []
    const made: unknown[] = []
    vi.stubGlobal('AudioContext', class { constructor() { made.push(1) } })
    const logged = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'log'), vi.spyOn(console, 'error')]
    const audio = createAudio({ loader: loaderOk(urls), map: arena() })
    await audio.preload()
    await audio.startAudio()
    const s = world()
    bot(s, 2, [50, 0, 10])
    audio.update(s, [shot(), { type: 'explosion', tick: 1, actorId: 2, pos: [50, 1, 40], weapon: 'petrel' }], 1 / 60)
    audio.uiTick()
    expect(urls).toEqual([])
    expect(made).toEqual([])
    expect(audio.voices).toEqual([])
    for (const l of logged) expect(l).not.toHaveBeenCalled()
  })

  it('the master gain equals volume / 100 and a setting of 0 gives 0', async () => {
    for (const [volume, gain] of [[80, 0.8], [35, 0.35], [100, 1], [0, 0]] as const) {
      const { audio } = await boot(arena(), { ...DEFAULT_SETTINGS, volume })
      audio.update(world(), [], 1 / 60)
      expect(audio.graph!.master.gain.value).toBeCloseTo(gain, 12)
    }
    const settings = { ...DEFAULT_SETTINGS, volume: 50 }
    const { audio } = await boot(arena(), settings)
    settings.volume = 0
    audio.update(world(), [], 1 / 60)
    expect(audio.graph!.master.gain.value).toBe(0)
  })

  it('each of the 11 gun classes maps to its own (file, playbackRate, gain) triple (the stamped class of BL-118: shot_rifle at 0.94 and 1.05; heavypistol of BL-112: shot_pistol at 0.8 and 1.15, deeper and louder than the pistol, the only gain above 1.1; boltsniper of BL-131: shot_rifle at 0.82 and 1.1, not the sniper\'s 0.8), the five original guns (p10, hornet, kestrel, breaker12, longwatch) differ from one another, guns of one class share the sound (hornet and wren, gannet and hailstone), suppressed adds the 2.5 kHz low-pass and -10 dB', async () => {
    const triples = Object.entries(SHOT_SOUND).map(([cls, r]) => [cls, `${r.file}|${r.rate}|${r.gain}`] as const)
    expect(triples).toHaveLength(11)
    expect(new Set(triples.map((t) => t[1])).size).toBe(11)
    expect(SHOT_SOUND.boltsniper).toEqual({ file: 'shot_rifle', rate: 0.82, gain: 1.1 })
    expect(SHOT_SOUND.boltsniper).not.toEqual(SHOT_SOUND.sniper)
    expect(SHOT_SOUND.heavypistol).toEqual({ file: 'shot_pistol', rate: 0.8, gain: 1.15 })
    expect(SHOT_SOUND.heavypistol.rate).toBeLessThan(SHOT_SOUND.pistol.rate)
    expect(SHOT_SOUND.heavypistol.gain).toBeGreaterThan(SHOT_SOUND.pistol.gain)
    for (const [cls, r] of Object.entries(SHOT_SOUND)) {
      expect(r.rate).toBeGreaterThanOrEqual(0.8)
      expect(r.rate).toBeLessThanOrEqual(1.1 + 1e-9)
      if (cls !== 'heavypistol') expect(r.gain, cls).toBeLessThanOrEqual(1.1 + 1e-9)
    }
    const tripleOf = (gun: string): string => {
      const r = SHOT_SOUND[gunClassOf(gun)]
      return `${r.file}|${r.rate}|${r.gain}`
    }
    expect(new Set(['p10', 'hornet', 'kestrel', 'breaker12', 'longwatch'].map(tripleOf)).size).toBe(5)
    expect(tripleOf('hornet')).toBe(tripleOf('wren'))
    expect(tripleOf('gannet')).toBe(tripleOf('hailstone'))
    // heard: each gun starts a voice with its class's triple; suppressed adds the low-pass and -10 dB
    const { ctx, audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 20])
    let t = 1
    for (const gun of Object.keys(GUNS)) {
      ctx.currentTime += 3 // the voices of the last shot have ended, so the 24-voice cap does not hide a gun (18 guns need it)
      audio.update(s, [shot({ tick: t++, weapon: gun, pos: [50, 1.65, 20] })], 1 / 60)
      const v = audio.voices.filter((x) => x.kind === 'shot' || x.kind === 'whoosh').at(-1)!
      const row = SHOT_SOUND[gunClassOf(gun)]
      if (row.file) {
        expect(v.file, gun).toBe(`${row.file}`)
        expect(v.rate, gun).toBe(row.rate)
        expect(v.gain, gun).toBeCloseTo(row.gain, 12)
      } else expect(v.kind, gun).toBe('whoosh')
    }
    audio.update(s, [shot({ tick: 99, suppressed: true, pos: [50, 1.65, 20] })], 1 / 60)
    const sup = voicesOf(audio, 'shot').at(-1)!
    expect(sup.lowpass).toBe(2500)
    expect(sup.gain).toBeCloseTo(SHOT_SOUND.rifle.gain * 10 ** (-10 / 20), 12)
  })

  it('a shot, hit (box and soldier), kill, explosion, reload start and done, spawn, capture, streak and match_end event each start the sound of the table, by surface for a box hit', async () => {
    const map = arena([
      { min: [10, 0, 10], max: [12, 3, 12], material: 'concrete' },
      { min: [20, 0, 10], max: [22, 3, 12], material: 'metal' },
      { min: [30, 0, 10], max: [32, 3, 12], material: 'wood' },
    ])
    const { audio } = await boot(map)
    const s = world(map)
    const b = bot(s, 2, [50, 0, 45])
    const ev = (e: Partial<SimEvent> & { type: SimEvent['type'] }): SimEvent => ({ tick: 1, actorId: 2, ...e })
    const kinds = (): string[] => audio.voices.map((v) => v.kind)
    const run = (e: SimEvent[]): string[] => {
      audio.voices.length = 0
      audio.update(s, e, 1 / 60)
      return kinds()
    }
    expect(run([shot({ pos: [50, 1.65, 45] })])).toEqual(expect.arrayContaining(['shot', 'body', 'casing']))
    const wall = (x: number): SimEvent => ev({ type: 'hit', pos: [x, 1, 11], normal: [0, -1, 0], weapon: 'kestrel' })
    expect(run([wall(11)])).toEqual(['impact_mining'])
    expect(run([wall(21)]).includes('impact_metal_light')).toBe(true)
    expect(run([wall(31)])).toEqual(['impact_wood_light'])
    expect(run([ev({ type: 'hit', pos: [60, 1, 60], normal: [0, 1, 0], weapon: 'kestrel' })])).toEqual(['impact_soft_medium'])
    expect(run([ev({ type: 'hit', actorId: 2, targetId: 3, zone: 'body', pos: [55, 1, 40], weapon: 'kestrel', damage: 30 })])).toEqual(['impact_punch_medium'])
    expect(run([ev({ type: 'hit', actorId: 2, targetId: 3, zone: 'head', pos: [55, 1.7, 40], weapon: 'kestrel', damage: 45 })])).toEqual(['impact_plate_light'])
    expect(run([ev({ type: 'hit', actorId: 1, targetId: 2, zone: 'body', pos: [50, 1, 10], weapon: 'kestrel', damage: 30 })])).toEqual(['tick', 'impact_punch_medium'])
    expect(run([ev({ type: 'kill', actorId: 1, targetId: 2, weapon: 'kestrel' })])).toEqual(['kill', 'kill'])
    expect(run([ev({ type: 'explosion', actorId: 1, pos: [50, 1, 30], weapon: 'petrel' })])).toEqual(expect.arrayContaining(['blast', 'boom', 'debris']))
    // BL-153, BL-157: the player's reload (the events and the state are the player's, `update` is stepped over the reload) starts one voice a cue, the kinds of the list: 11 from an empty magazine, 10 from a part-full one (the rack cues are in both lists, RK5)
    for (const [mag, count] of [[0, 11], [1, 10]] as const) {
      const r = await playerReload('kestrel', mag)
      expect(r.kinds(), `mag ${mag}`).toEqual(cuesFor('rifle', mag === 0).map((q) => q.kind))
      expect(r.kinds()).toHaveLength(count)
    }
    expect(run([ev({ type: 'reload', weapon: 'kestrel', done: true })])).toEqual(['click'])
    expect(run([ev({ type: 'spawn', actorId: 1, pos: [50, 0, 50] })])).toEqual(['spawn'])
    expect(run([ev({ type: 'capture', point: 'A' })])).toEqual(['capture'])
    expect(run([ev({ type: 'streak', actorId: 1 })])).toEqual(['streak'])
    expect(run([ev({ type: 'match_end', winner: 'A', scores: { A: 1, B: 0 } })])).toEqual(['match_end'])
    void b
  })

  it('a shot 40 m from the listener starts 117 ms late (within 5 ms) and one at 150 m starts 437 ms late; a shot 3 m away starts within 10 ms of d / 343 (8.7 ms, computed)', async () => {
    const { ctx, audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 10])
    const lateMs = (pos: [number, number, number], tick: number): number => {
      audio.update(s, [shot({ tick, pos })], 1 / 60)
      const v = audio.voices.filter((x) => x.kind === 'shot').at(-1)!
      return (v.at - ctx.currentTime) * 1000
    }
    const eye = 1.65
    expect(Math.abs(lateMs([50, eye, 10], 1) - 117)).toBeLessThan(5) // 40 m, the eye heights are equal
    expect(Math.abs(lateMs([50, eye, -100], 2) - 437)).toBeLessThan(5)
    expect(Math.abs(lateMs([50, eye, 47], 3) - 8.7)).toBeLessThan(10)
  })

  it('a voice behind a solid box is low-passed to 900 Hz and quieter by 6 dB; one behind glass only is not (the sight rule)', async () => {
    for (const [material, muffled] of [['concrete', true], ['glass', false]] as const) {
      const map = arena([{ min: [40, 0, 29], max: [60, 4, 31], material }])
      const { audio } = await boot(map)
      const s = world(map)
      bot(s, 2, [50, 0, 10])
      audio.update(s, [shot({ pos: [50, 1.65, 20] })], 1 / 60)
      const v = voicesOf(audio, 'shot')[0]!
      expect(v.lowpass, material).toBe(muffled ? 900 : null)
      expect(v.gain, material).toBeCloseTo(muffled ? SHOT_SOUND.rifle.gain * 10 ** (-6 / 20) : SHOT_SOUND.rifle.gain, 12)
    }
  })

  it('at most 24 voices play, the farthest is dropped, and at most 6 use HRTF', async () => {
    const { ctx, audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, -100])
    const now = ctx.currentTime
    const dists = Array.from({ length: 40 }, (_, i) => 50 + i)
    audio.update(s, dists.map((d, i) => shot({ tick: i + 1, pos: [50, 1.65, 50 - d], weapon: 'kestrel' })), 1 / 60)
    // the ten dropped shots are the farthest, and a nearer voice evicts the farthest still playing
    const all = (): Voice[] => activeVoices(audio, now)
    expect(all().length).toBe(24)
    expect(Math.max(...all().map((v) => v.dist))).toBeLessThan(50 + 24 + 1e-9)
    audio.update(s, [shot({ tick: 99, pos: [50, 1.65, 50 - 200] })], 1 / 60)
    expect(all().some((v) => v.dist > 190)).toBe(false) // a voice farther than all that play is dropped
    audio.update(s, [shot({ tick: 100, pos: [50, 1.65, 50 - 10] })], 1 / 60)
    expect(all().length).toBe(24)
    expect(Math.min(...all().map((v) => v.dist))).toBeCloseTo(10, 6)
    expect(Math.max(...all().map((v) => v.dist))).toBeLessThan(50 + 23) // the farthest were evicted by the nearer ones
    const hrtf = all().filter((v) => v.hrtf)
    expect(hrtf.length).toBeLessThanOrEqual(6)
    expect(hrtf.length).toBe(6)
    const sorted = all().sort((a, b) => a.dist - b.dist)
    expect(sorted.slice(0, 6).every((v) => v.hrtf)).toBe(true)
  })

  it('footsteps are heard with no footstep clip in the repo (synth stand-in), unmuffled on a box floor, and a crouched other soldier stays silent', async () => {
    const floor = arena([{ min: [40, 0, 30], max: [60, 1.2, 60], material: 'concrete' }])
    const audio = createAudio({ ctx: makeCtx(), loader: (u) => (u.includes('/kenney/') ? Promise.reject(new Error('404')) : loaderOk()(u)), map: floor, settings: { ...DEFAULT_SETTINGS } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await audio.startAudio()
    warn.mockRestore()
    const s = world(floor)
    s.player.pos = [50, 1.2, 50]
    const walker = bot(s, 2, [50, 1.2, 45])
    walker.vel = [0, 0, -4.5]
    const sneaker = bot(s, 3, [50, 1.2, 46])
    sneaker.vel = [0, 0, -2.2]
    sneaker.stance = 'crouch'
    for (let i = 0; i < 60; i++) audio.update(s, [], 1 / 60)
    const steps = voicesOf(audio, 'footstep_concrete')
    expect(steps).toHaveLength(3) // 1 s at 4.5 m/s: floor(2 x 4.5 m / stride 2.4 m) = 3
    expect(steps.every((v) => v.lowpass === null && v.pos![2] === 45)).toBe(true)
    expect(audio.skipped).toBe(0)
  })

  it('footsteps follow the swing phase: a bot walking 3 m at a constant 4.5 m/s gives exactly 2 footsteps (one at each half cycle, the phase starts at 0 and the first step is at half a cycle: floor(2 x 3 m / stride(4.5) 2.4 m) = floor(2.5) = 2) and 6 m at a constant 6.5 m/s exactly 3 (floor(2 x 6 / stride(6.5) 3.8) = floor(3.16) = 3), the test feeding the speed with no ramp; surface by the box under the feet, and with no box under the feet by the ground zone (asphalt and worn concrete the concrete steps, earth the earth sound); landing on grounded false to true; a switch on a slot change', async () => {
    const walk = async (speed: number, metres: number): Promise<number> => {
      const { audio } = await boot()
      const s = world()
      const b = bot(s, 2, [50, 0, 40], 'B')
      b.vel = [0, 0, -speed]
      const frames = 60
      const dt = metres / speed / frames
      audio.update(s, [], dt) // first sight of the bot: the phase starts at 0
      audio.voices.length = 0
      for (let i = 0; i < frames; i++) {
        b.pos[2] -= speed * dt
        s.tick++
        audio.update(s, [], dt)
      }
      return audio.voices.filter((v) => v.kind.startsWith('footstep') || v.kind.startsWith('impact_metal')).length
    }
    expect(await walk(4.5, 3)).toBe(2)
    expect(await walk(6.5, 6)).toBe(3)
    // surface: the box under the feet, else the zone
    const { surfaceAt } = await import('./audio')
    const m = arena([{ min: [40, 0, 40], max: [44, 0.2, 44], material: 'wood' }, { min: [60, 0, 40], max: [64, 0.2, 44], material: 'metal' }, { min: [70, 0, 40], max: [74, 0.2, 44], material: 'water' }])
    expect(surfaceAt(m, [42, 0.2, 42])).toBe('wood')
    expect(surfaceAt(m, [62, 0.2, 42])).toBe('metal')
    expect(surfaceAt(m, [72, 0.2, 42])).toBe('water')
    expect(surfaceAt(m, [10, 0, 10])).toBe('earth') // a map with no zone table is earth alone
    const open = { ...saltworks, boxes: [] }
    expect(surfaceAt(open, [20, 0, 30])).toBe('concrete') // the haul road (asphalt)
    expect(surfaceAt(open, [20, 0, 10])).toBe('concrete') // the processing yard (worn concrete)
    expect(surfaceAt(open, [2, 0, 2])).toBe('earth')
    // the earth sound is the high-passed grass step; wood is the wood step
    const { audio: a2 } = await boot(m)
    const s2 = world(m)
    const b2 = bot(s2, 2, [42, 0.2, 42])
    b2.vel = [0, 0, -4.5]
    a2.update(s2, [], 0.01)
    for (let i = 0; i < 60; i++) a2.update(s2, [], 0.01)
    expect(a2.voices.some((v) => v.kind === 'footstep_wood')).toBe(true)
    const { audio: a3 } = await boot()
    const s3 = world()
    const b3 = bot(s3, 2, [50, 0, 40])
    b3.vel = [0, 0, -4.5]
    for (let i = 0; i < 61; i++) a3.update(s3, [], 0.01)
    const step = a3.voices.find((v) => v.kind === 'footstep_grass')!
    expect(step).toBeTruthy()
    // landing and the weapon switch
    const { audio: a4 } = await boot()
    const s4 = world()
    s4.player.grounded = false
    a4.update(s4, [], 1 / 60)
    s4.player.grounded = true
    a4.update(s4, [], 1 / 60)
    a4.update(s4, [], 1 / 60)
    expect(voicesOf(a4, 'land')).toHaveLength(1)
    expect(voicesOf(a4, 'switch')).toHaveLength(0) // no switch sound while the slot does not change
    s4.player.slot = 1
    a4.update(s4, [], 1 / 60)
    expect(voicesOf(a4, 'switch')).toHaveLength(1)
  })

  it("a Petrel explosion event plays the explosion row; an explosion event with a 'shell' type or of a weapon with no row (a drone) starts nothing", async () => {
    const { audio } = await boot()
    const s = world()
    audio.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [50, 1, 20], weapon: 'petrel' }], 1 / 60)
    expect(voicesOf(audio, 'blast')).toHaveLength(1)
    expect(voicesOf(audio, 'boom')).toHaveLength(1)
    expect(voicesOf(audio, 'debris')).toHaveLength(1)
    const n = audio.voices.length
    audio.update(s, [{ type: 'shell', tick: 2, actorId: 1, pos: [50, 1, 20], weapon: 'barrage' }, { type: 'explosion', tick: 2, actorId: 1, pos: [50, 1, 20], weapon: 'wasp' }], 1 / 60)
    expect(audio.voices.length).toBe(n)
  })

  it('a frag of radius 12 is heard at 30 m, without ringing: it sounds further than it hurts', async () => {
    const { audio } = await boot()
    audio.update(world(), [{ type: 'explosion', tick: 1, actorId: 1, pos: [50, 1, 20], weapon: 'frag', radius: 12 }], 1 / 60)
    const kinds = audio.voices.map((v) => v.kind)
    expect(kinds).toEqual(expect.arrayContaining(['blast', 'boom', 'debris']))
    expect(kinds).not.toContain('ringing')
  })

  it('a frag explosion event plays the explosion row at gain 1.0 with no travel delay, and rings a listener inside 50 m, and a listener at 50 m or beyond hears nothing (BL-55 rule 7)', async () => {
    const { ctx, audio } = await boot()
    const s = world()
    ctx.currentTime = 10
    const at: [number, number, number] = [50, 1, 50 - 45] // 45 m from the listener, inside the 50 m radius and past the 40 m of blast_far: a Petrel there would arrive 0.13 s late and not be rung
    audio.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: at, weapon: 'frag', radius: 50 }], 1 / 60)
    const blast = voicesOf(audio, 'blast')
    expect(blast).toHaveLength(1)
    expect(blast[0]!.gain).toBe(1)
    expect(blast[0]!.at).toBe(10) // no distance / 343 delay
    expect(blast[0]!.file).toBe('blast_far')
    expect(voicesOf(audio, 'boom')).toHaveLength(1)
    expect(voicesOf(audio, 'ringing')).toHaveLength(1)
    const lp = (audio.graph!.masterLp.frequency as unknown as Param).calls
    expect(lp.find((c) => c[0] === 'ramp')).toBeDefined() // the master low-pass opens again over 1 s
    // a listener beyond the radius hears nothing of it
    const { audio: far } = await boot()
    far.update(world(), [{ type: 'explosion', tick: 1, actorId: 1, pos: [50, 1, 50 - 55], weapon: 'frag', radius: 50 }], 1 / 60)
    expect(far.voices).toHaveLength(0)
    // the Petrel keeps its travel delay
    const { ctx: c3, audio: a3 } = await boot()
    c3.currentTime = 10
    a3.update(world(), [{ type: 'explosion', tick: 1, actorId: 1, pos: [50, 1, 50 - 100], weapon: 'petrel', radius: 7 }], 1 / 60)
    expect(voicesOf(a3, 'blast')[0]!.at).toBeGreaterThan(10.2)
  })

  it('animal_hit starts the impact voice and one grunt at the hit position; animal_down starts the low grunt; animal_up starts nothing; no new audio file exists', async () => {
    const { audio } = await boot()
    const s = world()
    const pos: [number, number, number] = [50, 0.5, 40]
    audio.update(s, [{ type: 'animal_hit', tick: 1, actorId: 1, targetId: 2, pos, weapon: 'kestrel', damage: 20 }], 1 / 60)
    expect(audio.voices.map((v) => v.kind).sort()).toEqual(['grunt', 'impact_punch_medium'])
    for (const v of audio.voices) expect(v.pos).toEqual(pos)
    const grunt = voicesOf(audio, 'grunt')[0]!
    expect([grunt.gain, grunt.lowpass]).toEqual([0.5, 600])
    expect(grunt.end - grunt.at).toBeCloseTo(0.15, 6)
    const n = audio.voices.length
    audio.update(s, [{ type: 'animal_down', tick: 2, actorId: 1, targetId: 2, pos, weapon: 'kestrel' }], 1 / 60)
    expect(audio.voices).toHaveLength(n + 1)
    const low = audio.voices.at(-1)!
    expect(low.kind).toBe('grunt')
    expect(low.end - low.at).toBeCloseTo(0.3, 6)
    audio.update(s, [{ type: 'animal_up', tick: 3, targetId: 2, pos }], 1 / 60)
    expect(audio.voices).toHaveLength(n + 1) // silent
    expect(AUDIO_URLS).toHaveLength(64) // no new file
  })

  it('a scratch event on a soldier starts the impact voice at its pos and no new audio file exists', async () => {
    const { audio } = await boot()
    const s = world()
    const pos: [number, number, number] = [50, 0, 45]
    audio.update(s, [{ type: 'scratch', tick: 1, animalId: 5, targetId: 1, armourLost: 5, hpLost: 0, pos }], 1 / 60)
    expect(audio.voices).toHaveLength(1)
    expect(audio.voices[0]!.kind).toBe('impact_punch_medium')
    expect(audio.voices[0]!.pos).toEqual(pos)
    expect(AUDIO_URLS).toHaveLength(64)
  })

  it('bullet crack: an enemy shot whose line passes the player at 1.9 m starts the crack voice, panned to the side of the pass (the sign of the pan is the side), one passing at 2.1 m or that hits the player does not', async () => {
    const run = async (offset: number, hitsPlayer = false, team: 'A' | 'B' = 'B') => {
      const { ctx, audio } = await boot()
      const s = world()
      const b = bot(s, 2, [50 + offset, 0, 10], team)
      b.aimYaw = Math.PI // the player is at z 50, behind the shooter (+z), so the shooter faces +z
      const events: SimEvent[] = [shot({ pos: [50 + offset, 1.65, 10] })]
      if (hitsPlayer) events.push({ type: 'hit', tick: 1, actorId: 2, targetId: 1, zone: 'body', pos: [50, 1, 50], weapon: 'kestrel', damage: 30 })
      audio.update(s, events, 1 / 60)
      lastPannerX = ctx.made.panners.at(-1)?.positionX.value ?? NaN
      lastPannerZ = (ctx.made.panners.at(-1) as unknown as { positionZ: { value: number } } | undefined)?.positionZ.value ?? NaN
      return voicesOf(audio, 'crack')
    }
    let lastPannerX = NaN
    let lastPannerZ = NaN
    // the shooter is 1.9 m to the right of (x +) / left of the player's line; the player faces -z (yaw 0), so +x is to the right
    const right = await run(1.9)
    expect(right).toHaveLength(1)
    expect(right[0]!.pan).toBe(1)
    expect(lastPannerX).toBeCloseTo(51.9, 6) // F5 (review 2): the panner itself sits on the side of the pass, at the closest point, not at the shooter (z 10)
    expect(lastPannerZ).toBeCloseTo(50, 6)
    const left = await run(-1.9)
    expect(left).toHaveLength(1)
    expect(left[0]!.pan).toBe(-1)
    expect(lastPannerX).toBeCloseTo(48.1, 6)
    expect(await run(2.1)).toHaveLength(0)
    expect(await run(1.9, true)).toHaveLength(0)
    expect(await run(1.9, false, 'A')).toHaveLength(0) // a teammate's shot is no crack
  })

  it("heartbeat: with the player's health 34 the heartbeat voice runs, with 35 or more it does not and one running at 35 stops", async () => {
    expect(HEALTH_BAR.lowHp).toBe(35)
    const { audio } = await boot()
    const s = world()
    s.player.hp = 35
    audio.update(s, [], 1 / 60)
    expect(audio.graph!.running.has('heartbeat')).toBe(false)
    s.player.hp = 34
    audio.update(s, [], 1 / 60)
    expect(audio.graph!.running.has('heartbeat')).toBe(true)
    expect(voicesOf(audio, 'heartbeat')).toHaveLength(1)
    s.player.hp = 35
    audio.update(s, [], 1 / 60)
    expect(audio.graph!.running.has('heartbeat')).toBe(false)
  })

  it('ringing: an explosion at 7.9 m from the player gives 1.5 s of ringing (within 50 ms) and a 1 s master low-pass, one at 8.1 m gives neither', async () => {
    for (const [d, rings] of [[7.9, true], [8.1, false]] as const) {
      const { ctx, audio } = await boot()
      const s = world()
      ctx.currentTime = 10
      audio.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [50, 1.65, 50 - d], weapon: 'petrel' }], 1 / 60)
      const ring = voicesOf(audio, 'ringing')
      const lp = (audio.graph!.masterLp.frequency as unknown as Param).calls
      if (rings) {
        expect(ring).toHaveLength(1)
        expect(Math.abs(ring[0]!.end - ring[0]!.at - 1.5)).toBeLessThan(0.05)
        const ramp = lp.find((c) => c[0] === 'ramp')!
        expect(Math.abs(ramp[2] - 10 - 1)).toBeLessThan(0.05)
        expect(lp.find((c) => c[0] === 'set')![1]).toBeLessThan(5000)
      } else {
        expect(ring).toHaveLength(0)
        expect(lp).toHaveLength(0)
      }
    }
  })

  it("casing: a shot of the player at tick t starts the casing sound at t + 0.35 s (within 20 ms) at the class's playbackRate; a bot's shot at 9.9 m does, one at 10.1 m does not", async () => {
    const { ctx, audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 50 - 9.9])
    ctx.currentTime = 3
    audio.update(s, [shot({ actorId: 1, pos: [50, 1.65, 50], weapon: 'p10' })], 1 / 60)
    const c = voicesOf(audio, 'casing')[0]!
    expect(Math.abs(c.at - 3 - 0.35)).toBeLessThan(0.02)
    expect(c.rate).toBe(1.15) // the pistol's rate
    audio.voices.length = 0
    audio.update(s, [shot({ tick: 2, actorId: 1, pos: [50, 1.65, 50], weapon: 'deagle' })], 1 / 60)
    expect(voicesOf(audio, 'casing')[0]!.rate).toBe(0.9) // the Desert Eagle's (heavypistol, BL-112)
    audio.voices.length = 0
    // BL-164 (amended): the player's own AWP shot has the cycle's casing and tink, so it starts NO recorded casing; a bot's AWP shot within 10 m still does (0.85, boltsniper, BL-112, BL-131),
    // and with BOLT_FX.enabled false the player's AWP shot starts it again
    audio.update(s, [shot({ tick: 3, actorId: 1, pos: [50, 1.65, 50], weapon: 'awp' })], 1 / 60)
    expect(voicesOf(audio, 'casing')).toHaveLength(0)
    audio.update(s, [shot({ tick: 3, actorId: 2, pos: [50, 1.65, 50 - 9.9], weapon: 'awp' })], 1 / 60)
    expect(voicesOf(audio, 'casing')[0]!.rate).toBe(0.85)
    audio.voices.length = 0
    BOLT_FX.enabled = false
    try {
      audio.update(s, [shot({ tick: 4, actorId: 1, pos: [50, 1.65, 50], weapon: 'awp' })], 1 / 60)
    } finally {
      BOLT_FX.enabled = true
    }
    expect(voicesOf(audio, 'casing')[0]!.rate).toBe(0.85)
    audio.voices.length = 0
    audio.update(s, [shot({ actorId: 2, pos: [50, 1.65, 50 - 9.9] })], 1 / 60)
    expect(voicesOf(audio, 'casing')).toHaveLength(1)
    s.bots[0]!.pos = [50, 0, 50 - 10.1]
    audio.voices.length = 0
    audio.update(s, [shot({ actorId: 2, pos: [50, 1.65, 50 - 10.1] })], 1 / 60)
    expect(voicesOf(audio, 'casing')).toHaveLength(0)
  })

  it('ambience: the wind voice runs in live, the thump delays of 20 draws are all between 8 and 25 s, and the sea-wash bed exists on Longshore only, at -12 dB at the west bounds and silent at 60 m from them', async () => {
    const { audio } = await boot(saltworks)
    const s = world(saltworks)
    s.player.pos = [10, 0, 30]
    audio.update(s, [], 1 / 60)
    expect(audio.graph!.running.has('wind')).toBe(true)
    expect(audio.graph!.running.has('sea')).toBe(false)
    for (let n = 0; n < 20; n++) {
      expect(thumpDelay(n)).toBeGreaterThanOrEqual(8)
      expect(thumpDelay(n)).toBeLessThanOrEqual(25)
    }
    expect(new Set(Array.from({ length: 20 }, (_, n) => thumpDelay(n))).size).toBeGreaterThan(10)
    expect(seaGain(0)).toBeCloseTo(10 ** (-12 / 20), 12)
    expect(seaGain(60)).toBe(0)
    expect(seaGain(90)).toBe(0)
    expect(seaGain(30)).toBeCloseTo(10 ** (-12 / 20) / 2, 12)
    const { audio: la } = await boot(longshore)
    const ls = world(longshore)
    ls.player.pos = [longshore.bounds.min[0], 0, 45]
    la.update(ls, [], 1 / 60)
    expect(la.graph!.running.has('sea')).toBe(true)
    expect(la.graph!.sea!.gain.value).toBeCloseTo(10 ** (-12 / 20), 12) // -12 dB at the west bounds
    ls.player.pos = [longshore.bounds.min[0] + 60, 0, 45]
    la.update(ls, [], 1 / 60)
    expect(la.graph!.sea!.gain.value).toBe(0)
    expect(audio.graph!.sea).toBeNull() // Saltworks has no sea wash
  })

  it('a per-shell gun (the Breaker-12 and the XM1014) plays exactly two cues a shell, `shell_pick` at k x 0.5 + 0.13 s and `shell_in` at k x 0.5 + 0.44 s, none of the mag cues, and a bot 20 m away hears only `shell_in` (BL-112, BL-122 item 4, BL-154, BL-157)', async () => {
    const cases: { gun: 'breaker12' | 'xm1014'; mag: number; reserve: number; shells: number }[] = [
      { gun: 'breaker12', mag: 0, reserve: 24, shells: 6 },
      { gun: 'xm1014', mag: 0, reserve: 32, shells: 7 },
      { gun: 'breaker12', mag: 4, reserve: 24, shells: 2 },
      { gun: 'xm1014', mag: 3, reserve: 2, shells: 2 }, // 4 missing, 2 in the reserve
    ]
    for (const c of cases) {
      for (const who of ['player', 'bot'] as const) {
        const h = await boot()
        const s = world()
        const a = who === 'player' ? s.player : bot(s, 2, [50, 0, 30], 'B', c.gun)
        if (who === 'player') equip(a, c.gun, 'p10')
        a.mag = c.mag
        a.reserve[a.slot] = c.reserve
        reloadStart(h.audio, s, a)
        reloadRun(h, s, a)
        const cues = cuesOf(h.audio)
        const want = Array.from({ length: c.shells }, (_, k) => shellCues(k)).flat().map((q, i) => ({ kind: q.kind, at: Math.floor(i / 2) * 0.5 + q.at * 0.5 })).filter((q) => who === 'player' || q.kind === 'shell_in')
        const label = `${who} ${c.gun} mag ${c.mag} reserve ${c.reserve}`
        expect(cues.map((v) => v.kind), label).toEqual(want.map((q) => q.kind))
        expect(cues, label).toHaveLength(c.shells * (who === 'player' ? 2 : 1))
        cues.forEach((v, i) => expect(Math.abs(v.at - (want[i]!.at + v.dist / 343)), `${label} cue ${i}`).toBeLessThan(0.02))
        expect(h.audio.voices.filter((v) => v.kind.startsWith('mag_')), label).toHaveLength(0)
        expect(voicesOf(h.audio, 'click'), label).toHaveLength(1) // the done click, no click a shell any more
      }
    }
  })
  it("a per-shell gun's cues stop at the interrupting shot of that actor and by nobody else's shot, and a shot of a gun without `pellets` cancels no reload sound (BL-53, sound-feel.md; review 2 R2, BL-157)", async () => {
    const h = await boot()
    const s = world()
    const b = bot(s, 2, [50, 0, 30], 'B', 'breaker12')
    b.mag = 0
    reloadStart(h.audio, s, b)
    for (let i = 0; i < 20; i++) reloadTick(h, s, b) // 0.33 s: the bot's first `shell_in` (0.44 s) is scheduled
    const cues = cuesOf(h.audio)
    expect(cues).toHaveLength(1)
    expect(cues.every((v) => !v.cancelled)).toBe(true)
    h.audio.update(s, [shot({ tick: 3, actorId: 1, pos: [50, 1.65, 50], weapon: 'kestrel' })], 1 / 60) // the player's shot is not the bot's
    h.audio.update(s, [shot({ tick: 3, actorId: b.id, pos: [50, 1.65, 30], weapon: 'kestrel' })], 1 / 60) // the bot's own shot, of a gun that is not per-shell
    expect(cues.every((v) => !v.cancelled)).toBe(true)
    b.reloading = false // the sim ends the reload of a per-shell gun that fires (weapons.ts), and the state, not only the event, says so
    b.reloadTicks = 0
    h.audio.update(s, [shot({ tick: 4, actorId: b.id, pos: [50, 1.65, 30], weapon: 'breaker12' })], 1 / 60) // the bot fires in the middle of its reload
    expect(cues.every((v) => v.cancelled)).toBe(true)
    expect(asSrc(cues[0]!.src).stopAt).toBeCloseTo(h.ctx.currentTime + 0.01, 9)
    for (let i = 0; i < 90; i++) reloadTick(h, s, b)
    expect(cuesOf(h.audio)).toHaveLength(1) // no later shell cue
  })
  it('a reload whose start event was missed (the state says reloading, no event came) still plays its whole cue list from the state, for the player and for a bot (BL-157, review A2 S1)', async () => {
    const h = await boot()
    const s = world()
    const a = s.player
    equip(a, 'kestrel', 'p10')
    a.mag = 0
    a.reloading = true // no start event is given: a suspended context or a frame that was not live
    a.reloadTicks = ticks(GUNS.kestrel!.reload)
    reloadRun(h, s, a)
    expect(cuesOf(h.audio).map((v) => v.kind)).toEqual(cuesFor('rifle', true).map((q) => q.kind))
    // a bot too
    const b = await boot()
    const bs = world()
    const bb = bot(bs, 2, [50, 0, 30])
    bb.mag = 0
    bb.reloading = true
    bb.reloadTicks = ticks(GUNS.kestrel!.reload)
    reloadRun(b, bs, bb)
    expect(cuesOf(b.audio).map((v) => v.kind)).toEqual(cuesFor('rifle', true).filter((q) => q.loud).map((q) => q.kind))
  })
  it('a start event and the end of the reload (a switch, a death) in one frame start no cue of the list (BL-157, review A2 S2)', async () => {
    // the start event and the end of the reload (a switch, a death) land in one frame: the actor is not reloading, so no cue of the list starts
    for (const [name, end] of [['a switch', (x: Actor) => (x.slot = 1)], ['a death', (x: Actor) => (x.alive = false)]] as const) {
      const c = await boot()
      const cs = world()
      const ca = cs.player
      equip(ca, 'kestrel', 'p10')
      ca.mag = 0
      ca.reloading = false
      ca.reloadTicks = 0
      end(ca)
      c.audio.update(cs, [{ type: 'reload', tick: cs.tick, actorId: ca.id, weapon: 'kestrel', done: false }], 1 / 60)
      for (let i = 0; i < 60; i++) reloadTick(c, cs, ca)
      expect(cuesOf(c.audio), name).toHaveLength(0)
    }
  })
  it('the sounding reload cues stop when the phase leaves live and no cue voice starts while it is not live: R, then pause, plays no cue into the muted bus (review 2 R3, BL-157)', async () => {
    const h = await midReload('kestrel', 0, 40) // 0.67 s: the first cues have started
    const sounds = cuesOf(h.audio)
    expect(sounds.length).toBeGreaterThanOrEqual(3)
    expect(sounds.every((v) => !v.cancelled)).toBe(true)
    h.s.phase = 'paused'
    h.audio.update(h.s, [], 1 / 60)
    const live = sounds.filter((v) => v.end > h.ctx.currentTime)
    expect(live.length).toBeGreaterThan(0)
    expect(live.every((v) => v.cancelled)).toBe(true)
    for (const v of live) for (const n of [v.src, ...v.extra]) expect(asSrc(n).stopAt, v.kind).toBeCloseTo(h.ctx.currentTime + 0.01, 9) // a timed stop, not an instant one
    const n = cuesOf(h.audio).length
    for (let i = 0; i < 600; i++) {
      h.ctx.currentTime += 1 / 60
      h.audio.update(h.s, [], 1 / 60) // the sim stands still: reloadTicks is kept
    }
    expect(cuesOf(h.audio)).toHaveLength(n) // nothing started while paused
  })
  it("a reload cancelled by a weapon switch, the actor's death or reloading turning false without a done stops every live cue voice (every layer source, with a 10 ms fade) and starts no later cue; the done event starts no later cue but leaves the sounding voices, the last cloth included, to finish; a switch and a new reload in one frame, or a second reload, leave only the new queue running (BL-112 amended, BL-157)", async () => {
    const outFades = (h: Harness, at: number): number => h.ctx.made.gains.filter((g) => g.gain.calls.some((c) => c[0] === 'ramp' && c[1] === 0 && Math.abs(c[2] - (at + 0.01)) < 1e-9) && g.gain.calls.some((c) => c[0] === 'set' && Math.abs(c[2] - at) < 1e-9)).length
    const triggers: [string, (h: Harness, s: SimState, a: Actor) => SimEvent[]][] = [
      ['a switch', (_h, _s, a) => ((a.slot = 1), (a.reloading = false), (a.reloadTicks = 0), [])], // the sim's switch ends the reload (weapons.ts)
      ['a death', (_h, _s, a) => ((a.alive = false), [])],
      ['reloading false and no done', (_h, _s, a) => ((a.reloading = false), (a.reloadTicks = 0), [])],
    ]
    for (const [name, trigger] of triggers) {
      const m = await midReload('kestrel', 1, 70) // 1.17 s of 2.2: cues up to mag_hook have sounded, the seat cues are next
      const before = cuesOf(m.audio).length
      const live = cuesOf(m.audio).filter((v) => v.end > m.ctx.currentTime)
      expect(live.length, name).toBeGreaterThan(0)
      const now = m.ctx.currentTime
      m.audio.update(m.s, trigger(m, m.s, m.a), 1 / 60)
      for (const v of live) {
        expect(v.cancelled, `${name} ${v.kind}`).toBe(true)
        for (const n of [v.src, ...v.extra]) expect(asSrc(n).stopAt, `${name} ${v.kind}`).toBeCloseTo(now + 0.01, 9)
      }
      expect(outFades(m, now), name).toBe(live.length) // each voice's own gain fades to 0 over 10 ms
      for (let i = 0; i < 100; i++) reloadTick(m, m.s, m.a)
      expect(cuesOf(m.audio), name).toHaveLength(before) // no later cue
    }
    // the done event: no later cue, but the last cloth (0.97 of the reload) sounds on
    const d = await midReload('kestrel', 1, 131) // one tick before the sim finishes
    const cloth = cuesOf(d.audio).filter((v) => v.kind === 'cloth').at(-1)!
    expect(cloth.end).toBeGreaterThan(d.ctx.currentTime + 0.1)
    const total = cuesOf(d.audio).length
    expect(reloadTick(d, d.s, d.a)).toBe(true) // done in this frame, `reloading` false
    expect(cloth.cancelled).toBe(false)
    expect(asSrc(cloth.src).stops).toEqual([cloth.end]) // its own stop, nothing moved
    for (let i = 0; i < 30; i++) reloadTick(d, d.s, d.a)
    expect(cuesOf(d.audio)).toHaveLength(total)
    expect(voicesOf(d.audio, 'click')).toHaveLength(1) // done still plays the click
    // a switch and a new reload in one frame: the old live voices stop, the new queue runs from its start
    const sw = await midReload('kestrel', 1, 40)
    const old = cuesOf(sw.audio).length
    sw.a.slot = 1
    sw.a.reloadTicks = ticks(2.2)
    sw.audio.update(sw.s, [{ type: 'reload', tick: sw.s.tick, actorId: 1, weapon: 'kestrel', done: false }], 1 / 60)
    reloadRun(sw, sw.s, sw.a)
    expect(cuesOf(sw.audio).slice(old).map((v) => v.kind)).toEqual(cuesFor('rifle', false).map((q) => q.kind))
    // a second reload event replaces the queue: no cue of the first plays after it
    const re = await midReload('kestrel', 1, 40)
    const first = cuesOf(re.audio).length
    const alive = cuesOf(re.audio).filter((v) => v.end > re.ctx.currentTime)
    re.a.reloadTicks = ticks(2.2)
    re.audio.update(re.s, [{ type: 'reload', tick: re.s.tick, actorId: 1, weapon: 'kestrel', done: false }], 1 / 60)
    expect(alive.every((v) => v.cancelled)).toBe(true)
    reloadRun(re, re.s, re.a)
    expect(cuesOf(re.audio).slice(first).map((v) => v.kind)).toEqual(cuesFor('rifle', false).map((q) => q.kind))
  })
  it('a pickup sound is heard only in the live phase: a pickup event arriving in the paused, countdown or ended phase starts no voice (paused, ended, menu; sound-feel.md, BL-132)', async () => {
    for (const phase of ['paused', 'ended', 'menu'] as const) {
      const { audio } = await boot()
      const s = world(arena(), phase)
      audio.update(s, [{ type: 'pickup', tick: 2, actorId: 1, pos: [50, 0, 49], gained: [30, 32, 12] }], 1 / 60)
      expect(voicesOf(audio, 'pickup'), phase).toHaveLength(0)
    }
  })

  it('a pickup event of the player starts one mag_in voice at rate 1.0 and gain 0.8 at the crate; another actor\'s pickup starts none (BL-112, BL-132)', async () => {
    const { audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 30])
    audio.update(s, [{ type: 'pickup', tick: 1, actorId: 2, pos: [50, 0, 30], gained: [1, 0, 0] }], 1 / 60)
    expect(voicesOf(audio, 'pickup')).toHaveLength(0)
    audio.update(s, [{ type: 'pickup', tick: 2, actorId: 1, pos: [50, 0, 49], gained: [30, 32, 12] }], 1 / 60)
    const [v, ...rest] = voicesOf(audio, 'pickup')
    expect(rest).toHaveLength(0)
    expect(v).toMatchObject({ file: 'mag_in', rate: 1, gain: 0.8, pos: [50, 0, 49] })
  })

  it("a gun_pickup of the player starts one mag_in voice; a bot's starts none", async () => {
    const { audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 30])
    audio.update(s, [{ type: 'gun_pickup', tick: 1, actorId: 2, weapon: 'ak47', pos: [50, 0, 30] }], 1 / 60)
    expect(voicesOf(audio, 'pickup')).toHaveLength(0)
    audio.update(s, [{ type: 'gun_pickup', tick: 2, actorId: 1, weapon: 'ak47', pos: [50, 0, 49] }], 1 / 60)
    const [v, ...rest] = voicesOf(audio, 'pickup')
    expect(rest).toHaveLength(0)
    expect(v).toMatchObject({ file: 'mag_in', rate: 1, gain: 0.8, pos: [50, 0, 49] })
  })

  it('a refill event of the player starts one mag_in voice at the player (BL-133); another actor\'s refill starts none', async () => {
    const { audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 30])
    audio.update(s, [{ type: 'refill', tick: 1, actorId: 2, weapon: 'kestrel' }], 1 / 60)
    expect(voicesOf(audio, 'pickup')).toHaveLength(0)
    audio.update(s, [{ type: 'refill', tick: 2, actorId: 1, weapon: 'kestrel' }], 1 / 60)
    const [v, ...rest] = voicesOf(audio, 'pickup')
    expect(rest).toHaveLength(0)
    expect(v).toMatchObject({ file: 'mag_in', rate: 1, gain: 0.8, pos: s.player.pos })
  })

  it('audio reads state but writes none: a seeded 600-tick match gives equal debugState with the audio module attached and not', async () => {
    const run = async (attach: boolean): Promise<string> => {
      const game = createGame(saltworks)
      startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 7 })
      const audio = createAudio({ ctx: makeCtx(), loader: loaderOk(), map: saltworks, settings: game.settings })
      if (attach) await audio.startAudio()
      for (let i = 0; i < 100; i++) {
        stepTicks(game, 6)
        const events = takeEvents(game)
        if (attach) audio.update(game.state, events, 0.1)
      }
      return JSON.stringify(debugState(game))
    }
    const a = await run(false)
    const b = await run(true)
    expect(JSON.parse(a).tick).toBe(600)
    expect(b).toBe(a)
  })

  it('a decode failure leaves the game running with one console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = makeCtx(true)
    const audio = createAudio({ ctx, loader: async () => new ArrayBuffer(8), map: arena() })
    // one file fails to decode: the others decode
    let n = 0
    ctx.decodeAudioData = () => (++n === 1 ? Promise.reject(new Error('bad')) : Promise.resolve(loudBuffer() as unknown as AudioBuffer))
    await audio.startAudio()
    expect(warn).toHaveBeenCalledTimes(1)
    const s = world()
    bot(s, 2, [50, 0, 10])
    expect(() => audio.update(s, [shot()], 1 / 60)).not.toThrow()
  })

  it('a loader that rejects for one URL (a 404 or a network error) logs one console.warn for that loader, that file is skipped and silent, the other files load and play, and nothing throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = makeCtx()
    const bad = 'audio/shot_rifle.ogg'
    const audio = createAudio({ ctx, loader: (u) => (u === bad ? Promise.reject(new Error('404')) : Promise.resolve(new ArrayBuffer(8))), map: arena() })
    await expect(audio.startAudio()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(ctx.decoded).toBe(63)
    const s = world()
    bot(s, 2, [50, 0, 10])
    audio.update(s, [shot({ pos: [50, 1.65, 20] }), shot({ tick: 2, weapon: 'hornet', pos: [50, 1.65, 20] })], 1 / 60)
    expect(voicesOf(audio, 'shot').map((v) => v.file)).toEqual(['shot_smg']) // the rifle is silent, the SMG plays
    expect(audio.skipped).toBe(1)
  })

  it('the shared reverb impulse response is between 0.8 and 1.2 s long outside a building and shorter inside a `buildings` footprint on Longshore', async () => {
    const { ctx, audio } = await boot(longshore)
    const s = world(longshore)
    const b = longshore.buildings![0]!
    s.player.pos = [-5, 0, -5]
    audio.update(s, [], 1 / 60)
    const conv = ctx.made.convolvers[0]!
    expect(conv.buffer!.duration).toBeGreaterThanOrEqual(0.8)
    expect(conv.buffer!.duration).toBeLessThanOrEqual(1.2)
    expect(audio.graph!.reverbSeconds).toBeCloseTo(conv.buffer!.duration, 9)
    s.player.pos = [(b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2]
    audio.update(s, [], 1 / 60)
    expect(conv.buffer!.duration).toBeLessThan(0.8)
    expect(audio.graph!.reverbSeconds).toBeCloseTo(conv.buffer!.duration, 9)
    expect(ctx.made.convolvers).toHaveLength(1) // one shared send
  })

  it('a shot from 40 m or more goes through a low-pass at 4 kHz or lower that falls with distance (the cut-off at 100 m is below that at 40 m) and has a larger reverb send than a shot at 10 m', async () => {
    const { audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 0])
    const at = (d: number, tick: number): Voice => {
      audio.update(s, [shot({ tick, pos: [50, 1.65, 50 - d] })], 1 / 60)
      return voicesOf(audio, 'shot').at(-1)!
    }
    const near = at(10, 1)
    const d40 = at(40, 2)
    const d100 = at(100, 3)
    expect(near.lowpass).toBeNull()
    expect(d40.lowpass!).toBeLessThanOrEqual(4000)
    expect(d100.lowpass!).toBeLessThan(d40.lowpass!)
    expect(d40.send).toBeGreaterThan(near.send)
    expect(d100.send).toBeGreaterThan(near.send)
  })

  it('a suppressed shot also starts one click voice and an unsuppressed shot none', async () => {
    const { audio } = await boot()
    const s = world()
    bot(s, 2, [50, 0, 20])
    audio.update(s, [shot({ pos: [50, 1.65, 30] })], 1 / 60)
    expect(voicesOf(audio, 'click')).toHaveLength(0)
    audio.update(s, [shot({ tick: 2, pos: [50, 1.65, 30], suppressed: true })], 1 / 60)
    expect(voicesOf(audio, 'click')).toHaveLength(1)
  })

  it('every URL names a file under audio/ and the 64 are unique (19 recordings and 45 clips in 9 groups of 5)', () => {
    expect(AUDIO_URLS).toHaveLength(64)
    expect(AUDIO_URLS.filter((u) => u.startsWith('audio/kenney/'))).toHaveLength(45)
    expect(AUDIO_URLS.filter((u) => !u.includes('/kenney/'))).toHaveLength(19)
    expect(AUDIO_URLS.every((u) => /^audio\/(kenney\/)?[a-z_0-9]+\.ogg$/.test(u))).toBe(true)
  })
})

/** The ten handling recordings (BL-199) and the 45 Kenney clips the owner has not dropped in yet. This list may only shrink: delete a name here when its file arrives; the test fails for a listed file that is present and for an unlisted file that is missing. */
const KNOWN_MISSING = [
  'audio/slide_a.ogg', 'audio/slide_b.ogg', 'audio/slide_c.ogg', 'audio/mag_in_b.ogg', 'audio/mag_in_c.ogg', 'audio/mag_in_d.ogg', 'audio/hammer_a.ogg', 'audio/hammer_b.ogg', 'audio/decock_a.ogg', 'audio/decock_b.ogg',
  'audio/kenney/footstep_concrete_000.ogg', 'audio/kenney/footstep_concrete_001.ogg', 'audio/kenney/footstep_concrete_002.ogg', 'audio/kenney/footstep_concrete_003.ogg', 'audio/kenney/footstep_concrete_004.ogg',
  'audio/kenney/footstep_wood_000.ogg', 'audio/kenney/footstep_wood_001.ogg', 'audio/kenney/footstep_wood_002.ogg', 'audio/kenney/footstep_wood_003.ogg', 'audio/kenney/footstep_wood_004.ogg',
  'audio/kenney/footstep_grass_000.ogg', 'audio/kenney/footstep_grass_001.ogg', 'audio/kenney/footstep_grass_002.ogg', 'audio/kenney/footstep_grass_003.ogg', 'audio/kenney/footstep_grass_004.ogg',
  'audio/kenney/impact_metal_light_000.ogg', 'audio/kenney/impact_metal_light_001.ogg', 'audio/kenney/impact_metal_light_002.ogg', 'audio/kenney/impact_metal_light_003.ogg', 'audio/kenney/impact_metal_light_004.ogg',
  'audio/kenney/impact_mining_000.ogg', 'audio/kenney/impact_mining_001.ogg', 'audio/kenney/impact_mining_002.ogg', 'audio/kenney/impact_mining_003.ogg', 'audio/kenney/impact_mining_004.ogg',
  'audio/kenney/impact_wood_light_000.ogg', 'audio/kenney/impact_wood_light_001.ogg', 'audio/kenney/impact_wood_light_002.ogg', 'audio/kenney/impact_wood_light_003.ogg', 'audio/kenney/impact_wood_light_004.ogg',
  'audio/kenney/impact_soft_medium_000.ogg', 'audio/kenney/impact_soft_medium_001.ogg', 'audio/kenney/impact_soft_medium_002.ogg', 'audio/kenney/impact_soft_medium_003.ogg', 'audio/kenney/impact_soft_medium_004.ogg',
  'audio/kenney/impact_punch_medium_000.ogg', 'audio/kenney/impact_punch_medium_001.ogg', 'audio/kenney/impact_punch_medium_002.ogg', 'audio/kenney/impact_punch_medium_003.ogg', 'audio/kenney/impact_punch_medium_004.ogg',
  'audio/kenney/impact_plate_light_000.ogg', 'audio/kenney/impact_plate_light_001.ogg', 'audio/kenney/impact_plate_light_002.ogg', 'audio/kenney/impact_plate_light_003.ogg', 'audio/kenney/impact_plate_light_004.ogg',
]

/** The ten new handling recordings (BL-199), a fixed list: the tests that play "the new files are missing" reject these, so they still hold after a file is dropped in and leaves KNOWN_MISSING. */
const NEW_TEN = ['slide_a', 'slide_b', 'slide_c', 'mag_in_b', 'mag_in_c', 'mag_in_d', 'hammer_a', 'hammer_b', 'decock_a', 'decock_b'].map((n) => `audio/${n}.ogg`)

describe('the audio files on disk (BL-112, regression of the "no gun sound" report)', () => {
  const pub = (u: string): string => fileURLToPath(new URL(`../public/${u}`, import.meta.url))

  it('every file the audio tables name exists under public/ and starts with OggS, except the KNOWN_MISSING files, which must still be absent (the list only shrinks)', () => {
    expect(KNOWN_MISSING.length).toBeLessThanOrEqual(55)
    expect(new Set(KNOWN_MISSING).size).toBe(KNOWN_MISSING.length)
    for (const u of KNOWN_MISSING) expect(AUDIO_URLS, `${u} is not a file the loader asks for`).toContain(u)
    for (const u of AUDIO_URLS) {
      const there = existsSync(pub(u))
      if (KNOWN_MISSING.includes(u)) expect(there, `${u} is on disk now: remove it from KNOWN_MISSING`).toBe(false)
      else {
        expect(there, `${u} is missing from public/`).toBe(true)
        expect(readFileSync(pub(u)).subarray(0, 4).toString('latin1'), `${u} is not an Ogg file`).toBe('OggS')
      }
    }
  })

  it('every file name the code and the shot table use is one the loader fetches', () => {
    const src = readFileSync(new URL('./audio.ts', import.meta.url), 'utf8')
    for (const row of Object.values(SHOT_SOUND)) if (row.file) expect(AUDIO_URLS).toContain(`audio/${row.file}.ogg`)
    for (const m of src.matchAll(/file: '([a-z_0-9]+)'/g)) expect(AUDIO_URLS, m[1]).toContain(`audio/${m[1]}.ogg`)
    for (const m of src.matchAll(/sample\('([a-z_]+)'/g)) expect(AUDIO_URLS, m[1]).toContain(`audio/kenney/${m[1]}_000.ogg`)
  })
})

describe('sources start once and the default loader skips a missing file (BL-112)', () => {
  it('every synthesised sound kind starts and stops without throwing on a context that enforces the real rules (start at most once, stop only after start)', async () => {
    const { audio } = await boot(arena([{ min: [48, 0, 25], max: [52, 3, 26], material: 'metal' }]))
    const s = world()
    bot(s, 2, [50, 0, 20])
    s.player.hp = 20
    s.player.grenadeFuse = 125 // BL-55 rule 11 (f): the first update sees 125 (no tick), the one after 119 (the 120 mark)
    const ev = (e: Partial<SimEvent> & { type: SimEvent['type'] }): SimEvent => ({ tick: 1, actorId: 2, ...e })
    expect(() => {
      audio.uiTick()
      audio.update(s, [shot({ pos: [50, 1.65, 20], suppressed: true }), shot({ tick: 2, weapon: 'petrel', pos: [50, 1.65, 20] }), shot({ tick: 3, actorId: 1, pos: [50, 1.65, 50] }),
        ev({ type: 'hit', pos: [50, 1, 25.5], normal: [0, 0, 1], weapon: 'kestrel' }), ev({ type: 'hit', actorId: 1, targetId: 2, zone: 'head', pos: [50, 1.7, 20] }),
        ev({ type: 'kill', actorId: 1, targetId: 2 }), ev({ type: 'explosion', actorId: 1, pos: [50, 1, 45], weapon: 'petrel' }), ev({ type: 'reload', weapon: 'breaker12', done: false }),
        ev({ type: 'reload', weapon: 'kestrel', done: true }), ev({ type: 'spawn', actorId: 1, pos: [50, 0, 50] }), ev({ type: 'capture', point: 'A' }), ev({ type: 'streak' }),
        ev({ type: 'match_end', winner: 'A', scores: { A: 1, B: 0 } })], 1 / 60)
      s.player.slot = 1
      s.player.grenadeFuse = 119
      s.player.grounded = false
      audio.update(s, [], 1 / 60)
      s.player.grounded = true
      audio.update(s, [], 1 / 60)
    }).not.toThrow()
    const kinds = new Set(audio.voices.map((v) => v.kind))
    for (const k of ['tick', 'body', 'whoosh', 'thump', 'click', 'crack', 'ricochet', 'kill', 'boom', 'debris', 'ringing', 'spawn', 'capture', 'streak', 'match_end', 'switch', 'land', 'heartbeat', 'fuse']) {
      if (k === 'crack' || k === 'ricochet') continue // chance and geometry: covered by their own lines
      expect(kinds.has(k), k).toBe(true)
    }
    for (const v of audio.voices) expect((v.src as unknown as FakeSource).startedAt, v.kind).not.toBeNull()
  })

  it('every sound kind named in audio.ts is started at least once, each source exactly once with a start before any stop (strict fake context; includes crack, ricochet and splash; BL-112 regression of the Start bug)', async () => {
    const named = new Set([...readFileSync(new URL('./audio.ts', import.meta.url), 'utf8').matchAll(/kind: '([a-z_0-9]+)'/g)].map((m) => m[1]!))
    const { ctx, audio } = await boot(arena([{ min: [48, 0, 25], max: [52, 3, 26], material: 'metal' }, { min: [55, -1, 55], max: [65, 0, 65], material: 'water' }]))
    const s = world()
    bot(s, 2, [50, 0, 20])
    const aimed = bot(s, 3, [50, 0, 20])
    aimed.mag = 0 // its reload below begins on an empty magazine: the `bolt` of the charging pull
    aimed.aimYaw = Math.PI // faces +z, the player: its shot passes the player's head (the crack)
    const walker = bot(s, 4, [60, 0, 60])
    walker.vel = [0, 0, -4.5]
    s.player.hp = 20
    const seen = new Set<string>()
    const update = (events: SimEvent[]): void => {
      ctx.currentTime += 3 // the voices of the last update have ended, so the 24-voice cap never hides a kind
      audio.update(s, events, 1 / 60)
      for (const v of audio.voices) seen.add(v.kind)
    }
    const ev = (e: Partial<SimEvent> & { type: SimEvent['type'] }): SimEvent => ({ tick: 1, actorId: 2, ...e })
    for (const e of [shot({ pos: [50, 1.65, 20], suppressed: true }), shot({ tick: 2, weapon: 'petrel', pos: [50, 1.65, 20] }), shot({ tick: 3, actorId: 1, pos: [50, 1.65, 50] }), shot({ tick: 4, actorId: 3, pos: [50, 1.65, 20] }),
      ev({ type: 'hit', actorId: 2, targetId: 1, zone: 'body', pos: [50, 1, 50] }), ev({ type: 'hit', actorId: 1, targetId: 2, zone: 'head', pos: [50, 1.7, 20] }),
      ev({ type: 'kill', actorId: 1, targetId: 2 }), ev({ type: 'explosion', actorId: 1, pos: [50, 1, 45], weapon: 'petrel' }), ev({ type: 'reload', weapon: 'breaker12', done: false }),
      ev({ type: 'reload', actorId: 3, weapon: 'kestrel', done: false }), ev({ type: 'reload', weapon: 'kestrel', done: true }), ev({ type: 'spawn', actorId: 1, pos: [50, 0, 50] }), ev({ type: 'capture', point: 'A' }), ev({ type: 'streak' }), ev({ type: 'pickup', actorId: 1, pos: [50, 0, 49], gained: [30, 32, 12] }),
      ev({ type: 'animal_hit', targetId: 4, pos: [50, 0.5, 40], weapon: 'kestrel', damage: 20 }), ev({ type: 'animal_down', targetId: 4, pos: [50, 0.5, 40], weapon: 'kestrel' }),
      ev({ type: 'match_end', winner: 'A', scores: { A: 1, B: 0 } })]) update([e])
    update([])
    audio.casingTink([50, 0.05, 45], 'sniper', 7) // BL-164: the tink of a bolt casing's first floor contact (`casing_tink`)
    for (const v of audio.voices) seen.add(v.kind)
    update(Array.from({ length: 40 }, (_, i) => ev({ type: 'hit', tick: 10 + i, pos: [50, 1, 25.5], normal: [0, 0, 1], weapon: 'kestrel' }))) // a metal wall: some of them ricochet
    for (let i = 0; i < 60; i++) update([]) // the walker's feet on the water: splash
    s.player.slot = 1
    s.player.grenadeFuse = 125 // BL-55 rule 11 (f): this update sees 125, the next 119 and starts the kind `fuse`
    update([])
    s.player.grounded = false
    s.player.grenadeFuse = 119
    update([])
    s.player.grounded = true
    update([])
    for (const run of await allRuns()) for (const v of run.voices) seen.add(v.kind) // the 28 cue kinds come from CUE_RECIPES, not from a literal `kind:` in audio.ts
    expect([...named].some((k) => k in CUE_RECIPES)).toBe(false) // `mag` and `bolt` left audio.ts
    for (const k of [...named, ...Object.keys(CUE_RECIPES)]) expect(seen.has(k), `kind '${k}' never started`).toBe(true)
    for (const v of audio.voices) {
      const src = v.src as unknown as FakeSource
      if (v.kind !== 'heartbeat') expect(src.startedAt, v.kind).not.toBeNull()
    }
  })

  it("audio.voices stays bounded over 2000 shots, and a voice whose source has ended leaves the pending list so the actor's next shot no longer cancels it (code review 1 B2, BL-112)", async () => {
    const { ctx, audio } = await boot(arena())
    const s = world()
    bot(s, 2, [50, 0, 20])
    for (let i = 0; i < 2000; i++) {
      ctx.currentTime += 1 // the voices of the last shot have ended: the 24-voice cap does not hide the growth
      audio.update(s, [shot({ tick: i + 1 })], 1 / 60)
    }
    expect(audio.voices.length).toBeGreaterThan(0)
    expect(audio.voices.length).toBeLessThanOrEqual(AUDIO.recorded)
    const h = { ctx, audio }
    const a = s.player
    equip(a, 'kestrel', 'p10')
    a.mag = 0
    reloadStart(audio, s, a)
    for (let i = 0; i < 85; i++) reloadTick(h, s, a) // 1.42 s: mag_in (0.605) is sounding, the seat cue (0.65) is scheduled
    const live = cuesOf(audio).filter((v) => v.end > ctx.currentTime && !v.cancelled)
    expect(live.length).toBeGreaterThan(0)
    const mag = cuesOf(audio).find((v) => v.kind === 'mag_seat')!
    expect(mag.end).toBeGreaterThan(ctx.currentTime) // still pending
    asSrc(mag.src).onended!() // the cue has played out
    audio.update(s, [shot({ tick: 5001, actorId: 1, pos: [50, 1.65, 50] })], 1 / 60) // a shot of a gun without pellets cancels no reload sound
    expect(live.every((v) => !v.cancelled)).toBe(true)
    audio.update(s, [shot({ tick: 5002, actorId: 1, pos: [50, 1.65, 50], weapon: 'breaker12' })], 1 / 60) // the interrupting shot of a per-shell gun cancels the cue voices of the shooter that are still pending
    expect(mag.cancelled).toBe(false)
    expect(live.filter((v) => v !== mag).every((v) => v.cancelled)).toBe(true)
  })
  it('the 8 pellets of one shot are one hurt sound and a blast that hurts the player also sounds one; two shooters are two (code review 1 F2, F6, BL-112)', async () => {
    const { audio } = await boot(arena())
    const s = world()
    bot(s, 2, [50, 0, 20])
    bot(s, 3, [50, 0, 20])
    const pellet = (actorId: number, zone?: 'body'): SimEvent => ({ type: 'hit', tick: 9, actorId, targetId: 1, zone, damage: 10, pos: [50, 1, 50], weapon: 'breaker12' })
    audio.update(s, Array.from({ length: 8 }, () => pellet(2, 'body')), 1 / 60)
    expect(voicesOf(audio, 'hurt')).toHaveLength(1)
    audio.update(s, [pellet(2, 'body'), pellet(3, 'body')], 1 / 60)
    expect(voicesOf(audio, 'hurt')).toHaveLength(3) // a new update is a new count
    const blast = { type: 'hit', tick: 10, actorId: 3, targetId: 1, damage: 50, pos: [50, 1, 50], weapon: 'petrel' } as SimEvent // no zone
    audio.update(s, [blast], 1 / 60)
    expect(voicesOf(audio, 'hurt')).toHaveLength(4)
  })

  it('the player-hurt voice is low-passed at 1200 Hz (verify round 3, BL-112 table)', async () => {
    const { audio } = await boot(arena())
    const s = world()
    bot(s, 2, [50, 0, 20])
    audio.update(s, [{ type: 'hit', tick: 3, actorId: 2, targetId: 1, zone: 'body', damage: 10, pos: [50, 1, 50], weapon: 'kestrel' }], 1 / 60)
    const hurt = voicesOf(audio, 'hurt')
    expect(hurt).toHaveLength(1)
    expect(hurt[0]!.lowpass).toBe(1200)
  })

  it('the 8 pellets of one player shot that hit a bot start one hitmarker tick and one impact sound (code review 2 B1, BL-112)', async () => {
    const { audio } = await boot(arena())
    const s = world()
    bot(s, 2, [50, 0, 20])
    const pellet: SimEvent = { type: 'hit', tick: 9, actorId: 1, targetId: 2, zone: 'body', damage: 10, pos: [50, 1, 20], weapon: 'breaker12' }
    audio.update(s, Array.from({ length: 8 }, () => pellet), 1 / 60)
    expect(voicesOf(audio, 'tick')).toHaveLength(1)
    expect(voicesOf(audio, 'impact_punch_medium')).toHaveLength(1)
  })

  it('at most 24 voices play counting the ones with no position: UI ticks and hurt sounds at a full cap take a slot from the farthest voice, never add one (code review 2 B2, BL-112)', async () => {
    const { ctx, audio } = await boot(arena())
    const s = world()
    for (let i = 0; i < 30; i++) bot(s, 2 + i, [50, 0, 5 + i])
    audio.update(s, Array.from({ length: 30 }, (_, i) => shot({ tick: 1 + i, actorId: 2 + i, pos: [50, 1.65, 5 + i] })), 1 / 60)
    const playing = (): number => audio.voices.filter((v) => v.end > ctx.currentTime && !stopped(v) && !v.cancelled).length
    expect(playing()).toBeLessThanOrEqual(24)
    for (let i = 0; i < 10; i++) audio.uiTick()
    expect(playing()).toBeLessThanOrEqual(24)
    expect(voicesOf(audio, 'tick').length).toBeGreaterThan(0)
  })

  it('the Longshore sea wash is silent from 60 m: nothing feeds its distance gain, so its value is its output (code review 2 B3, BL-112)', async () => {
    const { ctx, audio } = await boot(longshore)
    const s = world(longshore)
    s.player.pos = [longshore.bounds.min[0] + 70, 0, 45]
    audio.update(s, [], 1 / 60)
    const sea = audio.graph!.sea!
    expect(sea.gain.value).toBe(0)
    const fed = [...ctx.made.gains, ...ctx.made.sources].some((n) => n.to.includes(sea.gain as never))
    expect(fed).toBe(false)
  })

  it('while the context is not running nothing is queued: a shot starts no voice and counts as skipped (code review 2 B6, BL-112)', async () => {
    const { ctx, audio } = await boot(arena())
    const s = world()
    bot(s, 2, [50, 0, 20])
    ;(ctx as unknown as { state: string }).state = 'suspended'
    audio.update(s, [shot()], 1 / 60)
    expect(audio.voices).toHaveLength(0)
    expect(audio.skipped).toBe(1)
    ;(ctx as unknown as { state: string }).state = 'running'
    audio.update(s, [shot({ tick: 2 })], 1 / 60)
    expect(audio.voices.length).toBeGreaterThan(0)
  })

  it('a browser with no AudioContext logs one warning and stays silent; a voice keeps the position it played at (code review 2 C7, C4)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const none = createAudio({ loader: loaderOk(), map: arena() })
    await none.startAudio()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(none.graph).toBeNull()
    const { ctx, audio } = await boot(arena())
    const s = world()
    const b = bot(s, 2, [50, 0, 30])
    b.mag = 1
    reloadStart(audio, s, b)
    for (let i = 0; i < 90; i++) reloadTick({ ctx, audio }, s, b)
    const cue = cuesOf(audio)[0]! // the bot's first loud cue
    expect(cue.kind).toBe('mag_in')
    const was = [...cue.pos!]
    expect(was).toEqual([50, 0, 30])
    b.pos[0] += 30 // the actor walks on
    expect(cue.pos).toEqual(was)
  })

  it('a refused ctx.resume() on the first and on a later click is not an unhandled rejection (code review 1 F4, BL-112)', async () => {
    const ctx = makeCtx()
    ctx.resume = () => Promise.reject(new Error('NotAllowedError'))
    const audio = createAudio({ ctx, loader: loaderOk(), map: arena() })
    await audio.startAudio()
    await audio.startAudio()
    await new Promise((r) => setTimeout(r, 0)) // vitest fails the run on an unhandled rejection
    expect(audio.graph).not.toBeNull()
  })

  it('the default loader treats a response that is not ok, is HTML or does not start with OggS as a missing file: one console.warn for all of them, the real ones still load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]).buffer
    vi.stubGlobal('fetch', (url: string) => {
      if (url.includes('kenney')) return Promise.resolve(new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } })) // a dev server's index page
      if (url.includes('bolt')) return Promise.resolve(new Response('missing', { status: 404 }))
      if (url.includes('casing')) return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200, headers: { 'content-type': 'audio/ogg' } })) // not Ogg
      return Promise.resolve(new Response(ogg.slice(0), { status: 200, headers: { 'content-type': 'audio/ogg' } }))
    })
    const ctx = makeCtx()
    const audio = createAudio({ ctx, map: arena() })
    await audio.startAudio()
    expect(warn).toHaveBeenCalledTimes(1) // 45 clips, the bolt and the casing: one warning
    expect(String(warn.mock.calls[0]![0])).toContain('47 of 64')
    expect(ctx.decoded).toBe(17) // the other 17 recordings are decoded
  })
})

describe('audible sound (BL-112, owner yes 2026-12-11)', () => {
  const asBuf = (b: ReturnType<typeof loudBuffer>): AudioBuffer => b as unknown as AudioBuffer

  it('leadIn: a buffer whose first sample at or above 0.02 is at 1.0 s gives 0.98 s, one that is loud at once gives 0; a voice of that buffer starts its source with that offset and ends at at + (duration - offset) / rate', async () => {
    expect(leadIn(asBuf(loudBuffer(1.0, 2)))).toBeCloseTo(0.98, 9)
    expect(leadIn(asBuf(loudBuffer(0, 2)))).toBe(0)
    expect(leadIn(asBuf(loudBuffer(0.01, 2)))).toBe(0) // 10 ms of silence: 20 ms earlier is before the start
    const quiet = loudBuffer(1.0, 2)
    quiet.getChannelData()[7999] = 0.0199 // below the threshold: not the start
    expect(leadIn(asBuf(quiet))).toBeCloseTo(0.98, 9)
    const left = new Float32Array(16000)
    const right = new Float32Array(16000)
    right[12000] = -0.5 // a negative sample on the second channel counts
    expect(leadIn({ duration: 2, sampleRate: 8000, numberOfChannels: 2, getChannelData: (ch: number) => (ch ? right : left) } as unknown as AudioBuffer)).toBeCloseTo(1.48, 9)
    expect(leadIn(asBuf({ ...loudBuffer(0, 1), getChannelData: () => new Float32Array(8000) }))).toBe(0) // all silence: nothing to skip
    // the voice: a sniper shot (rate 0.8) of a file whose first second is silent
    const ctx = makeCtx()
    ctx.decodeAudioData = () => Promise.resolve(loudBuffer(1.0, 2) as unknown as AudioBuffer)
    const audio = createAudio({ ctx, loader: loaderOk(), map: arena() })
    await audio.startAudio()
    const s = world()
    ctx.currentTime = 5
    audio.update(s, [shot({ actorId: 1, weapon: 'longwatch', pos: [50, 1.65, 50] })], 1 / 60)
    const v = voicesOf(audio, 'shot')[0]!
    const src = v.src as unknown as FakeSource
    expect(v.rate).toBe(0.8)
    expect(src.offset).toBeCloseTo(0.98, 9) // the file's own seconds: not divided by the rate
    expect(v.end).toBeCloseTo(v.at + (2 - 0.98) / 0.8, 9)
  })

  it('the output chain is master, masterLp, a compressor with the numbers above, then destination', async () => {
    const { ctx, audio } = await boot()
    const g = audio.graph!
    expect(ctx.made.compressors).toEqual([g.limiter])
    expect((g.master as unknown as FakeNode).to).toContain(g.masterLp)
    expect((g.masterLp as unknown as FakeNode).to).toEqual([g.limiter])
    expect((g.limiter as unknown as FakeNode).to).toEqual([ctx.destination])
    expect(ctx.destination.to).toEqual([])
    const l = g.limiter
    expect([l.threshold.value, l.knee.value, l.ratio.value, l.attack.value, l.release.value]).toEqual([-6, 0, 20, 0.001, 0.2])
  })

  it("soundStatus() is 'starting' before startAudio, 'on' when the context runs, 'blocked' when it is suspended after Start, 'muted' at volume 0; one console.warn when the context is not running 1 s after Start; a second startAudio() resumes a suspended context", async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const settings: Settings = { ...DEFAULT_SETTINGS }
      const ctx = makeCtx()
      const audio = createAudio({ ctx, loader: loaderOk(), map: arena(), settings })
      expect(audio.soundStatus()).toBe('starting')
      const started = audio.startAudio()
      expect(audio.soundStatus()).toBe('starting') // the graph exists, the files are not decoded yet
      await started
      expect(audio.soundStatus()).toBe('on')
      vi.advanceTimersByTime(1500)
      expect(warn).not.toHaveBeenCalled() // running: no warning
      settings.volume = 0
      expect(audio.soundStatus()).toBe('muted')
      settings.volume = 50
      ;(ctx as { state: string }).state = 'suspended'
      expect(audio.soundStatus()).toBe('blocked')
      const resumed = ctx.resumed
      await audio.startAudio()
      expect(ctx.resumed).toBe(resumed + 1) // a later click resumes it
      expect(warn).not.toHaveBeenCalled() // a second Start starts no second timer
      // a context that never runs: one warning 1 s after Start, none before
      const stuck = makeCtx()
      ;(stuck as { state: string }).state = 'suspended'
      const b = createAudio({ ctx: stuck, loader: loaderOk(), map: arena(), settings })
      await b.startAudio()
      expect(b.soundStatus()).toBe('blocked')
      vi.advanceTimersByTime(999)
      expect(warn).not.toHaveBeenCalled()
      vi.advanceTimersByTime(2)
      expect(warn).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(5000)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('reload sounds (BL-153, BL-156, BL-157)', () => {
  /** The cue count of a run: a list's length, or two a shell for a per-shell gun. */
  const expectedCues = (r: Run): number => (r.cls === 'shotgun' ? 2 * (r.empty ? GUNS[r.gun]!.mag : 3) : cuesFor(r.cls, r.empty).length)

  it('a Kestrel reload from mag 0 starts its 11 cues at the cue-table times (within 20 ms) of the 2.2 s reload and one from mag 1 starts 10 (no mag_drop)', async () => {
    // Amended 2026-12-20 (rack on every reload), RK5: the rack cues are in both lists, so a partial reload starts 10 (it was 8)
    let checked = 0
    for (const [mag, count] of [[0, 11], [1, 10]] as const) {
      const r = await playerReload('kestrel', mag)
      const list = cuesFor('rifle', mag === 0)
      const cues = cuesOf(r.audio)
      expect(cues, `mag ${mag}`).toHaveLength(count)
      cues.forEach((v, i) => {
        expect(v.kind).toBe(list[i]!.kind)
        expect(Math.abs(v.at - (list[i]!.at * 2.2 + v.dist / 343)), `${mag} ${v.kind}`).toBeLessThan(0.02)
        checked++
      })
      expect(cues.some((v) => v.kind === 'mag_drop'), `mag ${mag}`).toBe(mag === 0)
      for (const k of ['rack_back', 'rack_fwd']) expect(cues.some((v) => v.kind === k), `mag ${mag} ${k}`).toBe(true)
    }
    expect(checked).toBe(21)
  })

  it('cues start lazily: right after the reload event at most 2 voices of that actor exist (the cues within 0.12 s), and a full Hailstone reload never has more than 3 cue voices of one actor alive at any update tick, while all 14 start over the 3.0 s; every gun of the 18 stays within the per-class maximum of BL-157', async () => {
    const h = await boot()
    const s = world()
    const a = s.player
    equip(a, 'hailstone', 'p10')
    a.mag = 0
    reloadStart(h.audio, s, a)
    expect(cuesOf(h.audio).length).toBeLessThanOrEqual(2)
    let worst = 0
    for (let i = 0; i < 400; i++) {
      const done = reloadTick(h, s, a)
      worst = Math.max(worst, cuesOf(h.audio).filter((v) => v.end > h.ctx.currentTime).length)
      if (done) break
    }
    expect(cuesOf(h.audio)).toHaveLength(14)
    expect(worst).toBeLessThanOrEqual(3)
    let runs = 0
    for (const gun of Object.keys(GUNS)) {
      for (const empty of [true, false]) {
        const m = await boot()
        const ms = world()
        const ma = ms.player
        equip(ma, gun, 'p10')
        ma.mag = empty ? 0 : Math.max(1, GUNS[gun]!.mag - 3)
        reloadStart(m.audio, ms, ma)
        let max = 0
        for (let i = 0; i < 3000; i++) {
          const done = reloadTick(m, ms, ma)
          max = Math.max(max, cuesOf(m.audio).filter((v) => v.end > m.ctx.currentTime).length)
          if (done) break
        }
        expect(max, `${gun} ${empty ? 'empty' : 'partial'}`).toBeLessThanOrEqual(MAX_ALIVE[gunClassOf(gun)])
        expect(max, `${gun} ${empty ? 'empty' : 'partial'}`).toBeGreaterThan(0)
        runs++
      }
    }
    expect(runs).toBe(36) // 18 guns, two variants
  })

  it('a pause in the middle of a Hailstone reload (phase paused for 10 s of updates) stops the sounding cues and starts none, and on return to live the remaining cues start at their u (read from reloadTicks), the cues that had a voice scheduled but not yet sounding at the pause start again (next is rewound), and a cue overdue by more than 0.1 s after a 1 s frame gap is dropped while one overdue by 0.05 s starts at once', async () => {
    const h = await boot()
    const s = world()
    const a = s.player
    equip(a, 'hailstone', 'p10')
    a.mag = 0
    reloadStart(h.audio, s, a)
    let guard = 0
    while (!cuesOf(h.audio).some((v) => v.at > h.ctx.currentTime) || cuesOf(h.audio).length < 5) {
      reloadTick(h, s, a)
      expect(++guard).toBeLessThan(400)
    }
    const now = h.ctx.currentTime
    const scheduled = cuesOf(h.audio).filter((v) => v.at > now).map((v) => v.kind) // a voice that exists but has not begun to sound
    const sounding = cuesOf(h.audio).filter((v) => v.at <= now && v.end > now)
    expect(scheduled.length).toBeGreaterThan(0)
    const ticksLeft = a.reloadTicks
    s.phase = 'paused'
    h.audio.update(s, [], 1 / 60)
    expect(sounding.every((v) => v.cancelled)).toBe(true)
    expect(cuesOf(h.audio).filter((v) => v.at > now).every((v) => v.cancelled)).toBe(true)
    const count = cuesOf(h.audio).length
    for (let i = 0; i < 600; i++) {
      h.ctx.currentTime += 1 / 60
      h.audio.update(s, [], 1 / 60)
    }
    expect(cuesOf(h.audio)).toHaveLength(count) // no cue voice starts while paused
    expect(a.reloadTicks).toBe(ticksLeft)
    s.phase = 'live'
    const back = h.ctx.currentTime
    h.audio.update(s, [], 1 / 60)
    for (let i = 0; i < 400; i++) if (reloadTick(h, s, a)) break
    const all = cuesOf(h.audio)
    const want = [...cuesFor('lmg', true).map((q) => q.kind), ...scheduled].sort()
    expect(all.map((v) => v.kind).sort(), 'the scheduled cues play twice, the sounding ones once').toEqual(want)
    for (const v of all.filter((x) => x.at >= back)) expect(v.cancelled).toBe(false)
    // a frame gap: a Kestrel reload with 1 s skipped in one frame, then 0.05 s overdue
    const g = await boot()
    const gs = world()
    const ga = gs.player
    equip(ga, 'kestrel', 'p10')
    ga.mag = 1
    reloadStart(g.audio, gs, ga)
    expect(cuesOf(g.audio).map((v) => v.kind)).toEqual(['cloth'])
    const N = ticks(2.2)
    ga.reloadTicks = N - 83 // 83 ticks in: mag_in (0.605 = tick 79.86) is 0.052 s overdue, mag_hook (0.56 = tick 73.9) 0.152 s
    g.ctx.currentTime += 83 / 60
    gs.tick += 83
    g.audio.update(gs, [], 1 / 60)
    expect(cuesOf(g.audio).slice(1).map((v) => v.kind)).toEqual(['mag_in', 'mag_seat'])
    const mi = cuesOf(g.audio)[1]!
    expect(mi.at - g.ctx.currentTime).toBeLessThan(0.01) // at once (the travel delay of 1.65 m is 5 ms)
  })

  it('the player\'s reload plays every cue of the list; a bot 20 m away plays only the loud cues of the list (4 of a Kestrel\'s 11 from mag 0, plus the travel delay of 58 ms) and one 30 m away plays none; a bot at 30 m at the start that walks to 20 m before a cue is scheduled plays that cue; a bodyguard follows the bot rule, and a bot\'s `done` click follows the 25 m rule', async () => {
    const list = cuesFor('rifle', true)
    expect(list.filter((q) => q.loud)).toHaveLength(4)
    const player = await playerReload('kestrel', 0)
    expect(cuesOf(player.audio)).toHaveLength(11)
    for (const team of ['B', 'A'] as const) {
      const h = await boot()
      const s = world()
      const b = bot(s, 2, [50, 0, 30], team) // 20 m (a bodyguard is a bot of the player's team)
      b.mag = 0
      reloadStart(h.audio, s, b)
      reloadRun(h, s, b)
      const cues = cuesOf(h.audio)
      const loud = list.filter((q) => q.loud)
      expect(cues.map((v) => v.kind), team).toEqual(loud.map((q) => q.kind))
      cues.forEach((v, i) => {
        expect(Math.abs(v.at - (loud[i]!.at * 2.2 + 20.07 / 343)), `${team} ${v.kind}`).toBeLessThan(0.02)
        expect(v.priority).toBeUndefined()
      })
      expect(voicesOf(h.audio, 'click')).toHaveLength(1) // done at 20 m
    }
    const far = await boot()
    const fs = world()
    const fb = bot(fs, 2, [50, 0, 20]) // 30 m
    fb.mag = 0
    reloadStart(far.audio, fs, fb)
    reloadRun(far, fs, fb)
    expect(far.audio.voices).toHaveLength(0) // no cue and no done click
    // walks to 20 m before mag_in (0.605 of 2.2 s) is scheduled
    const w = await boot()
    const ws = world()
    const wb = bot(ws, 2, [50, 0, 20])
    wb.mag = 1
    reloadStart(w.audio, ws, wb)
    for (let i = 0; i < 60; i++) reloadTick(w, ws, wb) // 1.0 s: still 30 m away, nothing
    expect(cuesOf(w.audio)).toHaveLength(0)
    wb.pos[2] = 30
    reloadRun(w, ws, wb)
    // Amended 2026-12-20 (rack round 1), RR8: this bot has mag 1, and its list (10 cues) has the rack in it now: it hears the three loud cues it was close enough for (it expected only mag_in)
    expect(cuesOf(w.audio).map((v) => v.kind)).toEqual(['mag_in', 'rack_back', 'rack_fwd'])
    expect(cuesOf(w.audio)[0]!.pos).toEqual([50, 0, 30])
    // a bot at 20 m from mag 1 hears 3 of the Kestrel's 10 cues (the bot at 20 m from mag 0 hears 4 of 11)
    const near1 = await boot()
    const ns = world()
    const nb = bot(ns, 2, [50, 0, 30])
    nb.mag = 1
    reloadStart(near1.audio, ns, nb)
    reloadRun(near1, ns, nb)
    expect(cuesOf(near1.audio).map((v) => v.kind)).toEqual(['mag_in', 'rack_back', 'rack_fwd'])
  })

  it('after 40 shots at 900 rpm the player\'s Hailstone reload still starts all 14 cues; a priority cue evicts the eligible voice with the earliest end, never a hurt, kill, boom, blast, ringing or ui voice; a priority voice is not evicted by a non-priority newcomer, which follows the farthest-first rule among the others', async () => {
    const h = await boot()
    const s = world()
    const a = s.player
    equip(a, 'hailstone', 'p10')
    a.mag = 0
    // the clock is held, so every tail of the 40 shots (1 s files) still sounds
    h.audio.update(s, Array.from({ length: 40 }, (_, i) => shot({ tick: 1 + i * 4, actorId: 1, weapon: 'hailstone', pos: [50, 1.65, 50] })), 1 / 60)
    const playing = (): Voice[] => h.audio.voices.filter((v) => v.end > h.ctx.currentTime && !stopped(v) && !v.cancelled)
    expect(playing()).toHaveLength(24)
    reloadStart(h.audio, s, a)
    reloadRun(h, s, a)
    const cues = cuesOf(h.audio)
    expect(cues).toHaveLength(14)
    expect(cues.every((v) => v.priority === true)).toBe(true)
    expect(cues.every((v) => !stopped(v) && !v.cancelled)).toBe(true) // none of the cues was evicted
    // eligibility and the earliest end: a nearby blast (blast, boom, ringing, debris), a hurt, two kills, ui ticks, then shots until the cap is full
    const e = await boot()
    const es = world()
    bot(es, 2, [50, 0, 20]) // the shooter of the shots below: 30 m from the player, so no casing and no crack
    const ea = es.player
    equip(ea, 'kestrel', 'p10')
    ea.mag = 0
    e.audio.update(es, [
      { type: 'explosion', tick: 1, actorId: 1, pos: [50, 1.65, 45], weapon: 'petrel' },
      { type: 'hit', tick: 1, actorId: 9, targetId: 1, zone: 'body', damage: 10, pos: [50, 1, 50], weapon: 'kestrel' },
      { type: 'kill', tick: 1, actorId: 1, targetId: 9, weapon: 'kestrel' },
    ], 1 / 60)
    for (let i = 0; i < 3; i++) e.audio.uiTick()
    e.audio.update(es, Array.from({ length: 20 }, (_, i) => shot({ tick: 5 + i, actorId: 2, pos: [50, 1.65, 50 - 11 - 2 * i] })), 1 / 60)
    const guarded = e.audio.voices.filter((v) => ['hurt', 'kill', 'boom', 'blast', 'ringing'].includes(v.kind) || v.bus === 'ui')
    expect(guarded.length).toBeGreaterThanOrEqual(9)
    const full = (): Voice[] => e.audio.voices.filter((v) => v.end > e.ctx.currentTime && !stopped(v) && !v.cancelled)
    expect(full()).toHaveLength(24)
    const eligible = full().filter((v) => !guarded.includes(v) && !v.priority)
    const earliest = Math.min(...eligible.map((v) => v.end))
    const goneBefore = e.audio.voices.filter((v) => stopped(v))
    reloadStart(e.audio, es, ea) // the cloth at 0.02 of the reload is within the look-ahead
    const cloth = cuesOf(e.audio)[0]!
    expect(cloth.kind).toBe('cloth')
    const gone = e.audio.voices.filter((v) => stopped(v) && !goneBefore.includes(v))
    expect(gone).toHaveLength(1)
    expect(gone[0]!.end).toBe(earliest)
    expect(guarded.every((v) => !stopped(v) && !v.cancelled)).toBe(true)
    expect(full()).toHaveLength(24)
    // a non-priority newcomer (a bot shot 1 m away, a hurt) never takes the cue's slot while a farther non-priority voice can go
    const cue = cuesOf(e.audio)[0]!
    e.audio.update(es, Array.from({ length: 12 }, (_, i) => shot({ tick: 30 + i, actorId: 2, pos: [50, 1.65, 49] })), 1 / 60)
    e.audio.update(es, [{ type: 'hit', tick: 40, actorId: 2, targetId: 1, zone: 'body', damage: 10, pos: [50, 1, 50], weapon: 'kestrel' }], 1 / 60)
    expect(stopped(cue) || cue.cancelled).toBe(false)
    expect(full().length).toBeLessThanOrEqual(24)
    expect(full()).toContain(cue)
  })

  it('every cue voice is positioned at the actor\'s pos, occluded behind a solid box and counted against the cap of 24: at most 24 voices play and the farthest non-priority voice is dropped with 30 reloading actors', async () => {
    const h = await boot()
    const s = world()
    const bots = Array.from({ length: 30 }, (_, i) => bot(s, 2 + i, [50 + (i % 2), 0, 50 - 2 - i * 0.7]))
    const events: SimEvent[] = []
    for (const b of bots) {
      b.mag = 0
      b.reloading = true
      b.reloadTicks = ticks(2.2) - 36 // mag_drop (0.28 of the reload) is due within the look-ahead, the cues before it are overdue
      events.push({ type: 'reload', tick: 1, actorId: b.id, weapon: 'kestrel', done: false })
    }
    h.audio.update(s, events, 1 / 60)
    const cues = cuesOf(h.audio)
    expect(cues.every((v) => v.kind === 'mag_drop')).toBe(true)
    expect(cues.length).toBeLessThanOrEqual(24)
    expect(cues).toHaveLength(24)
    const playing = cues.filter((v) => !stopped(v))
    expect(playing).toHaveLength(24)
    for (const v of playing) expect(bots.some((b) => v.pos![0] === b.pos[0] && v.pos![2] === b.pos[2])).toBe(true)
    const reach = Math.max(...playing.map((v) => v.dist))
    const dists = bots.map((b) => Math.hypot(b.pos[0] - 50, 1.65, b.pos[2] - 50)).sort((x, y) => x - y)
    expect(reach).toBeCloseTo(dists[23]!, 9) // the 24 nearest play, the 6 farthest are dropped
    // behind a solid box a cue is muffled like any other voice
    const map = arena([{ min: [40, 0, 39], max: [60, 4, 41], material: 'concrete' }])
    const o = await boot(map)
    const os = world(map)
    const ob = bot(os, 2, [50, 0, 30])
    ob.mag = 0
    ob.reloading = true
    ob.reloadTicks = ticks(2.2) - 36
    o.audio.update(os, [{ type: 'reload', tick: 1, actorId: 2, weapon: 'kestrel', done: false }], 1 / 60)
    const v = cuesOf(o.audio)[0]!
    expect(v.lowpass).toBe(900)
    expect(v.gain).toBeCloseTo(0.6 * 1 * 10 ** (-6 / 20), 12)
  })

  it('the cue recipes build as the spec says: a voice of a three-layer recipe starts src and every extra source once and stops each once at at + dur, a cancel fades the out gain over 10 ms and stops every extra source at now + 0.01 (read from the fake\'s stopAt) and an eviction stops them too', async () => {
    // the Kestrel's mag_in: its layers (a modal layer's partials each), the recorded clip and no class extra (Amended 2026-12-20 (reload sounds), BL-167: counted from the recipe)
    const p = await midReload('kestrel', 1, 80)
    const v = cuesOf(p.audio).find((x) => x.kind === 'mag_in')!
    expect(1 + v.extra.length).toBe(sourceCount('rifle', 'mag_in', true))
    const sources = [v.src, ...v.extra].map(asSrc)
    for (const n of sources) {
      expect(n.startedAt).toBe(v.at)
      expect(n.stops).toEqual([v.end])
    }
    expect(v.end - v.at).toBeCloseTo(Math.max(recipeDur(CUE_RECIPES.mag_in), sliceOf('rifle', 'mag_in').fade), 9) // the longest layer, or the recorded layer's delay and fade (BL-168, BL-200)
    expect(v.file).toBeUndefined()
    // a cancel
    const now = p.ctx.currentTime
    p.s.player.slot = 1
    p.audio.update(p.s, [], 1 / 60)
    expect(v.cancelled).toBe(true)
    for (const n of sources) {
      expect(n.stops).toEqual([v.end, now + 0.01])
      expect(n.stopAt).toBeCloseTo(now + 0.01, 9)
      expect(n.stopped).toBe(false)
    }
    const fade = p.ctx.made.gains.filter((g) => g.gain.calls.some((c) => c[0] === 'ramp' && c[1] === 0 && Math.abs(c[2] - (now + 0.01)) < 1e-9))
    expect(fade.length).toBeGreaterThanOrEqual(1)
    // an eviction: a bot's mag_in voice (non-priority, 20 m) is the earliest to end when the cap is full and the player's cloth arrives
    const h = await boot()
    const s = world()
    const b = bot(s, 2, [50, 0, 30])
    b.mag = 1
    b.reloading = true
    b.reloadTicks = ticks(2.2) - 80
    h.audio.update(s, [{ type: 'reload', tick: 1, actorId: 2, weapon: 'kestrel', done: false }], 1 / 60)
    const victim = cuesOf(h.audio)[0]!
    expect(victim.kind).toBe('mag_in')
    expect(1 + victim.extra.length).toBe(sourceCount('rifle', 'mag_in', true))
    h.audio.update(s, Array.from({ length: 30 }, (_, i) => shot({ tick: 2 + i, actorId: 2, pos: [50, 1.65, 5] })), 1 / 60) // 45 m: farther than the cue (no body layer that far), so it survives
    expect(h.audio.voices.filter((x) => x.end > h.ctx.currentTime && !stopped(x))).toHaveLength(24)
    const pl = s.player
    equip(pl, 'kestrel', 'p10')
    pl.mag = 1
    reloadStart(h.audio, s, pl)
    expect(cuesOf(h.audio).at(-1)!.kind).toBe('cloth')
    expect(stopped(victim)).toBe(true)
    for (const n of victim.extra) expect(asSrc(n).stopped).toBe(true)
  })

  it('the grain: a noise layer starts at the offset seed x (bufferSeconds - dur), read from the fake source\'s recorded offset (the same seed gives the same offset, two different seeds two different offsets, offset + the cue\'s dur never past the buffer), an oscillator is started without an offset, and the seed a cue gets is hash(tick * 7 + actorId + cueIndex)', async () => {
    const offsetsAt = async (tick: number): Promise<number[]> => {
      const h = await boot()
      const s = world()
      s.tick = tick
      equip(s.player, 'kestrel', 'p10')
      s.player.mag = 1
      reloadStart(h.audio, s, s.player)
      const cloth = cuesOf(h.audio)[0]!
      expect(cloth.kind).toBe('cloth')
      return [asSrc(cloth.src).offset!]
    }
    const [o5] = await offsetsAt(5)
    const cue = async (tick: number): Promise<Voice> => {
      const h = await boot()
      const s = world()
      s.tick = tick
      equip(s.player, 'kestrel', 'p10')
      s.player.mag = 1
      reloadStart(h.audio, s, s.player)
      return cuesOf(h.audio)[0]!
    }
    const cloth = await cue(5)
    expect(o5).toBeCloseTo(hash(5 * 7 + 1 + 0) * (2 - (cloth.end - cloth.at)), 12) // the player (actor 1), cue 0: the cloth; the grain leaves room for the whole CUE (its longest layer) in the 2 s noise buffer
    expect((await offsetsAt(5))[0]).toBe(o5)
    expect((await offsetsAt(6))[0]).not.toBe(o5)
    let noise = 0
    let osc = 0
    for (const r of await allRuns()) {
      for (const v of r.voices) {
        layerPairs(v, r.cls).forEach(({ l, n, i }) => {
          const o = n.offset
          if (l.src === 'noise') {
            expect(o, `${r.cls} ${v.kind} layer ${i}`).toBeDefined()
            expect(o!).toBeGreaterThanOrEqual(0)
            expect(o! + (v.end - v.at)).toBeLessThanOrEqual(2 + 1e-9) // the whole cue, not only this layer
            noise++
          } else {
            expect(o, `${r.cls} ${v.kind} layer ${i}`).toBeUndefined()
            osc++
          }
        })
      }
    }
    expect(noise).toBeGreaterThan(100)
    expect(osc).toBeGreaterThan(100)
  })

  it('the grain of EVERY noise layer (review B2 S7): each noise layer of each cue of each class starts at hash(tick x 7 + actorId + cueIndex) x (buffer seconds - the cue dur), with the tick of the frame that scheduled the cue, and each of the 28 kinds is heard at three or more different offsets', async () => {
    const seen = new Map<string, Set<number>>()
    let layers = 0
    for (const cls of Object.keys(CLASS_GUN) as GunClass[]) {
      for (const start of [0, 3, 8, 13, 21, 29, 34, 41, 52, 60, 67, 75]) {
        const h = await boot()
        const s = world()
        s.tick = start
        equip(s.player, CLASS_GUN[cls], 'p10')
        s.player.mag = 0
        const known = new Map<Voice, [number, number]>() // the tick that scheduled a cue and its index in the list (a shell gun's index is that of the cycle)
        const note = (): void => {
          for (const v of cuesOf(h.audio)) if (!known.has(v)) known.set(v, [s.tick, cls === 'shotgun' ? known.size % 2 : known.size])
        }
        reloadStart(h.audio, s, s.player)
        note()
        for (let i = 0; i < 3000; i++) {
          const done = reloadTick(h, s, s.player)
          note()
          if (done) break
        }
        for (const [v, [tick, index]] of known) {
          layerPairs(v, cls).forEach(({ l, n, i }) => {
            if (l.src !== 'noise') return
            expect(n.offset, `${cls} start ${start} ${v.kind} layer ${i}`).toBeCloseTo(hash(tick * 7 + 1 + index) * (n.buffer!.duration - (v.end - v.at)), 9)
            seen.set(v.kind, (seen.get(v.kind) ?? new Set()).add(Math.round(n.offset! * 1e6)))
            layers++
          })
        }
      }
    }
    expect(layers).toBeGreaterThan(1000)
    expect(Object.keys(CUE_RECIPES)).toHaveLength(28)
    for (const kind of Object.keys(CUE_RECIPES)) {
      if (!seen.has(kind)) continue // a kind with no noise layer has no grain
      expect(seen.get(kind)!.size, kind).toBeGreaterThanOrEqual(3)
    }
    expect(seen.size).toBeGreaterThan(20)
  })

  it('the named numbers of reload.md are AUDIO.reload: look-ahead 0.12 s, overdue 0.1 s, range 25 m, base gain 0.6, cancel fade 0.01 s', () => {
    // Amended 2026-12-20 (reload sounds), BL-168: the key recordedLayer is gone (the recorded layer's gain and fade are the rows of CUE_RECORDED)
    expect(AUDIO.reload).toEqual({ lookAhead: 0.12, overdue: 0.1, range: 25, baseGain: 0.6, cancelFade: 0.01 })
  })

  it('review 3 must: no source of a cue voice runs out before the voice ends, whatever the seed (a noise buffer that ended early made `ended` disconnect the voice mid-envelope: a click and a cut-off), for all 11 classes and 80 start ticks', async () => {
    let seeds = 0
    let min = 1
    let max = 0
    for (const cls of Object.keys(CLASS_GUN) as GunClass[]) {
      for (let tick = 0; tick < 80; tick++) {
        const h = await boot()
        const s = world()
        s.tick = tick
        equip(s.player, CLASS_GUN[cls], 'p10')
        s.player.mag = 0
        reloadStart(h.audio, s, s.player)
        reloadRun(h, s, s.player)
        for (const v of cuesOf(h.audio)) {
          const dur = v.end - v.at
          const srcs = [v.src, ...v.extra].map(asSrc)
          srcs.forEach((n, i) => {
            if (v.recorded && i === srcs.length - 1) return // the recorded clip is silent after its own 0.35 s fade by its gain
            const rate = n.playbackRate.value || 1
            const natural = n.buffer ? n.startedAt! + (n.buffer.duration - (n.offset ?? 0)) / rate : Infinity // when a buffer source runs out by itself
            const ended = Math.min(natural, n.stopAt ?? Infinity)
            expect(ended, `${cls} tick ${tick} ${v.kind} source ${i} seed offset ${n.offset}`).toBeGreaterThanOrEqual(v.end - 1e-9) // `ended` of source 0 disconnects the voice
            if (n.buffer && n.offset !== undefined) {
              const seed = n.offset / (n.buffer.duration - dur)
              seeds++
              min = Math.min(min, seed)
              max = Math.max(max, seed)
            }
          })
        }
      }
    }
    expect(seeds).toBeGreaterThan(5000)
    expect(min).toBeLessThan(0.02) // the sweep reaches both ends of the seed range
    expect(max).toBeGreaterThan(0.98)
  })

  it('the lmg\'s six kinds create one 5,000 Hz lowpass biquad (read from made.filters), no other class creates it, and the third layer of box_drop bypasses it', async () => {
    let lmgFilters = 0
    let others = 0
    let bypassed = 0
    for (const r of await allRuns()) {
      const cut = r.h.ctx.made.filters.filter((f) => f.type === 'lowpass' && f.frequency.value === 5000)
      if (r.cls !== 'lmg') {
        others += cut.length
        continue
      }
      expect(cut, `lmg ${r.empty ? 'empty' : 'partial'}`).toHaveLength(6) // one a voice of cover_latch, cover_open, cover_slam, box_release, box_drop and box_seat
      expect(r.voices.filter((v) => ['cover_latch', 'cover_open', 'cover_slam', 'box_release', 'box_drop', 'box_seat'].includes(v.kind))).toHaveLength(6)
      lmgFilters += cut.length
      const drop = r.voices.find((v) => v.kind === 'box_drop')!
      // Amended 2026-12-20 (reload sounds), BL-167, BL-170: the second layer of box_drop is a modal layer now, so the layers are read with layerSources
      const thump = layerGain(layerSources(drop, 0)[0]!)
      const modal = layerSources(drop, 1).map((n) => layerGain(n))
      const links = layerGain(layerSources(drop, 2)[0]!)
      const filter = cut.find((f) => thump.wired.includes(f as FakeNode))!
      const entry = filter.wired[0]!
      expect(modal).toHaveLength(3)
      for (const g of modal) expect(g.wired).toContain(filter) // the thud and the modal partials go through it
      expect(links.wired).toContain(entry) // the loose links (5,000 Hz highpass pulses) go straight to the entry
      expect(links.wired).not.toContain(filter)
      bypassed++
    }
    expect(lmgFilters).toBe(12)
    expect(bypassed).toBe(2)
    expect(others).toBe(0)
  })

  it('every cue kind of every class\'s list (the 28 kinds of CUE_RECIPES, run for all 11 classes in both variants) starts and stops without throwing on the strict fake context, and a pulse recipe schedules the number of pulses it names', async () => {
    const runs = await allRuns()
    expect(runs).toHaveLength(22)
    const seen = new Set<string>()
    let started = 0
    let want = 0
    let pulseLayers = 0
    let released = 0
    let wantReleased = 0
    for (const r of runs) {
      expect(r.voices, `${r.cls} ${r.empty}`).toHaveLength(expectedCues(r))
      for (const v of r.voices) {
        seen.add(v.kind)
        const kind0 = v.kind as keyof typeof CUE_RECIPES
        const layerCount = sourceCount(r.cls, kind0, !!v.recorded) // Amended 2026-12-20 (reload sounds), BL-167: a modal layer's partials are sources, each with its own gain node
        want += layerCount
        if (fired.has(v)) wantReleased += layerCount
        for (const n of [v.src, ...v.extra]) {
          expect(asSrc(n).startedAt, `${r.cls} ${v.kind}`).toBeCloseTo(v.at + (v.recorded && n === v.extra.at(-1) ? sliceOf(r.cls, kind0).delay : 0), 9) // BL-200: only the recorded layer may be held back
          expect(asSrc(n).stops.length).toBeGreaterThanOrEqual(1)
          started++
          if (fired.has(v)) {
            expect(asSrc(n).to, `${r.cls} ${v.kind} lets go of its nodes`).toEqual([])
            expect(layerGain(asSrc(n)).to, `${r.cls} ${v.kind} layer gain`).toEqual([])
            released++
          }
        }
        const kind = v.kind as keyof typeof CUE_RECIPES
        CUE_RECIPES[kind].layers.forEach((l, i) => {
          if (!l.pulses) return
          // Amended 2026-12-20 (reload sounds), BL-167, BL-169: the layer is found with layerSources, and its peaks carry the level draw of the voice's seed
          const calls = layerGain(layerSources(v, i)[0]!).gain.calls
          expect(calls.filter((c) => c[0] === 'ramp' && c[1] > 0), `${r.cls} ${v.kind} layer ${i}`).toHaveLength(l.pulses.peaks.length)
          // pulse k starts at layer start + k x len + the gaps before it, rises in 1 ms to peaks[k] x share x the level draw and falls linearly to 0 at its end
          let from = v.at + (l.at ?? 0)
          const level = varied(v.seed!).level * underOf(v)
          l.pulses.peaks.forEach((peak, k) => {
            expect(calls[3 * k]![2]).toBeCloseTo(from, 9)
            expect(calls[3 * k + 1]).toEqual(['ramp', expect.closeTo(peak * l.share * level, 9), expect.closeTo(from + 0.001, 9)])
            expect(calls[3 * k + 2]).toEqual(['ramp', 0, expect.closeTo(from + l.pulses!.len, 9)])
            from += l.pulses!.len + (l.pulses!.gaps[k] ?? 0)
          })
          pulseLayers++
        })
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(CUE_RECIPES).sort())
    expect(seen.size).toBe(28)
    expect(started).toBe(want) // every layer's source of every voice was started
    expect(started).toBeGreaterThan(300)
    // Amended 2026-12-20 (rack round 2), RR13: rack_back is in both starts of seven classes (rifle, smg, marksman, stamped, pistol, heavypistol, lmg), 14 pulse layers, where it was 5 (17 - 5 + 14)
    expect(pulseLayers).toBe(26) // rack_back x14, round_in x4 (two layers, two variants), belt_rattle x4, box_drop x2, hammer_cock x2
    expect(released).toBe(wantReleased) // the ended voices disconnected their sources and every layer's gain node
    expect(released).toBeGreaterThan(300)
  })

  it('every layer of every cue voice is built as its recipe says: the gain envelope points, the frequency paths times the class tone (the extra layers carry final numbers), the filter Q and the share', async () => {
    // Amended 2026-12-20 (reload sounds), BL-167, BL-169: every expected number is the recipe times the multipliers of varied(v.seed): the pitch moves the synthesised frequencies (not the extras), the level every layer's gain,
    // the soft attack gives a len layer its 0.5 ms rise, and a modal layer is compared with modalEnvelope
    let layersChecked = 0
    let wantLayers = 0
    const seenKinds = new Set<string>()
    for (const r of await allRuns()) {
      const tone = CUE_TONE[r.cls]
      const list = r.cls === 'shotgun' ? [] : cuesFor(r.cls, r.empty)
      r.voices.forEach((v, idx) => {
        const kind = v.kind as CueName
        const V = varied(v.seed!)
        const layers = [...CUE_RECIPES[kind].layers.map((l) => [l, tone.f * V.pitch] as const), ...(CLASS_EXTRA[r.cls]?.[kind] ?? []).map((l) => [l, 1] as const)]
        const sources = [v.src, ...v.extra].map(asSrc)
        wantLayers += layers.length
        expect(sources, `${r.cls} ${kind}`).toHaveLength(sourceCount(r.cls, kind, !!v.recorded))
        expect(v.gain).toBeCloseTo(0.6 * tone.gain * (list[idx]?.gain ?? 1), 9)
        layers.forEach(([l, mult], i) => {
          const first = layers.slice(0, i).reduce((n, [x]) => n + nSrc(x), 0)
          const srcs = sources.slice(first, first + nSrc(l))
          if (i < CUE_RECIPES[kind].layers.length) expect(layerSources(v, i), `${r.cls} ${kind} ${i}`).toEqual(srcs)
          const share = l.share * V.level * underOf(v)
          const t0 = v.at + (l.at ?? 0)
          const end = v.at + layerEnd(l)
          if (l.src === 'modal') {
            const amps = modalAmps(l, v.seed!, underOf(v))
            srcs.forEach((src, k) => {
              expect(src.type).toBe('sine')
              expectCalls(src.frequency.calls, [['set', l.partials![k]![0] * mult, t0]], `${r.cls} ${kind} ${i} partial ${k} frequency`) // one set, no ramp
              expectCalls(layerGain(src).gain.calls, modalCalls(amps[k]!, l.partials![k]![2], l.strikes, t0), `${r.cls} ${kind} ${i} partial ${k}`)
            })
            layersChecked++
            return
          }
          const calls = layerGain(srcs[0]!).gain.calls
          if (l.env) {
            expect(calls, `${r.cls} ${kind} ${i}`).toHaveLength(l.env.length)
            l.env.forEach(([dt, g], k) => expect(calls[k]).toEqual([k === 0 ? 'set' : 'ramp', expect.closeTo(g * share, 9), expect.closeTo(t0 + (k === 1 ? Math.max(dt, l.env![0]![0] + ATTACK) : dt), 9)]))
          } else if (!l.pulses) {
            expect(calls, `${r.cls} ${kind} ${i}`).toEqual([['set', 0, expect.closeTo(t0, 9)], ['ramp', expect.closeTo(share, 9), expect.closeTo(t0 + ATTACK, 9)], ['ramp', 0, expect.closeTo(end, 9)]])
          }
          if (l.src === 'noise') {
            const f = srcs[0]!.wired[0] as unknown as { type: string; frequency: Param; Q: Param }
            expect(f.type).toBe(l.filter!.type)
            expect(f.Q.value).toBe(l.filter!.Q ?? (l.filter!.type === 'bandpass' ? 1 : 0))
            expect(f.frequency.calls[0]![1]).toBeCloseTo(l.filter!.f0 * mult, 9)
            expect(f.frequency.calls[0]![2]).toBeCloseTo(t0, 9)
            if (l.filter!.f1 === undefined) expect(f.frequency.calls).toHaveLength(1)
            else expect(f.frequency.calls[1]).toEqual(['ramp', expect.closeTo(l.filter!.f1 * mult, 9), expect.closeTo(end, 9)])
          } else {
            const [f0, f1] = Array.isArray(l.f) ? l.f : [l.f!, l.f!]
            expect(srcs[0]!.type).toBe(l.src)
            expect(srcs[0]!.frequency.calls).toEqual([['set', expect.closeTo(f0 * mult, 9), expect.closeTo(t0, 9)], ['ramp', expect.closeTo(f1 * mult, 9), expect.closeTo(end, 9)]])
          }
          layersChecked++
        })
        seenKinds.add(kind)
      })
    }
    expect(seenKinds.size).toBe(28)
    expect(layersChecked).toBe(wantLayers)
    expect(layersChecked).toBeGreaterThan(300)
  })

  it("BL-200: for every class and every cue of its lists and of its bolt cycle the recorded layer is the table's file and rate (within the 3 percent variation), and no other cue has one; mag_out and mag_in of a class use different files", async () => {
    // the table of the spec: `file @rate`; a trailing +2 is the file's second stroke
    const TABLE: Partial<Record<GunClass, Partial<Record<CueName, string>>>> = {
      rifle: { mag_release: 'decock_a 1', mag_out: 'mag_in_b .8', mag_hook: 'hammer_a 1.2', mag_in: 'mag_in 1', rack_back: 'bolt 1', rack_fwd: 'bolt 1' },
      stamped: { mag_release: 'decock_b .9', mag_out: 'mag_in_b .7', mag_hook: 'hammer_b 1', mag_in: 'mag_in_c .9', rack_back: 'slide_c .85', rack_fwd: 'slide_c .85 +2' },
      marksman: { mag_release: 'decock_b 1', mag_out: 'mag_in .75', mag_hook: 'hammer_a 1', mag_in: 'mag_in_c 1', rack_back: 'slide_b .9', rack_fwd: 'slide_b .9 +2' },
      smg: { mag_release: 'decock_a 1.15', mag_out: 'mag_in .95', mag_in: 'mag_in_b 1.1', rack_back: 'slide_a 1.1', rack_fwd: 'slide_a 1.1 +2' },
      pistol: { mag_release: 'decock_a 1.25', mag_out: 'mag_in 1.15', mag_in: 'mag_in_b 1.2', rack_back: 'slide_a 1', slide_fwd: 'slide_a 1 +2' },
      heavypistol: { mag_release: 'decock_b .85', mag_out: 'mag_in_c .9', mag_in: 'mag_in_d 1', rack_back: 'slide_b .85', slide_fwd: 'slide_b .85 +2' },
      boltsniper: { mag_release: 'decock_b .8', mag_out: 'mag_in_b .75', mag_in: 'mag_in_d .8', bolt_lift: 'hammer_a .8', bolt_back: 'bolt .85', bolt_fwd: 'slide_c .8', bolt_lock: 'decock_b 1' },
      sniper: { bolt_lift: 'hammer_a 1', bolt_back: 'slide_b .9', bolt_fwd: 'slide_b .9 +2', bolt_lock: 'decock_a .9', round_in: 'mag_in_b 1.15' },
      lmg: { cover_latch: 'decock_a .8', cover_open: 'hammer_b .7', box_release: 'decock_b .75', box_seat: 'mag_in_d .75', cover_slam: 'hammer_a .65', rack_back: 'bolt .75', rack_fwd: 'slide_c .75' },
      launcher: { rocket_seat: 'mag_in_d .65', hammer_cock: 'hammer_b .9' },
    }
    const got: Partial<Record<GunClass, Partial<Record<CueName, string>>>> = {}
    for (const [kind, byClass] of Object.entries(CUE_RECORDED)) {
      for (const [cls, row] of Object.entries(byClass!)) {
        ;(got[cls as GunClass] ??= {})[kind as CueName] = `${row!.file} ${String(row!.rate).replace(/^0/, '')}${('stand' in row! && row.stroke === 2) || (row!.file === 'bolt' && kind === 'rack_fwd') ? ' +2' : ''}`
      }
    }
    // the rifle's forward stroke is bolt+2 in the table: it is a measured slice, so it carries `from`, not a stroke number
    got.rifle!.rack_fwd = got.rifle!.rack_fwd!.replace(' +2', '')
    expect(CUE_RECORDED.rack_fwd!.rifle).toMatchObject({ file: 'bolt', from: expect.closeTo(0.317, 3) })
    expect(got).toEqual(TABLE)
    for (const cls of Object.keys(TABLE) as GunClass[]) {
      const [out, inn] = [CUE_RECORDED.mag_out?.[cls], CUE_RECORDED.mag_in?.[cls]]
      if (!out || !inn) continue
      expect(out.file, cls).not.toBe(inn.file)
      // and while the new files are missing: the stand-ins of the two cues differ in file too
      expect(('stand' in out ? out.stand : out).file, `${cls} stand-in`).not.toBe(('stand' in inn ? inn.stand : inn).file)
    }
    // what really plays: every reload of every class, and the two bolt cycles
    const voices = (await allRuns()).flatMap((r) => r.voices.map((v) => [r.cls, v] as const))
    let n = 0
    for (const [cls, v] of voices) {
      const want = TABLE[cls]?.[v.kind as CueName]
      if (!want) {
        expect(v.recorded, `${cls} ${v.kind}`).toBeUndefined()
        continue
      }
      const slice = sliceOf(cls, v.kind as CueName)
      expect(v.recorded!.file, `${cls} ${v.kind}`).toBe(want.split(' ')[0])
      expect(v.recorded!.rate).toBeCloseTo(slice.rate * varied(v.seed!).rate, 12)
      n++
    }
    expect(n).toBeGreaterThan(80)
  })

  it("BL-168: the recorded layer: Voice.recorded reads it, the source starts at the cue's start plus the row's delay at leadIn plus the row's from, the gain calls start there too (it holds its gain and ramps to 0 over the last min(0.03, fade) s, and a layer with a from above 0 starts at gain 0 and reaches its gain in ATTACK), the voice dur is the longest of the synth layers and delay plus fade, AUDIO.reload has no recordedLayer key, and a not yet decoded buffer is skipped without api.skipped", async () => {
    expect('recordedLayer' in AUDIO.reload).toBe(false)
    expect(RECORDED_RAMP).toBe(0.03)
    let midClip = 0
    let delayed = 0
    for (const r of await allRuns()) {
      for (const v of r.voices) {
        if (!v.recorded) continue
        const row = sliceOf(r.cls, v.kind as CueName)
        const V = varied(v.seed!)
        const layersEnd = Math.max(...[...CUE_RECIPES[v.kind as CueName].layers, ...(CLASS_EXTRA[r.cls]?.[v.kind as CueName] ?? [])].map(layerEnd))
        expect(v.end - v.at).toBeCloseTo(Math.max(layersEnd, row.delay + row.fade), 9)
        const rec = asSrc(v.extra.at(-1))
        const at = v.at + row.delay
        expect(rec.startedAt).toBeCloseTo(at, 9)
        expect(rec.playbackRate.value).toBe(v.recorded.rate)
        expect(rec.offset).toBeCloseTo(row.from, 9) // the fake's file is loud from its first sample: leadIn is 0
        const g = row.gain * V.level
        const ramp = Math.min(RECORDED_RAMP, row.fade)
        const want4: [string, number, number][] = row.from > 0 ? [['set', 0, at], ['ramp', g, at + ATTACK]] : [['set', g, at]]
        expectCalls(layerGain(rec).gain.calls, [...want4, ['set', g, at + row.fade - ramp], ['ramp', 0, at + row.fade]], `${r.cls} ${v.kind}`)
        if (row.from > 0) midClip++
        if (row.delay > 0) delayed++
      }
    }
    expect(midClip).toBeGreaterThan(0)
    expect(delayed).toBeGreaterThan(0)
    // the clip's own leading silence is skipped (leadIn), as for any recording, and the row's from is added to it
    const ctx = makeCtx()
    ctx.decodeAudioData = () => Promise.resolve(loudBuffer(0.5, 2) as unknown as AudioBuffer)
    const audio = createAudio({ ctx, loader: loaderOk(), map: arena() })
    await audio.startAudio()
    const s = world()
    equip(s.player, 'kestrel', 'p10')
    s.player.mag = 1
    reloadStart(audio, s, s.player)
    for (let i = 0; i < 90; i++) reloadTick({ ctx, audio }, s, s.player)
    const min = cuesOf(audio).find((v) => v.kind === 'mag_in')!
    expect(asSrc(min.extra.at(-1)).offset).toBeCloseTo(0.48 + sliceOf('rifle', 'mag_in').from, 9)
    // buffers that are not decoded: the synthesised layers play at full level, nothing is counted or logged beyond the load failure
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const c2 = makeCtx()
    const a2 = createAudio({ ctx: c2, loader: (u) => (/audio\/(mag_in|bolt)/.test(u) || /(slide|hammer|decock)_/.test(u) ? Promise.reject(new Error('404')) : Promise.resolve(new ArrayBuffer(8))), map: arena() })
    await a2.startAudio()
    expect(warn).toHaveBeenCalledTimes(1) // the load failure, once
    const s2 = world()
    equip(s2.player, 'kestrel', 'p10')
    s2.player.mag = 1
    reloadStart(a2, s2, s2.player)
    for (let i = 0; i < 90; i++) reloadTick({ ctx: c2, audio: a2 }, s2, s2.player)
    const mo = cuesOf(a2).filter((v) => v.kind === 'mag_out' || v.kind === 'mag_in')
    expect(mo).toHaveLength(2)
    expect(mo.every((v) => v.recorded === undefined && 1 + v.extra.length === sourceCount('rifle', v.kind as CueName, false))).toBe(true)
    expect(a2.skipped).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('every one of the 12 handling recordings (mag_in, bolt and the ten) is used by at least one row, and every row\'s file is in AUDIO_URLS', () => {
    const rows = Object.values(CUE_RECORDED).flatMap((byClass) => Object.values(byClass!) as CueRow[])
    const files = new Set(rows.map((r) => r.file))
    expect([...files].sort()).toEqual(['bolt', 'decock_a', 'decock_b', 'hammer_a', 'hammer_b', 'mag_in', 'mag_in_b', 'mag_in_c', 'mag_in_d', 'slide_a', 'slide_b', 'slide_c'])
    for (const r of rows) {
      expect(AUDIO_URLS).toContain(`audio/${r.file}.ogg`)
      if ('stand' in r) expect(['mag_in', 'bolt'], `${r.file} stand-in`).toContain(r.stand.file) // a stand-in is a file that is there
    }
  })

  it('BL-200: with the ten new files rejected every class plays each recorded cue with its stand-in (file, from, start), and with a new file there the new file plays', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const standing = new Set<string>()
    for (const cls of Object.keys(CLASS_GUN) as GunClass[]) {
      for (const empty of [true, false]) {
        const ctx = makeCtx()
        const audio = createAudio({ ctx, loader: (u) => (NEW_TEN.includes(u) ? Promise.reject(new Error('404')) : Promise.resolve(new ArrayBuffer(8))), map: arena() })
        await audio.startAudio()
        const s = world()
        const gun = CLASS_GUN[cls]
        equip(s.player, gun, 'p10')
        s.player.mag = empty ? 0 : Math.max(1, GUNS[gun]!.mag - 3)
        reloadStart(audio, s, s.player)
        reloadRun({ ctx, audio }, s, s.player)
        for (const v of cuesOf(audio)) {
          const row = CUE_RECORDED[v.kind as CueName]?.[cls]
          if (!row) continue
          const want = 'stand' in row ? row.stand : row
          const where = `${cls} ${v.kind}`
          const rec = asSrc(v.extra.at(-1))
          expect(v.recorded?.file, where).toBe(want.file)
          expect(rec.offset, where).toBeCloseTo(want.from, 9)
          expect(rec.startedAt, where).toBeCloseTo(v.at + want.delay, 9)
          if ('stand' in row) standing.add(where)
        }
      }
    }
    const all = Object.entries(CUE_RECORDED).flatMap(([kind, byClass]) => (Object.entries(byClass!) as [GunClass, CueRow][]).filter(([, row]) => 'stand' in row).map(([cls]) => `${cls} ${kind}`))
    expect([...standing].sort(), 'every new row was heard').toEqual(all.sort())
    // the same cue with every file there plays the new one
    const there = await playerReload('ak47', 0)
    expect(cuesOf(there.audio).find((x) => x.kind === 'rack_back')!.recorded!.file).toBe('slide_c')
  })

  it('BL-200: the stroke rule: a stroke starts at 0.3 of the file peak after 40 ms under 0.1, the start point puts it on the hit (a delay where the clip cannot), a second stroke never reaches back into the first, the fade ends before the next stroke, and a one-stroke clip plays 12 percent faster', () => {
    const data = new Float32Array(8000)
    for (const [at, amp] of [[0.1, 1], [0.12, 0.8], [0.3, 0.5], [0.5, 0.05]] as const) data.fill(amp, Math.round(at * 8000), Math.round(at * 8000) + 40)
    const clip = (d: Float32Array): AudioBuffer => ({ duration: 1, sampleRate: 8000, numberOfChannels: 1, getChannelData: () => d }) as unknown as AudioBuffer
    const s = strokes(clip(data)) // leadIn is 0.1 - 0.02 = 0.08 s
    expect(s).toHaveLength(2) // 0.12 s is inside the first stroke's 40 ms, 0.05 is under 0.3
    expect(s[0]).toBeCloseTo(0.02, 6)
    expect(s[1]).toBeCloseTo(0.22, 6)
    const first = startPoint(clip(data), { rate: 1, stroke: 1, fade: 0.3 }, 0.06)
    expect(first).toMatchObject({ rate: 1, from: 0 })
    expect(first.delay).toBeCloseTo(0.04, 6)
    expect(first.fade).toBeCloseTo(0.22, 6) // ends at the next stroke
    const second = startPoint(clip(data), { rate: 1, stroke: 2, fade: 0.12 }, 0.12)
    expect(second.from).toBeCloseTo(0.18, 6) // not hit x rate = 0.12 back
    expect(second.delay).toBeCloseTo(0.08, 6)
    const one = new Float32Array(8000)
    one.fill(1, 800, 840)
    expect(startPoint(clip(one), { rate: 1, stroke: 2, fade: 0.12 }, 0).rate).toBeCloseTo(1.12, 9)
  })

  it('a cue with a decoded recording plays its synth layers at 0.35 of their share, one without at 1', async () => {
    expect(SYNTH_UNDER).toBe(0.35)
    const peakOf = (v: Voice): number => Math.max(...layerGain(layerSources(v, 0)[0]!).gain.calls.map((c) => c[1])) / varied(v.seed!).level
    const p = await playerReload('kestrel', 1)
    const withRec = cuesOf(p.audio).find((v) => v.kind === 'mag_in')!
    const without = cuesOf(p.audio).find((v) => v.kind === 'mag_seat')!
    expect(peakOf(withRec)).toBeCloseTo(CUE_RECIPES.mag_in.layers[0]!.share * 0.35, 9)
    expect(peakOf(without)).toBeCloseTo(CUE_RECIPES.mag_seat.layers[0]!.share, 9)
  })

  it('with every new file missing the reload of each class still starts all its cues and createAudio throws nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const cls of Object.keys(CLASS_GUN) as GunClass[]) {
      const ctx = makeCtx()
      const audio = createAudio({ ctx, loader: (u) => (NEW_TEN.includes(u) ? Promise.reject(new Error('404')) : Promise.resolve(new ArrayBuffer(8))), map: arena() })
      await audio.startAudio()
      const s = world()
      equip(s.player, CLASS_GUN[cls], 'p10')
      s.player.mag = 0
      reloadStart(audio, s, s.player)
      reloadRun({ ctx, audio }, s, s.player)
      const full = (await allRuns()).find((r) => r.cls === cls && r.empty)!
      expect(cuesOf(audio).map((v) => v.kind), cls).toEqual(full.voices.map((v) => v.kind))
      expect(cuesOf(audio).map((v) => !!v.recorded), `${cls}: a stand-in wherever a recording belongs`).toEqual(full.voices.map((v) => !!v.recorded))
    }
    expect(warn).toHaveBeenCalledTimes(11) // one load warning for each audio
  })

  it('BL-200: the trims: every row and stand-in has from and delay at least 0, fade 0.06 to 0.20 and rate 0.6 to 1.25', () => {
    let n = 0
    for (const [kind, byClass] of Object.entries(CUE_RECORDED)) {
      for (const [cls, row] of Object.entries(byClass!) as [GunClass, CueRow][]) {
        for (const r of 'stand' in row ? [row, row.stand] : [row]) {
          const where = `${cls} ${kind} ${r.file}`
          if ('from' in r) {
            expect(r.from, where).toBeGreaterThanOrEqual(0)
            expect(r.delay, where).toBeGreaterThanOrEqual(0)
          }
          expect(r.fade, where).toBeGreaterThanOrEqual(0.06)
          expect(r.fade, where).toBeLessThanOrEqual(0.2)
          expect(r.rate, where).toBeGreaterThanOrEqual(0.6)
          expect(r.rate, where).toBeLessThanOrEqual(1.25)
          expect(r.gain, where).toBeGreaterThan(0)
          n++
        }
      }
    }
    expect(n).toBeGreaterThan(90)
  })

  it('the audio file list is the 64 URLs and public/audio holds no file but the recordings that are there', () => {
    expect(AUDIO_URLS).toHaveLength(64)
    const dir = fileURLToPath(new URL('../public/audio/', import.meta.url))
    const onDisk = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.ogg')).map((e) => e.name)
    expect(onDisk.sort()).toEqual(AUDIO_URLS.filter((u) => !KNOWN_MISSING.includes(u)).map((u) => u.replace('audio/', '')).sort())
    expect(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.ogg')).map((e) => e.name)).toEqual(['CREDITS.md'])
  })
})

// ---- BL-164: the sounds of the shot cycle -------------------------------------------------------------------------------------------

describe('the sounds of the shot cycle (BL-164)', () => {
  const KINDS = ['bolt_lift', 'bolt_back', 'bolt_fwd', 'bolt_lock']
  const flagsBack = (): void => void (BOLT_FX.enabled = MOTION.enabled = FX.enabled = true)
  afterEach(flagsBack)
  /** The player's shot of `gun` at tick 100 (the audio clock at 10 s), the first frame already run. */
  async function started(gun: 'longwatch' | 'awp' = 'longwatch') {
    const h = await boot()
    const s = world()
    equip(s.player, gun, 'p10')
    s.tick = 100
    h.ctx.currentTime = 10
    h.audio.update(s, [shot({ tick: 100, actorId: 1, weapon: gun, pos: [50, 1.65, 50] })], 1 / 60)
    return { ...h, s, gun }
  }
  type Bolt = Awaited<ReturnType<typeof started>>
  /** One sim tick and one audio frame. */
  const tick = (h: Bolt, events: SimEvent[] = []): void => {
    h.s.tick++
    h.ctx.currentTime += 1 / 60
    h.audio.update(h.s, events, 1 / 60)
    endVoices(h.audio, h.ctx.currentTime)
  }
  const cycleVoices = (a: Audio): Voice[] => a.voices.filter((v) => KINDS.includes(v.kind))

  it('a take of a bolt gun of the same id mid-bolt drops the queued bolt cues', async () => {
    const h = await started('awp')
    for (let i = 0; i < 10; i++) tick(h) // past the first cue
    const before = cycleVoices(h.audio).length
    tick(h, [{ type: 'gun_pickup', tick: h.s.tick, actorId: 1, weapon: 'awp', pos: [50, 0, 49] }])
    for (let i = 0; i < boltWindow('awp'); i++) tick(h)
    expect(before).toBeGreaterThan(0)
    expect(before).toBeLessThan(KINDS.length)
    expect(cycleVoices(h.audio)).toHaveLength(before)
  })

  it('BOLT.cues for both guns equal the contact times of the table minus the recipe hits (0.0763, 0.1917, 0.5407, 0.6673 s and 0.0775, 0.2200, 0.5900, 0.7280 s, within 0.001 s), are ascending and inside the window, and the recipe hits written in bolt.ts are those of CUE_RECIPES', () => {
    const table: Record<string, number[]> = { longwatch: [0.0763, 0.1917, 0.5407, 0.6673], awp: [0.0775, 0.22, 0.59, 0.728] }
    let n = 0
    for (const gun of ['longwatch', 'awp']) {
      const cues = BOLT.cues[gun]!
      expect(cues.map((c) => c.kind)).toEqual(KINDS)
      cues.forEach((c, i) => {
        expect(Math.abs(c.start - table[gun]![i]!), `${gun} ${c.kind}`).toBeLessThan(0.0006)
        expect(Math.abs(c.contact - c.start - CUE_RECIPES[c.kind as keyof typeof CUE_RECIPES].hit), `${gun} ${c.kind} hit`).toBeLessThan(1e-12)
        n++
      })
      expect(cues.map((c) => c.start)).toEqual([...cues.map((c) => c.start)].sort((a, b) => a - b))
      expect(cues[0]!.start).toBeGreaterThan(0)
      expect(cues[3]!.contact).toBeLessThan(boltWindow(gun) / 60)
    }
    expect(n).toBe(8)
  })

  it("BL-170: CASING_TINK is a complete recipe (hit 0.001, at most three layers, every envelope ends at 0, a modal layer with five strikes, recipeDur at most 0.30 s), CUE_RECIPES still has 28 keys, and synthCue accepts the CASING_TINK object as well as a CueName", async () => {
    expect(CASING_TINK.hit).toBe(0.001)
    expect(CASING_TINK.layers.length).toBeLessThanOrEqual(3)
    for (const l of CASING_TINK.layers) {
      if (l.src === 'modal') continue // its polylines end at 0 by modalEnvelope
      if (l.env) expect(l.env[l.env.length - 1]![1]).toBe(0)
      else expect(l.len).toBeGreaterThan(0) // a length: the peak falls linearly to 0
    }
    const modal = CASING_TINK.layers.filter((l) => l.src === 'modal')
    expect(modal).toHaveLength(1)
    expect(modal[0]!.strikes).toHaveLength(5)
    expect(recipeDur(CASING_TINK)).toBeLessThanOrEqual(0.3 + 1e-9)
    expect(Object.keys(CUE_RECIPES)).toHaveLength(28)
    expect('casing_tink' in CUE_RECIPES).toBe(false)
    // the object goes through synthCue (the tink) and a name too (a cycle cue): both start their layers
    const h = await started()
    h.audio.casingTink([55, 0.05, 50], 'sniper', 9)
    const tink = voicesOf(h.audio, 'casing_tink')[0]!
    expect(1 + tink.extra.length).toBe(CASING_TINK.layers.reduce((n, l) => n + nSrc(l), 0))
    expect(cycleVoices(h.audio).length).toBeGreaterThan(0)
  })

  it('a player shot of the Longwatch starts the bolt queue; the four cues start at their data times (within one frame) with owner the player, priority true and the gain baseGain x CUE_TONE.sniper.gain; the AWP\'s bolt_back voice carries the recorded bolt layer; a bot\'s Longwatch shot starts no cue', async () => {
    let n = 0
    for (const gun of ['longwatch', 'awp'] as const) {
      const h = await started(gun)
      for (let i = 0; i < boltWindow(gun) + 6; i++) tick(h)
      const cues = BOLT.cues[gun]!
      const voices = cycleVoices(h.audio)
      expect(voices.map((v) => v.kind), gun).toEqual(KINDS)
      voices.forEach((v, i) => {
        const wantAt = 10 + cues[i]!.start + Math.hypot(0, 1.65, 0) / AUDIO.speedOfSound
        expect(Math.abs(v.at - wantAt), `${gun} ${v.kind}`).toBeLessThan(1 / 60)
        expect(v.priority, `${gun} ${v.kind}`).toBe(true)
        expect(v.gain, `${gun} ${v.kind}`).toBeCloseTo(AUDIO.reload.baseGain * CUE_TONE[gunClassOf(gun)].gain, 12)
        n++
      })
      if (gun === 'awp') {
        // Amended 2026-12-20 (reload sounds), BL-168, BL-169: the rate is the row's times a seeded draw within 3 percent
        expect(voices[1]!.recorded!.file).toBe('bolt')
        expect(Math.abs(voices[1]!.recorded!.rate / 0.85 - 1)).toBeLessThanOrEqual(VARIATION.rate + 1e-9) // BL-200
      }
      else expect(voices.map((v) => v.recorded?.file)).toEqual(['hammer_a', 'slide_b', 'slide_b', 'decock_a']) // BL-200
    }
    expect(n).toBe(8)
    // the owner is the player: a per-actor cancel of the player stops them (a bot's shot has none at all)
    const h = await started()
    tick(h, [])
    const live = cycleVoices(h.audio)
    expect(live.length).toBeGreaterThan(0)
    h.s.player.slot = 1
    tick(h) // a switch
    expect(live.every((v) => v.cancelled)).toBe(true)
    const b = await boot()
    const s = world()
    bot(s, 2, [50, 0, 40], 'B', 'longwatch')
    b.audio.update(s, [shot({ tick: 100, actorId: 2, weapon: 'longwatch', pos: [50, 1.65, 40] })], 1 / 60)
    for (let i = 0; i < 60; i++) {
      s.tick++
      b.ctx.currentTime += 1 / 60
      b.audio.update(s, [], 1 / 60)
    }
    expect(cycleVoices(b.audio)).toHaveLength(0)
  })

  it('the recorded casing voice is not started for the player\'s bolt shot while boltFxActive() is true (and is, with BOLT_FX.enabled, MOTION.enabled or FX.enabled false), and is for a bot\'s Longwatch within 10 m and for every other gun; the shot voice is the same as before', async () => {
    const shotOf = async (setup: () => void, who: number, weapon: string): Promise<{ casing: Voice[]; shotVoice: Voice }> => {
      flagsBack()
      setup()
      const { audio } = await boot()
      const s = world()
      bot(s, 2, [50, 0, 50 - 9.9], 'B', weapon)
      audio.update(s, [shot({ actorId: who, weapon, pos: who === 1 ? [50, 1.65, 50] : [50, 1.65, 50 - 9.9] })], 1 / 60)
      return { casing: voicesOf(audio, 'casing'), shotVoice: voicesOf(audio, 'shot')[0]! }
    }
    const on = await shotOf(() => undefined, 1, 'awp')
    expect(on.casing, 'the player\'s AWP shot, the cycle on').toHaveLength(0)
    expect(boltFxActive()).toBe(true)
    let n = 0
    for (const [name, off] of [['BOLT_FX', () => (BOLT_FX.enabled = false)], ['MOTION', () => (MOTION.enabled = false)], ['FX', () => (FX.enabled = false)]] as const) {
      const r = await shotOf(off, 1, 'awp')
      expect(r.casing, name).toHaveLength(1)
      expect(r.casing[0]!.rate, name).toBe(0.85)
      // the shot voice itself is the same as with the flags on
      expect(r.shotVoice.rate).toBe(on.shotVoice.rate)
      expect(r.shotVoice.gain).toBe(on.shotVoice.gain)
      expect(r.shotVoice.file).toBe(on.shotVoice.file)
      n++
    }
    expect(n).toBe(3)
    const botLw = await shotOf(() => undefined, 2, 'longwatch')
    expect(botLw.casing, 'a bot\'s Longwatch within 10 m').toHaveLength(1)
    for (const gun of ['kestrel', 'p10', 'ak47']) expect((await shotOf(() => undefined, 1, gun)).casing, gun).toHaveLength(1)
  })

  it('a pause (no tick advance) keeps the queue and a resume restarts the cues not yet sounding; a cue overdue by more than 0.1 s is dropped; at most 3 cue voices of the player sound at one instant over the whole cycle', async () => {
    const h = await started()
    for (let i = 0; i < 7; i++) tick(h) // s = 7: bolt_back is scheduled (inside the look-ahead) but not yet sounding
    expect(voicesOf(h.audio, 'bolt_back')).toHaveLength(1)
    h.s.phase = 'paused'
    h.audio.update(h.s, [], 1 / 60)
    expect(voicesOf(h.audio, 'bolt_back')[0]!.cancelled).toBe(true)
    h.s.phase = 'live'
    h.ctx.currentTime += 5 // a long pause: the audio clock moved, the tick did not
    h.audio.update(h.s, [], 1 / 60)
    const back = voicesOf(h.audio, 'bolt_back')
    expect(back, 'the cue not yet sounding starts again').toHaveLength(2)
    expect(back[1]!.cancelled).toBe(false)
    // Amended 2026-12-20 (reload sounds), BL-169: the restarted voice's time is the JITTERED one, now + max(0, ahead + timing) with the timing of the same seed (the tick did not move: hash(tick x 7 + id + cue index))
    const iBack = BOLT.cues.longwatch!.findIndex((c) => c.kind === 'bolt_back')
    const timing = cueVariation(hash(h.s.tick * 7 + 1 + iBack)).timing
    expect(timing).not.toBe(0)
    expect(back[1]!.seed).toBe(hash(h.s.tick * 7 + 1 + iBack))
    expect(Math.abs(back[1]!.at - (h.ctx.currentTime + Math.max(0, BOLT.cues.longwatch![iBack]!.start - 7 / 60 + timing) + 1.65 / AUDIO.speedOfSound))).toBeLessThan(1e-9)
    // no more than 3 of the player's cue voices sound at one instant, sampled every millisecond over the cycle
    const peak = (a: Audio, from: number, to: number): number => {
      let worst = 0
      for (let t = from; t <= to; t += 0.001) worst = Math.max(worst, a.voices.filter((v) => !v.cancelled && v.at <= t && t < v.end && KINDS.includes(v.kind)).length)
      return worst
    }
    const full = await started('awp')
    for (let i = 0; i < boltWindow('awp') + 6; i++) tick(full)
    expect(peak(full.audio, 10, 11)).toBeLessThanOrEqual(3)
    expect(peak(full.audio, 10, 11)).toBeGreaterThan(0)
    // a frame hitch of 0.34 s: bolt_back, more than 0.1 s overdue, is dropped (bolt_lift had sounded in the shot's own frame), the later two sound
    const hitch = await started()
    hitch.s.tick += 20
    hitch.ctx.currentTime += 20 / 60
    hitch.audio.update(hitch.s, [], 1 / 60)
    for (let i = 0; i < 40; i++) tick(hitch)
    expect(cycleVoices(hitch.audio).map((v) => v.kind)).toEqual(['bolt_lift', 'bolt_fwd', 'bolt_lock'])
  })

  it('cancel paths: a reload event at s = 20 stops the sounding cue voices with a 10 ms fade and then the reload\'s own cues start; a switch and a death stop them; the phase leaving live stops the voices but keeps the queue, and a resume restarts the cues not yet sounding (also for a pause inside the 0.12 s look-ahead of the last cue); state.tick falling (a new match) drops the queue so no stray cue plays when the tick catches up; a second player shot at s = 20 replaces the queue; the casing tink started earlier is not stopped by any of them (it has no owner)', async () => {
    const sounding = (h: Bolt): Voice[] => cycleVoices(h.audio).filter((v) => v.end > h.ctx.currentTime && !v.cancelled)
    // a tink started just before the cancel, so it is still sounding when the cancel runs (it is 0.14 s long)
    const tinkNow = (h: Bolt): Voice => {
      h.audio.casingTink([55, 0.05, 50], 'sniper', 9)
      return voicesOf(h.audio, 'casing_tink').at(-1)!
    }
    const tinkOk = (t: Voice, h: Bolt, why: string): void => {
      expect(t.end, `${why}: the tink is still sounding`).toBeGreaterThan(h.ctx.currentTime)
      expect(t.cancelled, `${why}: the tink has no owner`).toBe(false)
      expect(asSrc(t.src).stops, why).toEqual([t.end])
    }
    // (1) a reload event at s = 20: the sounding bolt_back stops with a 10 ms fade, then the reload's own queue opens and its cues are not cancelled
    const r = await started()
    for (let i = 0; i < 20; i++) tick(r)
    const live = sounding(r)
    expect(live.map((v) => v.kind)).toContain('bolt_back')
    const now = r.ctx.currentTime
    r.s.player.reloading = true
    r.s.player.reloadTicks = ticks(GUNS.longwatch!.reload)
    r.s.player.mag = 0
    const tkReload = tinkNow(r)
    tick(r, [{ type: 'reload', tick: r.s.tick + 1, actorId: 1, weapon: 'longwatch', done: false }])
    tinkOk(tkReload, r, 'a reload')
    for (const v of live) {
      expect(v.cancelled, v.kind).toBe(true)
      for (const x of [v.src, ...v.extra]) expect(asSrc(x).stopAt, v.kind).toBeLessThanOrEqual(now + 1 / 60 + 0.01 + 1e-9)
    }
    for (let i = 0; i < 90; i++) reloadTick(r, r.s, r.s.player) // the sim's reload timer runs and the reload's queue starts its cues
    const reloadCues = cuesOf(r.audio).filter((v) => v.at > now + 1 / 60)
    expect(reloadCues.length, 'the reload\'s own cues start').toBeGreaterThan(2)
    expect(reloadCues.every((v) => !v.cancelled)).toBe(true)
    // (2) a switch, (3) a death
    for (const [name, end] of [['a switch', (h: Bolt) => { h.s.player.weapon = 'kestrel'; h.s.player.slot = 1 }], ['a death', (h: Bolt) => (h.s.player.alive = false)]] as const) {
      const h = await started()
      for (let i = 0; i < 20; i++) tick(h)
      const mine = sounding(h)
      expect(mine.length, name).toBeGreaterThan(0)
      const tk = tinkNow(h)
      end(h)
      tick(h)
      expect(mine.every((v) => v.cancelled), name).toBe(true)
      tinkOk(tk, h, name)
      const before = cycleVoices(h.audio).length
      for (let i = 0; i < 40; i++) tick(h)
      expect(cycleVoices(h.audio), `${name}: no later cue`).toHaveLength(before)
    }
    // (4) the phase leaves live: the voices stop, the queue is kept; a pause inside the look-ahead of the last cue (bolt_lock starts at 0.667 s, tick 40) keeps that cue
    const p = await started()
    for (let i = 0; i < 37; i++) tick(p) // s = 37: bolt_lock is scheduled, not sounding
    expect(voicesOf(p.audio, 'bolt_lock')).toHaveLength(1)
    const tkPause = tinkNow(p)
    p.s.phase = 'paused'
    p.audio.update(p.s, [], 1 / 60)
    expect(voicesOf(p.audio, 'bolt_lock')[0]!.cancelled).toBe(true)
    tinkOk(tkPause, p, 'a pause')
    p.s.phase = 'live'
    p.ctx.currentTime += 2
    p.audio.update(p.s, [], 1 / 60)
    expect(voicesOf(p.audio, 'bolt_lock'), 'the last cue starts again on the resume').toHaveLength(2)
    expect(voicesOf(p.audio, 'bolt_lock')[1]!.cancelled).toBe(false)
    // (6) state.tick falls: a new match drops the queue; when the tick catches up no cue of it plays
    const m = await started()
    for (let i = 0; i < 5; i++) tick(m)
    const count = cycleVoices(m.audio).length
    const tkMatch = tinkNow(m)
    m.s.tick = 10
    m.audio.update(m.s, [], 1 / 60)
    tinkOk(tkMatch, m, 'a new match')
    for (let i = 0; i < 140; i++) tick(m)
    expect(cycleVoices(m.audio), 'no stray cue').toHaveLength(count)
    // (7) a second shot at s = 20 replaces the queue: the old live voices stop, the new cycle's cues start from its beginning
    const x = await started()
    for (let i = 0; i < 20; i++) tick(x)
    const old = sounding(x)
    const had = cycleVoices(x.audio).length
    const tkShot = tinkNow(x)
    tick(x, [shot({ tick: x.s.tick, actorId: 1, weapon: 'longwatch', pos: [50, 1.65, 50] })])
    expect(old.every((v) => v.cancelled)).toBe(true)
    tinkOk(tkShot, x, 'a second shot')
    for (let i = 0; i < boltWindow('longwatch') + 6; i++) tick(x)
    expect(cycleVoices(x.audio).slice(had).map((v) => v.kind)).toEqual(KINDS)
  })

  it('a shot in the frame of a death or a switch opens no queue (no cue sounds, the recorded clip stays out), and a reload event after the queue closed still cuts the bolt_lock that is sounding', async () => {
    for (const end of ['death', 'switch'] as const) {
      const h = await boot()
      const s = world()
      equip(s.player, 'longwatch', 'p10')
      s.tick = 100
      if (end === 'death') s.player.alive = false
      else s.player.weapon = 'kestrel'
      h.ctx.currentTime = 10
      h.audio.update(s, [shot({ tick: 100, actorId: 1, weapon: 'longwatch', pos: [50, 1.65, 50] })], 1 / 60)
      for (let i = 0; i < 30; i++) {
        s.tick++
        h.ctx.currentTime += 1 / 60
        h.audio.update(s, [], 1 / 60)
      }
      expect(h.audio.voices.filter((v) => KINDS.includes(v.kind)), end).toHaveLength(0)
      expect(voicesOf(h.audio, 'casing'), `${end}: the clip is replaced, not brought back`).toHaveLength(0)
    }
    const r = await started()
    for (let i = 0; i < 41; i++) tick(r) // s = 41: bolt_lock (contact 0.667 s) is sounding and the queue has closed
    const lock = voicesOf(r.audio, 'bolt_lock')[0]!
    expect(lock.end, 'the lock is still sounding').toBeGreaterThan(r.ctx.currentTime)
    expect(lock.cancelled).toBe(false)
    r.s.player.reloading = true
    r.s.player.reloadTicks = ticks(GUNS.longwatch!.reload)
    r.s.player.mag = 0
    tick(r, [{ type: 'reload', tick: r.s.tick + 1, actorId: 1, weapon: 'longwatch', done: false }])
    expect(lock.cancelled, 'a reload start cuts it although the queue had closed').toBe(true)
  })

  it('casingTink(pos, cls, spin) starts one priority voice with the CASING_TINK recipe at pos, with no owner, the CUE_TONE row of cls (a gun switched since the ejection changes nothing), the voice gain AUDIO.reload.baseGain x CUE_TONE[cls].gain x 0.7 (asserted), the position y = floorY + 0.05 as given, and the grain hash(spin + 4); it starts nothing when AUDIO is disabled, the context is suspended or the clips are not decoded', async () => {
    const h = await boot()
    const s = world()
    equip(s.player, 'awp', 'p10') // the player now holds another gun than the one that threw the case
    h.audio.update(s, [], 1 / 60)
    h.audio.casingTink([55, 0.55, 50], 'sniper', 11)
    const v = voicesOf(h.audio, 'casing_tink')
    expect(v).toHaveLength(1)
    expect(v[0]!.priority).toBe(true)
    expect(v[0]!.pos).toEqual([55, 0.55, 50])
    expect(v[0]!.gain).toBeCloseTo(AUDIO.reload.baseGain * CUE_TONE.sniper.gain * 0.7, 12)
    expect(v[0]!.gain).not.toBeCloseTo(AUDIO.reload.baseGain * CUE_TONE.boltsniper.gain * 0.7, 6)
    // Amended 2026-12-20 (reload sounds), BL-167, BL-169: the sources are the recipe's layers (a modal layer's partials each), the voice carries the seed hash(spin + 4), the pitch draw moves the frequency by at most 3 percent
    expect(1 + v[0]!.extra.length).toBe(CASING_TINK.layers.reduce((n, l) => n + nSrc(l), 0))
    expect(v[0]!.seed).toBe(hash(11 + 4))
    // the grain: the noise layer starts at hash(spin + 4) of the shared noise buffer (2 s long in the fake context, less the voice's own dur)
    const noiseAt = CASING_TINK.layers.findIndex((l) => l.src === 'noise')
    expect(asSrc(layerSources(v[0]!, noiseAt)[0]).offset).toBeCloseTo(hash(11 + 4) * (2 - recipeDur(CASING_TINK)), 9)
    // the first layer's first frequency is the recipe's times the class tone, within the pitch bound
    const l0 = CASING_TINK.layers[0]!
    const f0 = l0.src === 'modal' ? l0.partials![0]![0] : Array.isArray(l0.f) ? l0.f[0] : l0.f!
    expect(Math.abs(layerSources(v[0]!, 0)[0]!.frequency.calls[0]![1] / (f0 * CUE_TONE.sniper.f) - 1)).toBeLessThanOrEqual(VARIATION.pitch + 1e-9)
    // no owner: a pause and a per-actor cancel do not touch it
    s.phase = 'paused'
    h.audio.update(s, [], 1 / 60)
    expect(v[0]!.cancelled).toBe(false)
    // guards: disabled, suspended, not decoded
    const guard = async (name: string, make: () => Promise<{ audio: Audio; ctx: Fake & AudioContext }>): Promise<void> => {
      const g = await make()
      g.audio.casingTink([55, 0.55, 50], 'sniper', 11)
      expect(voicesOf(g.audio, 'casing_tink'), name).toHaveLength(0)
    }
    await guard('suspended', async () => {
      const b = await boot()
      ;(b.ctx as unknown as { state: string }).state = 'suspended'
      return b
    })
    await guard('not decoded', async () => {
      const ctx = makeCtx()
      const audio = createAudio({ ctx, loader: loaderOk(), map: arena(), settings: { ...DEFAULT_SETTINGS } })
      return { ctx, audio }
    })
    AUDIO.enabled = false
    try {
      await guard('disabled', () => boot())
    } finally {
      AUDIO.enabled = true
    }
  })
})

// ---- the reload sound engine (BL-166 to BL-169) ------------------------------------------------------------------------------------
/** The first-strike peak of every partial of a modal layer, read from the gain calls (the point after the 0.5 ms rise). */
const firstPeaks = (srcs: FakeSource[]): number[] => srcs.map((n) => layerGain(n).gain.calls[1]![1])
/** The Kestrel's empty reload by the player, started at tick `t0` (the seeds of its cues are hash(tick x 7 + 1 + index) of the frame that schedules them): the voices and their table times. */
async function kestrelAt(t0: number) {
  const h = await boot()
  const st = world()
  st.tick = t0
  equip(st.player, 'kestrel', 'p10')
  st.player.mag = 0
  reloadStart(h.audio, st, st.player)
  reloadRun(h, st, st.player)
  const list = cuesFor('rifle', true)
  const voices = cuesOf(h.audio)
  return { h, voices, nominal: voices.map((v, i) => list[i]!.at * 2.2 + v.dist / AUDIO.speedOfSound) }
}
/** A bot 20 m away (the loud cues of the same reload only), started at tick `t0`. */
async function botAt(t0: number) {
  const h = await boot()
  const st = world()
  st.tick = t0
  const b = bot(st, 2, [50, 0, 30], 'B')
  b.mag = 0
  reloadStart(h.audio, st, b)
  reloadRun(h, st, b)
  const loud = cuesFor('rifle', true).filter((q) => q.loud)
  const voices = cuesOf(h.audio)
  return { h, voices, nominal: loud.map((q, i) => q.at * 2.2 + voices[i]!.dist / AUDIO.speedOfSound) }
}
/** The player's bolt shot of `gun` at tick `t0` (the audio clock at 10 s), run through its whole cycle: the four cue voices and their data times. */
async function boltAt(gun: 'longwatch' | 'awp', t0: number) {
  const h = await boot()
  const st = world()
  equip(st.player, gun, 'p10')
  st.tick = t0
  h.ctx.currentTime = 10
  h.audio.update(st, [shot({ tick: t0, actorId: 1, weapon: gun, pos: [50, 1.65, 50] })], 1 / 60)
  for (let i = 0; i < boltWindow(gun) + 6; i++) {
    st.tick++
    h.ctx.currentTime += 1 / 60
    h.audio.update(st, [], 1 / 60)
    endVoices(h.audio, h.ctx.currentTime)
  }
  const voices = h.audio.voices.filter((v) => ['bolt_lift', 'bolt_back', 'bolt_fwd', 'bolt_lock'].includes(v.kind))
  return { h, voices, nominal: BOLT.cues[gun]!.map((c) => 10 + c.start + 1.65 / AUDIO.speedOfSound) }
}
/** The forced-jitter ticks of BL-169 (found once by a script outside the repo, `tmp/reload-sound/5a`): at TICK_LATE the cues of the Kestrel, the bot and both bolt guns include a timing draw within 0.5 ms of +6 ms, at TICK_EARLY of -6 ms. */
const TICK_LATE = 875
const TICK_EARLY = 259

describe('the reload sound engine (BL-166 to BL-169)', () => {
  it("BL-166: synthCue builds no convolver and no delay node: a cue voice has exactly the engine's own send to the shared reverb (read from the fake's node lists), and the cap of 24 voices, the priority rule and the 25 m rule hold for the new cues (the existing BL-157 lines run unchanged)", async () => {
    const check = async (): Promise<void> => {
      const p = await playerReload('kestrel', 0)
      expect(p.ctx.made.convolvers, 'the engine builds the one shared reverb and no cue builds another').toHaveLength(1)
      expect('createDelay' in p.ctx, 'the fake context has no delay node, so a cue that asked for one would have thrown').toBe(false)
      const shared = p.ctx.made.convolvers[0]!
      const sends = p.ctx.made.gains.filter((g) => g.wired.includes(shared))
      const voices = p.audio.voices.filter((v) => v.bus === 'play')
      expect(cuesOf(p.audio)).toHaveLength(11)
      expect(sends, 'one send gain a play voice').toHaveLength(voices.length)
      for (const v of cuesOf(p.audio)) expect(v.send, v.kind).toBe(AUDIO.distant.nearSend)
    }
    await check()
    // a modal layer adds oscillators and gain nodes, never a reverb or a delay
    await withLayers(CUE_RECIPES.mag_in, [CUE_RECIPES.mag_in.layers[0]!, MODAL6, CUE_RECIPES.mag_in.layers[2]!], check)
  })

  it("BL-167: a modal layer starts one oscillator per partial (up to 6) on its own gain node whose gain calls are the points of modalEnvelope for its amplitude and tau (the same function), every source starts once and stops once at at + dur, a cancel fades and stops them all, and the number of sources of a cue is its layers plus its partials minus its modal layers plus its class extras (plus 1 with a recorded layer)", async () => {
    // no recipe has six partials, so mag_in is given a stand-in modal layer of six partials struck twice (the engine's limit is what is tested)
    const mag = CUE_RECIPES.mag_in
    await withLayers(mag, [mag.layers[0]!, MODAL6, mag.layers[2]!], async () => {
      const p = await midReload('kestrel', 1, 80)
      const v = cuesOf(p.audio).find((x) => x.kind === 'mag_in')!
      expect(1 + v.extra.length).toBe(3 + 6 - 1 + 0 + 1) // layers + partials - modal layers + class extras + the recorded layer
      expect(1 + v.extra.length).toBe(sourceCount('rifle', 'mag_in', true))
      const sources = [v.src, ...v.extra].map(asSrc)
      for (const n of sources) {
        expect(n.startedAt).toBe(v.at)
        expect(n.stops).toEqual([v.end])
      }
      expect(layerEnd(MODAL6)).toBeCloseTo(0.05 + MODAL_TAIL * 0.03, 12) // at + the last strike + MODAL_TAIL x the longest tau
      expect(v.end - v.at).toBeCloseTo(Math.max(recipeDur(mag), sliceOf('rifle', 'mag_in').fade), 9)
      const V = varied(v.seed!)
      const srcs = layerSources(v, 1)
      expect(srcs).toHaveLength(6)
      const amps = modalAmps(MODAL6, v.seed!, SYNTH_UNDER)
      const gains = srcs.map((n) => layerGain(n))
      expect(new Set(gains).size, 'each partial has its own gain node').toBe(6)
      srcs.forEach((n, k) => {
        expect(n.type).toBe('sine')
        expect(n.frequency.calls, `partial ${k}: one set and no ramp`).toHaveLength(1)
        expectCalls(n.frequency.calls, [['set', MODAL6.partials![k]![0] * CUE_TONE.rifle.f * V.pitch, v.at]], `partial ${k}`)
        expectCalls(gains[k]!.gain.calls, modalCalls(amps[k]!, MODAL6.partials![k]![2], MODAL6.strikes, v.at), `partial ${k} gain`)
      })
      expect(firstPeaks(srcs).reduce((a, b) => a + b, 0)).toBeCloseTo(MODAL6.share * SYNTH_UNDER * V.level, 9) // the partials add up to the layer's share times SYNTH_UNDER and the level draw
      // a cancel fades the out gain over 10 ms and stops every source, partials included
      const now = p.ctx.currentTime
      p.s.player.slot = 1
      p.audio.update(p.s, [], 1 / 60)
      expect(v.cancelled).toBe(true)
      for (const n of sources) {
        expect(n.stops).toEqual([v.end, now + 0.01])
        expect(n.stopped).toBe(false)
      }
    })
  })

  it("BL-167: no click: every oscillator layer, modal partial and noise layer (len, env and pulses) of every cue of every class in both variants, the casing tink, and every recorded layer with a from above 0, starts at gain 0 and reaches its peak no earlier than ATTACK minus 1e-9 after its start, and no layer ends on a step from a nonzero gain", async () => {
    let layers = 0
    let midClip = 0
    const add = (v: Voice, label: string): void => {
      const r = expectNoClick(v, label)
      layers += r.layers
      midClip += r.midClip
    }
    for (const r of await allRuns()) for (const v of r.voices) add(v, `${r.cls} ${r.empty}`)
    expect(layers).toBeGreaterThan(300)
    expect(midClip, 'mid-clip in both variants: the rifle\'s mag_in and rack_fwd, the mag_out of the marksman, smg and pistol').toBe(10)
    // the casing's tink, for the classes that fire it, and the six-partial stand-in in a cue and in the tink (the real recipes were read above)
    const tink = async (): Promise<void> => {
      for (const cls of ['sniper', 'boltsniper', 'rifle'] as const) {
        const h = await boot()
        h.audio.update(world(), [], 1 / 60)
        h.audio.casingTink([55, 0.55, 50], cls, 11)
        const v = voicesOf(h.audio, 'casing_tink')[0]!
        expect(v).toBeDefined()
        add(v, `tink ${cls}`)
      }
    }
    await tink()
    const mag = CUE_RECIPES.mag_in
    await withLayers(CASING_TINK, [MODAL6, CASING_TINK.layers.find((l) => l.src === 'noise')!], tink)
    await withLayers(mag, [mag.layers[0]!, MODAL6, mag.layers[2]!], async () => {
      const p = await playerReload('ak47', 0)
      for (const v of cuesOf(p.audio).filter((x) => x.kind === 'mag_in')) add(v, 'stamped modal')
    })
    expect(layers).toBeGreaterThan(330)
    // a mutation check on the helper: a layer that steps to full gain (a gain of 0.5 at once) is caught
    const h = await boot()
    const s2 = world()
    equip(s2.player, 'kestrel', 'p10')
    s2.player.mag = 1
    reloadStart(h.audio, s2, s2.player)
    const v0 = cuesOf(h.audio)[0]!
    layerGain(asSrc(v0.src)).gain.calls.splice(0, 1, ['set', 0.5, v0.at])
    expect(() => expectNoClick(v0, 'mutant')).toThrow()
  })

  it("BL-167: the order of the sources is the recipe's layers (a modal layer's partials contiguous), then the class extras, then the recorded layer, and layerSources(voice, i) returns the slice of recipe layer i (checked on mag_in, box_drop and casing_tink)", async () => {
    // the plain recipes: one source a layer, the recorded clip last
    const p = await playerReload('kestrel', 1)
    const mi = cuesOf(p.audio).find((v) => v.kind === 'mag_in')!
    const all = [mi.src, ...mi.extra].map(asSrc)
    CUE_RECIPES.mag_in.layers.forEach((l, i) => {
      const from = CUE_RECIPES.mag_in.layers.slice(0, i).reduce((n, x) => n + nSrc(x), 0)
      expect(layerSources(mi, i)).toEqual(all.slice(from, from + nSrc(l)))
    })
    expect(layerSources(mi, 1)).toHaveLength(5) // the recording's five partials
    expect(all.at(-1)!.buffer, 'the recorded clip is the last source').not.toBeNull()
    // box_drop of the lmg: its third layer is the highpass pulse train that bypasses the lmg's low-pass
    const lmg = (await allRuns()).find((r) => r.cls === 'lmg' && r.empty)!
    const drop = lmg.voices.find((v) => v.kind === 'box_drop')!
    const third = layerSources(drop, 2)
    expect(third).toHaveLength(1)
    expect(layerGain(third[0]!).gain.calls.filter((c) => c[0] === 'ramp' && c[1] > 0)).toHaveLength(CUE_RECIPES.box_drop.layers[2]!.pulses!.peaks.length)
    // the casing's tink is found in its own recipe
    const h = await boot()
    h.audio.update(world(), [], 1 / 60)
    h.audio.casingTink([55, 0.55, 50], 'sniper', 11)
    const tv = voicesOf(h.audio, 'casing_tink')[0]!
    const tAll = [tv.src, ...tv.extra].map(asSrc)
    expect(CASING_TINK.layers.reduce((n, l) => n + nSrc(l), 0)).toBe(tAll.length)
    CASING_TINK.layers.forEach((_l, i) => expect(layerSources(tv, i)).toEqual(tAll.slice(CASING_TINK.layers.slice(0, i).reduce((n, x) => n + nSrc(x), 0), CASING_TINK.layers.slice(0, i + 1).reduce((n, x) => n + nSrc(x), 0))))
    // a modal layer in the middle of a stamped mag_in: the sine, the six partials contiguous, the noise, then the class extra, then the recorded layer last
    const mag = CUE_RECIPES.mag_in
    await withLayers(mag, [mag.layers[0]!, MODAL6, mag.layers[2]!], async () => {
      const r = await playerReload('ak47', 1)
      const v = cuesOf(r.audio).find((x) => x.kind === 'mag_in')!
      const srcs = [v.src, ...v.extra].map(asSrc)
      const V = varied(v.seed!)
      expect(srcs).toHaveLength(3 + 6 - 1 + CLASS_EXTRA.stamped!.mag_in!.length + 1)
      expect(layerSources(v, 0)).toEqual([srcs[0]])
      expect(layerSources(v, 1)).toEqual(srcs.slice(1, 7))
      expect(layerSources(v, 2)).toEqual([srcs[7]])
      layerSources(v, 1).forEach((n, k) => expect(n.frequency.calls[0]![1]).toBeCloseTo(MODAL6.partials![k]![0] * CUE_TONE.stamped.f * V.pitch, 9))
      expect(srcs[7]!.buffer, 'the noise layer').not.toBeNull()
      expect(srcs[8]!.type, 'the class extra follows the recipe layers').toBe('sine')
      expect(srcs[8]!.frequency.calls[0]![1], 'a class extra carries its final number: no tone row, no pitch').toBe(CLASS_EXTRA.stamped!.mag_in![0]!.f)
      expect(srcs[9]!.buffer, 'the recorded layer is last').not.toBeNull()
      expect(srcs[9]!.playbackRate.value).toBe(v.recorded!.rate)
    })
  })

  it('BL-169: cueVariation(seed) is a pure function of the seed: pitch within 3 percent, level within 1.5 dB, rate within 3 percent, timing within 6 ms, each partial level within 1 dB; over the 200 seeds i / 200 for i = 0 to 199 each quantity reaches at least 80 percent of its bound on both sides and none exceeds it (within 1e-9), and the same seed gives the same numbers', () => {
    const db = (x: number): number => 20 * Math.log10(x)
    const seeds = Array.from({ length: 200 }, (_, i) => i / 200)
    const quantities: [string, (s: number) => number, number][] = [
      ['pitch', (x) => cueVariation(x).pitch - 1, 0.03],
      ['level', (x) => db(cueVariation(x).level), 1.5],
      ['rate', (x) => cueVariation(x).rate - 1, 0.03],
      ['timing', (x) => cueVariation(x).timing, 0.006],
      ...[0, 1, 2, 3, 4, 5].map((i): [string, (s: number) => number, number] => [`partial ${i}`, (x) => db(cueVariation(x).partial(i)), 1]),
    ]
    for (const [name, f, bound] of quantities) {
      const dev = seeds.map(f)
      expect(Math.max(...dev), `${name} high`).toBeGreaterThanOrEqual(0.8 * bound)
      expect(Math.min(...dev), `${name} low`).toBeLessThanOrEqual(-0.8 * bound)
      expect(Math.max(...dev), `${name} never above`).toBeLessThanOrEqual(bound + 1e-9)
      expect(Math.min(...dev), `${name} never below`).toBeGreaterThanOrEqual(-bound - 1e-9)
    }
    expect({ pitch: VARIATION.pitch, levelDb: VARIATION.levelDb, rate: VARIATION.rate, timing: VARIATION.timing, partialDb: VARIATION.partialDb }).toEqual({ pitch: 0.03, levelDb: 1.5, rate: 0.03, timing: 0.006, partialDb: 1 })
    for (const x of [0, 0.123, 0.5, 0.987]) {
      const a = cueVariation(x)
      const b = cueVariation(x)
      expect([a.pitch, a.level, a.rate, a.timing, ...[0, 1, 2, 3, 4, 5].map(a.partial)]).toEqual([b.pitch, b.level, b.rate, b.timing, ...[0, 1, 2, 3, 4, 5].map(b.partial)])
    }
    expect(cueVariation(0.3).pitch).not.toBe(cueVariation(0.31).pitch)
  })

  it("BL-169: the partial variation is normalised: for the seeds i / 200 the first-strike peaks of a modal layer's partials add up to its share times the layer's level draw (within 1e-9) and never above it", async () => {
    // the arithmetic of BL-167 over the 200 seeds i / 200 ...
    for (let i = 0; i < 200; i++) {
      const L = cueVariation(i / 200).level
      const w = MODAL6.partials!.map(([, level], k) => level * cueVariation(i / 200).partial(k))
      const total = w.reduce((a, b) => a + b, 0)
      const amps = w.map((x) => (L * MODAL6.share * x) / total)
      expect(amps.reduce((a, b) => a + b, 0), `seed ${i}/200`).toBeCloseTo(MODAL6.share * L, 9)
      expect(amps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MODAL6.share * L + 1e-9)
    }
    // ... and in the engine, over 40 start ticks of a played cue: the peaks read from the fake's gain calls
    const mag = CUE_RECIPES.mag_in
    await withLayers(mag, [mag.layers[0]!, MODAL6, mag.layers[2]!], async () => {
      const levels = new Set<number>()
      for (let t0 = 0; t0 < 40; t0++) {
        const k = await kestrelAt(t0)
        const v = k.voices.find((x) => x.kind === 'mag_in')!
        const V = varied(v.seed!)
        const sum = firstPeaks(layerSources(v, 1)).reduce((a, b) => a + b, 0)
        expect(sum, `tick ${t0}`).toBeCloseTo(MODAL6.share * SYNTH_UNDER * V.level, 9)
        expect(sum).toBeLessThanOrEqual(MODAL6.share * SYNTH_UNDER * V.level + 1e-9)
        levels.add(Math.round(V.level * 1e6))
      }
      expect(levels.size).toBeGreaterThan(20)
    })
  })

  it("BL-169: two plays of mag_in with different seeds start their oscillators at different frequencies (each within 3 percent of the recipe's, read from the fake's frequency calls) and the recorded layers at different rates (within 3 percent), the same seed gives identical frequency and gain calls, the voice's own gain (baseGain x tone x cue gain) is not changed by the variation, and the draws reach every place they are meant for: each seed's layer peak gain (the largest gain point of the recipe layer, found with layerSources) is within 1.5 dB of recipe x tone x share (so two seeds differ by at most 3 dB) and the two seeds' values differ, the modal partials' gains differ from each other between the two seeds (partial(i)), the noise filters' frequency calls differ by the pitch ratio (within 3 percent, not equal), and for the casing tink the same holds without a rate", async () => {
    const mag = CUE_RECIPES.mag_in
    const dB = (x: number): number => 20 * Math.log10(x)
    const play = async (t0: number) => {
      const k = await kestrelAt(t0)
      const v = k.voices.find((x) => x.kind === 'mag_in')!
      return { v, V: varied(v.seed!) }
    }
    /** Every frequency and gain call of a voice's sources, to compare two plays. */
    const calls = (v: Voice): unknown[] => [v.src, ...v.extra].map((n) => [asSrc(n).frequency.calls, layerGain(asSrc(n)).gain.calls, asSrc(n).playbackRate.value])
    const noiseFreq = (v: Voice, i: number): number => (layerSources(v, i)[0]!.wired[0] as unknown as { frequency: Param }).frequency.calls[0]![1]
    const peak = (v: Voice, i: number): number => {
      const l = CUE_RECIPES.mag_in.layers[i]!
      const srcs = layerSources(v, i)
      return l.src === 'modal' ? firstPeaks(srcs).reduce((a, b) => a + b, 0) : Math.max(...layerGain(srcs[0]!).gain.calls.map((c) => c[1]))
    }
    await withLayers(mag, [mag.layers[0]!, MODAL6, mag.layers[2]!], async () => {
      const a = await play(3)
      const b = await play(10)
      const a2 = await play(3)
      expect(a.v.seed).not.toBe(b.v.seed)
      expect(calls(a2.v), 'the same seed, the same calls').toEqual(calls(a.v))
      const cueGain = cuesFor('rifle', false).find((q) => q.kind === 'mag_in')!.gain ?? 1
      for (const x of [a, b]) {
        expect(x.v.gain, "the voice's own gain is untouched").toBeCloseTo(AUDIO.reload.baseGain * CUE_TONE.rifle.gain * cueGain, 12)
        expect(Math.abs(x.v.recorded!.rate - 1)).toBeLessThanOrEqual(0.03 + 1e-9)
        expect(x.v.recorded!.rate).toBeCloseTo(sliceOf('rifle', 'mag_in').rate * x.V.rate, 12)
        const f0 = mag.layers[0]!
        const first = layerSources(x.v, 0)[0]!.frequency.calls[0]![1]
        const base = (Array.isArray(f0.f) ? f0.f[0] : f0.f!) * CUE_TONE.rifle.f
        expect(Math.abs(first / base - 1)).toBeLessThanOrEqual(0.03 + 1e-9)
        layerSources(x.v, 1).forEach((n, k) => expect(Math.abs(n.frequency.calls[0]![1] / (MODAL6.partials![k]![0] * CUE_TONE.rifle.f) - 1)).toBeLessThanOrEqual(0.03 + 1e-9))
        mag.layers.forEach((l, i) => expect(Math.abs(dB(peak(x.v, i) / (l.share * SYNTH_UNDER))), `layer ${i} peak within 1.5 dB of its share (under a recording)`).toBeLessThanOrEqual(1.5 + 1e-9))
      }
      // the draws differ between the seeds, in each place
      expect(layerSources(a.v, 0)[0]!.frequency.calls[0]![1]).not.toBe(layerSources(b.v, 0)[0]!.frequency.calls[0]![1])
      expect(a.v.recorded!.rate).not.toBe(b.v.recorded!.rate)
      mag.layers.forEach((_, i) => {
        const d = Math.abs(dB(peak(a.v, i) / peak(b.v, i)))
        expect(d, `layer ${i} peaks differ`).toBeGreaterThan(1e-6)
        expect(d, `layer ${i} peaks differ by at most 3 dB`).toBeLessThanOrEqual(3 + 1e-9)
      })
      const ratios = firstPeaks(layerSources(a.v, 1)).map((x, k) => x / firstPeaks(layerSources(b.v, 1))[k]!)
      expect(Math.max(...ratios) - Math.min(...ratios), 'the partials move against each other').toBeGreaterThan(1e-4)
      const noiseAt = mag.layers.findIndex((l) => l.src === 'noise')
      const pr = noiseFreq(a.v, noiseAt) / noiseFreq(b.v, noiseAt)
      expect(pr).not.toBe(1)
      expect(pr).toBeCloseTo(a.V.pitch / b.V.pitch, 9)
      expect(Math.abs(pr - 1)).toBeLessThanOrEqual(0.06 + 1e-9)
    })
    // the casing's tink: the same, without a rate (it has no recorded layer) and without a delay
    const tinkLayers = [MODAL6, CASING_TINK.layers.find((l) => l.src === 'noise')!]
    await withLayers(CASING_TINK, tinkLayers, async () => {
      const tink = async (spin: number): Promise<Voice> => {
        const h = await boot()
        h.audio.update(world(), [], 1 / 60)
        h.audio.casingTink([55, 0.55, 50], 'sniper', spin)
        return voicesOf(h.audio, 'casing_tink')[0]!
      }
      const a = await tink(11)
      const b = await tink(12)
      expect(a.recorded).toBeUndefined()
      expect(a.seed).toBe(hash(11 + 4))
      expect(b.seed).toBe(hash(12 + 4))
      const pk = (v: Voice, i: number): number => (i === 0 ? firstPeaks(layerSources(v, 0)).reduce((x, y) => x + y, 0) : Math.max(...layerGain(layerSources(v, 1)[0]!).gain.calls.map((c) => c[1])))
      tinkLayers.forEach((l, i) => {
        for (const v of [a, b]) expect(Math.abs(dB(pk(v, i) / l.share)), `tink layer ${i}`).toBeLessThanOrEqual(1.5 + 1e-9)
        expect(Math.abs(dB(pk(a, i) / pk(b, i)))).toBeGreaterThan(1e-6)
      })
      expect(layerSources(a, 0)[0]!.frequency.calls[0]![1]).not.toBe(layerSources(b, 0)[0]!.frequency.calls[0]![1])
      const nf = (v: Voice): number => (layerSources(v, 1)[0]!.wired[0] as unknown as { frequency: Param }).frequency.calls[0]![1]
      expect(nf(a)).not.toBe(nf(b))
      expect(nf(a) / nf(b)).toBeCloseTo(varied(a.seed!).pitch / varied(b.seed!).pitch, 9)
      expect(a.at - 0).toBeCloseTo(a.dist / AUDIO.speedOfSound, 9) // no timing: it starts at once (the audio clock is 0)
    })
    // the REAL casing tink (no stand-in): its three partials struck five times and its noise layer take the pitch, level and partial draws by the same rules
    const modalI = CASING_TINK.layers.findIndex((l) => l.src === 'modal')
    const noiseI = CASING_TINK.layers.findIndex((l) => l.src === 'noise')
    const real = CASING_TINK.layers[modalI]!
    const noise = CASING_TINK.layers[noiseI]!
    const realTink = async (spin: number): Promise<Voice> => {
      const h = await boot()
      h.audio.update(world(), [], 1 / 60)
      h.audio.casingTink([55, 0.55, 50], 'sniper', spin)
      return voicesOf(h.audio, 'casing_tink')[0]!
    }
    const nfreq = (v: Voice): number => (layerSources(v, noiseI)[0]!.wired[0] as unknown as { frequency: Param }).frequency.calls[0]![1]
    const noisePeak = (v: Voice): number => Math.max(...layerGain(layerSources(v, noiseI)[0]!).gain.calls.map((c) => c[1]))
    const ra = await realTink(11)
    const rb = await realTink(12)
    for (const v of [ra, rb]) {
      const V = varied(v.seed!)
      const srcs = layerSources(v, modalI)
      expect(srcs, 'one oscillator per partial of the real tink').toHaveLength(real.partials!.length)
      const amps = modalAmps(real, v.seed!)
      srcs.forEach((n, k) => {
        const hz = real.partials![k]![0] * CUE_TONE.sniper.f
        expect(n.frequency.calls[0]![1], `real tink partial ${k}`).toBeCloseTo(hz * V.pitch, 6)
        expect(Math.abs(n.frequency.calls[0]![1] / hz - 1), `real tink partial ${k} within 3 percent`).toBeLessThanOrEqual(0.03 + 1e-9)
        expectCalls(layerGain(n).gain.calls, modalCalls(amps[k]!, real.partials![k]![2], real.strikes, v.at), `real tink partial ${k} gain`)
      })
      expect(firstPeaks(srcs).reduce((x, y) => x + y, 0), 'the partials add up to the share times the level draw').toBeCloseTo(real.share * V.level, 9)
      expect(Math.abs(dB(V.level))).toBeLessThanOrEqual(1.5 + 1e-9)
      expect(noisePeak(v), 'the noise layer takes the level draw').toBeCloseTo(noise.share * V.level, 9)
      expect(nfreq(v), 'the noise filter takes the pitch draw').toBeCloseTo(noise.filter!.f0 * CUE_TONE.sniper.f * V.pitch, 6)
    }
    expect(firstPeaks(layerSources(ra, modalI)), 'the partial draws differ between two seeds').not.toEqual(firstPeaks(layerSources(rb, modalI)))
    expect(layerSources(ra, modalI)[0]!.frequency.calls[0]![1] / layerSources(rb, modalI)[0]!.frequency.calls[0]![1]).toBeCloseTo(varied(ra.seed!).pitch / varied(rb.seed!).pitch, 9)
  })

  it('BL-169: the delay of a cue voice is max(0, ahead + timing) with timing within 6 ms: every cue of every class starts within 6 ms of the time the BL-157 test computes, over the rifle\'s 11 cues the jitter is not zero for at least one cue and two different seeds give two different delays for some cue (a build with timing 0 fails), the casing tink starts at once, and a bot\'s cue keeps its 343 m/s travel delay, and the two pinned forced-jitter ticks give a timing within 0.0005 s of +0.006 and of -0.006', async () => {
    // every class, both variants: the start is the table time plus the travel delay, moved by at most 6 ms (and by the tick the sim's phase is rounded to, 1 / 120 s at most, for a reload that is not a whole number of ticks)
    let n = 0
    for (const r of await allRuns()) {
      if (r.cls === 'shotgun') continue // a per-shell gun's list is shellCues(k): its times are not the table's
      const list = cuesFor(r.cls, r.empty)
      r.voices.forEach((v, i) => {
        const delta = v.at - (list[i]!.at * GUNS[r.gun]!.reload + v.dist / AUDIO.speedOfSound)
        expect(Math.abs(delta), `${r.cls} ${r.empty} ${v.kind}`).toBeLessThanOrEqual(0.006 + 1 / 120 + 1e-9)
        n++
      })
    }
    expect(n).toBeGreaterThan(150)
    // the Kestrel (2.2 s is a whole number of ticks): a cue scheduled well ahead starts exactly its timing draw from its table time, and the draw is not zero
    const exact = (k: Awaited<ReturnType<typeof kestrelAt>>): { moved: number; deltas: number[] } => {
      let moved = 0
      const deltas = k.voices.map((v, i) => {
        const delta = v.at - k.nominal[i]!
        const timing = cueVariation(v.seed!).timing
        if (k.nominal[i]! - v.dist / AUDIO.speedOfSound > 0.3) expect(delta, `${v.kind} start = table time + its timing`).toBeCloseTo(timing, 6)
        if (Math.abs(delta) > 1e-4) moved++
        return delta
      })
      return { moved, deltas }
    }
    const k3 = exact(await kestrelAt(3))
    const k10 = exact(await kestrelAt(10))
    expect(k3.moved).toBeGreaterThanOrEqual(8)
    expect(k3.deltas.some((d, i) => Math.abs(d - k10.deltas[i]!) > 1e-4), 'two seeds, two different delays').toBe(true)
    // a bot 20 m away keeps its travel delay (20.07 / 343 s) on top of the table time and the timing draw
    const b = await botAt(3)
    expect(b.voices).toHaveLength(4)
    b.voices.forEach((v, i) => {
      if (b.nominal[i]! > 0.4) expect(v.at - b.nominal[i]!, v.kind).toBeCloseTo(cueVariation(v.seed!).timing, 6)
      expect(Math.abs(v.at - b.nominal[i]!), v.kind).toBeLessThan(0.02)
    })
    // the casing's tink has no delay: it starts at once, at the travel time only
    const h = await boot()
    h.audio.update(world(), [], 1 / 60)
    h.ctx.currentTime = 7
    h.audio.casingTink([55, 0.55, 50], 'sniper', 11)
    const tv = voicesOf(h.audio, 'casing_tink')[0]!
    expect(tv.at - 7).toBeCloseTo(tv.dist / AUDIO.speedOfSound, 12)
    // the pinned ticks of BL-169: the runs below force the extreme jitter by seeds (no switch in the engine), and the start-time tolerances of BL-157 stay as they were
    const forced: [string, number, number][] = [['late', TICK_LATE, 1], ['early', TICK_EARLY, -1]]
    for (const [name, t0, sign] of forced) {
      const runs = [
        ['kestrel', await kestrelAt(t0), 0.02],
        ['bot', await botAt(t0), 0.02],
        ['longwatch', await boltAt('longwatch', t0), 1 / 60],
        ['awp', await boltAt('awp', t0), 1 / 60],
      ] as const
      for (const [who, r, tolerance] of runs) {
        expect(r.voices.length, `${name} ${who}`).toBeGreaterThan(0)
        const worst = Math.max(...r.voices.map((v, i) => Math.abs(v.at - r.nominal[i]!)))
        expect(worst, `${name} ${who} largest start error`).toBeLessThan(tolerance)
        const extreme = Math.max(...r.voices.map((v) => sign * cueVariation(v.seed!).timing))
        expect(Math.abs(extreme - 0.006), `${name} ${who}: a cue with a timing draw within 0.0005 s of ${sign > 0 ? '+' : '-'}0.006`).toBeLessThanOrEqual(0.0005)
      }
    }
  })
})

describe('the grenade fuse tick (BL-55 rule 11 (f), BL-112)', () => {
  const fuseVoices = (a: Audio): Voice[] => voicesOf(a, 'fuse')
  const hzOf = (v: Voice): number => (v.src as unknown as FakeSource).frequency.calls[0]![1]

  it('FUSE_TICK is { marks 120, 90, 60, 30, highFrom 60, low 1000 Hz at gain 0.30, high 1600 Hz at gain 0.35, seconds 0.05 }, both gains are at most 0.35 (-9.1 dBFS, under the -8 dBFS wall of the reload cues) and no recorded file is named for it', () => {
    expect(FUSE_TICK).toEqual({ marks: [120, 90, 60, 30], highFrom: 60, low: { hz: 1000, gain: 0.3 }, high: { hz: 1600, gain: 0.35 }, seconds: 0.05 })
    expect(Math.max(FUSE_TICK.low.gain, FUSE_TICK.high.gain)).toBeLessThanOrEqual(0.35)
    expect(20 * Math.log10(0.35)).toBeLessThan(-8)
    expect(AUDIO_URLS.some((u) => /fuse/i.test(u))).toBe(false)
    expect(readFileSync(new URL('./audio.ts', import.meta.url), 'utf8')).not.toMatch(/file: 'fuse/)
  })

  it('the fuse tick: updates with the player\'s grenadeFuse 150, 121 give no voice of kind fuse; 120 gives one (gain 0.30); 119 and 91 none; 90 one (0.30); 60 one (0.35); 59 and 31 none; 30 one (0.35); 29, 1 and then null none: four voices in all, each started once; a second countdown after the first ended (150, 121, 120, 119) gives a fifth voice at 120 (low, gain 0.30), and after null a countdown seen first at 100 gives a sixth (the 120 mark, gain 0.30); the same left twice in two updates gives one voice; a fall from 125 to 85 in one update gives exactly one voice (the 90 mark, gain 0.30); a throw (grenadeFuse 125 then a frag of ownerId 1 with fuseTicks 110) gives one voice at that update (the 120 mark) and not again at the next update at 109; a frag of ownerId 2, a dead player and a paused phase with no change give none', async () => {
    const { audio } = await boot()
    const s = world()
    const at = (left: number | null): number => {
      s.player.grenadeFuse = left ?? 0
      audio.update(s, [], 1 / 60)
      return fuseVoices(audio).length
    }
    const counts = [150, 121, 120, 119, 91, 90, 60, 59, 31, 30, 29, 1, null, 150, 121, 120, 119, null, 100].map(at)
    expect(counts).toEqual([0, 0, 1, 1, 1, 2, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 6])
    const vs = fuseVoices(audio)
    expect(vs.map((v) => v.gain)).toEqual([0.3, 0.3, 0.35, 0.35, 0.3, 0.3])
    expect(vs.map(hzOf)).toEqual([1000, 1000, 1600, 1600, 1000, 1000])
    for (const v of vs) {
      expect((v.src as unknown as FakeSource).type).toBe('sine')
      expect(v.bus).toBe('play')
      expect(v.pos).toBeNull()
      expect(v.end - v.at).toBeCloseTo(0.05, 9)
      expect((v.src as unknown as FakeSource).startedAt).not.toBeNull()
    }

    const twice = await boot()
    const t = world()
    for (const left of [125, 120, 120]) {
      t.player.grenadeFuse = left
      twice.audio.update(t, [], 1 / 60)
    }
    expect(fuseVoices(twice.audio)).toHaveLength(1)

    const fall = await boot()
    const f = world()
    for (const left of [125, 85]) {
      f.player.grenadeFuse = left
      fall.audio.update(f, [], 1 / 60)
    }
    expect(fuseVoices(fall.audio).map((v) => v.gain)).toEqual([0.3]) // the lowest mark crossed (90) decides, one voice

    const thrown = await boot()
    const th = world()
    th.player.grenadeFuse = 125
    thrown.audio.update(th, [], 1 / 60)
    th.player.grenadeFuse = 0
    th.projectiles.push({ id: 5, kind: 'frag', ownerId: th.player.id, pos: [50, 1, 50], vel: [0, 0, 0], fuseTicks: 110 })
    thrown.audio.update(th, [], 1 / 60)
    expect(fuseVoices(thrown.audio)).toHaveLength(1)
    th.projectiles[0]!.fuseTicks = 109
    thrown.audio.update(th, [], 1 / 60)
    expect(fuseVoices(thrown.audio)).toHaveLength(1)

    const other = await boot()
    const o = world()
    o.projectiles.push({ id: 5, kind: 'frag', ownerId: 2, pos: [50, 1, 50], vel: [0, 0, 0], fuseTicks: 100 })
    other.audio.update(o, [], 1 / 60)
    o.projectiles[0]!.fuseTicks = 29
    other.audio.update(o, [], 1 / 60)
    expect(fuseVoices(other.audio)).toHaveLength(0)

    const dead = await boot()
    const d = world()
    d.player.alive = false
    d.player.grenadeFuse = 100
    dead.audio.update(d, [], 1 / 60)
    expect(fuseVoices(dead.audio)).toHaveLength(0)

    const paused = await boot()
    const p = world(arena(), 'paused')
    p.player.grenadeFuse = 100
    paused.audio.update(p, [], 1 / 60)
    p.player.grenadeFuse = 20
    paused.audio.update(p, [], 1 / 60)
    expect(fuseVoices(paused.audio)).toHaveLength(0)
  })
})
