// BL-149 to BL-154: the pure reload data and functions (src/render/reload.ts), and (last block) the tests that need the built meshes (BL-151, step 6b). No browser, no page. Every loop over guns or classes asserts that it ran.
import { readdirSync, readFileSync } from 'node:fs'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createState, equip } from '../sim/state'
import { GUNS, TICK_RATE } from '../sim/tuning'
import { arena } from '../testing/helpers'
import { deepest, KEEP, keepBoxes } from '../testing/keepboxes'
import { handsFor, partsOf } from './gunparts'
import { GUN_CLASS, type GunClass, viewGunGeometry } from './guns'
import { createViewGun } from './viewgun'
import { CUE_RECORDED, VARIATION } from '../audio'
import { CLASS_EXTRA, CUE_RECIPES, CUE_TONE, layerEnd, recipeDur } from '../reloadcues'
import {
  type Channel,
  cuesFor,
  cubicIn,
  cubicOut,
  gunRow,
  lmgDipTerms,
  LMG_PARTS,
  RELOAD,
  RELOAD_WEIGHT,
  rackWindows,
  type Ease,
  type ReloadPose,
  reloadPose,
  restPose,
  shellCues,
  shellPose,
  smootherstep,
  type Step,
  stepWindows,
  SUPPORT_S0,
  supportMeshPosition,
} from './reload'

type Row = { id: string; cls: GunClass; T: number }
const ROWS: Row[] = Object.keys(GUN_CLASS).map((id) => ({ id, cls: GUN_CLASS[id]!, T: GUNS[id]!.reload }))
const CLASSES = Object.keys(RELOAD) as GunClass[]
const LISTED = CLASSES.filter((c) => c !== 'shotgun')
const TMIN: Record<GunClass, number> = { rifle: 2.2, smg: 1.6, marksman: 2.4, stamped: 2.5, pistol: 1.4, heavypistol: 2.2, sniper: 3.0, boltsniper: 3.7, launcher: 3.0, lmg: 3.0, shotgun: 0.5 }
const frames = (T: number): number => Math.round(T * TICK_RATE)
const rowsOf = (cls: GunClass): Row[] => ROWS.filter((r) => r.cls === cls)
const at = (r: Row, u: number, empty: boolean, shake = 1): ReloadPose => reloadPose(r.cls, u, r.T, empty, shake)
const near = (a: number, b: number, tol: number): void => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol)
const norm = (a: number[], b: number[]): number => Math.hypot(...a.map((x, i) => x - b[i]!))
const add = (a: number[], b: number[]): number[] => a.map((x, i) => x + b[i]!)
const abs3 = (p: ReloadPose, cls: GunClass): number[] => p.support.pos.map((x, i) => x + SUPPORT_S0[cls][i]!)

/** Every channel of a pose as a list of numbers (visibility is not a pose). */
function channels(p: ReloadPose): Record<string, number[]> {
  const o: Record<string, number[]> = {
    gun: [p.gun.dip, p.gun.roll, p.gun.pitch],
    sup: [...p.support.pos, p.support.roll],
    grip: [...p.grip.pos],
    'mag.pos': [...p.mag.pos],
    'mag.rot': [...p.mag.rot],
  }
  if (p.part) (o['part.pos'] = [...p.part.pos]), (o['part.rot'] = [...p.part.rot])
  if (p.part2) (o['part2.pos'] = [...p.part2.pos]), (o['part2.rot'] = [...p.part2.rot])
  return o
}
/** The lmg box's centre: B0 turned by the pose's rotation (rx about x, rz about z) and moved by pos. */
const boxCentre = (p: ReloadPose): number[] => {
  const B0 = LMG_PARTS.box.centre
  const a = (p.mag.rot[0] * Math.PI) / 180
  const b = (p.mag.rot[2] * Math.PI) / 180
  const x1 = B0[0] * Math.cos(b) - B0[1] * Math.sin(b)
  const y1 = B0[0] * Math.sin(b) + B0[1] * Math.cos(b)
  return [x1 + p.mag.pos[0], y1 * Math.cos(a) - B0[2] * Math.sin(a) + p.mag.pos[1], y1 * Math.sin(a) + B0[2] * Math.cos(a) + p.mag.pos[2]]
}
const vis = (p: ReloadPose): string => `${p.mag.visible}${p.part?.visible}${p.part2?.visible}`

/** The pose at every tick of a reload (u = i / N). */
function series(r: Row, empty: boolean, shake: number): ReloadPose[] {
  const n = frames(r.T)
  return Array.from({ length: n + 1 }, (_, i) => at(r, i / n, empty, shake))
}
/** The instants of a class's impacts and kicks (BL-150). */
function instants(cls: GunClass): number[] {
  const out: number[] = []
  for (const s of RELOAD[cls].empty) {
    if (s.impact) out.push(s.impact.at)
    for (const k of s.kick ?? []) out.push(k.at)
  }
  return out
}
/** Is an exempt instant inside the u range of the frames lo..hi (inclusive)? */
const exempt = (us: number[], lo: number, hi: number, inst: number[]): boolean => inst.some((e) => e >= us[Math.max(0, lo)]! - 1e-9 && e <= us[Math.min(us.length - 1, hi)]! + 1e-9)

/** First u on a fine grid at which the predicate holds (from `from`), or NaN. */
function firstU(f: (u: number) => boolean, from = 0): number {
  for (let i = Math.round(from * 10000); i <= 10000; i++) if (f(i / 10000)) return i / 10000
  return NaN
}

describe('BL-149: the pass changes no sim file', () => {
  it("the 11 classes' GUNS reload numbers equal the pinned table and the reload event shape is {type, tick, actorId, weapon, done}", () => {
    const pinned: Record<string, number> = {
      kestrel: 2.2, hornet: 1.9, breaker12: 0.5, longwatch: 3.0, p10: 1.4, harrier: 2.4, gannet: 4.2, wren: 1.6, hailstone: 3.0, ak47: 2.5,
      glock18: 2.3, deagle: 2.2, awp: 3.7, aug: 3.0, p90: 3.3, xm1014: 0.5, m249: 5.7, petrel: 3.0,
    }
    expect(ROWS.length).toBe(18)
    expect(new Set(ROWS.map((r) => r.cls)).size).toBe(11)
    for (const r of ROWS) expect(r.T, r.id).toBe(pinned[r.id])
    const src = readFileSync(new URL('../sim/weapons.ts', import.meta.url), 'utf8')
    expect(src).toContain("events.push({ type: 'reload', tick: state.tick, actorId: a.id, weapon: a.weapon, done: false })")
    expect(src).toContain("events.push({ type: 'reload', tick: state.tick, actorId: a.id, weapon: a.weapon, done: true })")
  })
})

describe('BL-150: the reload step tables', () => {
  it('every class has an empty and a partial list, the len of each list adds to 1.00 within 1e-12, steps are positive and in order, every step has len, contact (boolean) and an ease record, impact.at and kick.at lie inside their own step, and the two lists of every class are equal', () => {
    expect(CLASSES.length).toBe(11)
    let steps = 0
    for (const cls of CLASSES) {
      for (const list of [RELOAD[cls].empty, RELOAD[cls].partial]) {
        near(
          list.reduce((s, x) => s + x.len, 0),
          1,
          1e-12,
        )
        const w = stepWindows(list)
        for (const s of list) {
          steps++
          expect(s.len).toBeGreaterThan(0)
          expect(typeof s.contact).toBe('boolean')
          expect(typeof s.ease).toBe('object')
          const [a, b] = w[s.id]!
          if (s.impact) expect(s.impact.at >= a - 1e-9 && s.impact.at <= b + 1e-9, `${cls} ${s.id} impact`).toBe(true)
          for (const k of s.kick ?? []) expect(k.at >= a - 1e-9 && k.at <= b + 1e-9, `${cls} ${s.id} kick`).toBe(true)
        }
        expect(Object.keys(w).length).toBe(list.length)
      }
      // Amended 2026-12-20 (rack on every reload): the boltsniper's partial list is its empty list too (D1), so no class is excepted
      expect(RELOAD[cls].partial).toEqual(RELOAD[cls].empty)
    }
    expect(steps).toBeGreaterThan(150)
  })

  it("no step is shorter than 0.06 of the reload, nor than 0.10 s at the shortest gun of its class; the lmg's steps are at least 0.07 and at least 0.20 s at the Hailstone", () => {
    let n = 0
    for (const cls of LISTED) {
      const shortest = Math.min(...rowsOf(cls).map((r) => r.T))
      expect(shortest, cls).toBe(TMIN[cls])
      for (const list of [RELOAD[cls].empty, RELOAD[cls].partial]) {
        for (const s of list) {
          n++
          if (cls === 'lmg') {
            expect(s.len, s.id).toBeGreaterThanOrEqual(0.07 - 1e-12)
            expect(s.len * shortest, s.id).toBeGreaterThanOrEqual(0.2 - 1e-9)
          } else {
            expect(s.len, `${cls} ${s.id}`).toBeGreaterThanOrEqual(0.06 - 1e-12)
            expect(s.len * shortest, `${cls} ${s.id}`).toBeGreaterThanOrEqual(0.1 - 1e-9)
          }
        }
      }
    }
    expect(n).toBeGreaterThan(150)
  })

  it("the step ids, lens and contact flags of the 10 classes in the table above (and the lmg's ten steps) are pinned, and the impact list and the kick list above are pinned", () => {
    const pin = (cls: GunClass, empty: boolean, src: string): void => {
      const want = src.split(',').map((s) => s.trim().split(' '))
      const got = (empty ? RELOAD[cls].empty : RELOAD[cls].partial).map((s) => [s.id, String(s.len).replace(/^0/, '')])
      expect(got.map((g) => g[0]), `${cls} ids`).toEqual(want.map((w) => w[0]))
      want.forEach((w, i) => near(Number(w[1]), Number(got[i]![1]), 1e-12))
      const flat = (empty ? RELOAD[cls].empty : RELOAD[cls].partial).map((s) => s.contact)
      expect(flat, `${cls} contact`).toEqual(want.map((w) => w[2] !== '-'))
    }
    pin('rifle', true, 'present .10, release_pull .20, fetch .12 -, insert .20, seat .06, rack .21, settle .11')
    pin('smg', true, 'present .10, release_pull .18, fetch .10 -, insert .22, seat .08, rack .22, settle .10')
    pin('marksman', true, 'present .09, release_pull .18, fetch .12 -, insert .21, seat .06, rack .20, settle .14')
    pin('stamped', true, 'present .08, release_rock_out .20, fetch .12 -, hook .10, rock .12, seat .06, rack .20, settle .12')
    pin('pistol', true, 'present .10, release .08, eject .10, fetch .14 -, insert .20, slide .27, settle .11')
    pin('heavypistol', true, 'present .10, release .08, eject .10, fetch .14 -, insert .22, slide .18, settle .18')
    pin('sniper', true, 'present .08, bolt_up .08, bolt_back .10, load .34, bolt_fwd .10, bolt_down .08, regrip .12, settle .10')
    pin('boltsniper', true, 'present .07, release .06, pull .12, fetch .12 -, insert .14, seat .06, bolt_up .06, bolt_back .08, bolt_fwd .07, bolt_down .06, settle .16')
    pin('boltsniper', false, 'present .07, release .06, pull .12, fetch .12 -, insert .14, seat .06, bolt_up .06, bolt_back .08, bolt_fwd .07, bolt_down .06, settle .16')
    pin('launcher', true, 'present .12, fetch .20 -, bring .16, insert .22, cock .12, settle .18')
    pin('lmg', true, 'present .07, cover_open .08, belt_pull .09, box_off .11, fetch .10 -, box_on .12, belt_lay .13, cover_close .10, rack .12, settle .08')
    expect(RELOAD.shotgun.empty.map((s) => [s.id, s.len, s.contact])).toEqual([['shell', 1, true]])
    // contact is false in the fetch steps and nowhere else
    for (const cls of LISTED) for (const s of [...RELOAD[cls].empty, ...RELOAD[cls].partial]) expect(s.contact, `${cls} ${s.id}`).toBe(s.id !== 'fetch')

    const impacts: Record<string, [string, number][]> = {
      // Amended 2026-12-20 (rack on every reload): the impact is the end of the forward stroke of the new windows (BL-150, "Impacts"); it was 0.81, 0.81, 0.79, 0.81, 0.75 and 0.757
      rifle: [['rack', 0.848]], smg: [['rack', 0.865]], marksman: [['rack', 0.812]], stamped: [['rack', 0.834]], pistol: [['slide', 0.85]], heavypistol: [['slide', 0.791]],
      sniper: [['bolt_fwd', 0.68]], launcher: [['insert', 0.667]], lmg: [['cover_open', 0.15], ['box_on', 0.565], ['cover_close', 0.79], ['rack', 0.905]], shotgun: [],
    }
    const kicks: Record<string, [string, number][]> = {
      rifle: [['rack', 0.737]], smg: [['rack', 0.724]], marksman: [['rack', 0.718]], stamped: [['rack', 0.742]], pistol: [['slide', 0.677]], heavypistol: [['slide', 0.676]],
      sniper: [['bolt_back', 0.17]], launcher: [], lmg: [['cover_open', 0.09], ['box_on', 0.46], ['belt_lay', 0.6], ['rack', 0.83]], shotgun: [],
    }
    const list = (cls: GunClass, empty: boolean, what: 'impact' | 'kick'): [string, number][] =>
      (empty ? RELOAD[cls].empty : RELOAD[cls].partial).flatMap((s) => (what === 'impact' ? (s.impact ? [[s.id, s.impact.at] as [string, number]] : []) : (s.kick ?? []).map((k) => [s.id, k.at] as [string, number])))
    let checked = 0
    for (const cls of CLASSES) {
      if (cls === 'boltsniper') continue
      for (const [what, tab] of [['impact', impacts], ['kick', kicks]] as const) {
        const got = list(cls, true, what)
        expect(got.map((g) => g[0]), `${cls} ${what}`).toEqual(tab[cls]!.map((g) => g[0]))
        got.forEach((g, i) => near(g[1], tab[cls]![i]![1], 0.0005)) // the code derives them from the fractions; the spec rounds to 0.001
        checked++
      }
    }
    expect(checked).toBe(20)
    expect(list('boltsniper', true, 'impact').map((g) => g[1])).toEqual([0.766])
    near(list('boltsniper', true, 'kick')[0]![1], 0.638, 1e-9)
    // D1: the partial list is the empty list, so it has the same impact and kick
    expect(list('boltsniper', false, 'impact').map((g) => g[1])).toEqual([0.766])
    near(list('boltsniper', false, 'kick')[0]![1], 0.638, 1e-9)
  })

  it('the rack step is named rack in the rifle, smg, marksman, stamped and lmg, slide in the pistol and heavypistol and cock in the launcher, and the test table maps those names', () => {
    const RACK: Partial<Record<GunClass, string>> = { rifle: 'rack', smg: 'rack', marksman: 'rack', stamped: 'rack', lmg: 'rack', pistol: 'slide', heavypistol: 'slide', launcher: 'cock' }
    let n = 0
    for (const [cls, id] of Object.entries(RACK) as [GunClass, string][]) {
      expect(RELOAD[cls].empty.some((s) => s.id === id), cls).toBe(true)
      n++
    }
    expect(n).toBe(8)
  })

  it('the rack windows: the fractions of "The rack step inside" are pinned for the rifle, smg, marksman, stamped, pistol, heavypistol and lmg and add to 1.00, the kick is the start of back and the impact the end of forward (the impact and kick tables of BL-150 are pinned within 0.0005 u, the code derives `at` from the fractions), and at every gun of the class the back stroke is at least 0.09 s, the hold at least 0.04 s, the forward stroke at least 0.09 s, the pull at least 0.22 s and the rack step at least 0.22 s, each read as at least the floor minus 1e-9 (the AK-47\'s hold and the Hailstone\'s strokes lie exactly on their floors)', () => {
    // typed from reload.md BL-150, "The rack step inside": the in-step fractions (reach, back, hold, forward, leave), the step window in u, and the four instants (kick, rear stop, forward starts, impact)
    const SPEC: Record<string, { fr: number[]; id: string; lo: number; hi: number; kick: number; stop: number; fwd: number; impact: number }> = {
      rifle: { fr: [0.27, 0.22, 0.1, 0.21, 0.2], id: 'rack', lo: 0.68, hi: 0.89, kick: 0.737, stop: 0.783, fwd: 0.804, impact: 0.848 },
      smg: { fr: [0.2, 0.26, 0.12, 0.26, 0.16], id: 'rack', lo: 0.68, hi: 0.9, kick: 0.724, stop: 0.781, fwd: 0.808, impact: 0.865 },
      marksman: { fr: [0.29, 0.19, 0.09, 0.19, 0.24], id: 'rack', lo: 0.66, hi: 0.86, kick: 0.718, stop: 0.756, fwd: 0.774, impact: 0.812 },
      stamped: { fr: [0.31, 0.19, 0.08, 0.19, 0.23], id: 'rack', lo: 0.68, hi: 0.88, kick: 0.742, stop: 0.78, fwd: 0.796, impact: 0.834 },
      pistol: { fr: [0.21, 0.26, 0.12, 0.26, 0.15], id: 'slide', lo: 0.62, hi: 0.89, kick: 0.677, stop: 0.747, fwd: 0.779, impact: 0.85 },
      heavypistol: { fr: [0.2, 0.26, 0.12, 0.26, 0.16], id: 'slide', lo: 0.64, hi: 0.82, kick: 0.676, stop: 0.723, fwd: 0.744, impact: 0.791 },
      lmg: { fr: [0.25, 0.25, 0.125, 0.25, 0.125], id: 'rack', lo: 0.8, hi: 0.92, kick: 0.83, stop: 0.86, fwd: 0.875, impact: 0.905 },
    }
    const EASE = { part: ['cubicOut', 'cubicIn'], support: ['smoother', 'cubicOut', 'cubicIn', 'smoother'] }
    let guns = 0
    for (const [cls, sp] of Object.entries(SPEC) as [GunClass, (typeof SPEC)[string]][]) {
      near(sp.fr.reduce((a, b) => a + b, 0), 1, 1e-12)
      for (const list of [RELOAD[cls].empty, RELOAD[cls].partial]) {
        const [a, b] = stepWindows(list)[sp.id]!
        near(a, sp.lo, 1e-9)
        near(b, sp.hi, 1e-9)
        const w = rackWindows(cls, list)
        const parts = [w.reach, w.back, w.hold, w.fwd, w.leave]
        parts.forEach(([x, y], i) => near((y - x) / (b - a), sp.fr[i]!, 1e-9))
        near(w.reach[0], a, 1e-12)
        near(w.leave[1], b, 1e-12)
        for (let i = 1; i < parts.length; i++) near(parts[i]![0], parts[i - 1]![1], 1e-12)
        const step = list.find((x) => x.id === sp.id)!
        expect(step.kick).toHaveLength(1)
        near(step.kick![0]!.at, w.back[0], 1e-12) // the kick is the start of the back stroke
        near(step.impact!.at, w.fwd[1], 1e-12) // the impact is the end of the forward stroke
        near(w.back[0], sp.kick, 0.0005)
        near(w.back[1], sp.stop, 0.0005)
        near(w.fwd[0], sp.fwd, 0.0005)
        near(w.fwd[1], sp.impact, 0.0005)
        // the ease record of the rack step (RR5, RR19): the lmg's carries part2 and no part
        expect(step.ease).toEqual(cls === 'lmg' ? { part2: EASE.part, support: EASE.support } : EASE)
        for (const r of rowsOf(cls)) {
          const sec = (x: number[]): number => (x[1]! - x[0]!) * r.T
          expect(sec(w.back), `${r.id} back`).toBeGreaterThanOrEqual(0.09 - 1e-9)
          expect(sec(w.hold), `${r.id} hold`).toBeGreaterThanOrEqual(0.04 - 1e-9)
          expect(sec(w.fwd), `${r.id} forward`).toBeGreaterThanOrEqual(0.09 - 1e-9)
          expect(sec(w.back) + sec(w.hold) + sec(w.fwd), `${r.id} pull`).toBeGreaterThanOrEqual(0.22 - 1e-9)
          expect((b - a) * r.T, `${r.id} rack step`).toBeGreaterThanOrEqual(0.22 - 1e-9)
          guns++
        }
      }
    }
    expect(guns).toBe(2 * 13) // rifle 1, smg 3, marksman 2, stamped 1, pistol 2, heavypistol 1, lmg 3 guns, two lists each
  })
})

