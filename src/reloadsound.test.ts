// The pure side of the reload sounds (BL-167, BL-170): the modal layer's data rules and `modalEnvelope`. The engine side (oscillators, gain calls, variation) is in audio.test.ts.
import { describe, expect, it } from 'vitest'
import { AUDIO, CUE_RECORDED, RECORDED_RAMP } from './audio'
import { cuesFor, shellCues } from './render/reload'
import { ATTACK, CASING_TINK, CLASS_EXTRA, CUE_RECIPES, CUE_TONE, MODAL_TAIL, STRIKE_CUT, type Layer, layerEnd, modalEnvelope, recipeDur } from './reloadcues'

/** The five modal layers whose strikes the tests pin, READ FROM THE REAL RECIPES (so a recipe edit is read by every rule below); the number is the count of strikes the spec names for each. */
const STRIKE_COUNT: Record<string, number> = { casing_tink: 5, belt_rattle: 6, mag_drop: 2, hammer_cock: 3, mag_in: 1 }
const realModal = (name: string): Layer => (name === 'casing_tink' ? CASING_TINK : CUE_RECIPES[name as keyof typeof CUE_RECIPES]).layers.find((l) => l.src === 'modal')!

/** Every rule of BL-167's limits that a layer's data can break; an empty list is a layer that keeps them all. */
function modalProblems(l: Layer): string[] {
  const out: string[] = []
  if (l.src !== 'modal') return ['not a modal layer']
  if (l.f !== undefined || l.filter || l.env || l.len !== undefined || l.pulses) out.push('has a field of another type')
  const ps = l.partials ?? []
  if (ps.length < 1 || ps.length > 6) out.push(`${ps.length} partials`)
  for (const [hz, level, tau] of ps) {
    if (!Number.isFinite(hz) || hz <= 0) out.push(`Hz ${hz}`)
    if (hz * 1.15 * 1.03 >= 0.45 * 48000) out.push(`Hz ${hz} reaches 0.45 of 48 kHz at the largest tone row and pitch`)
    if (!(level > 0 && level <= 1)) out.push(`level ${level}`)
    if (tau < 0.003 - 1e-9 || tau > 0.06 + 1e-9) out.push(`tau ${tau}`)
  }
  const strikes = l.strikes ?? [[0, 1]]
  if (strikes[0]![0] !== 0) out.push('the first strike is not at 0')
  strikes.forEach(([t, level], i) => {
    if (!(level > 0 && level <= 1)) out.push(`strike level ${level}`)
    if (i > 0 && t - strikes[i - 1]![0] < 0.002 - 1e-9) out.push(`strike ${i} is less than 2 ms after the one before`)
  })
  if (!(l.share > 0 && l.share <= 1)) out.push(`share ${l.share}`)
  const tau = Math.max(...ps.map(([, , x]) => x))
  if (Math.abs(layerEnd(l) - ((l.at ?? 0) + strikes[strikes.length - 1]![0] + MODAL_TAIL * tau)) > 1e-9) out.push('layerEnd is not at + the last strike + MODAL_TAIL x the longest tau')
  return out
}

