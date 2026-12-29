// BL-199, BL-200: the checks that need the real recordings. Chromium decodes Ogg (Node cannot), through the Playwright of ai-agent/node_modules, so they run with
// `npm run test:browser` and not with `npm test`. The bytes are read here and passed to the page; the arithmetic is done here with the engine's own functions.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AUDIO, AUDIO_URLS, CUE_RECORDED, RECORDED_RAMP, SYNTH_UNDER, leadIn, startPoint, strokes, type CueRow, type Slice } from './audio'
import { type GunClass } from './render/guns'
import { ATTACK, CUE_RECIPES, CUE_TONE } from './reloadcues'
import { root } from './testing/files'

const NEW = ['slide_a', 'slide_b', 'slide_c', 'mag_in_b', 'mag_in_c', 'mag_in_d', 'hammer_a', 'hammer_b', 'decock_a', 'decock_b']
const file = (name: string): string => path.join(root, 'public/audio', `${name}.ogg`)
const present = ['mag_in', 'bolt', ...NEW].filter((n) => fs.existsSync(file(n)))

/** The recorded layer alone, in dBFS at rifle scale, that each cue's gain aims for (BL-200, the gain table): by kind, with the classes that differ. */
const TARGET: Record<string, number | Partial<Record<GunClass, number>>> = {
  mag_release: -18.5, mag_out: -17.6, mag_hook: -22.3, mag_in: -12,
  rack_back: { rifle: -15.5, stamped: -15.4, marksman: -15.4, smg: -15.4, pistol: -18.5, heavypistol: -18.5, lmg: -18.5 },
  rack_fwd: -12.5, slide_fwd: -13.5, bolt_lift: -18.5, bolt_back: { boltsniper: -14.4, sniper: -14.6 }, bolt_fwd: -12.5, bolt_lock: -18.5, round_in: -21.4,
  cover_latch: -18.5, cover_open: -14.6, box_release: -18.5, box_seat: -12.5, cover_slam: -12.5, rocket_seat: -12.5, hammer_cock: -18.5,
}

const buffers = new Map<string, AudioBuffer>()
let browser: { close(): Promise<void> } | undefined

beforeAll(async () => {
  const { chromium } = createRequire(import.meta.url)('../ai-agent/node_modules/playwright')
  const b = await chromium.launch({ headless: true })
  browser = b
  const page = await b.newPage()
  for (const name of present) {
    const out = (await page.evaluate(async (base64: string) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const buf = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.buffer)
      return { sampleRate: buf.sampleRate, channels: buf.numberOfChannels, data: Array.from(buf.getChannelData(0)) }
    }, fs.readFileSync(file(name)).toString('base64'))) as { sampleRate: number; channels: number; data: number[] }
    const data = Float32Array.from(out.data)
    buffers.set(name, { sampleRate: out.sampleRate, numberOfChannels: out.channels, duration: data.length / out.sampleRate, getChannelData: () => data } as unknown as AudioBuffer)
  }
}, 90000)
afterAll(async () => browser?.close())

/** Every row and stand-in whose file is on disk, as the engine would play it: the stand-ins and old-clip rows as written, a new file's row with its start point. */
function playable(): { where: string; cls: GunClass; kind: keyof typeof CUE_RECIPES; slice: Slice; own: boolean }[] {
  return Object.entries(CUE_RECORDED).flatMap(([k, byClass]) => {
    const kind = k as keyof typeof CUE_RECIPES
    return (Object.entries(byClass!) as [GunClass, CueRow][]).flatMap(([cls, row]) => {
      const out = []
      const old = 'stand' in row ? row.stand : row
      out.push({ where: `${cls} ${kind} ${old.file}`, cls, kind, slice: old, own: true })
      const buf = buffers.get(row.file)
      // `own` false: the gain of a new recording's row is a starting value the file may not reach, so only the wall is asserted for it
      if ('stand' in row && buf) out.push({ where: `${cls} ${kind} ${row.file}`, cls, kind, slice: { ...startPoint(buf, row, CUE_RECIPES[kind].hit), gain: row.gain, file: row.file as Slice['file'] }, own: false })
      return out
    })
  })
}
/** The largest sample the layer's source and gain envelope let through. */
function slicePeak(s: Slice): number {
  const buf = buffers.get(s.file)!
  const d = buf.getChannelData(0)
  const from = leadIn(buf) + s.from
  const ramp = Math.min(RECORDED_RAMP, s.fade)
  let peak = 0
  for (let i = Math.round(from * buf.sampleRate); i < Math.min(d.length, (from + s.fade * s.rate) * buf.sampleRate); i++) {
    const t = (i / buf.sampleRate - from) / s.rate
    const env = Math.max(0, Math.min(1, (s.fade - t) / ramp, s.from > 0 ? t / ATTACK : 1))
    peak = Math.max(peak, Math.abs(d[i]!) * env)
  }
  return peak
}

describe('the gun-handling recordings (BL-199, BL-200)', () => {
  it.skipIf(!NEW.some((n) => present.includes(n)))('each of the ten new files decodes, its first sample at or above 0.02 is within 50 ms of the start, its peak is at least 0.5 and it lasts at most 2.0 s', () => {
    for (const name of NEW.filter((n) => present.includes(n))) {
      expect(AUDIO_URLS).toContain(`audio/${name}.ogg`)
      const buf = buffers.get(name)!
      const d = buf.getChannelData(0)
      expect(d.findIndex((x) => Math.abs(x) >= 0.02) / buf.sampleRate, name).toBeLessThanOrEqual(0.05)
      expect(d.reduce((m, x) => Math.max(m, Math.abs(x)), 0), name).toBeGreaterThanOrEqual(0.5)
      expect(buf.duration, name).toBeLessThanOrEqual(2)
    }
  })

  it("for every row, delay + (onset - from) / rate is within 50 ms of the recipe's hit, and the slice from `from` to `from + fade x rate` has a peak of at least 0.1", () => {
    const rows = playable()
    expect(rows.length).toBeGreaterThan(50)
    for (const { where, kind, slice } of rows) {
      const onset = strokes(buffers.get(slice.file)!).find((t) => t >= slice.from - 1e-6)
      expect(onset, `${where}: a stroke at or after from`).toBeDefined()
      expect(Math.abs(slice.delay + (onset! - slice.from) / slice.rate - CUE_RECIPES[kind].hit), where).toBeLessThanOrEqual(0.05)
      expect(slicePeak(slice), where).toBeGreaterThanOrEqual(0.1)
    }
  })

  it("each recorded layer of an old clip is within 1 dB of its cue's level, and no row, with the synth layers under it, can pass the wall of -8 dBFS", () => {
    for (const { where, cls, kind, slice, own } of playable()) {
      const t = TARGET[kind]!
      const target = typeof t === 'number' ? t : t[cls]!
      const layer = slicePeak(slice) * slice.gain * AUDIO.reload.baseGain
      if (own) expect(Math.abs(20 * Math.log10(layer) - target), `${where}: ${(20 * Math.log10(layer)).toFixed(1)} dBFS for ${target}`).toBeLessThanOrEqual(1)
      // BL-200: added in phase with the synth layers at SYNTH_UNDER of the band centre (the target plus 1.5 dB), times the class gain
      const asPlayed = 20 * Math.log10((layer + SYNTH_UNDER * 10 ** ((target + 1.5) / 20)) * CUE_TONE[cls].gain)
      expect(asPlayed, where).toBeLessThanOrEqual(-8)
    }
  })
})