const REST_ZERO = (p: ReloadPose): number[] => [p.gun.dip, p.gun.roll, p.gun.pitch, ...p.support.pos, p.support.roll, ...p.grip.pos]

describe('BL-151: the poses', () => {
  it('restPose is the rest of the class: the support at S0, the magazine, box, handle and cover visible at rest and the rocket, shell and clip hidden', () => {
    for (const cls of CLASSES) {
      const r = restPose(cls)
      expect(REST_ZERO(r).every((x) => x === 0), cls).toBe(true)
      expect(r.mag.visible, cls).toBe(!(cls === 'sniper' || cls === 'launcher' || cls === 'shotgun'))
      expect(r.part === null, cls).toBe(['shotgun', 'launcher'].includes(cls)) // the pistols' slide is the part mover now (RK6, RR2): still() at rest
      expect(r.part2 === null, cls).toBe(cls !== 'lmg')
      if (r.mag.visible) expect([...r.mag.pos, ...r.mag.rot].every((x) => x === 0)).toBe(true)
    }
  })

  it('reloadPose at u 0 and u 1 equals the rest pose within 1e-9 in every channel, for all 18 guns, empty and partial, shake 1 and 0.25', () => {
    let n = 0
    for (const r of ROWS) {
      for (const empty of [true, false]) {
        for (const shake of [1, 0.25]) {
          for (const u of [0, 1]) {
            const p = at(r, u, empty, shake)
            const rest = restPose(r.cls)
            const a = channels(p)
            const b = channels(rest)
            for (const k of Object.keys(b)) a[k]!.forEach((x, i) => near(x, b[k]![i]!, 1e-9))
            expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort())
            expect(vis(p)).toBe(vis(rest))
            n++
          }
        }
      }
    }
    expect(n).toBe(18 * 2 * 2 * 2)
  })

  // the per-frame limits of the class tables (BL-151, at the shortest gun of the class; the limit scales with TMIN / T)
  const GUNL: Record<string, [number, number, number, number]> = {
    // Amended 2026-12-20 (rack on every reload): the three rows whose last step is shorter (rifle settle .11, smg .10, pistol .11) are the spec's regenerated cells
    rifle: [7.4, 2.3, 0.57, 1.6], smg: [10.6, 3.4, 0.83, 3.4], marksman: [5.6, 1.73, 0.43, 0.9], stamped: [6.2, 1.91, 0.47, 1.1], pistol: [9.2, 2.08, 0.85, 3.1],
    heavypistol: [3.6, 0.85, 0.37, 0.5], sniper: [4.7, 1.52, 0.48, 0.9], boltsniper: [3.0, 0.97, 0.32, 0.4],
    launcher: [1.8, 0.53, 0.99, 0.2], lmg: [12.0, 1.11, 0.59, 4.4],
  }
  // support hand mm, deg; mover mm, deg
  const LIMS: Record<string, [number, number, number, number]> = {
    // the picture round (BL-151, Visibility, 2026-12-19) regenerated every column from the tuned poses: the sampled peak at the shortest gun times 1.03, rounded up to 0.1
    // Amended 2026-12-20 (rack on every reload): the hand columns of the six rack classes are the spec's regenerated cells (RR1, RR6); the mover columns are unchanged
    // Amended 2026-12-20 (rack readability, 5b): regenerated by the same rule (sampled peak x 1.03, rounded up to 0.1) for the cells the new keys moved: the hand of the rifle 70.6 to 44.8 (it works the handle from the left, no waypoint), the marksman 68.2 to 58.0, the stamped 70.6 to 62.7 and its mover 51.9 to 40.4, the pistol 69.7 to 68.8, the heavypistol 65.4 to 61.3
    rifle: [44.8, 7.0, 45.9, 3.4], smg: [65.4, 7.9, 65.1, 0.0], marksman: [58.0, 5.8, 46.4, 3.0], stamped: [62.7, 6.3, 40.4, 5.4], pistol: [68.8, 9.0, 90.3, 0.0],
    heavypistol: [61.3, 6.9, 64.2, 0.0], sniper: [24.3, 0.0, 24.3, 7.1], // the Longwatch bolt turns 40 degrees in 0.18 s: 1.875 x 40 / 10.8 frames = 6.9 per frame, sampled 6.85 (15.7 was the 90 degree turn)
    boltsniper: [24.6, 5.0, 32.6, 11.6],
    launcher: [43.3, 0.0, 43.3, 2.7], lmg: [59.5, 16.7, 111.2, 18.9],
  }
  const ANT = 3 // mm: the anticipation's slope (BL-151, secondary terms of the limits)
  // the rack kick (BL-151 rule (f3)) is a secondary term of the gun channel in the seven rack classes: 8 mm and 1.5 degrees as sin^2 over 0.12 s: slope 8 pi / (0.12 x 60) = 3.5 mm and 1.5 pi / 7.2 = 0.66 degrees per frame, second difference 8 x 2 (pi / 7.2)^2 = 3.1 mm
  const KICK = { dip: 3.5, pitch: 0.66, dip2: 3.1 }
  const RACK7 = new Set<string>(['rifle', 'smg', 'marksman', 'stamped', 'pistol', 'heavypistol', 'lmg'])
  /** Does the frame range lo..hi (inclusive) overlap one of the two kick windows [rear stop, + 0.12 s] and [impact, + 0.12 s] (BL-151 (f3))? The kick allowance is added to those frames only. */
  const kicking = (r: Row, empty: boolean, us: number[], lo: number, hi: number): boolean => {
    if (!RACK7.has(r.cls)) return false
    const w = rackWindows(r.cls, empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial)
    const a = us[Math.max(0, lo)]!
    const b = us[Math.min(us.length - 1, hi)]!
    return [w.back[1], w.fwd[1]].some((s) => b >= s - 1e-9 && a <= s + 0.12 / r.T + 1e-9)
  }
  const BUMP = 3 // mm: seat bumps and rebounds
  const LMG_BUMP2 = 2.5 // mm: the lmg's 5 mm seat bump over 0.06 s is 3.6 frames at any T (5.774 x 5 / 3.6^2 = 2.2 mm, plus the 4 mm rise's 0.3)
  // a mover that turns about a pivot has the compensation P - R P in its pos: at most |P| x the turn in radians, in mm per degree; |P| is the farthest pivot of the class's movers (the magazine's rocking corner, the
  // bolt's axis height, the cover's hinge); the smg, pistols and launcher turn nothing about a pivot (rocket tilt about its own origin)
  const PIV: Record<string, number> = { rifle: 0.4, marksman: 0.34, stamped: 0.42, smg: 0, pistol: 0, heavypistol: 0, sniper: 0.012, boltsniper: 0.004, launcher: 0, lmg: 0.334, shotgun: 0 }
  const pivot = (cls: string, m: string = ''): number => (m === 'mag' && MAG_PIV[cls] ? 0 : (PIV[cls]! * Math.PI * 1000) / 180)
  // the rocking magazines (rifle, marksman, stamped) turn about a known point (reload.ts MAG.piv, about x): the test takes the compensation P - R P out of `pos`, so their allowance is 0 and a real extra step shows
  const MAG_PIV: Record<string, number[]> = { rifle: [0, -0.059, -0.395], marksman: [0, -0.037, -0.335], stamped: [0, -0.016, -0.415] }
  /** A mover's position without the pivot compensation of the rocking magazines. */
  const travel = (cls: string, m: string, p: { pos: number[]; rot: number[] }): number[] => {
    const P = MAG_PIV[cls]
    if (m !== 'mag' || !P) return p.pos
    const th = (p.rot[0]! * Math.PI) / 180
    const [y, z] = [P[1]!, P[2]!]
    return [p.pos[0]!, p.pos[1]! - (y - (y * Math.cos(th) - z * Math.sin(th))), p.pos[2]! - (z - (y * Math.sin(th) + z * Math.cos(th)))]
  }
  const sc = (cls: GunClass, T: number): number => TMIN[cls] / T

  it('reloadPose is continuous: sampled at 1/60 s no channel changes by more than its derived per-frame limit (the formula and the class tables above), except across the frame of a declared impact or kick and across a mover being shown or hidden', () => {
    let checks = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      const inst = instants(r.cls)
      const g = GUNL[r.cls]!
      const l = LIMS[r.cls]!
      const k = sc(r.cls, r.T)
      for (const empty of [true, false]) {
        for (const shake of [1, 0.25]) {
          const s = series(r, empty, shake)
          const us = s.map((_, i) => i / (s.length - 1))
          for (let i = 1; i < s.length; i++) {
            if (exempt(us, i - 1, i, inst)) continue
            const a = s[i - 1]!
            const b = s[i]!
            const d = (x: number[], y: number[]): number => norm(x, y)
            const tag = `${r.id} ${empty ? 'empty' : 'partial'} shake ${shake} frame ${i}`
            expect(Math.abs(b.gun.dip - a.gun.dip) * 1000, `dip ${tag}`).toBeLessThanOrEqual(Math.max(g[0] * k, 1) + 0.15 + (kicking(r, empty, us, i - 1, i) ? KICK.dip : 0))
            expect(Math.abs(b.gun.roll - a.gun.roll), `roll ${tag}`).toBeLessThanOrEqual(Math.max(g[1] * k, 0.2) + 0.15)
            expect(Math.abs(b.gun.pitch - a.gun.pitch), `pitch ${tag}`).toBeLessThanOrEqual(Math.max(g[2] * k, 0.2) + 0.15 + (kicking(r, empty, us, i - 1, i) ? KICK.pitch : 0))
            expect(d(b.support.pos, a.support.pos) * 1000, `hand ${tag}`).toBeLessThanOrEqual(Math.max(l[0] * k, 5) + 0.15 + ANT)
            expect(d(b.grip.pos, a.grip.pos) * 1000, `grip ${tag}`).toBeLessThanOrEqual(Math.max(l[0] * k, 5) + 0.15 + ANT)
            expect(Math.abs(b.support.roll - a.support.roll), `hand roll ${tag}`).toBeLessThanOrEqual(Math.max(l[1] * k, 1) + 0.15)
            for (const m of ['mag', 'part', 'part2'] as const) {
              const pa = a[m]
              const pb = b[m]
              if (!pa || !pb || pa.visible !== pb.visible) continue // only the mover that appears or vanishes on this frame is skipped; the gun, the hands and the other movers are checked
              expect(d(travel(r.cls, m, pb), travel(r.cls, m, pa)) * 1000, `${m} ${tag}`).toBeLessThanOrEqual(Math.max(l[2] * k, 5) + 0.15 + BUMP + pivot(r.cls, m) * d(pb.rot, pa.rot))
              expect(d(pb.rot, pa.rot), `${m} rot ${tag}`).toBeLessThanOrEqual(Math.max(l[3] * k, 1) + 0.15 + 1)
            }
            checks++
          }
        }
      }
    }
    expect(checks).toBeGreaterThan(10000)
  })

  it('the rack part (the handle, the pistols\' slide, the lmg\'s cocking handle) is not faster than 3 x travel / n per frame, n the frames of the shorter of its two strokes (a cubic ease peaks at 3 x the mean speed), apart from the kick frame; its own bound, not the magazine\'s (BL-151, Limits per frame)', () => {
    // RD2, the travel p of each class in metres (BL-150 / BL-151); n = the back or the forward window of the rack in frames at the gun's own T
    const P: Record<string, number> = { rifle: 0.09, smg: 0.06, marksman: 0.06, stamped: 0.09, pistol: 0.06, heavypistol: 0.06, lmg: 0.09 }
    let checks = 0
    let guns = 0
    for (const r of ROWS.filter((x) => RACK7.has(x.cls))) {
      const inst = instants(r.cls)
      for (const empty of [true, false]) {
        const w = rackWindows(r.cls, empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial)
        const n = Math.min(w.back[1] - w.back[0], w.fwd[1] - w.fwd[0]) * r.T * TICK_RATE
        const bound = (3 * P[r.cls]! * 1000) / n + 0.15 // mm
        const s = series(r, empty, 1)
        const us = s.map((_, i) => i / (s.length - 1))
        const m = r.cls === 'lmg' ? 'part2' : 'part'
        let top = 0
        let reach = 0
        for (let i = 1; i < s.length; i++) {
          const a = s[i - 1]![m]!
          const b = s[i]![m]!
          reach = Math.max(reach, norm(b.pos, s[0]![m]!.pos) * 1000)
          if (exempt(us, i - 1, i, inst)) continue
          const step = norm(b.pos, a.pos) * 1000
          top = Math.max(top, step)
          expect(step, `${r.id} ${empty ? 'empty' : 'partial'} ${m} frame ${i} (bound ${bound.toFixed(1)} mm)`).toBeLessThanOrEqual(bound)
          checks++
        }
        expect(reach, `${r.id} ${m} travel in mm`).toBeCloseTo(P[r.cls]! * 1000, -0.5)
        expect(top, `${r.id} the part moves`).toBeGreaterThan(10)
        guns++
      }
    }
    expect(guns).toBe(26)
    expect(checks).toBeGreaterThan(2000)
  })

  it('the lmg\'s box fall and cover turn have a bound of their own: no mover is faster per frame than 1.15 x the sampled peak of the three guns (the shortest, the Hailstone, is the peak), apart from impact frames', () => {
    // the class cell of BL-151 (mover 111.2 mm, 18.9 degrees) also admits the pivot term, 5.8 mm per degree of the cover turn, about 85 mm more than the cover moves; these are the cells of the moves themselves, per frame, in the gun's own seconds (not scaled by T)
    const CELL = { boxPos: 97.2, boxRot: 2.3, coverPos: 97.9, coverRot: 16.9 } // the sampled peaks of the Hailstone, 84.5 mm, 1.95 degrees, 85.1 mm and 14.6 degrees, x 1.15 rounded up to 0.1
    let checks = 0
    const peak = { boxPos: 0, boxRot: 0, coverPos: 0, coverRot: 0 }
    const inst = instants('lmg')
    for (const r of rowsOf('lmg')) {
      for (const empty of [true, false]) {
        const s = series(r, empty, 1)
        const us = s.map((_, i) => i / (s.length - 1))
        for (let i = 1; i < s.length; i++) {
          if (exempt(us, i - 1, i, inst)) continue
          for (const [m, k] of [['mag', 'box'], ['part', 'cover']] as const) {
            const a = s[i - 1]![m]!
            const b = s[i]![m]!
            if (a.visible !== b.visible) continue
            peak[`${k}Pos`] = Math.max(peak[`${k}Pos`], norm(b.pos, a.pos) * 1000)
            peak[`${k}Rot`] = Math.max(peak[`${k}Rot`], norm(b.rot, a.rot))
            expect(norm(b.pos, a.pos) * 1000, `${r.id} ${k} pos frame ${i}`).toBeLessThanOrEqual(CELL[`${k}Pos`])
            expect(norm(b.rot, a.rot), `${r.id} ${k} rot frame ${i}`).toBeLessThanOrEqual(CELL[`${k}Rot`])
            checks++
          }
        }
      }
    }
    expect(checks).toBeGreaterThan(300)
    for (const k of Object.keys(CELL) as (keyof typeof CELL)[]) expect(peak[k], `${k}: the cell is 1.15 x the sampled peak, not looser`).toBeGreaterThan(CELL[k] / 1.15 - 0.2)
  })

  it('the second difference of every position channel is within 0.9 x the per-frame limit (the 5.8 A / n^2 of the smootherstep, n at least 3.6 frames; Amended 2026-12-20 (rack round 1): the new leaves are 3.4 frames at the smg and at the pistol and the lmg\'s leave 2.7 (the smg\'s and the pistol\'s 3.4 and the lmg\'s 2.7 are all LEAVES), which the class limit, computed from each move\'s own n, absorbs) plus its secondary terms, outside impacts and kicks (and the frames next to them; no kinks, no snapping between steps)', () => {
    // 5.8 A / n^2 = (3.1 / n) x the smootherstep's per-frame limit 1.875 A / n, and n is at least 3.6 frames in every class: 0.9 x the per-frame limit bounds it
    let checks = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      const inst = instants(r.cls)
      const g = GUNL[r.cls]!
      const l = LIMS[r.cls]!
      const k = sc(r.cls, r.T)
      for (const empty of [true, false]) {
        const s = series(r, empty, 1)
        const us = s.map((_, i) => i / (s.length - 1))
        for (let i = 1; i < s.length - 1; i++) {
          if (exempt(us, i - 2, i + 2, inst)) continue
          const a = s[i - 1]!
          const b = s[i]!
          const c = s[i + 1]!
          const dd = (x: number[], y: number[], z: number[]): number => Math.hypot(...x.map((v, j) => v - 2 * y[j]! + z[j]!))
          const tag = `${r.id} ${empty ? 'empty' : 'partial'} frame ${i}`
          expect(Math.abs(c.gun.dip - 2 * b.gun.dip + a.gun.dip) * 1000, `dip ${tag}`).toBeLessThanOrEqual(Math.max(g[3] * k * k, 0.5) + 0.15 + (r.cls === 'lmg' ? LMG_BUMP2 : 0) + (kicking(r, empty, us, i - 1, i + 1) ? KICK.dip2 : 0))
          expect(Math.abs(c.gun.roll - 2 * b.gun.roll + a.gun.roll), `roll ${tag}`).toBeLessThanOrEqual(0.9 * Math.max(g[1] * k, 0.2) + 0.15)
          expect(dd(a.support.pos, b.support.pos, c.support.pos) * 1000, `hand ${tag}`).toBeLessThanOrEqual(0.9 * (Math.max(l[0] * k, 5) + ANT) + 0.15)
          expect(Math.abs(c.gun.pitch - 2 * b.gun.pitch + a.gun.pitch), `pitch ${tag}`).toBeLessThanOrEqual(0.9 * Math.max(g[2] * k, 0.2) + 0.15 + (kicking(r, empty, us, i - 1, i + 1) ? 0.57 : 0))
          expect(dd(a.grip.pos, b.grip.pos, c.grip.pos) * 1000, `grip ${tag}`).toBeLessThanOrEqual(0.9 * (Math.max(l[0] * k, 5) + ANT) + 0.15)
          for (const m of ['mag', 'part', 'part2'] as const) {
            if (!a[m] || !b[m] || !c[m] || a[m]!.visible !== b[m]!.visible || b[m]!.visible !== c[m]!.visible) continue // only a mover that changes visibility inside the three frames is skipped
            expect(dd(travel(r.cls, m, a[m]!), travel(r.cls, m, b[m]!), travel(r.cls, m, c[m]!)) * 1000, `${m} ${tag}`).toBeLessThanOrEqual(0.9 * (Math.max(l[2] * k, 5) + BUMP) + 0.15 + pivot(r.cls, m) * dd(a[m]!.rot, b[m]!.rot, c[m]!.rot))
          }
          checks++
        }
      }
    }
    expect(checks).toBeGreaterThan(4000)
  })

  it("the gun channel is monotone inside its ease-in (steps 1 and 2) and its ease-out (the last step); the peak dip with shake 0 equals the class's row within 1 percent, the peak with shake 1, the bumps and the rack kick is at most the row plus 0.014 m, and the peak roll and pitch equal their rows within 1 percent (shake 0)", () => {
    let n = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      for (const empty of [true, false]) {
        const list = empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial
        const inEnd = list[0]!.len + list[1]!.len
        const outStart = 1 - list[list.length - 1]!.len
        const row = gunRow(r.cls)
        const s0 = series(r, empty, 0)
        const us = s0.map((_, i) => i / (s0.length - 1))
        for (let i = 1; i < s0.length; i++) {
          for (const ch of ['dip', 'roll', 'pitch'] as const) {
            const sg = Math.sign(row[ch]) * (s0[i]![ 'gun' ][ch] - s0[i - 1]!.gun[ch])
            if (us[i]! <= inEnd) expect(sg, `${r.id} ${empty} ${ch} in, frame ${i}`).toBeGreaterThanOrEqual(-1e-12)
            if (us[i - 1]! >= outStart) expect(sg, `${r.id} ${empty} ${ch} out, frame ${i}`).toBeLessThanOrEqual(1e-12)
          }
        }
        const peak = (f: (p: ReloadPose) => number, s: ReloadPose[]): number => Math.max(...s.map(f))
        // a negative row (the pistols, which are brought UP into the picture, BL-151 Visibility) peaks at its minimum
        const dipPeak = (s: ReloadPose[]): number => (row.dip < 0 ? Math.min(...s.map((p) => p.gun.dip)) : peak((p) => p.gun.dip, s))
        near(dipPeak(s0), row.dip, 0.01 * Math.abs(row.dip))
        near(peak((p) => p.gun.roll, s0), row.roll, 0.01 * row.roll)
        near(peak((p) => p.gun.pitch, s0), row.pitch, 0.01 * row.pitch)
        expect(Math.abs(dipPeak(series(r, empty, 1)))).toBeLessThanOrEqual(Math.abs(row.dip) + 0.006 + (RACK7.has(r.cls) ? 0.008 : 0))
        n++
      }
    }
    expect(n).toBe(32)
    // the shotgun's gun channel is the cycle's: its peak dip at h 1 is 0.06
    near(Math.max(...Array.from({ length: 31 }, (_, i) => shellPose(i / 30, 2, 1, 0).gun.dip)), 0.06, 0.0006)
  })

  it("the weight order: the peak dip does not decrease with w among the four formula classes (the Longwatch and the AWP have rows of their own since the picture round), and the lmg's peak dip is the largest of the 11 classes", () => {
    const formula: GunClass[] = ['smg', 'rifle', 'stamped', 'marksman']
    const peak = (cls: GunClass): number => Math.max(...series(rowsOf(cls)[0]!, true, 0).map((p) => p.gun.dip))
    const byW = [...formula].sort((a, b) => RELOAD_WEIGHT[a] - RELOAD_WEIGHT[b])
    for (let i = 1; i < byW.length; i++) expect(peak(byW[i]!), byW[i]).toBeGreaterThanOrEqual(peak(byW[i - 1]!) - 1e-12)
    const lmgPeak = peak('lmg')
    for (const cls of LISTED.filter((c) => c !== 'lmg')) expect(lmgPeak, cls).toBeGreaterThan(peak(cls))
    expect(lmgPeak).toBeGreaterThan(gunRow('shotgun').dip)
    expect(byW.length).toBe(4)
    expect(Object.keys(RELOAD_WEIGHT).length).toBe(11)
    near(RELOAD_WEIGHT.lmg, 1.4, 0)
  })

  it('empty and partial poses are equal at every u in the seven rack classes (the rack step is the same pull on both starts), for all 16 guns that have a list, shake 1 and 0.25, and for the boltsniper too (D1: its partial list is the empty list)', () => {
    // Amended 2026-12-20 (rack on every reload), RK7: the old test let the rack step differ in the part, part2 and support channels (a regrip with a 5 mm tap on a partial start); there is one pull now
    let n = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      const nn = frames(r.T)
      for (const shake of [1, 0.25]) {
        for (let i = 0; i <= nn; i++) {
          const u = i / nn
          const e = channels(at(r, u, true, shake))
          const p = channels(at(r, u, false, shake))
          expect(Object.keys(p).sort(), r.id).toEqual(Object.keys(e).sort())
          for (const key of Object.keys(e)) e[key]!.forEach((x, j) => expect(Math.abs(x - p[key]![j]!), `${r.id} u ${u} ${key}`).toBeLessThan(1e-12))
          expect(vis(at(r, u, false, shake))).toBe(vis(at(r, u, true, shake)))
          n++
        }
      }
    }
    expect(n).toBeGreaterThan(4000)
  })

  it("the part works on both starts: at the rear stop of the pull the part is back by p (0.09 m for the rifle, stamped and lmg, 0.06 m for the smg, marksman and the pistols' slide, within 10 percent), it stays within 1 mm of the rear stop for the whole hold window (at least 0.04 s at the shortest gun), is back at rest at the impact, and the support glove's nearest vertex is within 0.03 m of the part's own box at the rear stop, at every gun of the seven classes, empty and partial", () => {
    // BL-151, RK3, RK6, Amended 2026-12-20 (rack readability, 5b): the handle (the lmg's cocking handle, part2) 0.09 m (smg and marksman 0.06 m), the pistols' slide 0.06 m. The pistols' slide is not a mover mesh until the geometry step (4b), so its box is the box of the parts tagged slide and sights, moved by the pose
    const TRAVEL: Partial<Record<GunClass, number>> = { rifle: 0.09, smg: 0.06, marksman: 0.06, stamped: 0.09, pistol: 0.06, heavypistol: 0.06, lmg: 0.09 }
    let n = 0
    const far: string[] = []
    for (const [cls, p] of Object.entries(TRAVEL) as [GunClass, number][]) {
      const rw = rackWindows(cls, RELOAD[cls].empty)
      const key = cls === 'lmg' ? 'part2' : 'part'
      for (const r of rowsOf(cls)) {
        for (const empty of [true, false]) {
          const pose = (u: number): ReloadPose => at(r, u, empty, 1)
          const z = (u: number): number => pose(u)[key]!.pos[2]
          near(z(rw.back[0]), 0, 1e-12)
          near(z(rw.back[1]), p, 0.1 * p)
          for (let i = 0; i <= 40; i++) near(z(rw.hold[0] + ((rw.hold[1] - rw.hold[0]) * i) / 40), z(rw.back[1]), 0.001)
          expect((rw.hold[1] - rw.hold[0]) * r.T, `${r.id} hold`).toBeGreaterThanOrEqual(0.04 - 1e-9)
          near(z(rw.fwd[1]), 0, 1e-9)
          const stop = pose(rw.back[1])
          const box = partBox(cls, stop)
          const d = Math.min(...supportAt(cls, stop).map((v) => box.distanceToPoint(new THREE.Vector3(...v))))
          if (d > 0.03) far.push(`${r.id} ${empty ? 'empty' : 'partial'} ${(d * 1000).toFixed(1)} mm`)
          n++
        }
      }
    }
    expect(far, 'glove to the part\'s box at the rear stop').toEqual([])
    expect(n).toBe(2 * 13)
  })

  // W (magazine rest centre) and c (glove to magazine), BL-151's table
  const WC: Partial<Record<GunClass, { W: number[]; c: number[] }>> = {
    rifle: { W: [0, -0.139, -0.3575], c: [-0.065, 0, 0] }, smg: { W: [0, -0.1015, -0.1455], c: [-0.06, 0, 0] }, marksman: { W: [0, -0.0975, -0.3025], c: [-0.065, 0, 0] },
    stamped: { W: [0, -0.0835, -0.303], c: [-0.065, 0, 0] }, pistol: { W: [0, -0.075, -0.04], c: [-0.035, -0.03, 0] }, heavypistol: { W: [0, -0.082, -0.045], c: [-0.035, -0.03, 0] },
    boltsniper: { W: [0, -0.034, -0.288], c: [-0.04, 0, 0] },
  }
  it('in every magazine class the support mesh leaves its rest pose in present, passes the old magazine position (within 25 mm) at the unlatch of the release step, is at W + c at the end of present, and is back at S0 at u 1', () => {
    let n = 0
    for (const r of ROWS.filter((x) => WC[x.cls])) {
      const { W, c } = WC[r.cls]!
      const wc = W.map((x, i) => x + c[i]!)
      for (const empty of [true, false]) {
        const list = empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial
        const w = stepWindows(list)
        const pr = w.present!
        expect(norm(at(r, pr[1] / 2, empty).support.pos, [0, 0, 0]), r.id).toBeGreaterThan(0.01)
        expect(norm(abs3(at(r, pr[1], empty), r.cls), wc), `${r.id} end of present`).toBeLessThan(1e-9)
        const unlatch = firstU((u) => at(r, u, empty, 0).mag.pos[1] < -1e-9)
        expect(unlatch, r.id).toBeGreaterThan(pr[1])
        expect(norm(abs3(at(r, unlatch - 1e-4, empty), r.cls), wc), `${r.id} unlatch`).toBeLessThan(0.025)
        expect(norm(at(r, 1, empty).support.pos, [0, 0, 0])).toBeLessThan(1e-9)
        n++
      }
    }
    expect(n).toBe(2 * ROWS.filter((x) => WC[x.cls]).length)
    expect(n).toBeGreaterThan(20)
  })

  it('support: pos is the key minus S0 and the glove centre stays on its key under any roll (the pivot rule); the sleeve is not tested for the near plane', () => {
    let n = 0
    for (const cls of CLASSES) {
      const s0 = SUPPORT_S0[cls]
      for (const roll of [0, 25, 40, -25, 90]) {
        const key = [s0[0] + 0.07, s0[1] - 0.03, s0[2] + 0.1]
        const sup = { pos: [0.07, -0.03, 0.1] as [number, number, number], roll }
        const mesh = supportMeshPosition(cls, sup)
        // the glove centre is the mesh position plus R S0, with rotation.z = -roll
        const th = (-roll * Math.PI) / 180
        const centre = [mesh[0] + s0[0] * Math.cos(th) - s0[1] * Math.sin(th), mesh[1] + s0[0] * Math.sin(th) + s0[1] * Math.cos(th), mesh[2] + s0[2]]
        expect(norm(centre, key), `${cls} roll ${roll}`).toBeLessThan(1e-12)
        n++
      }
    }
    expect(n).toBe(55)
  })

  it('anticipation: a support-hand move of at least 0.10 m and 0.2 s starts with a dip of at most 5 mm opposite to the move and ends on its key, and no other move has one', () => {
    let longMoves = 0
    let shortMoves = 0
    for (const r of rowsOf('lmg')) {
      const keys = LMG_KEYS.filter((k) => k.v !== 'partial')
      for (let i = 1; i < keys.length; i++) {
        const [k0, k1] = [keys[i - 1]!, keys[i]!]
        if (inFollow(k0.u, k1.u)) continue
        const d = norm(k0.p, k1.p)
        const dur = (k1.u - k0.u) * r.T
        if (d < 1e-9) continue
        const unit = k1.p.map((x, j) => (x - k0.p[j]!) / d)
        const plain = (u: number): number[] => k0.p.map((x, j) => x + (k1.p[j]! - x) * smootherstep((u - k0.u) / (k1.u - k0.u)))
        const qualifies = d >= 0.1 && dur >= 0.2
        for (const sec of [0.05, 0.02, 0.09]) {
          const u = k0.u + sec / r.T
          if (u >= k1.u) continue
          const got = abs3(at(r, u, true, 1), 'lmg')
          const want = plain(u).map((x, j) => x - (qualifies ? 0.005 * Math.sin((Math.PI * sec) / 0.1) ** 2 * unit[j]! : 0))
          expect(norm(got, want), `${r.id} ${k0.u}-${k1.u} t ${sec}`).toBeLessThan(1e-9)
        }
        near(norm(abs3(at(r, k1.u, true, 1), 'lmg'), k1.p), 0, 1e-9)
        if (qualifies) longMoves++
        else shortMoves++
      }
    }
    expect(longMoves).toBeGreaterThan(5)
    expect(shortMoves).toBeGreaterThan(20)
  })

  // anticipation in every class (BL-151, S8): a long move (at least 0.10 m over at least 0.2 s) begins with a dip of at most 5 mm AGAINST the move, so the sampled hand path (1 ms, shake 0, the shortest gun) turns round once
  // more for each. The lmg's keys are checked term by term above; for the other classes the number of direction reversals of the path is pinned: removing the `-0.005 sin^2` term from a class's long moves removes its reversals.
  // Amended 2026-12-20 (rack on every reload): regenerated for the new rack windows (reach, back, hold, forward, leave; one route on both starts) and the lmg's handle on both starts; every long move still has its dip (the test below checks each one exactly).
  // Amended 2026-12-20 (rack readability, 5b): smg 4 to 8 and stamped 12 to 10 (the bars and the new hand points)
  // it was rifle 11, smg 3, marksman 10, stamped 9, pistol 7, heavypistol 7, boltsniper 12, lmg 16: the partial start's regrip is gone, the reach is shorter and the hand rides the part longer
  const ANT_REVERSALS: Record<string, number> = { rifle: 12, smg: 8, marksman: 12, stamped: 10, pistol: 6, heavypistol: 10, sniper: 8, boltsniper: 12, launcher: 14, lmg: 14 }
  const reversals = (cls: GunClass): number => {
    const r = rowsOf(cls).find((x) => x.T === TMIN[cls])!
    let count = 0
    for (const empty of [true, false]) {
      const n = Math.round(r.T * 1000)
      const path = Array.from({ length: n + 1 }, (_, i) => abs3(at(r, i / n, empty, 0), cls))
      let prev: number[] | null = null
      for (let i = 1; i <= n; i++) {
        const v = path[i]!.map((x, j) => x - path[i - 1]![j]!)
        if (Math.hypot(...v) * 1000 < 0.005) continue // standing still: no direction
        if (prev && v.reduce((sum, x, j) => sum + x * prev![j]!, 0) < 0) count++
        prev = v
      }
    }
    return count
  }
  it('anticipation of every class: the sampled path of the support hand turns round the pinned number of times (the dip against each long move is one of them)', () => {
    const got: Record<string, number> = {}
    for (const cls of LISTED) got[cls] = reversals(cls)
    expect(got).toEqual(ANT_REVERSALS)
  })

  it('with shake 0.25 every secondary channel is 0.25 of its value with shake 1 (within 1e-6; a mover position holds the pivot compensation P - R P, which is not linear in the turn, so it gets its interpolation bound 0.094 |P| d^2 on top) and the primary channels are equal', () => {
    let n = 0
    let secondary = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      const nn = frames(r.T)
      for (const empty of [true, false]) {
        for (let i = 0; i <= nn; i += 3) {
          const u = i / nn
          const c0 = channels(at(r, u, empty, 0))
          const c1 = channels(at(r, u, empty, 1))
          const c4 = channels(at(r, u, empty, 0.25))
          for (const key of Object.keys(c0)) {
            c0[key]!.forEach((x0, j) => {
              const sec1 = c1[key]![j]! - x0
              // a mover's position holds the pivot compensation P - R P, which is not linear in the secondary turn: its allowance is the interpolation bound 0.094 |P| d^2 of that turn d (radians), nothing else
              const rot = key.endsWith('.pos') ? c1[key.replace('.pos', '.rot')] : undefined
              const turn = rot ? (norm(rot, c0[key.replace('.pos', '.rot')]!) * Math.PI) / 180 : 0
              expect(Math.abs(c4[key]![j]! - x0 - 0.25 * sec1), `${r.id} ${empty} u ${u} ${key}`).toBeLessThanOrEqual(1e-6 + 0.094 * PIV[r.cls]! * turn * turn)
              if (Math.abs(sec1) > 1e-6) secondary++
            })
          }
          // the primary channels: the hand's roll, the magazine's rock, the cover's opening and the box's slide do not depend on shake
          near(at(r, u, empty, 0).support.roll, at(r, u, empty, 1).support.roll, 1e-12)
          near(at(r, u, empty, 0).mag.rot[0], at(r, u, empty, 1).mag.rot[0], r.cls === 'lmg' ? 1e-12 : 1e-12)
          n++
        }
      }
    }
    expect(n).toBeGreaterThan(1500)
    expect(secondary).toBeGreaterThan(1000)
  })

  it("the support hand's speed is under 75 mm per frame (4.5 m per second) at every gun of the ten classes, empty and partial, shake 1 (BL-151, Visibility)", () => {
    let n = 0
    let worst = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      for (const empty of [true, false]) {
        const s = series(r, empty, 1)
        for (let i = 1; i < s.length; i++) {
          worst = Math.max(worst, norm(s[i]!.support.pos, s[i - 1]!.support.pos) * 1000, norm(s[i]!.grip.pos, s[i - 1]!.grip.pos) * 1000)
          n++
        }
      }
    }
    expect(n).toBeGreaterThan(5000)
    expect(worst).toBeLessThanOrEqual(75)
    expect(worst).toBeGreaterThan(60) // the fastest hand (the stamped's rack reach, 70.6 mm) is near the bound: the test sees it
  })

  it('the limits table above is the sampled peak at the shortest gun of each class (within 0.15 above, at least 0.7 of it below for the hand roll, the mover and its turn; the table is rounded up to 0.1)', () => {
    // the largest sampled frame step of the pose at the shortest gun, shake 0 (primary channels); the table is the analytic peak slope rounded up, so the sampled step is at
    // most the table plus 0.15 and is not far under it (a smootherstep sampled at n frames loses 0.67 / n^2 of its peak)
    let n = 0
    for (const cls of LISTED) {
      const r = rowsOf(cls).find((x) => x.T === TMIN[cls])!
      const l = LIMS[cls]!
      let hand = 0
      let hroll = 0
      let mover = 0
      let mrot = 0
      const inst = instants(cls)
      for (const empty of [true, false]) {
        const s = series(r, empty, 0)
        const us = s.map((_, i) => i / (s.length - 1))
        for (let i = 1; i < s.length; i++) {
          if (exempt(us, i - 1, i, inst)) continue
          const a = s[i - 1]!
          const b = s[i]!
          hand = Math.max(hand, norm(b.support.pos, a.support.pos) * 1000, norm(b.grip.pos, a.grip.pos) * 1000)
          hroll = Math.max(hroll, Math.abs(b.support.roll - a.support.roll))
          for (const m of ['mag', 'part', 'part2'] as const) {
            if (!a[m] || !b[m] || a[m]!.visible !== b[m]!.visible) continue
            mover = Math.max(mover, norm(travel(cls, m, b[m]!), travel(cls, m, a[m]!)) * 1000)
            mrot = Math.max(mrot, norm(b[m]!.rot, a[m]!.rot))
          }
        }
      }
      expect(hand, `${cls} hand`).toBeLessThanOrEqual(l[0] + 0.15 + ANT)
      expect(hand, `${cls} hand low`).toBeGreaterThanOrEqual(0.8 * l[0])
      expect(hroll, `${cls} hand roll`).toBeLessThanOrEqual(l[1] + 0.15)
      expect(hroll, `${cls} hand roll low`).toBeGreaterThanOrEqual(0.8 * l[1]) // a faster turn passes no upper bound only if the lower one is tight too (0.8 for the hand, 0.5 for the mover and its turn: rack round 2)
      expect(mover, `${cls} mover`).toBeLessThanOrEqual(l[2] + 0.15 + BUMP + pivot(cls, MAG_PIV[cls] ? "mag" : "") * mrot) // the allowance covers the movers that are not rocking magazines
      expect(mover, `${cls} mover low`).toBeGreaterThanOrEqual(0.5 * l[2])
      expect(mrot, `${cls} mover deg`).toBeLessThanOrEqual(l[3] + 0.15 + 1)
      expect(mrot, `${cls} mover deg low`).toBeGreaterThanOrEqual(0.5 * l[3])
      n++
    }
    expect(n).toBe(10)
  })

})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-151: the spec's own move formula (review B2 S1, S2, S3)
// A rest-to-rest move of amplitude A over D seconds peaks at 1.875 A / D (smootherstep) or 3 A / D (a cubic ease), in every class. The tests below cut the sampled path of each channel
// into its moves at the stops and derive the limit of each move from that move itself, so no limit is copied from the code's own peaks and a 20 mm hitch of ONE mover fails.
type Move = { i0: number; i1: number; A: number; D: number; peak: number; v0: number; v1: number }
const MOVE_DT = 0.001
/** The moves of a path sampled every `MOVE_DT`: the runs between exact holds, cut again where the speed dips under 15 percent of the speed on both sides; `still[i]` marks the step into sample i as no move (a mover shown or hidden). */
function movesOf(path: number[][], still: boolean[]): Move[] {
  const n = path.length
  const d = path.map((p, i) => (i === 0 || still[i] ? 0 : Math.hypot(...p.map((x, j) => x - path[i - 1]![j]!))))
  const out: Move[] = []
  for (let i = 1; i < n; i++) {
    if (d[i]! < 1e-9) continue
    let j = i
    while (j + 1 < n && d[j + 1]! >= 1e-9) j++
    const cuts = [i - 1]
    for (let k = i + 1; k < j; k++) {
      if (d[k]! > d[k - 1]! || d[k]! >= d[k + 1]!) continue
      const l = Math.max(...d.slice(i, k))
      const r = Math.max(...d.slice(k + 1, j + 1))
      if (d[k]! < 0.15 * Math.min(l, r)) cuts.push(k)
    }
    cuts.push(j)
    for (let c = 1; c < cuts.length; c++) {
      const [a, b] = [cuts[c - 1]!, cuts[c]!]
      const seg = d.slice(a + 1, b + 1)
      out.push({ i0: a, i1: b, A: seg.reduce((s, x) => s + x, 0), D: (b - a) * MOVE_DT, peak: Math.max(...seg) / MOVE_DT, v0: d[a + 1]! / MOVE_DT, v1: d[b]! / MOVE_DT })
    }
    i = j
  }
  return out
}
type Chan = { name: string; path: number[][]; still: boolean[]; owner: Channel | null; min: number }
/** Every channel of a reload at 1 ms, shake 0: the gun's three, the hands, and each mover's position and rotation (a step into or out of visibility is no move). */
function chansOf(r: Row, empty: boolean): Chan[] {
  const n = Math.round(r.T / MOVE_DT)
  const ps = Array.from({ length: n + 1 }, (_, i) => at(r, i / n, empty, 0))
  const none = ps.map(() => false)
  const out: Chan[] = [
    { name: 'dip', path: ps.map((p) => [p.gun.dip]), still: none, owner: null, min: 1e-3 },
    { name: 'roll', path: ps.map((p) => [p.gun.roll]), still: none, owner: null, min: 0.1 },
    { name: 'pitch', path: ps.map((p) => [p.gun.pitch]), still: none, owner: null, min: 0.1 },
    { name: 'support', path: ps.map((p) => p.support.pos), still: none, owner: 'support', min: 1e-3 },
    { name: 'support roll', path: ps.map((p) => [p.support.roll]), still: none, owner: 'support', min: 0.1 },
    { name: 'grip', path: ps.map((p) => p.grip.pos), still: none, owner: 'grip', min: 1e-3 },
  ]
  for (const m of ['mag', 'part', 'part2'] as const) {
    if (!ps[0]![m]) continue
    const still = ps.map((p, i) => i > 0 && p[m]!.visible !== ps[i - 1]![m]!.visible)
    out.push({ name: m, path: ps.map((p) => p[m]!.pos), still, owner: m, min: 1e-3 }, { name: `${m} rot`, path: ps.map((p) => p[m]!.rot), still, owner: m, min: 0.1 })
  }
  return out
}
const hasCubic = (e: Ease | Ease[] | undefined): boolean => (Array.isArray(e) ? e : [e]).some((x) => x === 'cubicIn' || x === 'cubicOut')
/** The step of a list that holds u. */
const listStepAt = (list: Step[], u: number): Step => {
  const w = stepWindows(list)
  return list.find((s) => u >= w[s.id]![0] - 1e-9 && u <= w[s.id]![1] + 1e-9)!
}