describe('the modal layer (BL-167)', () => {
  it('BL-167: a modal layer is ONE Layer entry with 1 to 6 partials; every recipe, the casing tink and each extra list of CLASS_EXTRA (for example stamped.mag_in) has at most 3 layers, every partial frequency is finite and below 0.45 of 48 kHz at the largest tone row and the largest pitch variation, tau is between 3 and 60 ms, levels are in (0, 1], strikes ascend from 0 at least 2 ms apart, and layerEnd of a modal layer is at plus its last strike plus MODAL_TAIL times its longest tau', () => {
    const lists: [string, Layer[]][] = [
      ...Object.entries(CUE_RECIPES).map(([k, r]): [string, Layer[]] => [k, r.layers]),
      ['casing_tink', CASING_TINK.layers],
      ...Object.entries(CLASS_EXTRA).flatMap(([cls, byKind]) => Object.entries(byKind!).map(([k, ls]): [string, Layer[]] => [`${cls}.${k}`, ls!])),
    ]
    expect(lists.length).toBeGreaterThanOrEqual(28 + 1 + 4)
    expect(lists.some(([k]) => k === 'stamped.mag_in')).toBe(true)
    let modal = 0
    for (const [name, layers] of lists) {
      expect(layers.length, `${name} layers`).toBeLessThanOrEqual(3)
      for (const l of layers) {
        if (l.src !== 'modal') {
          expect(l.partials, `${name} a plain layer has no partials`).toBeUndefined()
          expect(l.strikes, `${name} a plain layer has no strikes`).toBeUndefined()
          continue
        }
        expect(modalProblems(l), name).toEqual([])
        modal++
      }
    }
    // the largest tone row is the number the Hz rule uses; `modal` counts only layers of the real recipes and the tink (25 cues with one modal layer, plus the tink)
    expect(Math.max(...Object.values(CUE_TONE).map((t) => t.f))).toBe(1.15)
    expect(modal).toBe(26)
    expect(layerEnd(realModal('belt_rattle'))).toBeCloseTo(0.158 + MODAL_TAIL * 0.008, 12)
    expect(layerEnd({ ...realModal('mag_in'), at: 0.02 })).toBeCloseTo(0.02 + MODAL_TAIL * 0.034, 12) // no strikes: the first at 0
    expect(layerEnd({ src: 'modal', partials: [], at: 0.02, share: 0.1 }), 'a modal layer with no partials ends where it starts, not at -Infinity').toBe(0.02)
    // the checker itself bites (these are cases of the pure checker, not recipes): one broken rule at a time
    const base = realModal('mag_drop')
    const bad: Layer[] = [
      { ...base, partials: [...base.partials!, ...base.partials!] }, // 8 partials
      { ...base, partials: [] },
      { ...base, partials: [[Number.NaN, 1, 0.01]] },
      { ...base, partials: [[19000, 1, 0.01]] }, // 19 kHz x 1.15 x 1.03 is past 21.6 kHz
      { ...base, partials: [[430, 1, 0.002]] },
      { ...base, partials: [[430, 1, 0.07]] },
      { ...base, partials: [[430, 1.2, 0.01]] },
      { ...base, strikes: [[0.001, 1]] },
      { ...base, strikes: [[0, 1], [0.001, 1]] },
      { ...base, strikes: [[0, 1], [0.05, 0]] },
      { ...base, share: 1.2 },
      { ...base, len: 0.1 },
    ]
    for (const [i, l] of bad.entries()) expect(modalProblems(l), `bad layer ${i}`).not.toEqual([])
  })

  it('BL-167: modalEnvelope(partial, strikes) is pure: every polyline starts and ends at 0, its times strictly ascend with no step shorter than ATTACK (within 1e-9), it returns to 0 at every strike instant and the number of its rises equals the number of strikes (casing_tink 5, belt_rattle 6, mag_drop 2, hammer_cock 3, so a build that ignores the strikes fails), and a strike inside the previous tail cuts it at ts minus STRIKE_CUT with its value kept', () => {
    expect([ATTACK, MODAL_TAIL, STRIKE_CUT]).toEqual([0.0005, 4, 0.0005])
    const strikesOf = (l: Layer): [number, number][] => l.strikes ?? [[0, 1]]
    expect(realModal('mag_drop').strikes, 'the real mag_drop is struck twice').toHaveLength(2)
    let polylines = 0
    for (const [name, want] of Object.entries(STRIKE_COUNT)) {
      const l = realModal(name)
      const strikes = strikesOf(l)
      expect(strikes.length, name).toBe(want)
      for (const [hz, level, tau] of l.partials!) {
        void hz
        const amp = 0.1 * level
        const pts = modalEnvelope({ amp, tau }, l.strikes)
        const where = `${name} tau ${tau}`
        expect(pts[0], where).toEqual([0, 0]) // starts at 0 at the layer's start
        expect(pts[pts.length - 1]![1], where).toBe(0)
        expect(pts[pts.length - 1]![0], where).toBeCloseTo(strikes[strikes.length - 1]![0] + MODAL_TAIL * tau, 9) // the last strike's tail is the polyline's end
        for (let i = 1; i < pts.length; i++) expect(pts[i]![0] - pts[i - 1]![0], `${where} point ${i}`).toBeGreaterThanOrEqual(ATTACK - 1e-9)
        for (const [ts, k] of strikes) {
          expect(pts.some(([t, v]) => Math.abs(t - ts) < 1e-9 && v === 0), `${where} back to 0 at ${ts}`).toBe(true)
          expect(pts.some(([t, v]) => Math.abs(t - (ts + ATTACK)) < 1e-9 && Math.abs(v - amp * k) < 1e-12), `${where} rises to amp x level at ${ts}`).toBe(true)
        }
        let rises = 0
        for (let i = 1; i < pts.length; i++) if (pts[i]![1] > pts[i - 1]![1] + 1e-15) rises++
        expect(rises, `${where} rises`).toBe(strikes.length)
        polylines++
      }
    }
    expect(polylines).toBe(3 + 2 + 4 + 2 + 5) // the partials of the real tink, belt_rattle, mag_drop, hammer_cock and mag_in
    // one strike: the five points of the spec
    const one = modalEnvelope({ amp: 0.5, tau: 0.03 })
    expect(one).toHaveLength(5)
    const want: [number, number][] = [[0, 0], [0.0005, 0.5], [0.03, 0.185], [0.09, 0.025], [0.12, 0]]
    want.forEach(([t, v], i) => {
      expect(one[i]![0]).toBeCloseTo(t, 12)
      expect(one[i]![1]).toBeCloseTo(v, 12)
    })
    expect(modalEnvelope({ amp: 0.5, tau: 0.03 }, [[0, 1]])).toEqual(one) // the default strikes
    // a strike inside the previous tail: the earlier polyline is cut at ts - STRIKE_CUT with the value it had there (read between its points), then 0 at ts, then the new strike
    const tau = 0.045
    const a = 0.2
    const cut = modalEnvelope({ amp: a, tau }, [[0, 1], [0.012, 0.63]])
    const vPrev = a + (0.37 * a - a) * ((0.012 - STRIKE_CUT - ATTACK) / (tau - ATTACK))
    expect(cut.slice(0, 3).map(([t]) => t)).toEqual([0, ATTACK, 0.012 - STRIKE_CUT])
    expect(cut[2]![1]).toBeCloseTo(vPrev, 12)
    expect(cut[3]).toEqual([0.012, 0])
    expect(cut[4]![0]).toBeCloseTo(0.012 + ATTACK, 12)
    expect(cut[4]![1]).toBeCloseTo(0.63 * a, 12)
    expect(cut).toHaveLength(3 + 5)
    // a strike after the earlier tail has ended: nothing to cut, the polyline stays at 0 in between (belt_rattle's 8 ms links end at 0.062 for the strike at 0.030, the next is at 0.069)
    const belt = modalEnvelope({ amp: 0.1, tau: 0.008 }, realModal('belt_rattle').strikes)
    const iEnd = belt.findIndex(([t]) => Math.abs(t - 0.062) < 1e-9)
    expect(belt[iEnd]).toEqual([expect.closeTo(0.062, 9), 0])
    expect(belt[iEnd + 1]![0]).toBeCloseTo(0.069 - STRIKE_CUT, 9)
    expect(belt[iEnd + 1]![1]).toBe(0)
    expect(belt[iEnd + 2]![0]).toBeCloseTo(0.069, 9)
    expect(belt[iEnd + 2]![1]).toBe(0)
    // mag_drop: the 12 and 18 ms partials end at 0.048 and 0.072 against the second strike at 0.08
    for (const [t, tauP] of [[0.048, 0.012], [0.072, 0.018]] as const) {
      const p = modalEnvelope({ amp: 0.1, tau: tauP }, realModal('mag_drop').strikes)
      const i = p.findIndex(([x]) => Math.abs(x - t) < 1e-9)
      expect(p[i]![1]).toBe(0)
      expect(p[i + 1]![0]).toBeCloseTo(0.08 - STRIKE_CUT, 9)
      expect(p[i + 1]![1]).toBe(0)
    }
    // the earlier polyline's last point exactly at ts - STRIKE_CUT: no second point at that time
    const edge = modalEnvelope({ amp: 0.1, tau: 0.008 }, [[0, 1], [0.0325, 1]])
    for (let i = 1; i < edge.length; i++) expect(edge[i]![0] - edge[i - 1]![0], `edge point ${i}`).toBeGreaterThanOrEqual(ATTACK - 1e-9)
    // bad data fails loudly, naming the partial and the strike times: out of order, or closer together than ATTACK
    expect(() => modalEnvelope({ amp: 0.1, tau: 0.01 }, [[0.05, 1], [0.01, 1]])).toThrow(/"tau":0\.01.*\[0\.05,0\.01\]/)
    expect(() => modalEnvelope({ amp: 0.1, tau: 0.01 }, [[0, 1], [0.0002, 1]])).toThrow(/closer than ATTACK.*\[0,0\.0002\]/)
    // pure: the same input gives the same points, and the input is not touched
    const strikes = Object.freeze([Object.freeze([0, 1] as [number, number]), Object.freeze([0.012, 0.63] as [number, number])]) as unknown as [number, number][]
    expect(modalEnvelope({ amp: a, tau }, strikes)).toEqual(cut)
    expect(modalEnvelope({ amp: a, tau }, strikes)).toEqual(modalEnvelope({ amp: a, tau }, strikes))
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-170, BL-171

/** The copy of the BL-153 contact times (`reload.test.ts` holds the original, about line 1195): a drift test below fails when either side moves. */
const HIT_COPY: Record<string, number> = {
  cloth: 0.04, mag_release: 0, mag_out: 0.03, mag_drop: 0.002, mag_hook: 0, mag_in: 0.002, mag_seat: 0.001, rack_back: 0.06, rack_fwd: 0.002, slide_fwd: 0.001, bolt_lift: 0.002,
  bolt_back: 0.12, bolt_fwd: 0.002, bolt_lock: 0, round_in: 0, shell_pick: 0.002, shell_in: 0, cover_latch: 0, cover_open: 0.07, cover_slam: 0.001, belt_rattle: 0, box_release: 0,
  box_drop: 0.002, box_seat: 0.002, link_seat: 0, rocket_slide: 0.15, rocket_seat: 0.002, hammer_cock: 0,
}
/** The table of BL-170: `dur` at most, the layer count and whether a modal layer is named (the 72 layers in all). */
const TABLE_170: Record<string, { dur: number; layers: number; modal: boolean }> = {
  cloth: { dur: 0.22, layers: 1, modal: false }, mag_release: { dur: 0.05, layers: 3, modal: true }, mag_out: { dur: 0.17, layers: 3, modal: true }, mag_drop: { dur: 0.25, layers: 3, modal: true },
  mag_hook: { dur: 0.04, layers: 2, modal: true }, mag_in: { dur: 0.15, layers: 3, modal: true }, mag_seat: { dur: 0.07, layers: 3, modal: true }, rack_back: { dur: 0.12, layers: 3, modal: false },
  rack_fwd: { dur: 0.13, layers: 3, modal: true }, slide_fwd: { dur: 0.12, layers: 3, modal: true }, bolt_lift: { dur: 0.05, layers: 2, modal: true }, bolt_back: { dur: 0.2, layers: 3, modal: true },
  bolt_fwd: { dur: 0.13, layers: 3, modal: true }, bolt_lock: { dur: 0.04, layers: 2, modal: true }, round_in: { dur: 0.245, layers: 2, modal: false }, shell_pick: { dur: 0.03, layers: 2, modal: true },
  shell_in: { dur: 0.09, layers: 3, modal: true }, cover_latch: { dur: 0.035, layers: 2, modal: true }, cover_open: { dur: 0.2, layers: 3, modal: true }, cover_slam: { dur: 0.14, layers: 3, modal: true },
  belt_rattle: { dur: 0.25, layers: 3, modal: true }, box_release: { dur: 0.05, layers: 3, modal: true }, box_drop: { dur: 0.24, layers: 3, modal: true }, box_seat: { dur: 0.14, layers: 3, modal: true },
  link_seat: { dur: 0.03, layers: 2, modal: true }, rocket_slide: { dur: 0.35, layers: 2, modal: true }, rocket_seat: { dur: 0.13, layers: 2, modal: true }, hammer_cock: { dur: 0.1, layers: 2, modal: true },
}

describe('the recipes of the reload sounds (BL-170, BL-171)', () => {
  it('BL-170: CUE_RECIPES has exactly the 28 kinds; each has the layer count and at most the dur of the BL-170 table (72 layers in all), the hit of the BL-153 table, shares in (0, 1], every dur at most 0.35 s (belt_rattle at most 0.30, no other exception), finite gains, ascending envelope times that start at 0 and end at gain 0, every pulse layer has n - 1 gaps and n peaks, the third layer of box_drop is the highpass pulse train that the lmg\'s bypass index 3 names, and a modal layer where the table names one', () => {
    expect(Object.keys(CUE_RECIPES).sort()).toEqual(Object.keys(TABLE_170).sort())
    expect(Object.keys(CUE_RECIPES)).toHaveLength(28)
    let layers = 0
    for (const [kind, r] of Object.entries(CUE_RECIPES)) {
      const row = TABLE_170[kind]!
      expect(r.layers.length, kind).toBe(row.layers)
      expect(recipeDur(r), kind).toBeLessThanOrEqual(row.dur + 1e-9)
      expect(recipeDur(r), kind).toBeLessThanOrEqual((kind === 'belt_rattle' ? 0.3 : 0.35) + 1e-9)
      expect(r.hit, kind).toBe(HIT_COPY[kind])
      expect(r.hit, kind).toBeLessThanOrEqual(recipeDur(r))
      expect(r.layers.some((l) => l.src === 'modal'), `${kind}: a modal layer where the table names one`).toBe(row.modal)
      for (const l of r.layers) {
        layers++
        expect(Number.isFinite(l.share) && l.share > 0 && l.share <= 1, kind).toBe(true)
        if (l.src === 'modal') continue // its own rules are BL-167's test
        expect([l.env, l.len, l.pulses].filter((x) => x !== undefined), `${kind}: exactly one of env, len, pulses`).toHaveLength(1)
        if (l.src === 'noise') {
          expect(l.filter, kind).toBeDefined()
          expect(l.f, kind).toBeUndefined()
          for (const f of [l.filter!.f0, l.filter!.f1 ?? 1, l.filter!.Q ?? 1]) expect(Number.isFinite(f) && f > 0, kind).toBe(true)
          if (l.filter!.type !== 'bandpass') expect(l.filter!.Q, `${kind}: a lowpass or highpass omits Q`).toBeUndefined()
        } else {
          expect(l.filter, kind).toBeUndefined()
          for (const f of Array.isArray(l.f) ? l.f : [l.f!]) expect(Number.isFinite(f) && f > 0, kind).toBe(true)
        }
        expect(l.at ?? 0, kind).toBeGreaterThanOrEqual(0)
        if (l.env) {
          const t = l.env.map((p) => p[0])
          expect(t[0], kind).toBe(0)
          expect(t, kind).toEqual([...t].sort((a, b) => a - b))
          expect(new Set(t).size, `${kind}: strictly ascending`).toBe(t.length)
          expect(l.env[0]![1], kind).toBe(0)
          expect(l.env.at(-1)![1], kind).toBe(0)
          for (const [, g] of l.env) expect(Number.isFinite(g) && g >= 0 && g <= 1, kind).toBe(true)
        }
        if (l.len !== undefined) expect(l.len, kind).toBeGreaterThan(0)
        if (l.pulses) {
          expect(l.pulses.gaps, `${kind}: n - 1 gaps`).toHaveLength(l.pulses.peaks.length - 1)
          expect(l.pulses.len, kind).toBeGreaterThan(0.001) // the 1 ms rise fits
          for (const x of [...l.pulses.gaps, ...l.pulses.peaks]) expect(Number.isFinite(x) && x > 0, kind).toBe(true)
        }
      }
    }
    expect(layers).toBe(Object.values(TABLE_170).reduce((a, r) => a + r.layers, 0))
    expect(layers).toBe(72)
    // RS9: rocket_slide is 0.35 s, the one exception left is belt_rattle at 0.30 (its cap), and rocket_slide's contact stays at 0.15 s
    expect(recipeDur(CUE_RECIPES.rocket_slide)).toBeLessThanOrEqual(0.35 + 1e-9)
    expect(CUE_RECIPES.rocket_slide.hit).toBe(0.15)
    // the lmg's bypass index 3 names the third layer of box_drop: the highpass pulse train of the loose links
    expect(CUE_TONE.lmg.lowpass!.bypass.box_drop).toBe(3)
    expect(CUE_RECIPES.box_drop.layers[CUE_TONE.lmg.lowpass!.bypass.box_drop! - 1]).toEqual({
      src: 'noise',
      filter: { type: 'highpass', f0: 5000 },
      pulses: { len: 0.01, gaps: [0.02, 0.03, 0.015, 0.025, 0.02, 0.03, 0.02], peaks: [0.8, 0.6, 0.7, 0.5, 0.45, 0.35, 0.3, 0.2] },
      share: 0.23,
    })
    expect(CUE_RECIPES.round_in.layers.map((l) => l.pulses!.peaks.length)).toEqual([5, 5])
  })

  it("BL-170: the pulse trains, the lmg bypass layer and bolt_fwd are unchanged: rack_back, round_in (two), belt_rattle, box_drop and hammer_cock keep their pulse layers, the third layer of box_drop is the highpass pulse train, and bolt_fwd is rack_fwd with its shares times 1.1; belt_rattle's strikes are its pulse starts and hammer_cock's are its three pulse starts", () => {
    const pulseCount = (k: keyof typeof CUE_RECIPES): number => CUE_RECIPES[k].layers.filter((l) => l.pulses).length
    expect([pulseCount('rack_back'), pulseCount('round_in'), pulseCount('belt_rattle'), pulseCount('box_drop'), pulseCount('hammer_cock')]).toEqual([1, 2, 1, 1, 1])
    expect(Object.entries(CUE_RECIPES).filter(([k]) => !['rack_back', 'round_in', 'belt_rattle', 'box_drop', 'hammer_cock'].includes(k)).every(([, r]) => r.layers.every((l) => !l.pulses))).toBe(true)
    expect(CUE_RECIPES.rack_back.layers[1]!.pulses).toEqual({ len: 0.006, gaps: [0.018, 0.018, 0.018], peaks: [0.8, 0.8, 0.8, 0.8] })
    expect(CUE_RECIPES.belt_rattle.layers[0]!.pulses!.peaks).toEqual([0.5, 0.42, 0.36, 0.29, 0.22, 0.15])
    expect(CUE_RECIPES.hammer_cock.layers[0]!.pulses).toEqual({ len: 0.006, gaps: [0.018, 0.018], peaks: [1, 1, 1] })
    expect(CUE_RECIPES.box_drop.layers[2]!.filter).toEqual({ type: 'highpass', f0: 5000 })
    expect(CUE_RECIPES.box_drop.layers[2]!.pulses).toBeDefined()
    // bolt_fwd is rack_fwd with every share times 1.1, the same layers otherwise
    expect(CUE_RECIPES.bolt_fwd.layers).toHaveLength(CUE_RECIPES.rack_fwd.layers.length)
    CUE_RECIPES.bolt_fwd.layers.forEach((l, i) => {
      const r = CUE_RECIPES.rack_fwd.layers[i]!
      expect({ ...l, share: 0 }).toEqual({ ...r, share: 0 })
      expect(l.share).toBeCloseTo(r.share * 1.1, 12)
    })
    // the modal strikes of belt_rattle and hammer_cock are the start times of their pulses (the sum of the earlier pulse lengths and gaps), the levels of belt_rattle the pulse peaks over the first
    const starts = (p: { len: number; gaps: number[]; peaks: number[] }): number[] => p.peaks.map((_, i) => i * p.len + p.gaps.slice(0, i).reduce((a, b) => a + b, 0))
    const belt = CUE_RECIPES.belt_rattle.layers
    const bp = belt.find((l) => l.pulses)!.pulses!
    const bm = belt.find((l) => l.src === 'modal')!
    expect(starts(bp).map((t) => +t.toFixed(6))).toEqual([0, 0.03, 0.069, 0.095, 0.13, 0.158])
    expect(bm.strikes!.map(([t]) => t)).toHaveLength(6)
    bm.strikes!.forEach(([t, level], i) => {
      expect(t).toBeCloseTo(starts(bp)[i]!, 12)
      expect(level).toBeCloseTo(bp.peaks[i]! / bp.peaks[0]!, 12)
    })
    const hammer = CUE_RECIPES.hammer_cock.layers
    const hp = hammer.find((l) => l.pulses)!.pulses!
    expect(hammer.find((l) => l.src === 'modal')!.strikes!.map(([t]) => t)).toEqual(starts(hp))
    expect(starts(hp).map((t) => +t.toFixed(6))).toEqual([0, 0.024, 0.048])
  })

  it("BL-171: the gain ceiling: for every cue of every class in both variants, the sum over the recipe's layers of share x AUDIO.reload.baseGain x the class's CUE_TONE gain x the cue's gain (the class extras and the recorded layer excluded) is at most GAIN_CEILING = 1.25 (1.15 times the largest sum, the lmg's rack_back 1.070, rounded up) and at most 1.15 times the pinned sum of its cue kind (PINNED_SUMS), so a doubling or a 1.5 times of any one recipe fails", () => {
    const GAIN_CEILING = 1.25
    /** The largest such sum of each cue kind over every class and variant that plays it, at the build of 2026-12-21, to 3 decimals. A recipe that is retuned on purpose moves its row in the same commit. */
    const PINNED_SUMS: Record<string, number> = {
      cloth: 0.207, mag_release: 0.215, mag_out: 0.64, mag_drop: 0.62, mag_hook: 0.113, mag_in: 0.495, mag_seat: 0.31, rack_back: 1.07, rack_fwd: 0.38, slide_fwd: 0.467,
      bolt_lift: 0.403, bolt_back: 0.62, bolt_fwd: 0.399, bolt_lock: 0.238, round_in: 0.693, shell_pick: 0.3, shell_in: 0.354, cover_latch: 0.283, cover_open: 0.759,
      cover_slam: 0.697, belt_rattle: 0.483, box_release: 0.393, box_drop: 0.656, box_seat: 0.559, link_seat: 0.276, rocket_slide: 0.442, rocket_seat: 0.396, hammer_cock: 0.152,
    }
    expect(Object.keys(PINNED_SUMS).sort()).toEqual(Object.keys(CUE_RECIPES).sort())
    let largest = 0
    let n = 0
    const seen = new Set<string>()
    for (const cls of Object.keys(CUE_TONE) as (keyof typeof CUE_TONE)[]) {
      const lists = cls === 'shotgun' ? [shellCues(0)] : [cuesFor(cls, true), cuesFor(cls, false)]
      for (const list of lists) {
        for (const q of list) {
          const sum = CUE_RECIPES[q.kind].layers.reduce((a, l) => a + l.share, 0) * AUDIO.reload.baseGain * CUE_TONE[cls].gain * (q.gain ?? 1)
          expect(sum, `${cls} ${q.kind}`).toBeLessThanOrEqual(GAIN_CEILING)
          expect(sum, `${cls} ${q.kind} against its pinned sum`).toBeLessThanOrEqual(1.15 * PINNED_SUMS[q.kind]! + 1e-9)
          seen.add(q.kind)
          largest = Math.max(largest, sum)
          n++
        }
      }
    }
    expect(n).toBeGreaterThan(190)
    expect([...seen].sort(), 'every cue kind is played by some class').toEqual(Object.keys(CUE_RECIPES).sort())
    expect(largest, 'the ceiling is 1.15 times the largest sum, rounded up to 0.05').toBeGreaterThanOrEqual(GAIN_CEILING / 1.15 - 0.05)
    expect(GAIN_CEILING).toBeGreaterThanOrEqual(1.15 * largest)
    expect(largest, 'the ceiling is a coarse proxy, not a loose one').toBeGreaterThan(0.5)
  })

  it('BL-168: a CUE_RECORDED row with a from above 0 has a fade of at least ATTACK + RECORDED_RAMP, so its attack ramp and its closing ramp do not overlap and its gain events stay in order', () => {
    const rows = Object.entries(CUE_RECORDED).flatMap(([kind, byClass]) => Object.entries(byClass!).map(([cls, row]) => [`${cls} ${kind}`, 'stand' in row! ? row.stand : row!] as const))
    const midClip = rows.filter(([, row]) => row.from > 0) // a new recording's from is read from its clip (audio.test.ts, the stroke rule)
    expect(midClip.length, 'the check bites: mag_in starts mid-clip').toBeGreaterThan(0)
    for (const [kind, row] of midClip) expect(row.fade, kind).toBeGreaterThanOrEqual(ATTACK + RECORDED_RAMP - 1e-9)
  })

  it("BL-171: the copy of HIT has the 28 keys of CUE_RECIPES and every recipe's hit equals it", () => {
    expect(Object.keys(HIT_COPY).sort()).toEqual(Object.keys(CUE_RECIPES).sort())
    expect(Object.keys(HIT_COPY)).toHaveLength(28)
    for (const [kind, r] of Object.entries(CUE_RECIPES)) expect(r.hit, kind).toBe(HIT_COPY[kind])
    expect(CASING_TINK.hit).toBe(0.001)
  })
})