describe('BL-151: every move obeys the spec formula for its own amplitude and duration (review B2 S1, S2)', () => {
  it('no move of any channel of any gun (17 guns, empty and partial, shake 0) peaks above 1.1 x 1.875 A / D, or 1.1 x 3 A / D where the step table names a cubic ease for that channel: a 20 mm hitch of one mover, or a hand teleport on an impact frame, fails', () => {
    let moves = 0
    let cubic = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      for (const empty of [true, false]) {
        const list = empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial
        const n = Math.round(r.T / MOVE_DT)
        for (const ch of chansOf(r, empty)) {
          for (const m of movesOf(ch.path, ch.still)) {
            if (m.A < ch.min) continue
            const step = listStepAt(list, (m.i0 + m.i1) / 2 / n)
            const cub = ch.owner !== null && hasCubic(step.ease[ch.owner])
            const k = cub ? 3 : 1.875
            expect(m.peak, `${r.id} ${empty ? 'empty' : 'partial'} ${ch.name} u ${(m.i0 / n).toFixed(3)} to ${(m.i1 / n).toFixed(3)}`).toBeLessThanOrEqual((1.1 * k * m.A) / m.D)
            moves++
            if (cub) cubic++
          }
        }
      }
    }
    expect(moves).toBeGreaterThan(900)
    expect(cubic).toBeGreaterThan(40)
  })

  it('every move starts and ends at zero speed (under 8 percent of its peak) except a cubicOut move at its kick instant and a cubicIn move at its impact instant: a linear move, or a move that stops short of its key, fails', () => {
    let moves = 0
    let atKick = 0
    for (const r of ROWS.filter((x) => x.cls !== 'shotgun')) {
      for (const empty of [true, false]) {
        const list = empty ? RELOAD[r.cls].empty : RELOAD[r.cls].partial
        const kicks = list.flatMap((s) => (s.kick ?? []).map((k) => k.at))
        const impacts = list.flatMap((s) => (s.impact ? [s.impact.at] : []))
        const n = Math.round(r.T / MOVE_DT)
        for (const ch of chansOf(r, empty)) {
          for (const m of movesOf(ch.path, ch.still)) {
            if (m.A < ch.min) continue
            const tag = `${r.id} ${empty ? 'empty' : 'partial'} ${ch.name} u ${(m.i0 / n).toFixed(3)} to ${(m.i1 / n).toFixed(3)}`
            const startsOnKick = [...kicks, ...impacts].some((k) => Math.abs(k - m.i0 / n) <= 0.004)
            const endsOnImpact = [...kicks, ...impacts].some((k) => Math.abs(k - m.i1 / n) <= 0.004)
            const appears = ch.still[m.i0] === true // a mover that is shown (or hidden) at speed has no rest to start from (it falls from, or into, the picture's edge)
            const vanishes = ch.still[m.i1 + 1] === true
            if (startsOnKick) atKick++
            else if (!appears) expect(m.v0, `${tag} start`).toBeLessThanOrEqual(0.08 * m.peak)
            if (!endsOnImpact && !vanishes) expect(m.v1, `${tag} end`).toBeLessThanOrEqual(0.08 * m.peak)
            moves++
          }
        }
      }
    }
    expect(moves).toBeGreaterThan(900)
    expect(atKick).toBeGreaterThan(10)
  })

  // anticipation (BL-151, S8, U1): a support-hand move of at least 0.10 m and 0.2 s starts with a dip of 5 mm x sin^2(pi t / 0.1 s) AGAINST the move and ends on its key; no other move has one.
  // The path is cut into moves; a dip leg (at most 5.1 mm, opposite to the leg that follows) and its main leg are one move, fitted to a plain smootherstep between its two rest points
  // (the start and end instants are searched within one sample, 0.1 ms steps) with the term added; the residual is under 0.15 mm, so a 4.5 mm dip, a sine without the square, or a dip on a short move fails.
  // A move in which the hand rides a part (the clip, the magazine, the rocket, the box, the handle) is that part's move, not a hand move of the table, and has no dip.
  // [moves with the dip (each one exact), plain moves, moves in which the hand rides a part], summed over the guns of the class, empty and partial
  const ANT_MOVES: Record<string, [number, number, number]> = {
    // Amended 2026-12-20 (rack on every reload): regenerated for the new route (it was rifle [4, 6, 8], smg [6, 18, 24], marksman [7, 11, 16], stamped [4, 6, 6], pistol [4, 12, 12], heavypistol [2, 6, 6], lmg [12, 105, 6]):
    // Amended 2026-12-20 (rack readability, 5b): rifle [4, 6, 10] to [4, 4, 10] and marksman [6, 14, 20] to [12, 4, 20] (the new hand points)
    // the rack's reach is a short move (under 0.2 s: no dip, plain), the hand rides the part through back, hold and forward, and both starts take the route, so the plain and riding counts grow and two long regrips of the smg, marksman and pistol are gone
    // Amended 2026-12-24 (gun balance, BL-176): the AUG's reload is 3.0 s, was 3.8 s; its long moves shrink, so marksman [12, 4, 20] to [8, 10, 20] (found by running; the other classes hold)
    rifle: [4, 4, 10], smg: [4, 22, 30], marksman: [8, 10, 20], stamped: [4, 8, 8], pistol: [2, 16, 20], heavypistol: [2, 8, 10], sniper: [4, 0, 6], boltsniper: [6, 0, 6], launcher: [6, 0, 4], lmg: [12, 104, 12],
  }
  it('anticipation of every class by the exact term: the dip against each long move of the support hand is 5 mm x sin^2 over its first 0.1 s, no other plain move has one, and the counts per class are pinned', () => {
    const got: Record<string, [number, number, number]> = {}
    for (const cls of LISTED) {
      let withDip = 0
      let plain = 0
      let rides = 0
      for (const r of rowsOf(cls)) {
        for (const empty of [true, false]) {
          const chans = chansOf(r, empty)
          const ch = chans.find((c) => c.name === 'support')!
          const movers = chans.filter((c) => c.name === 'mag' || c.name === 'part' || c.name === 'part2')
          const ms = movesOf(ch.path, ch.still)
          const dir = (m: Move): number[] => ch.path[m.i1]!.map((x, j) => x - ch.path[m.i0]![j]!)
          for (let k = 0; k < ms.length; k++) {
            const m = ms[k]!
            const next = ms[k + 1]
            const pair = next !== undefined && next.i0 === m.i1 && m.A <= 0.0051 && dir(m).reduce((s, x, j) => s + x * dir(next)[j]!, 0) < 0
            const [a, b] = pair ? [m.i0, next!.i1] : [m.i0, m.i1]
            if (pair) k++
            const [p0, p1] = [ch.path[a]!, ch.path[b]!]
            const d = norm(p1, p0)
            if (d < 0.01) continue // a small regrip: not a move of the table
            const tag = `${r.id} ${empty ? 'empty' : 'partial'} u ${(a / (r.T * 1000)).toFixed(3)}`
            // the hand keeps one offset (within 1 mm) from a mover on 95 percent of the samples of the move
            const rideOf = (c: Chan): number => Array.from({ length: b - a + 1 }, (_, i) => norm(ch.path[a + i]!.map((x, j) => x - c.path[a + i]![j]!), ch.path[a]!.map((x, j) => x - c.path[a]![j]!))).filter((e) => e < 0.001).length / (b - a + 1)
            if (!pair && movers.some((c) => rideOf(c) >= 0.95)) {
              rides++ // the hand keeps one offset from a mover all through the move
              continue
            }
            const unit = p1.map((x, j) => (x - p0[j]!) / d)
            let best = { plain: Infinity, ant: Infinity }
            for (let da = -10; da <= 10; da++) {
              for (let db = -10; db <= 10; db++) {
                const [t0, t1] = [a + da / 10, b + db / 10]
                let ePlain = 0
                let eAnt = 0
                for (let i = a; i <= b; i++) {
                  const t = Math.min(1, Math.max(0, (i - t0) / (t1 - t0)))
                  const sec = (i - t0) * MOVE_DT
                  const dip = sec > 0 && sec < 0.1 ? 0.005 * Math.sin((Math.PI * sec) / 0.1) ** 2 : 0
                  for (let j = 0; j < 3; j++) {
                    const base = p0[j]! + (p1[j]! - p0[j]!) * smootherstep(t)
                    ePlain = Math.max(ePlain, Math.abs(ch.path[i]![j]! - base))
                    eAnt = Math.max(eAnt, Math.abs(ch.path[i]![j]! - (base - dip * unit[j]!)))
                  }
                }
                best = { plain: Math.min(best.plain, ePlain), ant: Math.min(best.ant, eAnt) }
              }
            }
            const long = d >= 0.1 && (b - a) * MOVE_DT >= 0.2
            if (pair) {
              expect(long, `${tag}: a move with a dip is a long one`).toBe(true)
              expect(best.ant, `${tag}: the dip is 5 mm x sin^2`).toBeLessThan(0.00015)
              withDip++
            } else if (best.plain < 0.00015) {
              expect(long, `${tag}: a long plain move has a dip`).toBe(false)
              plain++
            }
          }
        }
      }
      got[cls] = [withDip, plain, rides]
    }
    expect(got).toEqual(ANT_MOVES)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-152

// the lmg's support hand keys (BL-152; `v` is a variant flag no key uses any more since the rack is on both starts)
/** The lmg hand's largest step at the Hailstone, sampled at 1/60 s (BL-152 said 50.0, the first keys' analytic peak 1.875 x 0.12 m / 4.5 frames, 47.5 sampled) and its analytic peak with the tuned keys. */
const LMG_HAND = 59.5
const LMG_ANALYTIC = 62.5
const LMG_KEYS: { u: number; p: number[]; roll: number; v?: 'empty' | 'partial' }[] = [
  { u: 0, p: [-0.05, -0.04, -0.44], roll: 0 },
  { u: 0.04, p: [-0.12, 0.09, -0.34], roll: -15 },
  { u: 0.07, p: [-0.01, 0.105, -0.25], roll: -25 }, // Amended 2026-12-20 (rack readability, 5b): 15 mm higher, over the new T-bar behind the cover (it was y 0.09)
  { u: 0.15, p: [-0.01, 0.125, -0.25], roll: -25 }, // (it was y 0.11)
  { u: 0.18, p: [0.05, 0.09, -0.27], roll: -25 }, // (it was y 0.075)
  { u: 0.21, p: [-0.05, 0.095, -0.275], roll: -25 }, // (it was y 0.08, z -0.25)
  { u: 0.2193, p: [-0.09, 0.07, -0.27], roll: -10 },
  { u: 0.24, p: [-0.09, -0.03, -0.28], roll: 8 },
  { u: 0.26, p: [-0.102, -0.0635, -0.3], roll: 40 },
  { u: 0.28, p: [-0.102, -0.0735, -0.3], roll: 40 },
  { u: 0.31, p: [-0.202, -0.0785, -0.27], roll: 40 },
  { u: 0.35, p: [-0.17, -0.165, -0.27], roll: 40 },
  { u: 0.4, p: [-0.052, -0.1985, -0.27], roll: 40 },
  { u: 0.565, p: [-0.102, -0.0635, -0.3], roll: 40 },
  { u: 0.57, p: [-0.102, -0.0635, -0.3], roll: 40 },
  { u: 0.594, p: [-0.09, -0.2, -0.3], roll: 25 },
  { u: 0.619, p: [0.06, -0.2, -0.3], roll: 15 },
  { u: 0.644, p: [0.11, -0.06, -0.29], roll: 10 },
  { u: 0.68, p: [0.07, 0.09, -0.27], roll: -25 },
  { u: 0.7, p: [0.09, 0.09, -0.24], roll: -25 },
  { u: 0.79, p: [0.09, 0.09, -0.24], roll: -25 },
  { u: 0.8, p: [0.09, 0.09, -0.24], roll: -25 },
  // Amended 2026-12-20 (rack on every reload): ONE row at 0.86 (the partial variant's tap row is deleted), the handle travels 0.09 m (rack readability, 5b: the T-bar rests at z -0.142, so z -0.052) and is held to 0.875
  { u: 0.83, p: [0.075, 0.06, -0.142], roll: 0 },
  { u: 0.86, p: [0.075, 0.06, -0.052], roll: 0 },
  { u: 0.875, p: [0.075, 0.06, -0.052], roll: 0 },
  { u: 0.905, p: [0.075, 0.06, -0.142], roll: 0 },
  { u: 0.92, p: [0.085, 0.1, -0.22], roll: 0 },
  { u: 0.96, p: [-0.07, 0.1, -0.33], roll: 0 },
  { u: 1, p: [-0.05, -0.04, -0.44], roll: 0 },
]
/** A move between two keys that is a plain smoother (not the hand riding the box or the handle). */
const inFollow = (u0: number, u1: number): boolean => (u0 >= 0.26 && u1 <= 0.31) || (u0 >= 0.4 && u1 <= 0.565) || (u0 >= 0.83 && u1 <= 0.905 && u0 !== 0.905)

describe('BL-152: the machine guns', () => {
  const LMG = rowsOf('lmg')
  const H = LMG.find((r) => r.id === 'hailstone')!
  const angle = (r: Row, u: number, shake = 1): number => -at(r, u, true, shake).part!.rot[0]

  it("the lmg's ten steps have the lens .07 .08 .09 .11 .10 .12 .13 .10 .12 .08, add to 1.00, and at 4.2 s, 3.0 s and 5.7 s give the seconds of the table (within 0.005 s)", () => {
    const lens = [0.07, 0.08, 0.09, 0.11, 0.1, 0.12, 0.13, 0.1, 0.12, 0.08]
    expect(RELOAD.lmg.empty.map((s) => s.len)).toEqual(lens)
    near(lens.reduce((a, b) => a + b, 0), 1, 1e-12)
    const secs: Record<string, number[]> = {
      gannet: [0.29, 0.34, 0.38, 0.46, 0.42, 0.5, 0.55, 0.42, 0.5, 0.34], hailstone: [0.21, 0.24, 0.27, 0.33, 0.3, 0.36, 0.39, 0.3, 0.36, 0.24], m249: [0.4, 0.46, 0.51, 0.63, 0.57, 0.68, 0.74, 0.57, 0.68, 0.46],
    }
    for (const r of LMG) lens.forEach((l, i) => near(l * r.T, secs[r.id]![i]!, 0.005))
    expect(LMG.length).toBe(3)
  })

  it('lmg: the cover angle is 0 at u 0 and u 1 and before 0.09, reaches 68 degrees within 0.1 degree at u 0.15 and is monotone non-decreasing from u 0.09 to 0.15, is 65 degrees (within 0.5) at 0.04 s after 0.15 and 68 again at 0.08 s after it, closes monotone from u 0.72 to 0.79 and is 0 at 0.79 within 0.1 degree', () => {
    for (const r of LMG) {
      near(angle(r, 0), 0, 1e-9)
      near(angle(r, 1), 0, 1e-9)
      near(angle(r, 0.089), 0, 1e-9)
      near(angle(r, 0.15), 68, 0.1)
      let prev = angle(r, 0.09)
      for (let u = 0.09; u <= 0.15 + 1e-9; u += 0.0005) {
        expect(angle(r, u)).toBeGreaterThanOrEqual(prev - 1e-9)
        prev = angle(r, u)
      }
      near(angle(r, 0.15 + 0.04 / r.T), 65, 0.5)
      near(angle(r, 0.15 + 0.08 / r.T), 68, 0.1)
      prev = angle(r, 0.72)
      for (let u = 0.72; u <= 0.79 + 1e-9; u += 0.0005) {
        expect(angle(r, u)).toBeLessThanOrEqual(prev + 1e-9)
        prev = angle(r, u)
      }
      near(angle(r, 0.79), 0, 0.1)
      // the rebound after the slam is 1 mm at the rear edge (0.44 degree at the plate's 0.13 m)
      expect(angle(r, 0.79 + 0.02 / r.T)).toBeGreaterThan(0.4)
      near(angle(r, 0.81), 0, 1e-9)
    }
    expect(LMG.length).toBe(3)
  })

  it('lmg: the box is at B0 at u 0 and u 1, hidden from u 0.34 to u 0.40 (visible from 0.40 at B0 + (0.05, -0.135, +0.03), below the picture edge), is within 1.4 mm of B0 at u 0.543 (within 0.01) and within 0.1 mm of it at 0.557 (within 0.01), the swing is 0 from u 0.80 and continuous at 0.70 (no jump larger than the frame limit)', () => {
    for (const r of LMG) {
      for (const empty of [true, false]) {
        for (const u of [0, 1]) expect(norm(boxCentre(at(r, u, empty)), LMG_PARTS.box.centre)).toBeLessThan(1e-9)
        for (const u of [0.34, 0.37, 0.399]) expect(at(r, u, empty).mag.visible, `${r.id} ${u}`).toBe(false)
        for (const u of [0.339, 0.4, 0.45, 0.6]) expect(at(r, u, empty).mag.visible, `${r.id} ${u}`).toBe(true)
        near(norm(boxCentre(at(r, 0.45, empty)), add(LMG_PARTS.box.centre, [0.05, -0.135, 0.03])), 0, 1e-9)
        near(at(r, 0.45, empty).mag.rot[0], 4, 1e-9)
        const off = (u: number): number => norm(boxCentre(at(r, u, empty, 0)), LMG_PARTS.box.centre)
        expect(off(0.543)).toBeLessThan(0.0014 + 0.0001)
        expect(off(0.543)).toBeGreaterThan(0.0014 - 0.0005)
        expect(off(0.557)).toBeLessThan(0.0001 + 0.0001)
        // the swing: rot[2] is the roll and zero from u 0.80
        for (const u of [0.8, 0.85, 0.95]) near(at(r, u, empty).mag.rot[2], 0, 1e-12)
        const a = at(r, 0.7 - 1 / frames(r.T) / 2, empty).mag.rot[2]
        const b = at(r, 0.7 + 1 / frames(r.T) / 2, empty).mag.rot[2]
        expect(Math.abs(a - b)).toBeLessThan(1.5)
      }
    }
    expect(LMG.length).toBe(3)
  })

  it('lmg: the cocking handle moves back 0.09 m (within 10 percent) at u 0.86, stays within 1 mm of the rear stop to u 0.875, and is forward again at u 0.905, in an empty and in a partial reload', () => {
    // Amended 2026-12-20 (rack on every reload): it was 0.045 m, held to 0.88, and on a partial start it did not move
    for (const r of LMG) {
      for (const empty of [true, false]) {
        near(at(r, 0.86, empty, 0).part2!.pos[2], 0.09, 0.009)
        for (let u = 0.86; u <= 0.875 + 1e-9; u += 0.0005) near(at(r, u, empty, 0).part2!.pos[2], at(r, 0.86, empty, 0).part2!.pos[2], 0.001)
        near(at(r, 0.905, empty, 0).part2!.pos[2], 0, 1e-12)
        near(at(r, 0.83, empty, 0).part2!.pos[2], 0, 1e-12)
      }
    }
    expect(LMG.length).toBe(3)
  })

  it('lmg: the weight bumps are in the gun channel: at u 0.26 the gun rises 4 mm over 0.15 s (within 0.5 mm), the 5 mm seat term peaks within 0.5 mm of its formula at its peak instant (0.06 s after u 0.565) and is exactly 0 from u 0.92, and the settle term is -3 mm at u 0.96, each term read as the bump term and scaled by shake', () => {
    for (const r of LMG) {
      near(lmgDipTerms(0.26 + 0.15 / r.T, r.T).rise, -0.004, 0.0005)
      near(lmgDipTerms(0.4, r.T).rise, -0.004, 1e-12)
      near(lmgDipTerms(0.565 + 0.15 / r.T, r.T).rise, 0, 0.0005)
      const peakU = 0.565 + 0.06 / r.T
      near(lmgDipTerms(peakU, r.T).seat, 0.005 * (1 - smootherstep((peakU - 0.8) / 0.12)), 0.0005)
      near(lmgDipTerms(peakU, r.T).seat, 0.005, 0.0005)
      for (const u of [0.92, 0.95, 1]) expect(lmgDipTerms(u, r.T).seat).toBe(0)
      near(lmgDipTerms(0.96, r.T).settle, -0.003, 1e-12)
      // the pose reads the terms and scales them by shake
      for (const u of [0.3, 0.57, 0.62, 0.96]) {
        const g0 = at(r, u, true, 0).gun.dip
        const t = lmgDipTerms(u, r.T)
        near(at(r, u, true, 1).gun.dip - g0, t.rise + t.seat + t.settle, 1e-12)
        near(at(r, u, true, 0.25).gun.dip - g0, 0.25 * (t.rise + t.seat + t.settle), 1e-12)
      }
    }
    expect(LMG.length).toBe(3)
  })

  it("lmg: the support hand's key positions equal the table at every key u (within 1 mm), the hand equals the box position plus c within 2 mm over u 0.26 to 0.31 and 0.40 to 0.565, the glove centre is at y 0.09 or higher whenever the glove box overlaps the plate's x-z footprint with the cover angle below 10 degrees, the glove centre is outside the box's volume outside the windows where the hand holds it, and its largest step is at most 59.5 mm per frame (within 0.15) at the Hailstone", () => {
    let keys = 0
    for (const r of LMG) {
      for (const empty of [true, false]) {
        for (const k of LMG_KEYS.filter((x) => !x.v || x.v === (empty ? 'empty' : 'partial'))) {
          const p = at(r, k.u, empty, 1)
          // a key is the end of a move: compare just before a duplicated u (0.86 has two variants, never in one list)
          expect(norm(abs3(p, 'lmg'), k.p), `${r.id} key ${k.u}`).toBeLessThan(0.001)
          near(p.support.roll, k.roll, 0.5)
          keys++
        }
        // the hand rides the box
        const c = [-0.105, 0.03, 0]
        for (const [a, b] of [[0.26, 0.31], [0.4, 0.565]]) {
          for (let u = a; u <= b + 1e-9; u += 0.002) {
            const p = at(r, u, empty, 1)
            expect(norm(abs3(p, 'lmg'), boxCentre(p).map((x, j) => x + c[j]!)), `${r.id} ${u}`).toBeLessThan(0.002)
          }
        }
        // plate clearance, by footprint, between the keys too (400 samples)
        const pl = LMG_PARTS.plate
        const g = LMG_PARTS.glove
        let overlap = 0
        for (let i = 0; i <= 400; i++) {
          const u = i / 400
          const p = at(r, u, empty, 0)
          const h = abs3(p, 'lmg')
          const overlaps = h[0]! + g.half > pl.x[0] && h[0]! - g.half < pl.x[1] && h[2]! + g.half > pl.z[0] && h[2]! - g.half < pl.z[1]
          if (overlaps && -p.part!.rot[0] < 10) {
            expect(h[1]!, `${r.id} ${empty} plate u ${u}`).toBeGreaterThanOrEqual(g.overPlateY - 1e-9)
            overlap++
          }
        }
        expect(overlap).toBeGreaterThan(20)
        // the glove centre is outside the box's volume, except where the hand holds the box (0.26 to 0.565) and at the very start of the hold
        const bs = LMG_PARTS.box.size
        for (let i = 0; i <= 400; i++) {
          const u = i / 400
          if (u >= 0.25 && u <= 0.58) continue
          const p = at(r, u, empty, 0)
          const h = abs3(p, 'lmg')
          const bx = boxCentre(p)
          const inside = p.mag.visible && [0, 1, 2].every((j) => Math.abs(h[j]! - bx[j]!) < bs[j]! / 2)
          expect(inside, `${r.id} ${empty} box u ${u}`).toBe(false)
        }
      }
    }
    expect(keys).toBe(3 * (LMG_KEYS.filter((k) => k.v !== 'partial').length + LMG_KEYS.filter((k) => k.v !== 'empty').length))
    let worst = 0
    for (const empty of [true, false]) {
      const s = series(H, empty, 0)
      const us = s.map((_, i) => i / (s.length - 1))
      for (let i = 1; i < s.length; i++) {
        if (exempt(us, i - 1, i, instants('lmg'))) continue
        worst = Math.max(worst, norm(s[i]!.support.pos, s[i - 1]!.support.pos) * 1000)
      }
    }
    expect(worst, 'hailstone largest hand step').toBeLessThanOrEqual(LMG_HAND + 0.15)
    // the analytic peak step (1.875 x distance / frames) of the plain moves between the keys is 50.0 mm; sampled at 1/60 s it is a little less
    const ek = LMG_KEYS.filter((k) => k.v !== 'partial')
    let analytic = 0
    for (let i = 1; i < ek.length; i++) {
      if (inFollow(ek[i - 1]!.u, ek[i]!.u) || ek[i]!.u === ek[i - 1]!.u) continue
      analytic = Math.max(analytic, (1.875 * norm(ek[i - 1]!.p, ek[i]!.p) * 1000) / ((ek[i]!.u - ek[i - 1]!.u) * H.T * 60))
    }
    near(analytic, LMG_ANALYTIC, 0.15)
    expect(worst).toBeGreaterThan(0.9 * LMG_HAND)
  })

  it("the lmg's peak dip (0.065 m) is the largest of the 11 classes, its longest step is 0.74 s at the M249 (within 0.01 s), and no lmg step is shorter than 0.21 s at the Hailstone", () => {
    const peak = Math.max(...series(H, true, 0).map((p) => p.gun.dip))
    near(peak, 0.065, 0.00065)
    for (const cls of LISTED.filter((c) => c !== 'lmg')) expect(peak).toBeGreaterThan(gunRow(cls).dip)
    const m249 = LMG.find((r) => r.id === 'm249')!
    near(Math.max(...RELOAD.lmg.empty.map((s) => s.len * m249.T)), 0.74, 0.01)
    for (const s of RELOAD.lmg.empty) expect(s.len * H.T).toBeGreaterThanOrEqual(0.21 - 1e-9)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-153

const HIT: Record<string, number> = {
  cloth: 0.04, mag_release: 0, mag_out: 0.03, mag_drop: 0.002, mag_hook: 0, mag_in: 0.002, mag_seat: 0.001, rack_back: 0.06, rack_fwd: 0.002, slide_fwd: 0.001, bolt_lift: 0.002,
  bolt_back: 0.12, bolt_fwd: 0.002, bolt_lock: 0, round_in: 0, shell_pick: 0.002, shell_in: 0, cover_latch: 0, cover_open: 0.07, cover_slam: 0.001, belt_rattle: 0, box_release: 0,
  box_drop: 0.002, box_seat: 0.002, link_seat: 0, rocket_slide: 0.15, rocket_seat: 0.002, hammer_cock: 0,
}
const LOUD_KINDS = ['mag_drop', 'mag_in', 'rack_back', 'rack_fwd', 'slide_fwd', 'bolt_back', 'bolt_fwd', 'rocket_seat', 'cover_open', 'box_drop', 'box_seat', 'cover_slam', 'shell_in']
const COUNTS: Record<string, [number, number]> = {
  // Amended 2026-12-20 (rack on every reload), RK5, D1, D2: rack cues on both starts, the pistols' rack_back, the boltsniper's bolt cues on both starts; it was 11/8, 10/7, 11/8, 11/8, 9/7, 9/7, boltsniper 12/7, lmg 14/13
  rifle: [11, 10], smg: [10, 9], marksman: [11, 10], stamped: [11, 10], pistol: [10, 9], heavypistol: [10, 9], sniper: [8, 8], boltsniper: [12, 11], launcher: [6, 6], lmg: [14, 14],
}

/** The u of the pose instant that is a cue's contact (BL-153 table), measured on the pose function itself (shake 0 unless the instant is a bump). */
function contactOf(cls: GunClass, empty: boolean, kind: string, nth: number): number {
  const P = (u: number): ReloadPose => reloadPose(cls, u, 3, empty, 0)
  const Ps = (u: number): ReloadPose => reloadPose(cls, u, 3, empty, 1)
  const shown = (): number => firstU((u) => P(u).mag.visible === false) // the exit's end (hidden)
  const back = (): number => firstU((u) => P(u).mag.visible === true, shown())
  const magRock = (): boolean => cls === 'rifle' || cls === 'marksman' || cls === 'stamped'
  switch (kind) {
    case 'mag_release': {
      const a = firstU((u) => P(u).mag.pos[1] < -1e-9)
      return (a + firstU((u) => P(u).mag.pos[1] <= -0.005 + 1e-9)) / 2
    }
    case 'mag_out': {
      const u0 = firstU((u) => P(u).mag.pos[1] <= -0.005 + 1e-9)
      const p0 = P(u0).mag.pos
      return firstU((u) => norm(P(u).mag.pos, p0) >= 0.005, u0)
    }
    case 'mag_drop': return shown() + 0.01
    case 'mag_hook': return firstU((u) => P(u).mag.rot[0] < (cls === 'stamped' ? 25 : 14) - 1e-9, back())
    case 'mag_in': return magRock() ? firstU((u) => P(u).mag.rot[0] <= 1, back()) : firstU((u) => norm(P(u).mag.pos, [0, 0, 0]) <= 0.002, back())
    case 'mag_seat': {
      const from = magRock() ? firstU((u) => P(u).mag.rot[0] <= 1e-9, back()) : firstU((u) => norm(P(u).mag.pos, [0, 0, 0]) <= 0.002, back())
      const bump = (u: number): number => Ps(u).mag.pos[1] - P(u).mag.pos[1]
      const a = firstU((u) => bump(u) < -1e-9, from)
      const b = firstU((u) => bump(u) > -1e-9, a)
      return (a + b) / 2
    }
    case 'rack_back': {
      const part = (u: number): number => (cls === 'lmg' ? P(u).part2!.pos[2] : P(u).part!.pos[2])
      const mx = Math.max(...Array.from({ length: 2001 }, (_, i) => part(i / 2000)))
      return firstU((u) => part(u) >= mx - 1e-9)
    }
    case 'rack_fwd': {
      const part = (u: number): number => (cls === 'lmg' ? P(u).part2!.pos[2] : P(u).part!.pos[2])
      const mx = Math.max(...Array.from({ length: 2001 }, (_, i) => part(i / 2000)))
      return firstU((u) => part(u) <= 1e-9, firstU((u) => part(u) >= mx - 1e-9))
    }
    case 'slide_fwd': {
      // the slide is forward again (the impact), Amended 2026-12-20 (rack on every reload): the slide is the part mover now, so it is the same instant as rack_fwd
      const part = (u: number): number => P(u).part!.pos[2]
      const mx = Math.max(...Array.from({ length: 2001 }, (_, i) => part(i / 2000)))
      return firstU((u) => part(u) <= 1e-9, firstU((u) => part(u) >= mx - 1e-9))
    }
    case 'bolt_lift': return firstU((u) => P(u).part!.rot[2] >= 10)
    case 'bolt_back': {
      const mx = Math.max(...Array.from({ length: 2001 }, (_, i) => P(i / 2000).part!.pos[2]))
      return firstU((u) => P(u).part!.pos[2] >= mx - 1e-9)
    }
    case 'bolt_fwd': {
      const mx = Math.max(...Array.from({ length: 2001 }, (_, i) => P(i / 2000).part!.pos[2]))
      return firstU((u) => P(u).part!.pos[2] <= 1e-9, firstU((u) => P(u).part!.pos[2] >= mx - 1e-9))
    }
    case 'bolt_lock': {
      const up = firstU((u) => P(u).part!.rot[2] >= 10)
      const top = firstU((u) => P(u).part!.rot[2] >= (cls === 'sniper' ? 40 : 60) - 1e-9, up)
      return firstU((u) => P(u).part!.rot[2] <= 1e-9, top)
    }
    case 'round_in': return firstU((u) => P(u).mag.visible && P(u).mag.pos[1] < 0.03 - 1e-9 && P(u).mag.pos[1] > 0.0 && u > 0.37)
    case 'cover_latch': return firstU((u) => P(u).part!.rot[0] < -1e-9)
    case 'cover_open': return firstU((u) => -P(u).part!.rot[0] >= 68 - 1e-6)
    case 'cover_slam': return firstU((u) => P(u).part!.rot[0] >= -1e-9, 0.72)
    case 'belt_rattle': return nth === 0 ? 0.18 : 0.6
    case 'box_release': return firstU((u) => P(u).mag.pos[1] < -1e-9)
    case 'box_drop': return firstU((u) => P(u).mag.visible === false) + 0.005
    case 'box_seat': return firstU((u) => P(u).mag.visible && norm(P(u).mag.pos, [0, 0, 0]) <= 1e-4, 0.46)
    case 'link_seat': return 0.68
    case 'rocket_slide': return firstU((u) => P(u).mag.visible && P(u).mag.pos[2] >= -0.84 + 0.005, 0.5)
    case 'rocket_seat': return firstU((u) => P(u).mag.visible && P(u).mag.pos[2] >= -0.7 - 1e-9, 0.5)
    case 'hammer_cock': {
      const a = firstU((u) => P(u).grip.pos[2] > 1e-9)
      return (a + firstU((u) => P(u).grip.pos[2] < 1e-9, a + 0.001)) / 2
    }
    default: throw new Error(kind)
  }
}

describe('BL-153: the cue lists', () => {
  it("every class's cue list is sorted by at, every cue names a step of its class's list and its at lies inside that step's window (ends inclusive), and the counts are the table above (the lmg's list has 14 cues in an empty and in a partial reload; the Kestrel's 11 and 10)", () => {
    let n = 0
    for (const cls of LISTED) {
      for (const empty of [true, false]) {
        const cues = cuesFor(cls, empty)
        expect(cues.length, `${cls} ${empty}`).toBe(COUNTS[cls]![empty ? 0 : 1])
        const w = stepWindows(empty ? RELOAD[cls].empty : RELOAD[cls].partial)
        cues.forEach((q, i) => {
          if (i > 0) expect(q.at).toBeGreaterThanOrEqual(cues[i - 1]!.at)
          expect(w[q.step], `${cls} ${q.kind} step`).toBeDefined()
          expect(q.at >= w[q.step]![0] - 1e-9 && q.at <= w[q.step]![1] + 1e-9, `${cls} ${q.kind} ${q.at} in ${q.step}`).toBe(true)
          n++
        })
      }
    }
    expect(n).toBe(Object.values(COUNTS).reduce((s, c) => s + c[0] + c[1], 0))
    expect(cuesFor('lmg', true).length).toBe(14)
    expect(cuesFor('lmg', false).length).toBe(14)
    expect(cuesFor('rifle', true).length).toBe(11)
    expect(cuesFor('rifle', false).length).toBe(10)
    expect(cuesFor('shotgun', true)).toEqual([])
    expect(cuesFor('shotgun', false)).toEqual([])
  })

  it("the empty-only cues (mag_drop only; the boltsniper's bolt cues are in both lists, D1) are absent from a partial list; rack_back and rack_fwd (slide_fwd for the pistols) are in BOTH lists of the rifle, smg, marksman, stamped, pistol, heavypistol and lmg and carry no empty flag; the lmg's partial list has no link_seat at 0.86; the pistol's partial list has mag_out, rack_back and slide_fwd but no mag_drop", () => {
    // Amended 2026-12-20 (rack on every reload), RK5: the old test listed the rack cues, the slide cue and the bolt cues as empty-only and gave the lmg's partial list a link_seat at 0.86 in place of the rack
    let n = 0
    for (const cls of LISTED) {
      for (const q of cuesFor(cls, false)) {
        expect(q.kind === 'mag_drop', `${cls} ${q.kind}`).toBe(false)
        n++
      }
      for (const q of [...cuesFor(cls, true), ...cuesFor(cls, false)]) expect(q.empty === true, `${cls} ${q.kind}`).toBe(q.kind === 'mag_drop')
    }
    expect(n).toBeGreaterThan(80)
    const RACK: Record<string, [string, string]> = {
      rifle: ['rack_back', 'rack_fwd'], smg: ['rack_back', 'rack_fwd'], marksman: ['rack_back', 'rack_fwd'], stamped: ['rack_back', 'rack_fwd'], lmg: ['rack_back', 'rack_fwd'],
      pistol: ['rack_back', 'slide_fwd'], heavypistol: ['rack_back', 'slide_fwd'],
    }
    for (const [cls, kinds] of Object.entries(RACK)) {
      for (const empty of [true, false]) {
        const got = cuesFor(cls as GunClass, empty)
        for (const k of kinds) expect(got.filter((q) => q.kind === k).length, `${cls} ${empty} ${k}`).toBe(1)
        expect(got.some((q) => q.partial === true)).toBe(false)
      }
    }
    expect(cuesFor('lmg', false).some((q) => q.kind === 'link_seat' && q.at === 0.86)).toBe(false)
    expect(cuesFor('lmg', true).some((q) => q.kind === 'link_seat' && q.at === 0.86)).toBe(false)
    expect(cuesFor('lmg', false).filter((q) => q.kind === 'link_seat').map((q) => q.at)).toEqual([0.68])
    for (const cls of ['pistol', 'heavypistol'] as const) {
      expect(cuesFor(cls, false).some((q) => q.kind === 'mag_out')).toBe(true)
      expect(cuesFor(cls, false).some((q) => q.kind === 'mag_drop')).toBe(false)
      expect(cuesFor(cls, true).some((q) => q.kind === 'mag_drop')).toBe(true)
    }
    expect(cuesFor('boltsniper', false).some((q) => q.kind === 'mag_drop')).toBe(false)
    for (const k of ['bolt_lift', 'bolt_back', 'bolt_fwd', 'bolt_lock']) expect(cuesFor('boltsniper', false).some((q) => q.kind === k), k).toBe(true)
  })

  it('for each contact cue, at + hit / T is within 0.04 s of the pose instant of the table above at every gun of the class (the 16 guns of the ten classes that have a list), empty and partial (the boltsniper partial list against the same windows as the empty one; the pistols\' rack_back and slide_fwd against the slide\'s rear stop and its impact; the contacts of belt_rattle and link_seat are the table\'s own instants, not a pose instant)', () => {
    let guns = 0
    let checks = 0
    let worst = 0
    for (const cls of LISTED) {
      const rows = rowsOf(cls)
      guns += rows.length
      for (const empty of [true, false]) {
        const seen: Record<string, number> = {}
        for (const q of cuesFor(cls, empty)) {
          if (q.kind === 'cloth') continue
          const nth = (seen[q.kind] = (seen[q.kind] ?? -1) + 1)
          const contact = contactOf(cls, empty, q.kind, nth)
          expect(Number.isNaN(contact), `${cls} ${empty} ${q.kind}`).toBe(false)
          for (const r of rows) {
            const err = Math.abs((q.at + HIT[q.kind]! / r.T - contact) * r.T)
            worst = Math.max(worst, err)
            expect(err, `${r.id} ${empty ? 'empty' : 'partial'} ${q.kind}`).toBeLessThanOrEqual(0.04 + 1e-9)
            checks++
          }
        }
      }
    }
    expect(guns).toBe(16)
    expect(checks).toBeGreaterThan(150)
    expect(worst).toBeGreaterThan(0)
  })

  it('BL-169: the contact budget: the largest contact error of the BL-153 test over the 16 guns that have a list, both starts, plus the timing bound 0.006 s, is at most 0.04 s', () => {
    // the BL-153 test above is unchanged (its tolerance is 0.04 s); this one adds the +-6 ms timing draw of BL-169 to the same worst error (the hit of every recipe is unchanged)
    let worst = 0
    for (const cls of LISTED) {
      const rows = rowsOf(cls)
      for (const empty of [true, false]) {
        const seen: Record<string, number> = {}
        for (const q of cuesFor(cls, empty)) {
          if (q.kind === 'cloth') continue
          const nth = (seen[q.kind] = (seen[q.kind] ?? -1) + 1)
          const contact = contactOf(cls, empty, q.kind, nth)
          for (const r of rows) worst = Math.max(worst, Math.abs((q.at + HIT[q.kind]! / r.T - contact) * r.T))
        }
      }
    }
    expect(VARIATION.timing).toBe(0.006)
    expect(worst, 'the largest contact error of the table (0.0265 s)').toBeGreaterThan(0.02)
    expect(worst + VARIATION.timing).toBeLessThanOrEqual(0.04 + 1e-9)
  })

  it('every cue kind named in a list is one of the 28 kinds, and every loud flag is on the kinds listed in BL-157', () => {
    const kinds = new Set<string>()
    let n = 0
    for (const cls of LISTED) {
      for (const empty of [true, false]) {
        for (const q of cuesFor(cls, empty)) {
          kinds.add(q.kind)
          expect(Object.keys(HIT).includes(q.kind), q.kind).toBe(true)
          expect(q.loud === true, `${cls} ${q.kind}`).toBe(LOUD_KINDS.includes(q.kind))
          n++
        }
      }
    }
    for (const q of [...shellCues(0), ...shellCues(5)]) {
      kinds.add(q.kind)
      expect(q.loud === true).toBe(LOUD_KINDS.includes(q.kind))
    }
    expect(n).toBeGreaterThan(150)
    expect(kinds.size).toBe(28)
    expect(Object.keys(HIT).length).toBe(28)
  })

  it('every non-pellet reload has at least one loud cue in both variants', () => {
    let n = 0
    for (const cls of LISTED) {
      for (const empty of [true, false]) {
        expect(cuesFor(cls, empty).some((q) => q.loud), `${cls} ${empty}`).toBe(true)
        n++
      }
    }
    expect(n).toBe(20)
    expect(shellCues(0).some((q) => q.loud)).toBe(true)
  })

  // the cue lists of reload.md (BL-153), typed here from the spec so that a change of any `at`, `step`, `gain` or loud flag of the code fails: `at kind[*] (step) [gain g] [E|P]`, E empty only, P partial only
  const SPEC_CUES: Record<string, string> = {
    rifle: '.02 cloth (present); .13 mag_release (release_pull); .165 mag_out (release_pull); .28 mag_drop* (release_pull) E; .335 cloth (fetch); .56 mag_hook (insert); .605 mag_in* (insert); .65 mag_seat (seat); .755 rack_back* (rack); .845 rack_fwd* (rack); .97 cloth (settle) gain 0.5',
    smg: '.02 cloth (present); .125 mag_release (release_pull); .155 mag_out (release_pull); .26 mag_drop* (release_pull) E; .31 cloth (fetch); .575 mag_in* (insert); .64 mag_seat (seat); .755 rack_back* (rack); .865 rack_fwd* (rack); .97 cloth (settle) gain 0.5',
    marksman: '.02 cloth (present); .115 mag_release (release_pull); .15 mag_out (release_pull); .25 mag_drop* (release_pull) E; .305 cloth (fetch); .535 mag_hook (insert); .585 mag_in* (insert); .63 mag_seat (seat); .735 rack_back* (rack); .81 rack_fwd* (rack); .97 cloth (settle) gain 0.5',
    stamped: '.02 cloth (present); .11 mag_release (release_rock_out); .145 mag_out (release_rock_out); .26 mag_drop* (release_rock_out) E; .315 cloth (fetch); .50 mag_hook (hook); .60 mag_in* (rock); .65 mag_seat (seat); .755 rack_back* (rack); .835 rack_fwd* (rack); .97 cloth (settle) gain 0.5',
    pistol: '.02 cloth (present); .14 mag_release (release); .185 mag_out (eject); .275 mag_drop* (eject) E; .32 cloth (fetch); .565 mag_in* (insert); .60 mag_seat (insert); .715 rack_back* (slide); .85 slide_fwd* (slide); .97 cloth (settle) gain 0.5',
    heavypistol: '.02 cloth (present); .14 mag_release (release); .19 mag_out (eject); .275 mag_drop* (eject) E; .32 cloth (fetch); .58 mag_in* (insert); .62 mag_seat (insert); .695 rack_back* (slide); .79 slide_fwd* (slide); .97 cloth (settle) gain 0.5',
    sniper: '.02 cloth (present); .105 bolt_lift (bolt_up); .195 bolt_back* (bolt_back); .30 cloth (load); .395 round_in (load); .68 bolt_fwd* (bolt_fwd); .77 bolt_lock (bolt_down); .96 cloth (settle) gain 0.5',
    // Amended 2026-12-20 (rack round 1), RR8: ONE boltsniper list (D1): the bolt cues carry no flag and mag_drop has E
    boltsniper: '.02 cloth (present); .10 mag_release (release); .15 mag_out (pull); .24 mag_drop* (pull) E; .285 cloth (fetch); .495 mag_in* (insert); .54 mag_seat (seat); .59 bolt_lift (bolt_up); .66 bolt_back* (bolt_back); .765 bolt_fwd* (bolt_fwd); .83 bolt_lock (bolt_down); .96 cloth (settle) gain 0.5',
    launcher: '.02 cloth (present); .18 cloth (fetch); .49 rocket_slide (insert); .665 rocket_seat* (insert); .76 hammer_cock (cock); .96 cloth (settle) gain 0.5',
    lmg: '.02 cloth (present); .09 cover_latch (cover_open); .135 cover_open* (cover_open); .18 belt_rattle (belt_pull); .26 box_release (box_off); .345 box_drop* (box_off); .40 cloth (fetch); .56 box_seat* (box_on); .60 belt_rattle (belt_lay) gain 0.6; .68 link_seat (belt_lay); .79 cover_slam* (cover_close); .845 rack_back* (rack); .905 rack_fwd* (rack); .96 cloth (settle) gain 0.5',
  }
  it('every cue of every class equals the spec table of reload.md: at, kind, loud flag, step and gain (typed here, not read from the code)', () => {
    const parse = (text: string, empty: boolean) =>
      text
        .split('; ')
        .map((c) => /^(\.\d+) (\w+)(\*?) \((\w+)\)(?: gain ([\d.]+))?(?: ([EP]))?$/.exec(c)!)
        .filter((m) => !m[6] || (m[6] === 'E') === empty)
        .map((m) => ({ at: Number(m[1]), kind: m[2], loud: m[3] === '*', step: m[4], gain: m[5] ? Number(m[5]) : 1 }))
    let n = 0
    for (const [key, text] of Object.entries(SPEC_CUES)) {
      const cls = key.split(' ')[0] as GunClass
      for (const empty of key.includes(' ') ? [key.endsWith('E')] : [true, false]) {
        const got = cuesFor(cls, empty).map((q) => ({ at: q.at, kind: q.kind, loud: !!q.loud, step: q.step, gain: q.gain ?? 1 }))
        expect(got, `${key} ${empty ? 'empty' : 'partial'}`).toEqual(parse(text, empty))
        n += got.length
      }
    }
    expect(n).toBe(199) // rifle 21, smg 19, marksman 21, stamped 21, pistol 19, heavypistol 19, sniper 16, boltsniper 23, launcher 12, lmg 28
  })

  it('cuesFor returns copies: a caller cannot change the table', () => {
    const a = cuesFor('rifle', true)
    a[0]!.at = 0.9
    expect(cuesFor('rifle', true)[0]!.at).toBe(0.02)
  })
  it('every cue kind named in a list has a recipe in CUE_RECIPES (BL-156), and every loud flag is on the kinds listed in BL-157', () => {
    let n = 0
    for (const cls of LISTED) {
      for (const empty of [true, false]) {
        for (const q of cuesFor(cls, empty)) {
          expect(CUE_RECIPES[q.kind], `${cls} ${q.kind}`).toBeDefined()
          if (q.loud) expect(LOUD_KINDS, `${cls} ${q.kind}`).toContain(q.kind)
          n++
        }
      }
    }
    expect(n).toBe(Object.values(COUNTS).reduce((a, [e, p]) => a + e + p, 0)) // every cue of the ten lists, both variants
    for (const q of shellCues(0)) expect(CUE_RECIPES[q.kind]).toBeDefined()
    expect(Object.keys(CUE_RECIPES).sort()).toEqual(Object.keys(HIT).sort()) // and no recipe is unused
    for (const [kind, r] of Object.entries(CUE_RECIPES)) expect(r.hit, `${kind} hit`).toBe(HIT[kind]) // the contact table above is the recipes' `hit`: a changed hit fails here and in reloadsound.test.ts (BL-153)
    const named = new Set(LISTED.flatMap((cls) => [true, false].flatMap((e) => cuesFor(cls, e).map((q) => q.kind))))
    for (const q of shellCues(0)) named.add(q.kind)
    expect(named.size).toBe(28)
  })
  it('audio.ts imports cuesFor and shellCues from src/render/reload.ts and nothing else of it, and no longer reads MOTION or magFor (the cue lists replace the old plan)', () => {
    const src = readFileSync(new URL('../audio.ts', import.meta.url), 'utf8')
    expect(src.split('\n').filter((l) => /from '\.\/render\/reload'/.test(l))).toEqual(["import { cuesFor, shellCues } from './render/reload'"])
    expect(src).not.toMatch(/\bMOTION\b|\bmagFor\b/)
    expect(src.split('\n').filter((l) => /from '\.\/sim\/selectors'/.test(l))).toEqual(["import { fuseCountdown } from './sim/selectors'"]) // BL-55 rule 11 (f): the one read audio.ts takes from selectors
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-156

describe('BL-156: the cue recipes as pure data (src/reloadcues.ts)', () => {
  // Amended 2026-12-20 (reload sounds), BL-170: the test 'CUE_RECIPES has exactly the 28 kinds of the table; each has at most 3 layers ...' is REPLACED by `reloadsound.test.ts` BL-170 (the recipes' table of 72 layers)

  it('every class has a CUE_TONE row, the 11 rows are the table of the spec, and the gain row is at most 0.69 (0.6 x 1.15); CLASS_EXTRA has exactly the four entries; CUE_RECORDED has exactly the nineteen cue kinds of its table', () => {
    const rows: Record<string, [number, number]> = {
      pistol: [1.15, 0.8], heavypistol: [0.85, 0.95], smg: [1.1, 0.85], rifle: [1, 1], stamped: [0.95, 1.05], marksman: [0.95, 1], shotgun: [1, 1], sniper: [0.9, 1.05], boltsniper: [0.85, 1.1], lmg: [0.8, 1.15], launcher: [0.85, 1.1],
    }
    expect(Object.keys(CUE_TONE).sort()).toEqual(Object.keys(RELOAD).sort())
    expect(Object.keys(CUE_TONE)).toHaveLength(11)
    for (const [cls, row] of Object.entries(CUE_TONE)) {
      expect([row.f, row.gain], cls).toEqual(rows[cls])
      expect(0.6 * row.gain, cls).toBeLessThanOrEqual(0.69 + 1e-9)
      if (cls !== 'lmg') expect(row.lowpass, cls).toBeUndefined()
    }
    expect(CUE_TONE.lmg.lowpass).toEqual({ hz: 5000, kinds: ['cover_latch', 'cover_open', 'cover_slam', 'box_release', 'box_drop', 'box_seat'], bypass: { box_drop: 3 } })
    expect(CUE_RECIPES.box_drop.layers[CUE_TONE.lmg.lowpass!.bypass.box_drop! - 1]!.filter).toEqual({ type: 'highpass', f0: 5000 }) // layer 3, counted from 1: the loose links
    const extras = Object.entries(CLASS_EXTRA).flatMap(([cls, byKind]) => Object.entries(byKind!).map(([kind, layers]) => `${cls}.${kind}:${layers!.length}`))
    expect(extras.sort()).toEqual(['heavypistol.mag_in:1', 'stamped.mag_in:1', 'stamped.rack_back:1', 'stamped.rack_fwd:1'])
    // Amended 2026-12-20 (reload sounds), RS11, BL-170: heavypistol.mag_in share 0.15 (it was 0.4; RS11 starts at 0.2); the stamped 2.2 kHz extra shares are the build's (it was 0.15 each), set so the extra is at least 4 dB under the rest of its cue
    expect(CLASS_EXTRA.heavypistol!.mag_in).toEqual([{ src: 'sine', f: 110, env: [[0, 0], [0.002, 1], [0.08, 0]], share: 0.15 }]) // build 5b: 0.15 (RS11 says 0.2; at 0.2 the heavypistol's mag_in has 59 percent below 200 Hz against the target of 55)
    const STAMPED_SHARE = { mag_in: 0.09, rack_back: 0.05, rack_fwd: 0.09 }
    for (const k of ['mag_in', 'rack_back', 'rack_fwd'] as const) expect(CLASS_EXTRA.stamped![k]).toEqual([{ src: 'sine', f: 2200, env: [[0, 0], [0.002, 1], [0.06, 0]], share: STAMPED_SHARE[k] }])
    // Amended 2026-12-26 (guns and reload sounds), BL-200: keyed by cue kind and class; the rows themselves are pinned in audio.test.ts
    expect(Object.keys(CUE_RECORDED).sort()).toEqual(['bolt_back', 'bolt_fwd', 'bolt_lift', 'bolt_lock', 'box_release', 'box_seat', 'cover_latch', 'cover_open', 'cover_slam', 'hammer_cock', 'mag_hook', 'mag_in', 'mag_out', 'mag_release', 'rack_back', 'rack_fwd', 'rocket_seat', 'round_in', 'slide_fwd'])
    expect(Object.keys(CUE_RECORDED)).toHaveLength(19)
    expect(CUE_RECORDED.mag_in!.rifle).toEqual({ file: 'mag_in', rate: 1, from: 0.069, delay: 0, fade: 0.2, gain: 0.42 })
    expect(CUE_RECORDED.rack_back!.rifle).toEqual({ file: 'bolt', rate: 1, from: 0, delay: 0.036, fade: 0.14, gain: 0.69 })
  })

  it('the extra layer of a class stays inside the recipe\'s own length (the dur of the cue is the recipe\'s) and every recorded rack kind (rack_back, slide_fwd, bolt_back) is in both lists of its classes', () => {
    let n = 0
    for (const [cls, byKind] of Object.entries(CLASS_EXTRA)) {
      for (const [kind, layers] of Object.entries(byKind!)) {
        for (const l of layers!) {
          expect(layerEnd(l), `${cls} ${kind}`).toBeLessThanOrEqual(recipeDur(CUE_RECIPES[kind as keyof typeof CUE_RECIPES]) + 1e-9)
          n++
        }
      }
    }
    expect(n).toBe(4)
    for (const [kind, row] of Object.entries(CUE_RECORDED)) {
      if (!['rack_back', 'rack_fwd', 'slide_fwd'].includes(kind)) continue
      for (const cls of Object.keys(row!) as GunClass[]) {
        expect(cuesFor(cls, false).some((q) => q.kind === kind), `${cls} ${kind} is in the partial list too`).toBe(true)
        expect(cuesFor(cls, true).some((q) => q.kind === kind), `${cls} ${kind}`).toBe(true)
        n++
      }
    }
    expect(n).toBe(4 + 7 + 5 + 2) // the four extras; rack_back of 7 classes, rack_fwd of 5, slide_fwd of 2 (bolt_back is in the bolt cycle, not in a reload list, for the sniper)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-154

describe('BL-154: the classes that differ', () => {
  it('shellPose(c, k, 1, s) is continuous across a cycle: the pose at c 1 of shell k equals the pose at c 0 of shell k + 1 (within 1e-9), cycle steps are at least 0.08 of the cycle, the hand frame steps are at most 34.4 mm, the shell carry 33.7 mm and its turn 18.8 degrees (within 0.15), the peak dip is 0.06, and shellPose(0, 0, 0, s) is the rest pose in every channel', () => {
    let n = 0
    for (const shake of [1, 0.25]) {
      for (let k = 0; k < 7; k++) {
        const a = channels(shellPose(1, k, 1, shake))
        const b = channels(shellPose(0, k + 1, 1, shake))
        for (const key of Object.keys(a)) a[key]!.forEach((x, i) => near(x, b[key]![i]!, 1e-9))
        n++
      }
      for (const s of [0, 1]) {
        const a = channels(shellPose(0, 0, 0, s))
        const rest = channels(restPose('shotgun'))
        for (const key of Object.keys(rest)) a[key]!.forEach((x, i) => near(x, rest[key]![i]!, 1e-9))
        expect(shellPose(0, 0, 0, s).mag.visible).toBe(false)
        n++
      }
    }
    for (const k of [0, 1, 4]) {
      let hand = 0
      let carry = 0
      let turn = 0
      let dip = 0
      for (let i = 0; i < 30; i++) {
        const a = shellPose(i / 30, k, 1, 0)
        const b = shellPose((i + 1) / 30, k, 1, 0)
        hand = Math.max(hand, norm(b.support.pos, a.support.pos) * 1000)
        if (a.mag.visible && b.mag.visible) {
          carry = Math.max(carry, norm(b.mag.pos, a.mag.pos) * 1000)
          turn = Math.max(turn, Math.abs(b.mag.rot[1] - a.mag.rot[1]))
        }
        dip = Math.max(dip, a.gun.dip)
      }
      expect(hand).toBeLessThanOrEqual(34.4 + 0.15)
      expect(carry).toBeLessThanOrEqual(33.7 + 0.15)
      expect(turn).toBeLessThanOrEqual(18.8 + 0.15)
      near(dip, 0.06, 1e-12)
    }
    // the shell is shown from c 0.22 and hidden at 0.88
    expect(shellPose(0.21, 0, 1, 1).mag.visible).toBe(false)
    expect(shellPose(0.22, 0, 1, 1).mag.visible).toBe(true)
    expect(shellPose(0.87, 0, 1, 1).mag.visible).toBe(true)
    expect(shellPose(0.88, 0, 1, 1).mag.visible).toBe(false)
    expect(n).toBe(2 * (7 + 2))
  })

  it("reloadPose('shotgun', u, T, e, s) is the rest pose in every channel at 400 values of u for both shotguns, both variants, shake 1 and 0.25, and RELOAD.shotgun is the one step 'shell' with len 1 and contact true", () => {
    let n = 0
    for (const r of rowsOf('shotgun')) {
      for (const empty of [true, false]) {
        for (const shake of [1, 0.25]) {
          for (let i = 0; i < 400; i++) {
            expect(at(r, i / 399, empty, shake)).toEqual(restPose('shotgun'))
            n++
          }
        }
      }
    }
    expect(n).toBe(2 * 2 * 2 * 400)
    expect(RELOAD.shotgun.empty).toEqual([{ id: 'shell', len: 1, contact: true, ease: {} }])
    expect(RELOAD.shotgun.partial).toEqual(RELOAD.shotgun.empty)
  })

  it('a Breaker-12 reload of 6 missing shells has exactly 12 cues, shell_pick and shell_in for each shell k (0 to 5) at k x 0.5 + 0.13 s and k x 0.5 + 0.44 s, and no mag_in, mag_out, mag_hook or mag_seat cue; cuesFor(shotgun, true) is []', () => {
    const times: { kind: string; t: number }[] = []
    for (let k = 0; k < 6; k++) for (const q of shellCues(k)) times.push({ kind: q.kind, t: k * 0.5 + q.at * 0.5 })
    expect(times.length).toBe(12)
    for (let k = 0; k < 6; k++) {
      near(times[2 * k]!.t, k * 0.5 + 0.13, 1e-12)
      near(times[2 * k + 1]!.t, k * 0.5 + 0.44, 1e-12)
      expect([times[2 * k]!.kind, times[2 * k + 1]!.kind]).toEqual(['shell_pick', 'shell_in'])
    }
    for (const q of shellCues(0)) expect(['mag_in', 'mag_out', 'mag_hook', 'mag_seat']).not.toContain(q.kind)
    expect(cuesFor('shotgun', true)).toEqual([])
    expect(shellCues(0).map((q) => q.step)).toEqual(['shell', 'shell'])
  })

  it('sniper: the bolt handle has turned 40 degrees (within 1; the starting value 90 sinks into the scope, keep-out test) by u 0.16, is back 0.07 m (within 5 mm; starting value 0.075) by u 0.26, is forward again by u 0.70 and down by u 0.78, the clip is shown only from u 0.26 to 0.60, and the right hand (grip) offset is 0 at u 0 and u 1', () => {
    const r = rowsOf('sniper')[0]!
    for (const empty of [true, false]) {
      near(at(r, 0.16, empty, 0).part!.rot[2], 40, 1)
      near(at(r, 0.26, empty, 0).part!.pos[2], 0.07, 0.005)
      near(at(r, 0.7, empty, 0).part!.pos[2], 0, 1e-9)
      near(at(r, 0.78, empty, 0).part!.rot[2], 0, 1e-9)
      for (let i = 0; i <= 300; i++) {
        const u = i / 300
        expect(at(r, u, empty).mag.visible, `clip ${u}`).toBe(u >= 0.26 && u < 0.6)
      }
      expect(norm(at(r, 0, empty).grip.pos, [0, 0, 0])).toBe(0)
      expect(norm(at(r, 1, empty).grip.pos, [0, 0, 0])).toBe(0)
      // the right hand rides the knob: on the knob at the end of present, up with it, back with the bolt
      near(norm(at(r, 0.08, empty, 0).grip.pos, [0.07, 0.05, -0.035]), 0, 1e-9)
      near(norm(at(r, 0.16, empty, 0).grip.pos, [0.0553, 0.0985, -0.035]), 0, 0.002)
      near(norm(at(r, 0.235, empty, 0).grip.pos, [0.0553, 0.0985, 0.035]), 0, 0.002)
      // the clip: from its start to the action top and the press of 12 mm
      near(norm(at(r, 0.362, empty, 0).mag.pos, [-0.04, 0.03, -0.27]), 0, 1e-9)
      near(norm(at(r, 0.4777, empty, 0).mag.pos, [-0.04, 0.018, -0.27]), 0, 1e-9)
      near(norm(at(r, 0.49, empty, 0).mag.pos, [-0.04, 0.018, -0.27]), 0, 1e-9)
    }
  })

  it('boltsniper: the empty and the partial list both have the four bolt steps, the bolt is at rest again at u 0.84 (within 1 mm and 1 degree) in both variants, and the two variants draw the same pose', () => {
    // Amended 2026-12-20 (rack on every reload), D1: the partial list had no bolt step and its bolt never moved
    const r = rowsOf('boltsniper')[0]!
    const bolt = ['bolt_up', 'bolt_back', 'bolt_fwd', 'bolt_down']
    expect(RELOAD.boltsniper.empty.filter((s) => bolt.includes(s.id)).length).toBe(4)
    expect(RELOAD.boltsniper.partial.filter((s) => bolt.includes(s.id)).length).toBe(4)
    for (const empty of [true, false]) {
      near(norm(at(r, 0.84, empty, 0).part!.pos, [0, 0, 0]), 0, 0.001)
      near(at(r, 0.84, empty, 0).part!.rot[2], 0, 1)
      near(at(r, 0.6255, empty, 0).part!.rot[2], 60, 1)
      near(at(r, 0.69, empty, 0).part!.pos[2], 0.07, 1e-9)
      // the right hand: the 0.065 m reach over seat, the ride on the bolt, and back over settle
      near(norm(at(r, 0.57, empty, 0).grip.pos, [0.027, 0.059, -0.004]), 0, 1e-9)
      near(norm(at(r, 0.84, empty, 0).grip.pos, [0.027, 0.059, -0.004]), 0, 1e-9)
      near(norm(at(r, 1, empty, 0).grip.pos, [0, 0, 0]), 0, 1e-12)
      // the support hand is at S0 from the end of bolt_up
      near(norm(abs3(at(r, 0.63, empty, 0), 'boltsniper'), SUPPORT_S0.boltsniper), 0, 1e-9)
    }
    let n = 0
    for (let i = 0; i <= 500; i++) {
      const e = channels(at(r, i / 500, true, 1))
      const p = channels(at(r, i / 500, false, 1))
      for (const key of Object.keys(e)) e[key]!.forEach((x, j) => expect(x, `${key} ${i}`).toBe(p[key]![j]))
      n++
    }
    expect(n).toBe(501)
  })

  it('launcher: the rocket is shown from u 0.32 to u 0.667, its seat is 0.14 m (group-local) along the tube axis (within 5 mm), and the launcher gun channel pitches the muzzle up 16 degrees (within 2 degrees) at its peak', () => {
    const r = rowsOf('launcher')[0]!
    for (const empty of [true, false]) {
      for (let i = 0; i <= 600; i++) {
        const u = i / 600
        expect(at(r, u, empty).mag.visible, `rocket ${u}`).toBe(u >= 0.32 && u < 0.667)
      }
      const hold = at(r, 0.5, empty, 0).mag.pos
      const seat = at(r, 0.666, empty, 0).mag.pos
      near(seat[2] - hold[2], 0.14, 0.005)
      near(Math.max(...series(r, empty, 0).map((p) => p.gun.pitch)), 16, 2)
      near(at(r, 0.48, empty, 0).mag.rot[0], 0, 1e-9)
      near(norm(at(r, 0.32, empty, 0).mag.pos, [-0.25, -0.34, -0.35]), 0, 1e-9)
      near(at(r, 0.32, empty, 0).mag.rot[0], -40, 1e-9)
    }
  })

  it('pistol and heavypistol: an empty and a partial reload move the slide mover back by 0.06 m (0.06 m in both; within 10 percent), hold it at the rear stop at least 0.04 s and bring it forward at the impact, and the support hand rides it', () => {
    // Amended 2026-12-20 (rack on every reload), RK3, RK6: the slide is the part mover; the first text moved the hand 0.04 m over a slide that did not move and tapped 5 mm on a partial start
    let n = 0
    for (const cls of ['pistol', 'heavypistol'] as const) {
      const rw = rackWindows(cls, RELOAD[cls].empty)
      for (const r of rowsOf(cls)) {
        for (const empty of [true, false]) {
          const z = (u: number): number => at(r, u, empty, 0).part!.pos[2]
          near(z(rw.back[0]), 0, 1e-12)
          near(z(rw.back[1]), 0.06, 0.006)
          for (let i = 0; i <= 20; i++) near(z(rw.hold[0] + ((rw.hold[1] - rw.hold[0]) * i) / 20), z(rw.back[1]), 0.001)
          expect((rw.hold[1] - rw.hold[0]) * r.T, `${r.id} hold`).toBeGreaterThanOrEqual(0.04 - 1e-9)
          near(z(rw.fwd[1]), 0, 1e-12)
          // the hand rides the slide through the back, hold and forward windows: the hand's z is the slide point plus the glove offset plus the travel, H + hc = -0.17 in both guns
          for (let i = 0; i <= 40; i++) {
            const u = rw.back[0] + ((rw.fwd[1] - rw.back[0]) * i) / 40
            near(abs3(at(r, u, empty, 0), cls)[2]!, -0.17 + z(u), 1e-9)
          }
          n++
        }
      }
    }
    expect(n).toBe(6)
  })
})

describe('the easing functions', () => {
  it('smootherstep, cubicIn and cubicOut are 0 at 0, 1 at 1, clamped, and have the ends at rest or at full speed they name', () => {
    for (const f of [smootherstep, cubicIn, cubicOut]) {
      expect(f(0)).toBe(0)
      expect(f(1)).toBe(1)
      expect(f(-1)).toBe(0)
      expect(f(2)).toBe(1)
    }
    near(smootherstep(0.5), 0.5, 1e-12)
    near(cubicIn(0.5), 0.125, 1e-12)
    near(cubicOut(0.5), 0.875, 1e-12)
    // the slope at the ends: smootherstep 0 and 0, cubicIn 0 then 3, cubicOut 3 then 0
    const d = (f: (t: number) => number, t: number): number => (f(t + 1e-6) - f(t - 1e-6)) / 2e-6
    near(d(smootherstep, 0.5), 1.875, 1e-6)
    near(d(cubicIn, 1 - 1e-5), 3, 1e-3)
    near(d(cubicOut, 1e-5), 3, 1e-3)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------- BL-151: the geometry tests (step 6b)

type V3 = [number, number, number]
const RAD = Math.PI / 180
/** The distinct vertex positions of a geometry (a merged part list repeats each corner for every triangle). */
function uniq(gs: THREE.BufferGeometry[]): V3[] {
  const seen = new Set<string>()
  const out: V3[] = []
  for (const g of gs) {
    const p = g.getAttribute('position')
    for (let i = 0; i < p.count; i++) {
      const key = `${Math.round(p.getX(i) * 1e5)},${Math.round(p.getY(i) * 1e5)},${Math.round(p.getZ(i) * 1e5)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push([p.getX(i), p.getY(i), p.getZ(i)])
    }
  }
  return out
}
const gloveCache = new Map<GunClass, { support: V3[]; grip: V3[] }>()
/** The glove vertices (not the sleeves) of the support hand (owner 11) and the grip hand (owner 10). */
function gloves(cls: GunClass): { support: V3[]; grip: V3[] } {
  let g = gloveCache.get(cls)
  if (!g) {
    const parts = handsFor(cls).filter((x) => x.g.userData.tag === 'glove')
    g = { support: uniq(parts.filter((x) => x.owner === 11).map((x) => x.g)), grip: uniq(parts.filter((x) => x.owner === 10).map((x) => x.g)) }
    gloveCache.set(cls, g)
  }
  return g
}
const supportAt = (cls: GunClass, p: ReloadPose): V3[] => {
  const [px, py, pz] = supportMeshPosition(cls, p.support)
  const th = -p.support.roll * RAD
  const [c, s] = [Math.cos(th), Math.sin(th)]
  return gloves(cls).support.map(([x, y, z]) => [x * c - y * s + px, x * s + y * c + py, z + pz])
}
const gripAt = (cls: GunClass, p: ReloadPose): V3[] => gloves(cls).grip.map(([x, y, z]) => [x + p.grip.pos[0], y + p.grip.pos[1], z + p.grip.pos[2]])

type Key = 'mag' | 'part' | 'part2'
const moverVerts = (cls: GunClass): Partial<Record<Key, V3[]>> => {
  const g = viewGunGeometry(cls)
  const out: Partial<Record<Key, V3[]>> = {}
  for (const k of ['mag', 'part', 'part2'] as const) if (g[k]) out[k] = uniq([g[k]!])
  return out
}
/** The box of the part the hand pulls (the handle, the lmg's cocking handle, the pistols' slide), placed by the pose. */
function partBox(cls: GunClass, p: ReloadPose): THREE.Box3 {
  const key = cls === 'lmg' ? 'part2' : 'part'
  return boxOf(moved(moverVerts(cls)[key]!, p[key]!))
}
const moverMatrix = (m: { pos: V3; rot: V3 }): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(...m.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(m.rot[0] * RAD, m.rot[1] * RAD, m.rot[2] * RAD, 'YXZ')), new THREE.Vector3(1, 1, 1))
const moved = (vs: V3[], m: { pos: V3; rot: V3 }): V3[] => {
  const mat = moverMatrix(m)
  return vs.map((v) => {
    const o = new THREE.Vector3(...v).applyMatrix4(mat)
    return [o.x, o.y, o.z]
  })
}
const boxOf = (vs: V3[]): THREE.Box3 => new THREE.Box3().setFromPoints(vs.map((v) => new THREE.Vector3(...v)))
/** How deep the glove vertices `vs` sink into a mover's box: the box of its rest geometry `local`, in the mover's own frame (a turned plate or a rocking magazine has a box of its own, not the larger box that holds it). */
const sinks = (local: THREE.Box3, m: { pos: V3; rot: V3 }, vs: V3[]): number => {
  const inv = moverMatrix(m).invert()
  return deepest(
    local,
    vs.map((v) => {
      const o = new THREE.Vector3(...v).applyMatrix4(inv)
      return [o.x, o.y, o.z] as V3
    }),
  )
}

/** The movers the support hand ('support') or the grip hand ('grip') works in a step: against these the glove may sink 25 mm, against the others 8 mm (BL-151). */
function works(cls: GunClass, step: string, hand: 'support' | 'grip'): Key[] {
  if (hand === 'grip') return cls === 'sniper' || cls === 'boltsniper' ? ['part'] : []
  if (cls === 'lmg') {
    if (['present', 'cover_open', 'cover_close'].includes(step)) return ['part']
    if (step === 'belt_pull') return ['part', 'mag']
    if (step === 'rack') return ['part2', 'part'] // both starts work the cocking handle (and rest against the closed cover)
    return step === 'settle' ? [] : ['mag']
  }
  if (cls === 'sniper') return step === 'load' ? ['mag'] : []
  if (cls === 'launcher' || cls === 'shotgun') return ['mag']
  return step === 'rack' || step === 'slide' ? ['part'] : step === 'settle' ? [] : ['mag'] // the handle (the pistols' slide, the part mover of RK6) in the rack step; in the settle step the hand works nothing (the magazine is seated, BL-151: against it 8 mm)
}
/** The glove leaving a magazine it has seated sinks up to this much more than the 8 mm of BL-151 in the rack and settle steps: measured, the SMG's 6.6 mm is the most (BL-151: a hand that lets go is still on the magazine at the first frame of the step). */
const DEPART = 0.007
/** Where a mover may sink into a keep-out box without counting (its own well): the rocket in the tube, the shell and the clip in the receiver. */
const WELL: Partial<Record<GunClass, string[]>> = { launcher: ['tube'], shotgun: ['receiver'], sniper: ['receiver'] }

const stepAt = (list: { id: string; len: number; contact: boolean }[], u: number): { id: string; contact: boolean } => {
  const w = stepWindows(list as never)
  let hit = list[list.length - 1]!
  for (const s of list) if (u >= w[s.id]![0] - 1e-12 && u <= w[s.id]![1] + 1e-12) { hit = s; break }
  return hit
}

describe('BL-151: keep-out, hand versus mover, near plane (the built meshes)', () => {
  /** The poses of one gun: every sampled u with the support and grip glove vertices and the movers' vertices placed. */
  function* samples(r: Row, empty: boolean, n = 400): Generator<{ u: number; p: ReloadPose; step: { id: string; contact: boolean } }> {
    const list = RELOAD[r.cls][empty ? 'empty' : 'partial']
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1)
      yield { u, p: at(r, u, empty, 1), step: stepAt(list, u) }
    }
  }
  const GUN_ROWS = ROWS.filter((r) => r.cls !== 'shotgun')

  it('keep-out: every glove vertex of support (and of hands where grip moves) is inside a keep-out box by at most the rest overlap of its tag plus 8 mm at 400 sampled u, and not at all in a step whose contact is false', () => {
    let n = 0
    let contactFree = 0
    for (const r of GUN_ROWS) {
      const boxes = keepBoxes(r.cls)
      expect([...boxes.keys()].sort(), `${r.id}: a tag of KEEP is missing from the built gun, or the gun has a tag the table does not list`).toEqual([...KEEP[r.cls]].sort())
      const rest = at(r, 0, true, 1)
      const overlap = new Map([...boxes].map(([tag, b]) => [tag, deepest(b, [...supportAt(r.cls, rest), ...gripAt(r.cls, rest)])]))
      for (const empty of [true, false]) {
        for (const { u, p, step } of samples(r, empty)) {
          // the support hand is out of the picture where contact is false; the grip hand stays on the grip (it has its rest overlap in every step)
          const sup = supportAt(r.cls, p)
          const grip = ['sniper', 'boltsniper', 'launcher'].includes(r.cls) ? gripAt(r.cls, p) : []
          for (const [tag, b] of boxes) {
            const where = `${r.id} ${empty ? 'empty' : 'partial'} u ${u.toFixed(4)} ${step.id} ${tag}`
            expect(deepest(b, sup), where).toBeLessThanOrEqual(step.contact ? overlap.get(tag)! + 0.008 : 0)
            expect(deepest(b, grip), `${where} (grip hand)`).toBeLessThanOrEqual(overlap.get(tag)! + 0.008)
          }
          n++
          if (!step.contact) contactFree++
        }
      }
    }
    expect(n).toBe(16 * 2 * 400)
    expect(contactFree).toBeGreaterThan(500)
  }, 60_000)

  it('hand versus mover: glove vertices against the box of every mover the hand does not work (8 mm) and against its own (25 mm); no mover penetrates a keep-out box except its own well by more than 3 mm', () => {
    let nGlove = 0
    let nMover = 0
    for (const r of GUN_ROWS) {
      const boxes = keepBoxes(r.cls)
      const mv = moverVerts(r.cls)
      const restPose0 = at(r, 0, true, 1)
      // the rest depth of each mover into each keep-out box: where it sits (its well) it may sit
      const restDepth = new Map<string, number>()
      for (const k of Object.keys(mv) as Key[]) if (restPose0[k]?.visible) for (const [tag, b] of boxes) restDepth.set(`${k}/${tag}`, deepest(b, moved(mv[k]!, restPose0[k]!)))
      // the glove sits in the mover's box at rest too (the grip hand beside a magazine): the rest overlap is allowed on top of the 8 mm
      const local = Object.fromEntries(Object.keys(mv).map((k) => [k, boxOf(mv[k as Key]!)])) as Record<Key, THREE.Box3>
      const restGlove = (hand: 'support' | 'grip', k: Key): number => (restPose0[k]?.visible ? sinks(local[k], restPose0[k]!, hand === 'support' ? supportAt(r.cls, restPose0) : gripAt(r.cls, restPose0)) : 0)
      for (const empty of [true, false]) {
        for (const { u, p, step } of samples(r, empty)) {
          const hands: { hand: 'support' | 'grip'; verts: V3[] }[] = [{ hand: 'support', verts: supportAt(r.cls, p) }]
          if (['sniper', 'boltsniper'].includes(r.cls)) hands.push({ hand: 'grip', verts: gripAt(r.cls, p) })
          for (const k of Object.keys(mv) as Key[]) {
            const m = p[k]
            if (!m || !m.visible) continue
            const vs = moved(mv[k]!, m)
            for (const h of hands) {
              const own = works(r.cls, step.id, h.hand).includes(k)
              const departing = k === 'mag' && (step.id === 'rack' || step.id === 'slide' || step.id === 'settle') // the hand has just let go of the seated magazine: DEPART more than the 8 mm
              expect(sinks(local[k], m, h.verts), `${r.id} ${empty ? 'E' : 'P'} u ${u.toFixed(4)} ${step.id} ${h.hand} in ${k}`).toBeLessThanOrEqual(own ? 0.025 : restGlove(h.hand, k) + 0.008 + (departing ? DEPART : 0))
              nGlove++
            }
            for (const [tag, b] of boxes) {
              if (WELL[r.cls]?.includes(tag) || (k === 'part' && tag === 'spur')) continue // the slide passes through the Desert Eagle's hammer spur by design (RR7, RR17)
              expect(deepest(b, vs), `${r.id} ${empty ? 'E' : 'P'} u ${u.toFixed(4)} ${step.id} ${k} in ${tag}`).toBeLessThanOrEqual((restDepth.get(`${k}/${tag}`) ?? 0) + 0.003)
              nMover++
            }
          }
        }
      }
    }
    expect(nGlove).toBeGreaterThan(20000)
    expect(nMover).toBeGreaterThan(50000)
  }, 60_000)

  it('the Breaker-12 and the XM1014 cycle: the glove keeps out of the keep-out boxes (rest overlap plus 8 mm) and the shell, in the hand, sinks at most 25 mm into the glove box, over the first three cycles at 400 phases', () => {
    const boxes = keepBoxes('shotgun')
    const mv = moverVerts('shotgun').mag!
    const rest = shellPose(0, 0, 0, 1)
    const overlap = new Map([...boxes].map(([tag, b]) => [tag, deepest(b, supportAt('shotgun', rest))]))
    let n = 0
    for (let k = 0; k < 3; k++) {
      for (let i = 0; i < 400; i++) {
        const p = shellPose(i / 399, k, 1, 1)
        const verts = supportAt('shotgun', p)
        for (const [tag, b] of boxes) expect(deepest(b, verts), `k ${k} c ${i / 399} ${tag}`).toBeLessThanOrEqual(overlap.get(tag)! + 0.008)
        if (p.mag.visible) expect(sinks(boxOf(mv), p.mag, verts), `shell k ${k} c ${i / 399}`).toBeLessThanOrEqual(0.025)
        n++
      }
    }
    expect(n).toBe(1200)
  }, 60_000)

  it('no vertex of the gun, the movers and the gloves is nearer to the camera than 0.05 m in any class, at every tick of the reload at adsT 0 and over the first 0.1 of u at adsT 0.5 and 1 (the sleeve is exempt)', () => {
    let n = 0
    let ticks = 0
    let expected = 0
    for (const r of ROWS) {
      const g = viewGunGeometry(r.cls)
      const solid: Record<string, V3[]> = { gun: uniq([g.gun]) }
      for (const k of ['spare', 'mag', 'part', 'part2'] as const) if (g[k]) solid[k] = uniq([g[k]!])
      const glv = gloves(r.cls)
      for (const ads of [1, 0.5, 0]) {
        const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
        state.player.pos = [0, 0, 0]
        equip(state.player, r.id, 'p10')
        const view = createViewGun()
        state.player.adsT = ads
        state.player.ads = ads > 0
        view.update(state, 0)
        const N = frames(r.T)
        const T60 = Math.round(r.T * 60) // the exact tick count it must visit, from the gun's reload time, not from the loop below
        expected += ads === 0 ? T60 + 1 : Math.ceil(0.1 * T60) + 1
        state.player.reloading = true
        for (let i = 0; i <= (ads === 0 ? N : Math.ceil(0.1 * N)); i++) { // the whole reload at adsT 0 (the sim blocks aiming while reloading), the first 0.1 of u for the ADS blends
          state.player.reloadTicks = N - i
          view.update(state, 1 / 60)
          view.object.updateMatrix()
          ticks++
          const check = (vs: V3[], mesh: THREE.Object3D, label: string): void => {
            if (!mesh.visible) return
            mesh.updateMatrix()
            const m = view.object.matrix.clone().multiply(mesh.matrix)
            let nearest = -Infinity
            for (const v of vs) nearest = Math.max(nearest, new THREE.Vector3(...v).applyMatrix4(m).z)
            expect(nearest, `${r.id} ads ${ads} tick ${i} ${label}`).toBeLessThanOrEqual(-0.05 + 1e-9)
            n++
          }
          const obj = (name: string): THREE.Object3D => view.object.getObjectByName(name)!
          for (const k of Object.keys(solid)) check(solid[k]!, obj(k), k)
          check(glv.support, obj('support'), 'support glove')
          check(glv.grip, obj('hands'), 'grip glove')
        }
      }
    }
    expect(ticks).toBe(expected)
    expect(n).toBeGreaterThan(1500)
  }, 60_000)

  // Amended 2026-12-20 (rack on every reload), RK6, BL-155: the slide with its sights becomes the `part` mover of the pistol and the heavypistol (the old test pinned the slide staying: gun 910 and spare 112, gun 1,008 and spare 144).
  it('pistol and heavypistol: the slide and the sights are the part mover, gun + part + spare hold exactly the triangles gun + spare held before (1,022 and 1,152), and nothing but the heavypistol magazine stub and the slide moved out of gun and spare', () => {
    const tris = (g: THREE.BufferGeometry | null): number => (g ? g.getAttribute('position').count / 3 : 0)
    const built = (cls: GunClass, tags: string[]): number => partsOf(cls, 'fp').filter((x) => tags.includes(String(x.g.userData.tag))).reduce((n, x) => n + tris(x.g), 0)
    const want = { pistol: { before: 1022 - 32, movers: ['slide', 'sights'] }, heavypistol: { before: 1152, movers: ['slide', 'rearsight'] } } as const // 32: the box trigger, no longer built for the first-person gun (BL-198, one trigger)
    for (const cls of ['pistol', 'heavypistol'] as const) {
      const g = viewGunGeometry(cls)
      const all = partsOf(cls, 'fp').reduce((n, x) => n + tris(x.g), 0)
      const detail = partsOf(cls, 'fp').filter((x) => x.g.userData.detail).reduce((n, x) => n + tris(x.g), 0) // BL-198 added these on top
      expect(tris(g.gun) + tris(g.part) + tris(g.spare), `${cls} gun + part + spare`).toBe(want[cls].before + detail)
      expect(tris(g.part), `${cls} part is the slide and the sights`).toBe(built(cls, [...want[cls].movers]))
      expect(tris(g.part), `${cls} part is not empty`).toBeGreaterThan(0)
      // everything that was built is in gun, part, spare or (the heavypistol only) the magazine stub; nothing else moved
      expect(all - (cls === 'heavypistol' ? built(cls, ['magazine']) : 0), `${cls} no other triangle moved`).toBe(want[cls].before + detail)
    }
    expect(viewGunGeometry('pistol').spare, 'the P-10 has no spare mesh: its whole spare is sights').toBeNull()
    expect(viewGunGeometry('heavypistol').spare, 'the Desert Eagle keeps the rail and the front sight in spare').not.toBeNull()
  })

  it('one module, src/render/reload.ts, owns RELOAD, reloadPose, shellPose, cuesFor and shellCues: viewgun.ts imports from it EXACTLY the pose side and audio.ts EXACTLY the cue side, and no other file of src/render defines them', () => {
    const importsOf = (file: string, from: string): string[] => {
      const line = readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').find((l) => l.includes(`from '${from}'`))!
      return line.replace(/^import \{|\} from.*$/g, '').split(',').map((x) => x.trim().replace(/^type /, '')).sort()
    }
    expect(importsOf('./viewgun.ts', './reload')).toEqual(['Mover', 'ReloadPose', 'boltPose', 'reloadPose', 'restPose', 'shellPose', 'smootherstep', 'supportMeshPosition'])
    expect(importsOf('../audio.ts', './render/reload')).toEqual(['cuesFor', 'shellCues'])
    // every name viewgun.ts takes is used in the file (lint stays clean)
    const view = readFileSync(new URL('./viewgun.ts', import.meta.url), 'utf8')
    for (const name of importsOf('./viewgun.ts', './reload')) expect(view.split(name).length - 1, name).toBeGreaterThan(1)
    const files = readdirSync(new URL('./', import.meta.url)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'reload.ts')
    expect(files.length).toBeGreaterThan(15)
    for (const f of ['reloadPose', 'shellPose', 'cuesFor', 'shellCues']) {
      const owners = files.filter((file) => new RegExp(`export (const|function) ${f}\\b`).test(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')))
      expect(owners, f).toEqual([])
    }
  })
})

describe('BL-149: the spec cites real tests (review B2 S8, S9)', () => {
  it('every `file.test.ts › title` that specs/requirements/reload.md (and the reload-pass lines of combat-rules.md) cites is a title of a running test of that file (a cite with "..." in it: every part of it, in one title; an it.todo or it.skip is no test), and the spec cites at least 70', () => {
    // reload.md whole, and the lines of combat-rules.md that carry the reload pass's amendment of BL-123
    const spec = [
      readFileSync(new URL('../../specs/requirements/reload.md', import.meta.url), 'utf8'),
      readFileSync(new URL('../../specs/requirements/reload-sound.md', import.meta.url), 'utf8'), // Amended 2026-12-20 (reload sounds), BL-171: the guard reads the new file too
      ...readFileSync(new URL('../../specs/requirements/combat-rules.md', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('reload pass')),
    ].join('\n')
    const src = new URL('../', import.meta.url)
    const files = new Map<string, string[]>()
    for (const rel of readdirSync(src, { recursive: true }) as string[]) {
      if (!rel.endsWith('.test.ts')) continue
      const text = readFileSync(new URL(rel, src), 'utf8')
      const titles = [...text.matchAll(/\bit(?:\.(?!todo|skip)\w+)?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs)].map((m) => m[2]!.replace(/\\(['"`])/g, '$1'))
      files.set(rel.split('/').pop()!, [...(files.get(rel.split('/').pop()!) ?? []), ...titles])
    }
    const cites = [...spec.matchAll(/`([\w./-]+\.test\.ts) › ([^`]+)`/g)]
    // reload-sound.md alone cites at least 18 titles (its own floor, so the guard cannot go blind on that file: the 70 below are reload.md's)
    expect([...readFileSync(new URL('../../specs/requirements/reload-sound.md', import.meta.url), 'utf8').matchAll(/`([\w./-]+\.test\.ts) › ([^`]+)`/g)].length).toBeGreaterThanOrEqual(18)
    // Amended 2026-12-20 (rack on every reload), step 4b: the five titles of step 4a that waited for the slide mover mesh are running tests now; an it.todo is still no test, so this list stays empty.
    const PENDING_4B: [string, string][] = []
    const todos = new Map<string, string[]>()
    for (const rel of readdirSync(src, { recursive: true }) as string[]) {
      if (!rel.endsWith('.test.ts')) continue
      const text = readFileSync(new URL(rel, src), 'utf8')
      const found = [...text.matchAll(/\bit\.todo\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs)].map((m) => m[2]!.replace(/\\(['"`])/g, '$1'))
      todos.set(rel.split('/').pop()!, [...(todos.get(rel.split('/').pop()!) ?? []), ...found])
    }
    const missing: string[] = []
    let pending = 0
    for (const [, file, title] of cites) {
      const parts = title!.split('...').map((x) => x.trim()).filter(Boolean)
      if ((files.get(file!) ?? []).some((t) => parts.every((p) => t.includes(p)))) continue
      const wait = PENDING_4B.find(([f, start]) => f === file && title!.startsWith(start))
      if (wait && (todos.get(file!) ?? []).some((t) => parts.every((p) => t.includes(p)))) pending++
      else missing.push(`${file} › ${title!.slice(0, 120)}`)
    }
    expect(missing).toEqual([])
    expect(pending).toBe(PENDING_4B.length)
    expect(cites.length).toBeGreaterThanOrEqual(70)
  })
})
