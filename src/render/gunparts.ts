// The 11 gun classes of BL-99 and BL-100 (round 3), after specs/reference/figures-prototype-r3/gun.js: sweeps, lofts, plates with slots, three levels from ONE part list:
//   'fp' = first person (everything), 'near' = third person on the soldier (tier 0 and 1), 'far' = beyond 15 m (tier 0, flat boxes, 6-sided tubes).
// Each part is added with a tier: 0 = outline part (all levels), 1 = near and first person, 2 = first person only.
// Model frame as in the game's guns.ts: rear end at z 0, muzzle at z -length, y 0 on the barrel axis, x 0 on the centre line. Original design, no markings.
// Ported from the prototype's JavaScript: the geometry numbers are the spec's, the tests read the result.
import { type Ext, side } from './geo'
import { glove, sleeve } from './hands'
import { cap, type Capsule, cylK, cylX, cylY, ell, finish, kbox, paintMk, type Part, parts, type PartList, plateH, type Pt, rrect, type Section, slab, slot, sweep, THREE, tube, V3, zloft } from './kit'
import { MK } from './surface'
import { GUN_TOKENS, type GunClass, HANDLE_STEEL, LENS } from './tokens'

type Level = 'fp' | 'near' | 'far'
type Vec3 = [number, number, number]
type Geo = THREE.BufferGeometry

// the reference's black 0x1a1c1d and butt pad 0x202220 are lifted to the tokens BL-99 names; its other stray colours map to tokens (BL-98 "Reference colours that are not tokens")
const B = GUN_TOKENS.body
const D = GUN_TOKENS.dark
const T = GUN_TOKENS.tube
const BL = GUN_TOKENS.black
const ST = HANDLE_STEEL
const RUB = GUN_TOKENS.buttPad
const { metal: M, poly: P, rail: RL, lens: LN, fabric: FB, wood: WD } = MK
const W = GUN_TOKENS.wood
export const LENGTH: Record<GunClass, number> = { pistol: 0.18, smg: 0.45, rifle: 0.7, shotgun: 0.72, marksman: 0.72, sniper: 0.72, lmg: 0.72, launcher: 0.7, stamped: 0.7, heavypistol: 0.26, boltsniper: 0.72 }
/** Where the two hands hold each class (the game's table, kept). */
const HOLD: Record<GunClass, { grip: Vec3; support: Vec3 }> = {
  pistol: { grip: [0.034, -0.075, -0.045], support: [-0.036, -0.08, -0.06] },
  smg: { grip: [0.034, -0.07, -0.085], support: [-0.036, -0.075, -0.305] },
  rifle: { grip: [0.034, -0.095, -0.225], support: [-0.044, -0.05, -0.43] },
  shotgun: { grip: [0.034, -0.03, -0.235], support: [-0.04, -0.05, -0.48] },
  marksman: { grip: [0.034, -0.08, -0.2], support: [-0.04, -0.02, -0.43] },
  sniper: { grip: [0.034, -0.07, -0.215], support: [-0.04, -0.02, -0.43] },
  lmg: { grip: [0.036, -0.09, -0.215], support: [-0.05, -0.04, -0.44] },
  launcher: { grip: [0.04, -0.12, -0.27], support: [-0.085, 0.0, -0.46] },
  heavypistol: { grip: [0.034, -0.08, -0.058], support: [-0.036, -0.085, -0.06] }, // BL-130: the pistol's points moved to the middle of the deeper grip (the baked arms)
  boltsniper: { grip: [0.034, -0.07, -0.195], support: [-0.04, -0.02, -0.41] }, // BL-131: the sniper's points moved 0.02 m back in the gun frame (the thumbhole grip at z -0.19, the chassis forend z -0.32 to -0.48), the mount moves the gun forward by the same
  stamped: { grip: [0.034, -0.095, -0.225], support: [-0.044, -0.05, -0.43] }, // the rifle's points: the arms are baked for them (BL-118)
}

/** A hex bolt head on a face (axis x | y | z, dir +-1). 6 sides, no slot. */
const bolt = (x: number, y: number, z: number, axis: 'x' | 'y' | 'z', dir: number, r: number, hex: number = B): Geo => {
  const h = r * 0.5
  if (axis === 'x') return cylX(x, x + dir * h, y, z, r, r, 6, hex, M)
  if (axis === 'y') return cylY(y, y + dir * h, x, z, r, r, 6, hex, M)
  return cylK(x, y, z, z + dir * h, r, r, 6, hex, M)
}
/** A comb (rail teeth): one extruded square wave across x +-hw, teeth from z a to b (a > b, both negative), n teeth, y from base to top. */
function comb(hw: number, base: number, top: number, a: number, b: number, n: number, hex: number, mk: number): Geo {
  const pitch = (a - b) / n
  const pts: Pt[] = [[-a, base]]
  const ub = -a
  for (let i = 0; i < n; i++) {
    const u0 = ub + i * pitch
    pts.push([u0, base + 0.0045], [u0, top], [u0 + pitch * 0.58, top], [u0 + pitch * 0.58, base + 0.0045])
  }
  pts.push([-b, base + 0.0045], [-b, base])
  return plateH(pts, hw * 2, 0, hex, mk)
}

/** The builders of one level, handed to the class functions. `b` adds to the body list, `t` to the top list (the `spare` mesh), each at a tier. */
interface Ctx {
  far: boolean
  fp: boolean
  body: PartList
  top: PartList
  tag(s: string): void
  /** First-person shape detail (BL-198): added to the body (`d`) or the top list (`dt`) on the first-person level only, named `userData.detail`. */
  d(name: string, o: number, ...gs: Geo[]): void
  dt(name: string, o: number, ...gs: Geo[]): void
  /** A receiver loft that is rounder in first person and counts as the detail `edges`; on the other levels it is `L`. */
  edged(o: number, secs: Section[], hex: number, mk: number): void
  b(t: number, o: number, ...gs: Geo[]): void
  t(t: number, o: number, ...gs: Geo[]): void
  K(e: Ext, hex: number, mk: number): Geo
  S(e: Ext, r: number, hex: number, mk: number): Geo
  Z(x: number, y: number, z0: number, z1: number, r0: number, r1: number, hex: number, mk: number): Geo
  L(secs: Section[], hex: number, mk: number): Geo
  R(x: number, y: number, prof: Pt[], hex: number, mk: number, n?: number): Geo
  grip(y0: number, y1: number, z0: number, z1: number, w: number, d: number, hex?: number, scallop?: boolean, mk?: number): Geo
  mag(path: Pt[], w: number, d: number, hex?: number, ribbed?: boolean): Geo
}

/** The builders of one level. Tiers: 0 outline (every level), 1 near and fp, 2 fp only. */
function ctx(level: Level): Ctx {
  const far = level === 'far'
  const fp = level === 'fp'
  const cs = fp ? 2 : 1
  const sides = far ? 6 : fp ? 16 : 12
  const body = parts()
  const top = parts()
  const inc = (t: number): boolean => (far ? t === 0 : level === 'near' ? t <= 1 : true)
  const thin = <T>(s: T[]): T[] => (far && s.length > 3 ? [s[0]!, s[s.length >> 1]!, s[s.length - 1]!] : s)
  const detail = (list: PartList, name: string, o: number, gs: Geo[]): void => {
    if (!fp) return
    for (const g of gs) g.userData.detail = name
    list.add(o, ...gs)
  }
  return {
    d: (name, o, ...gs) => detail(body, name, o, gs),
    dt: (name, o, ...gs) => detail(top, name, o, gs),
    edged: (o, secs, hex, mk) => {
      const g = zloft(thin(secs), hex, mk, far ? 1 : fp ? 3 : cs)
      if (fp) g.userData.detail = 'edges'
      body.add(o, g)
    },
    far, fp, body, top,
    tag: (s) => { body.tag = s; top.tag = s },
    b: (t, o, ...gs) => { if (inc(t)) body.add(o, ...gs) },
    t: (t, o, ...gs) => { if (inc(t)) top.add(o, ...gs) },
    K: kbox,
    S: (e, r, hex, mk) => (far ? kbox(e, hex, mk) : slab(e, r, hex, mk, cs)),
    Z: (x, y, z0, z1, r0, r1, hex, mk) => cylK(x, y, z0, z1, r0, r1, sides, hex, mk),
    L: (secs, hex, mk) => zloft(thin(secs), hex, mk, far ? 1 : cs),
    /** a rounded round-section tube along z through [z, r] pairs (front last), `y` and `x` centre */
    R: (x, y, prof, hex, mk, n = sides + 4) => sweep(thin(prof).map(([z]) => V3(x, y, z)), (i) => Array.from({ length: far ? 6 : n }, (_, k): Pt => { const a = (k / (far ? 6 : n)) * Math.PI * 2; return [thin(prof)[i]![1] * Math.cos(a), thin(prof)[i]![1] * Math.sin(a)] }), V3(0, 1, 0), hex, mk, { dir: V3(0, 0, -1) }),
    /** a swept pistol grip or forward grip: top (y0, z0) to bottom (y1, z1), width w across x, depth d along z, finger scallops */
    grip: (y0, y1, z0, z1, w, d, hex = T, scallop = true, mk = P) => {
      const n = far ? 1 : fp ? 7 : 4
      const pts = Array.from({ length: n + 1 }, (_, i) => V3(0, y0 + ((y1 - y0) * i) / n, z0 + ((z1 - z0) * i) / n))
      return sweep(pts, (i) => rrect(w - 0.0002 * i, d * (scallop && !far ? (i % 2 ? 1.06 : 0.98) : 1), 0.007, 1, 0, 0), V3(0, 0, 1), hex, mk)
    },
    /** a curved magazine through the points (y, z), width w, depth d (z), floor plate at the end */
    mag: (path, w, d, hex = D, ribbed = true) => {
      const pts = (far ? [path[0], path[path.length - 1]] : path).map(([y, z]) => V3(0, y, z))
      const curve = pts.length > 2 ? new THREE.CatmullRomCurve3(pts) : null
      const ps = curve ? curve.getPoints(fp ? 12 : 7) : pts
      const n = ps.length
      const tan = ps[n - 1].clone().sub(ps[n - 2]).normalize()
      const secs = far ? ps : [...ps, ps[n - 1].clone().addScaledVector(tan, 0.0006), ps[n - 1].clone().addScaledVector(tan, 0.012)]
      return sweep(secs, (i) => {
        const last = i >= n
        const rib = !far && ribbed && fp && !last && i % 2 === 1 ? 1.07 : 1
        const o = rrect(w + (last ? 0.0035 : 0), d + (last ? 0.005 : 0), 0.004, 1, 0, 0)
        return o.map(([u, v], k): Pt => [[1, 3, 5, 7].includes(k) ? u * rib : u, v])
      }, V3(0, 0, 1), hex, P)
    },
  }
}

// ---- shared small assemblies ----------------------------------------------------------------------------------------------------

/** Trigger guard (plate with a window) and trigger: z a to b, y top to bottom. The first-person gun draws its own curved trigger (BL-198), so the box one is near and far only. */
function guard(c: Ctx, o: number, a: number, bb: number, ytop: number, ybot: number, x = 0.008): void {
  const w = Math.abs(bb - a)
  c.b(1, o, plateH([[-a, ytop], [-bb, ytop], [-bb - 0.004, ybot + 0.022], [-bb - 0.02, ybot], [-a + 0.028, ybot], [-a + 0.006, ybot + 0.012]], x, 0, D, P, [slot(-(a + bb) / 2, (ytop + ybot) / 2 + 0.002, w * 0.5, (ytop - ybot) * 0.42)]))
  if (!c.fp) c.b(1, o, slab([-0.003, 0.003, ybot + 0.012, ytop, a - 0.028, a - 0.036], 0.001, B, M, 1))
}
/** A telescopic sight on y from z0 (eyepiece, rear) to z1 (objective, front): stepped tube, bells, turrets, rings, lenses at both ends. */
function scope(c: Ctx, y: number, z0: number, z1: number, r: number, mount: number, owner = 6): number {
  const mid = (z0 + z1) / 2
  const E = z0 - 0.03
  c.t(0, owner, c.R(0, y, [[z0 + 0.002, r * 0.8], [z0 - 0.002, r * 1.0], [z0 - 0.012, r * 1.22], [z0 - 0.028, r * 1.22], [z0 - 0.035, r], [mid + 0.05, r], [mid + 0.036, r * 1.12], [mid - 0.0, r * 1.12], [mid - 0.012, r], [z1 + 0.05, r], [z1 + 0.03, r * 1.25], [z1 + 0.012, r * 1.45], [z1, r * 1.5]], D, P, 18))
  c.t(0, owner, c.Z(0, y, z0 + 0.001, z0 - 0.003, r * 0.78, r * 0.78, LENS, LN), c.Z(0, y, z1 + 0.003, z1 - 0.001, r * 1.3, r * 1.3, LENS, LN))
  c.t(1, owner, c.Z(0, y + r + 0.012, mid + 0.006, mid - 0.006, 0.011, 0.011, D, M), c.Z(r + 0.012, y, mid + 0.006, mid - 0.006, 0.011, 0.011, D, M)) // turret caps
  c.t(1, owner, c.K([-0.007, 0.007, y + r, y + r * 1.15 + 0.004, mid - 0.012, mid + 0.012], D, M), c.K([r, r * 1.15 + 0.004, y - 0.007, y + 0.007, mid - 0.012, mid + 0.012], D, M))
  c.t(2, owner, c.Z(r + 0.0125, y, mid + 0.007, mid - 0.007, 0.013, 0.013, B, RL), c.Z(0, y + r + 0.013, mid + 0.007, mid - 0.007, 0.013, 0.013, B, RL))
  for (const f of [0.35, 0.8]) c.t(0, owner, c.S([-0.014, 0.014, mount, y - r * 0.7, z0 + (z1 - z0) * f - 0.013, z0 + (z1 - z0) * f + 0.013], 0.003, D, M))
  c.t(2, owner, bolt(0.014, mount + 0.006, z0 + (z1 - z0) * 0.35, 'x', 1, 0.0028), bolt(0.014, mount + 0.006, z0 + (z1 - z0) * 0.8, 'x', 1, 0.0028), bolt(-0.014, mount + 0.006, z0 + (z1 - z0) * 0.35, 'x', -1, 0.0028), bolt(-0.014, mount + 0.006, z0 + (z1 - z0) * 0.8, 'x', -1, 0.0028))
  return E
}
/** A slotted handguard: two plates with slots over a dark core, top cover, bottom strip. z from U0 to U1 (positive numbers, rear to front). */
function handguard(c: Ctx, o: number, U0: number, U1: number, hw: number, y0: number, y1: number, nslot: number, lowRail = true): void {
  const outline: Pt[] = [[U0, y0], [U1 - 0.008, y0], [U1, y0 + 0.008], [U1, y1 - 0.006], [U1 - 0.008, y1], [U0, y1]]
  const sl: Pt[][] = []
  for (let i = 0; i < nslot; i++) { const u = U0 + 0.028 + ((U1 - U0 - 0.056) * i) / Math.max(1, nslot - 1); const h = y1 - y0; sl.push(slot(u, y0 + h * 0.72, 0.03, 0.01), slot(u, y0 + h * 0.3, 0.03, 0.01)) }
  for (const s of [-1, 1]) c.b(1, o, plateH(outline, 0.0055, s * hw, B, M, sl))
  c.b(0, o, c.S([-hw + 0.003, hw - 0.003, y0, y1, -U0, -(U1 - 0.004)], 0.002, BL, P))
  c.b(1, o, c.S([-hw, hw, y1 - 0.0005, y1 + 0.005, -U0, -U1], 0.003, B, M))
  if (lowRail) c.b(1, o, c.S([-hw, hw, y0 - 0.005, y0 + 0.0005, -U0, -U1], 0.002, D, RL))
}
const prox = (cls: GunClass): Capsule[] => {
  const h = HOLD[cls]
  const len = LENGTH[cls]
  return [
    cap([0, 0, -0.01], [0, 0, -0.15], 0.034, 0), cap([0, 0, -0.17], [0, 0, -0.36], 0.03, 1), cap([0, 0, -0.36], [0, 0, -len * 0.85], 0.026, 2),
    cap([0, h.grip[1] + 0.03, h.grip[2]], [0, h.grip[1] - 0.04, h.grip[2]], 0.022, 5), cap([0, -0.08, -0.3], [0, -0.12, -0.31], 0.02, 4),
    cap([h.grip[0], h.grip[1], h.grip[2] + 0.02], [h.grip[0], h.grip[1], h.grip[2] - 0.02], 0.04, 10), cap([h.support[0], h.support[1], h.support[2] + 0.02], [h.support[0], h.support[1], h.support[2] - 0.02], 0.04, 11),
  ]
}

// ---- first-person shape detail (BL-198) -------------------------------------------------------------------------------------------

/** The names of the detail of each class (the table of BL-198): every name is on at least one first-person part. */
export const GUN_DETAILS: Record<GunClass, string[]> = {
  rifle: ['edges', 'port', 'pins', 'grooves', 'sights', 'guard', 'magazine', 'butt'],
  stamped: ['cover', 'pins', 'lever', 'sights', 'magazine', 'slits', 'butt'],
  marksman: ['edges', 'port', 'pins', 'turrets', 'rings', 'guard', 'magazine', 'butt'],
  sniper: ['edges', 'bolt', 'pins', 'turrets', 'lens', 'flutes', 'guard', 'butt'],
  boltsniper: ['port', 'pins', 'rail', 'magazine', 'flutes', 'slits', 'guard', 'butt'],
  smg: ['edges', 'port', 'pins', 'grooves', 'sights', 'guard', 'magazine', 'butt'],
  shotgun: ['port', 'pins', 'sights', 'grooves', 'band', 'guard', 'butt'],
  lmg: ['cover', 'rivets', 'box', 'sights', 'band', 'guard', 'butt'],
  launcher: ['rivets', 'sights', 'guard', 'endcap'],
  pistol: ['port', 'grooves', 'sights', 'pins', 'guard', 'grip'],
  heavypistol: ['grooves', 'port', 'pins', 'sights', 'guard'],
}

/** A thin box (a groove, a rib, a slot). */
const bar = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number = BL, mk: number = M): Geo => kbox([x0, x1, y0, y1, z0, z1], hex, mk)
/** A slotted pin head on a face at x, looking to the camera's side (-x). */
const pin = (x: number, y: number, z: number, r = 0.0042): Geo[] => [bolt(x, y, z, 'x', -1, r, ST), bar(x - r * 0.57, x - r * 0.45, y - 0.0006, y + 0.0006, z - r * 0.8, z + r * 0.8)]
const pins = (x: number, at: [number, number][], r?: number): Geo[] => at.flatMap(([y, z]) => pin(x, y, z, r))
/** An ejection port on the left face at x: a dark recess inside a raised lip. */
const port = (x: number, y0: number, y1: number, z0: number, z1: number): Geo[] => [
  bar(x - 0.0005, x + 0.001, y0, y1, z0, z1),
  bar(x - 0.0018, x + 0.0005, y1, y1 + 0.0016, z0, z1, ST), bar(x - 0.0018, x + 0.0005, y0 - 0.0016, y0, z0, z1, ST),
  bar(x - 0.0018, x + 0.0005, y0, y1, z0, z0 + 0.0016, ST), bar(x - 0.0018, x + 0.0005, y0, y1, z1 - 0.0016, z1, ST),
]
/** A ring around an axis along z. */
const ring = (x: number, y: number, z: number, R: number, r: number, hex: number = B): Geo => paintMk(new THREE.TorusGeometry(R, r, 5, 14).translate(x, y, z), hex, M)
/** A curved trigger below (y top, z). */
const trigger = (z: number, ytop: number, ybot: number): Geo => tube([V3(0, ytop, z), V3(0, (ytop + ybot) / 2, z + 0.004), V3(0, ybot, z - 0.002)], 0.0028, ST, M, 6, 6)
/** A rounded trigger guard: a round bar from the rear root `a` to the front root `b` (z, a > b). */
const bow = (a: number, b: number, ytop: number, ybot: number): Geo =>
  tube([V3(0, ytop, a), V3(0, ybot + 0.012, a - 0.005), V3(0, ybot, a - 0.022), V3(0, ybot, b + 0.02), V3(0, ybot + 0.018, b + 0.004), V3(0, ytop, b)], 0.0034, B, M, 14, 6)
const curveOf = (path: Pt[]): THREE.CatmullRomCurve3 => new THREE.CatmullRomCurve3(path.map(([y, z]) => V3(0, y, z)))
/** n cross ribs along a magazine's curve (path as `mag`: (y, z)). */
const crossRibs = (path: Pt[], w: number, d: number, n: number): Geo[] => Array.from({ length: n }, (_, i) => {
  const at = curveOf(path).getPoint((i + 1) / (n + 1))
  return slab([-w / 2 - 0.0018, w / 2 + 0.0018, at.y - 0.0024, at.y + 0.0024, at.z - d / 2 - 0.0012, at.z + d / 2 + 0.0012], 0.0015, B, M, 2)
})
/** Ribs along a magazine's curve, on both sides, at the z offsets. */
const sideRibs = (path: Pt[], w: number, offsets: number[]): Geo[] => [-1, 1].flatMap((s) => offsets.map((dz) => tube(curveOf(path).getPoints(8).map((at) => V3(s * (w / 2 + 0.0003), at.y, at.z + dz)), 0.0018, B, M, 10, 6)))
/** Six dark flutes on a barrel of radius r. */
const flutes = (r: number, z0: number, z1: number): Geo[] => Array.from({ length: 6 }, (_, k) => {
  const a = (k / 6) * Math.PI * 2 + Math.PI / 6
  return cylK(Math.cos(a) * r, Math.sin(a) * r, z0, z1, 0.0015, 0.0015, 5, BL, M)
})
/** The butt end: a steel butt plate with a rounded rim, four ribs and two screws on the rear face at z 0, at most 2.5 mm behind it. */
function butt(c: Ctx, hw: number, y0: number, y1: number): void {
  const cy = (y0 + y1) / 2
  const edge = rrect(hw * 2 - 0.002, y1 - y0 - 0.002, 0.009, 2, 0, cy)
  const margin = Math.min(0.02, (y1 - y0) * 0.26)
  c.d('butt', 0, slab([-hw + 0.003, hw - 0.003, y0 + 0.004, y1 - 0.004, 0.0012, -0.001], 0.008, B, M, 2))
  c.d('butt', 0, tube([...edge, edge[0]!].map(([u, v]) => V3(u, v, 0.0002)), 0.0021, B, M, edge.length * 2, 5))
  for (let i = 0; i < 4; i++) {
    const y = y0 + margin + ((y1 - y0 - 2 * margin) * i) / 3
    c.d('butt', 0, slab([-hw + 0.0055, hw - 0.0055, y - 0.0024, y + 0.0024, 0.0025, 0], 0.002, D, M, 2))
  }
  for (const y of [y0 + margin * 0.45, y1 - margin * 0.45]) c.d('butt', 0, cylK(0, y, 0.0022, -0.001, 0.0038, 0.0038, 10, B, M), bar(-0.003, 0.003, y - 0.0006, y + 0.0006, 0.0024, 0.001, D))
}

// ---- the 11 classes --------------------------------------------------------------------------------------------------------------

function rifle(c: Ctx): void {
  const { K, S, Z, L, grip, mag } = c
  c.tag('stock')
  c.b(0, 0, L([
    { z: -0.015, w: 0.04, y0: -0.086, y1: 0.034, r: 0.009 }, { z: -0.04, w: 0.037, y0: -0.078, y1: 0.044, r: 0.009 }, { z: -0.07, w: 0.034, y0: -0.062, y1: 0.046, r: 0.008 },
    { z: -0.1, w: 0.032, y0: -0.048, y1: 0.04, r: 0.007 }, { z: -0.13, w: 0.03, y0: -0.038, y1: 0.034, r: 0.006 }, { z: -0.16, w: 0.03, y0: -0.03, y1: 0.031, r: 0.006 }, { z: -0.19, w: 0.031, y0: -0.022, y1: 0.03, r: 0.006 },
  ], D, P))
  c.b(0, 0, L([{ z: 0, w: 0.036, y0: -0.09, y1: 0.028, r: 0.009 }, { z: -0.006, w: 0.04, y0: -0.092, y1: 0.032, r: 0.009 }, { z: -0.015, w: 0.04, y0: -0.088, y1: 0.034, r: 0.009 }], RUB, FB))
  c.b(1, 0, S([-0.013, 0.013, 0.0455, 0.0505, -0.04, -0.105], 0.002, GUN_TOKENS.cheekPad, FB))
  for (const s of [-1, 1]) c.b(2, 0, S([s * 0.0172, s * 0.0186, 0.0, 0.0125, -0.05, -0.12], 0.0005, D, P), S([s * 0.0165, s * 0.0178, -0.044, -0.034, -0.05, -0.12], 0.0005, D, P))
  c.b(2, 0, c.Z(0, 0.002, -0.17, -0.2, 0.0155, 0.0155, B, M), S([-0.008, 0.008, -0.075, -0.064, -0.044, -0.06], 0.003, B, M))
  c.tag('upper')
  c.edged(1, [{ z: -0.19, w: 0.034, y0: -0.014, y1: 0.03, r: 0.006 }, { z: -0.255, w: 0.034, y0: -0.014, y1: 0.03, r: 0.006 }, { z: -0.256, w: 0.034, y0: -0.014, y1: 0.0325, r: 0.006 }, { z: -0.335, w: 0.034, y0: -0.014, y1: 0.0325, r: 0.006 }, { z: -0.336, w: 0.034, y0: -0.014, y1: 0.03, r: 0.006 }, { z: -0.4, w: 0.034, y0: -0.014, y1: 0.03, r: 0.006 }], B, M)
  c.b(1, 1, K([-0.0172, -0.0168, -0.0145, -0.0115, -0.19, -0.4], BL, M), S([-0.007, 0.007, 0.03, 0.039, -0.188, -0.226], 0.002, D, M), S([-0.0205, 0.0205, 0.03, 0.0365, -0.188, -0.204], 0.002, D, M))
  c.tag('handle') // the charging handle: a mover of the reload (BL-155)
  c.b(1, 1, S([-0.006, 0.006, 0.0408, 0.0525, -0.2205, -0.2035], 0.0015, ST, M), S([-0.027, 0.027, 0.0525, 0.0625, -0.2245, -0.1995], 0.003, ST, M), cylX(0.027, 0.036, 0.0575, -0.212, 0.0075, 0.0075, 8, ST, M), cylX(-0.027, -0.036, 0.0575, -0.212, 0.0075, 0.0075, 8, ST, M)) // a T-bar on the top, behind the optic: seen from the camera on the left and above
  c.tag('upper')
  c.b(2, 1, cylX(-0.0172, -0.0205, -0.034, -0.205, 0.0048, 0.0048, 8, B, M), cylX(-0.0172, -0.0205, -0.034, -0.356, 0.0048, 0.0048, 8, B, M), bolt(-0.0172, 0.018, -0.31, 'x', -1, 0.003), bolt(-0.0172, 0.02, -0.385, 'x', -1, 0.003))
  c.tag('lower')
  c.b(0, 1, L([{ z: -0.18, w: 0.03, y0: -0.056, y1: -0.012, r: 0.005 }, { z: -0.29, w: 0.03, y0: -0.056, y1: -0.012, r: 0.005 }, { z: -0.292, w: 0.035, y0: -0.076, y1: -0.012, r: 0.005 }, { z: -0.378, w: 0.035, y0: -0.076, y1: -0.012, r: 0.005 }], B, M))
  c.b(1, 1, cylX(-0.0175, -0.0235, -0.05, -0.318, 0.0048, 0.0048, 8, D, M), cylX(-0.015, -0.0185, -0.035, -0.222, 0.0065, 0.0065, 10, D, M), S([-0.0275, -0.0185, -0.0385, -0.0325, -0.222, -0.262], 0.002, D, M))
  guard(c, 1, -0.236, -0.315, -0.056, -0.102, 0.008)
  c.tag('grip')
  c.b(0, 5, grip(-0.04, -0.15, -0.2365, -0.215, 0.031, 0.0205 + 0.0215, T))
  c.b(1, 5, S([-0.0175, 0.0175, -0.158, -0.148, -0.19, -0.238], 0.004, D, P))
  c.b(2, 5, bolt(-0.016, -0.112, -0.221, 'x', -1, 0.0035))
  c.tag('magazine')
  c.b(0, 4, mag([[-0.06, -0.335], [-0.1, -0.338], [-0.14, -0.347], [-0.18, -0.362], [-0.2, -0.374]], 0.0245, 0.03))
  c.b(1, 4, K([-0.0132, -0.0128, -0.075, -0.088, -0.35, -0.356], B, P))
  c.tag('handguard')
  handguard(c, 2, 0.4, 0.6, 0.0235, -0.028, 0.0295, c.fp ? 4 : 3)
  if (c.fp) for (let i = 0; i < 8; i++) c.b(2, 2, K([-0.0105, 0.0105, -0.0385, -0.0335, -0.425 - i * 0.0185, -0.425 - i * 0.0185 - 0.009], B, RL))
  c.b(1, 2, Z(0, 0.004, -0.388, -0.402, 0.0345, 0.0345, B, M), S([-0.03, 0.03, -0.034, 0.04, -0.595, -0.612], 0.004, D, P))
  c.b(2, 2, ...[[-0.02, 0.004], [0.02, 0.004], [0, 0.024], [0, -0.016]].map(([x, y]) => bolt(x, y, -0.612, 'z', -1, 0.0032)))
  c.tag('barrel')
  c.b(0, 3, Z(0, 0, -0.6, -0.66, 0.0088, 0.0088, B, M), Z(0, 0, -0.655, -0.7, 0.0122, 0.0116, D, M))
  c.b(1, 3, Z(0, 0, -0.645, -0.655, 0.0112, 0.0112, B, M), S([-0.0125, 0.0125, -0.0125, 0.0155, -0.614, -0.636], 0.004, D, M), cylK(0, 0.0185, -0.4, -0.614, 0.0032, 0.0032, 6, B, M), Z(0, 0, -0.697, -0.7, 0.0128, 0.0128, B, M))
  for (const z of [-0.667, -0.68]) c.b(2, 3, K([-0.0132, -0.0112, -0.0075, 0.0075, z, z - 0.007], BL, M), K([0.0112, 0.0132, -0.0075, 0.0075, z, z - 0.007], BL, M), K([-0.0075, 0.0075, 0.0112, 0.0132, z, z - 0.007], BL, M))
  c.tag('rail')
  c.t(0, 6, S([-0.0125, 0.0125, 0.0295, 0.0345, -0.19, -0.6], 0.001, D, RL))
  c.t(1, 6, comb(0.0105, 0.0345, 0.0408, -0.19, -0.226, 3, B, RL), comb(0.0105, 0.0345, 0.0408, -0.338, -0.598, c.fp ? 18 : 10, B, RL))
  c.tag('sights')
  c.t(0, 6, K([-0.0085, 0.0085, 0.033, 0.05, -0.616, -0.634], D, M))
  c.t(1, 6, K([-0.0013, 0.0013, 0.05, 0.062, -0.624, -0.626], BL, M))
  c.t(2, 6, S([-0.009, 0.009, 0.0345, 0.044, -0.4, -0.414], 0.002, D, M))
  c.tag('mount')
  c.t(1, 6, S([0.0105, 0.0195, 0.0315, 0.0415, -0.234, -0.302], 0.0015, D, M), S([-0.0195, -0.0105, 0.0315, 0.0415, -0.234, -0.302], 0.0015, D, M), S([-0.0195, 0.0195, 0.0405, 0.0555, -0.24, -0.296], 0.003, D, M))
  c.t(2, 6, cylX(0.0195, 0.03, 0.036, -0.268, 0.0052, 0.0052, 8, B, M), S([0.03, 0.0345, 0.0335, 0.0385, -0.255, -0.305], 0.0015, D, M))
  c.tag('optic')
  const OY = 0.0765
  c.t(0, 6, c.R(0, OY, [[-0.2285, 0.0205], [-0.2335, 0.0245], [-0.2435, 0.0245], [-0.2485, 0.0215], [-0.29, 0.0215], [-0.296, 0.0245], [-0.332, 0.0245], [-0.338, 0.0268]], D, P, 18))
  c.t(0, 6, Z(0, OY, -0.338, -0.358, 0.0268, 0.0275, D, P), Z(0, OY, -0.3575, -0.359, 0.0215, 0.0215, LENS, LN), Z(0, OY, -0.2275, -0.229, 0.0165, 0.0165, LENS, LN))
  c.t(1, 6, cylY(OY + 0.0215, OY + 0.0275, 0, -0.268, 0.0075, 0.0075, 10, B, M))
  c.t(2, 6, cylX(0.0215, 0.0285, OY + 0.002, -0.268, 0.0072, 0.0072, 10, B, M), cylX(-0.0215, -0.0265, OY - 0.003, -0.31, 0.005, 0.005, 8, D, P))
  c.tag('stock')
  butt(c, 0.019, -0.089, 0.031)
  c.tag('upper')
  c.d('port', 1, ...port(-0.0172, 0.0, 0.02, -0.262, -0.318))
  c.d('pins', 1, ...pins(-0.0172, [[0.006, -0.2], [-0.006, -0.245], [0.006, -0.34], [0.022, -0.2], [-0.006, -0.392]]), ...pins(-0.0178, [[-0.045, -0.35]]))
  c.d('grooves', 1, bar(-0.0176, -0.0168, 0.0235, 0.0258, -0.2, -0.395), bar(-0.0176, -0.0168, -0.0075, -0.0055, -0.255, -0.395))
  c.tag('sights')
  c.dt('sights', 6, ring(0, 0.0465, -0.208, 0.0058, 0.0022), ...[-1, 1].map((s) => slab([s * 0.0055, s * 0.0085, 0.048, 0.067, -0.619, -0.631], 0.001, D, M)))
  c.tag('lower')
  c.d('guard', 1, bow(-0.237, -0.314, -0.056, -0.104), trigger(-0.266, -0.054, -0.083))
  const curve: Pt[] = [[-0.06, -0.335], [-0.1, -0.338], [-0.14, -0.347], [-0.18, -0.362], [-0.2, -0.374]]
  c.tag('magazine')
  c.d('magazine', 4, ...crossRibs(curve, 0.0245, 0.03, 5), slab([-0.0155, 0.0155, -0.212, -0.204, -0.394, -0.358], 0.002, B, M, 2))
}

function smg(c: Ctx): void {
  const { K, S, Z, grip, mag } = c
  c.tag('stock')
  for (const s of [-1, 1]) c.b(0, 0, Z(s * 0.0125, 0.0, -0.004, -0.075, 0.0042, 0.0042, B, M)) // folded wire stock: two rods and a butt plate
  c.b(0, 0, S([-0.017, 0.017, -0.034, 0.02, 0.0, -0.008], 0.004, RUB, FB))
  c.b(1, 0, S([-0.0125, 0.0125, -0.03, -0.024, -0.008, -0.07], 0.002, D, M), cylK(0, -0.022, -0.05, -0.075, 0.003, 0.003, 6, B, M))
  c.tag('receiver')
  c.edged(1, [{ z: -0.07, w: 0.046, y0: -0.03, y1: 0.034, r: 0.01 }, { z: -0.2, w: 0.05, y0: -0.032, y1: 0.036, r: 0.011 }, { z: -0.3, w: 0.048, y0: -0.03, y1: 0.034, r: 0.01 }], B, M)
  for (let i = 0; i < (c.fp ? 9 : 5); i++) c.b(i % 2 ? 2 : 1, 1, K([0.0245, 0.0265, -0.025, 0.028, -0.12 - i * 0.02, -0.126 - i * 0.02], D, M), K([-0.0265, -0.0245, -0.025, 0.028, -0.12 - i * 0.02, -0.126 - i * 0.02], D, M))
  c.tag('handle')
  c.b(1, 1, S([-0.006, 0.006, 0.0465, 0.0535, -0.1435, -0.1265], 0.0015, ST, M), S([-0.026, 0.026, 0.0535, 0.0625, -0.1465, -0.1235], 0.003, ST, M), cylX(0.026, 0.0335, 0.058, -0.135, 0.0065, 0.0065, 8, ST, M), cylX(-0.026, -0.0335, 0.058, -0.135, 0.0065, 0.0065, 8, ST, M)) // a T-bar on the top behind the optic
  c.tag('receiver')
  c.b(2, 1, cylX(0.0245, 0.0285, -0.02, -0.12, 0.007, 0.007, 8, D, M), S([0.026, 0.03, -0.045, -0.025, -0.11, -0.125], 0.001, B, M))
  c.tag('shroud')
  c.b(0, 3, Z(0, 0, -0.3, -0.44, 0.0165, 0.0135, D, M), Z(0, 0, -0.44, -0.45, 0.014, 0.014, B, M))
  c.b(1, 3, Z(0, 0, -0.3, -0.315, 0.0185, 0.0185, B, M), Z(0, 0, -0.425, -0.44, 0.0178, 0.0178, B, M))
  for (let i = 0; i < 4; i++) c.b(2, 3, Z(0, 0, -0.33 - i * 0.022, -0.34 - i * 0.022, 0.0172, 0.0172, B, M))
  c.tag('grip')
  c.b(0, 5, grip(-0.03, -0.105, -0.0915, -0.074, 0.03, 0.033, T))
  c.b(0, 5, grip(-0.03, -0.095, -0.305, -0.305, 0.028, 0.03, D)) // forward grip
  c.b(2, 5, ...[0, 1, 2].map((i) => K([-0.0145, 0.0145, -0.045 - i * 0.017, -0.052 - i * 0.017, -0.29, -0.32], B, P)))
  guard(c, 1, -0.108, -0.14, -0.03, -0.068, 0.008)
  c.tag('magazine')
  c.b(0, 4, mag([[-0.03, -0.157], [-0.095, -0.158], [-0.16, -0.162]], 0.026, 0.035))
  c.b(1, 4, S([-0.014, 0.014, -0.17, -0.16, -0.135, -0.18], 0.004, B, M))
  c.tag('rail')
  c.t(0, 6, K([-0.0145, 0.0145, 0.034, 0.04, -0.07, -0.26], D, RL), K([-0.004, 0.004, 0.034, 0.05, -0.27, -0.285], D, M))
  c.t(1, 6, comb(0.0105, 0.04, 0.0465, -0.07, -0.26, c.fp ? 14 : 8, B, RL), K([-0.011, 0.011, 0.035, 0.046, -0.06, -0.075], D, M), K([-0.01, 0.01, 0.034, 0.05, -0.035, -0.05], D, M))
  c.tag('optic')
  c.t(0, 6, c.R(0, 0.059, [[-0.158, 0.0125], [-0.164, 0.0148], [-0.175, 0.0152], [-0.192, 0.0152], [-0.2, 0.0165], [-0.208, 0.0178]], D, P, 14))
  c.t(0, 6, Z(0, 0.059, -0.208, -0.21, 0.0148, 0.0148, LENS, LN), Z(0, 0.059, -0.157, -0.158, 0.0105, 0.0105, LENS, LN))
  c.t(1, 6, S([-0.012, 0.012, 0.044, 0.049, -0.168, -0.2], 0.002, D, M))
  c.t(2, 6, cylY(0.0735, 0.079, 0, -0.18, 0.005, 0.005, 8, B, M), ...[-1, 1].map((s) => bolt(s * 0.0115, 0.046, -0.176, 'x', s, 0.0025)))
  c.tag('stock')
  butt(c, 0.017, -0.034, 0.02)
  c.tag('receiver')
  c.d('port', 1, ...port(-0.0238, -0.006, 0.018, -0.077, -0.114))
  c.d('pins', 1, ...pins(-0.0238, [[-0.022, -0.09], [-0.022, -0.29], [0.024, -0.09], [0.024, -0.29]]))
  c.tag('shroud')
  c.d('grooves', 3, ...[0, 1, 2, 3, 4].map((i) => ring(0, 0, -0.325 - i * 0.022, 0.0165 - i * 0.0005, 0.0011, ST)))
  c.tag('grip')
  c.d('guard', 5, bow(-0.109, -0.139, -0.03, -0.069), trigger(-0.121, -0.028, -0.052))
  c.tag('magazine')
  c.d('magazine', 4, ...sideRibs([[-0.035, -0.157], [-0.095, -0.158], [-0.155, -0.162]], 0.026, [-0.008, 0.008]))
  c.tag('rail')
  c.dt('sights', 6, ring(0, 0.053, -0.277, 0.0065, 0.0018))
}

function shotgun(c: Ctx): void {
  const { K, S, Z, L, grip } = c
  const [wh, wk] = c.fp ? [W, WD] : [D, P] // oiled wood in first person only (BL-196)
  c.tag('stock')
  c.b(0, 0, L([
    { z: -0.016, w: 0.036, y0: -0.078, y1: 0.044, r: 0.009 }, { z: -0.04, w: 0.034, y0: -0.074, y1: 0.044, r: 0.009 }, { z: -0.08, w: 0.032, y0: -0.054, y1: 0.042, r: 0.008 },
    { z: -0.12, w: 0.031, y0: -0.042, y1: 0.04, r: 0.007 }, { z: -0.16, w: 0.03, y0: -0.034, y1: 0.04, r: 0.006 }, { z: -0.205, w: 0.03, y0: -0.028, y1: 0.04, r: 0.006 },
  ], wh, wk))
  c.b(0, 0, L([{ z: 0, w: 0.034, y0: -0.08, y1: 0.044, r: 0.008 }, { z: -0.008, w: 0.038, y0: -0.082, y1: 0.046, r: 0.008 }, { z: -0.016, w: 0.038, y0: -0.08, y1: 0.044, r: 0.008 }], RUB, FB))
  for (let i = 0; i < 5; i++) c.b(i % 2 ? 2 : 1, 0, S([-0.0175, 0.0175, -0.06 + i * 0.02, -0.056 + i * 0.02, -0.025 - i * 0.032, -0.04 - i * 0.032], 0.0008, c.fp ? W : BL, c.fp ? WD : FB)) // checkering bands
  c.b(2, 0, Z(0.0175, -0.01, 0, -0.012, 0.006, 0.006, D, M), ...[0, 1, 2, 3].map((i) => Z(-0.0185, -0.045 - i * 0.0, -0.1 - i * 0.015, -0.108 - i * 0.015, 0.0065, 0.0065, GUN_TOKENS.brass, M))) // side-saddle shells
  c.tag('wrist')
  c.b(0, 5, grip(0.0, -0.058, -0.2355, -0.2305, 0.032, 0.062, wh, false, wk))
  c.tag('receiver')
  c.b(0, 1, L([{ z: -0.2, w: 0.044, y0: -0.036, y1: 0.036, r: 0.01 }, { z: -0.28, w: 0.05, y0: -0.036, y1: 0.036, r: 0.011 }, { z: -0.36, w: 0.048, y0: -0.034, y1: 0.034, r: 0.011 }], B, M))
  c.b(1, 1, S([-0.018, 0.018, 0.0345, 0.044, -0.2, -0.34], 0.003, D, M), K([0.024, 0.028, -0.02, 0.02, -0.215, -0.28], D, M), K([0.025, 0.031, 0.01, 0.02, -0.25, -0.27], B, M))
  c.b(2, 1, cylX(0.0245, 0.0295, 0.0, -0.265, 0.007, 0.007, 8, D, M), S([-0.024, 0.024, -0.04, -0.034, -0.215, -0.35], 0.002, D, M))
  c.tag('barrel')
  c.b(0, 3, Z(0, 0.017, -0.36, -0.72, 0.013, 0.013, B, M), Z(0, -0.017, -0.36, -0.64, 0.011, 0.011, D, M), Z(0, 0.017, -0.64, -0.66, 0.0145, 0.0145, B, M), Z(0, -0.017, -0.64, -0.66, 0.0135, 0.0135, D, M))
  c.b(1, 3, Z(0, 0.017, -0.5, -0.52, 0.0145, 0.0145, B, M), Z(0, 0.017, -0.7, -0.72, 0.016, 0.016, D, M))
  c.tag('forend')
  c.b(0, 2, L([{ z: -0.42, w: 0.05, y0: -0.045, y1: -0.003, r: 0.012 }, { z: -0.49, w: 0.052, y0: -0.045, y1: -0.003, r: 0.012 }, { z: -0.56, w: 0.05, y0: -0.045, y1: -0.003, r: 0.012 }], wh, wk))
  for (let i = 0; i < 6; i++) c.b(i % 2 ? 2 : 1, 2, K([-0.0268, 0.0268, -0.043, -0.005, -0.43 - i * 0.02, -0.436 - i * 0.02], c.fp ? W : B, c.fp ? WD : P))
  c.b(1, 2, S([-0.024, 0.024, -0.034, 0.04, -0.5, -0.54], 0.004, D, M))
  guard(c, 1, -0.2, -0.235, -0.04, -0.085, 0.006)
  c.tag('sights')
  c.t(0, 6, K([-0.004, 0.004, 0.03, 0.045, -0.7, -0.71], B, M))
  c.t(1, 6, S([-0.0045, 0.0045, 0.029, 0.033, -0.37, -0.69], 0.001, D, M), K([-0.01, 0.01, 0.035, 0.05, -0.24, -0.26], B, M))
  for (let i = 0; i < 7; i++) c.t(1, 6, K([-0.008, 0.008, 0.03, 0.037, -0.4 - i * 0.04, -0.4 - i * 0.04 - 0.027], D, M)) // ventilated rib: posts along the barrel
  c.t(2, 6, Z(0, 0.044, -0.7, -0.712, 0.005, 0.005, B, M), ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => K([-0.0075, 0.0075, 0.03, 0.038, -0.38 - i * 0.039, -0.384 - i * 0.039], D, M)))
  c.tag('stock')
  butt(c, 0.018, -0.079, 0.043)
  c.tag('receiver')
  c.d('port', 1, ...port(-0.0245, -0.027, -0.008, -0.27, -0.335))
  c.d('pins', 1, ...pins(-0.0235, [[0.018, -0.222], [-0.024, -0.222], [0.018, -0.34], [-0.024, -0.345]]))
  c.d('guard', 1, bow(-0.201, -0.234, -0.04, -0.082), trigger(-0.216, -0.038, -0.064))
  c.tag('forend')
  c.d('grooves', 2, ...[-1, 1].flatMap((s) => [-0.037, -0.029, -0.019, -0.011].map((y) => bar(s * 0.0252, s * 0.0264, y - 0.0009, y + 0.0009, -0.424, -0.556, BL, P))))
  c.tag('barrel')
  c.d('band', 3, S([-0.0165, 0.0165, -0.031, 0.031, -0.598, -0.614], 0.008, B, M), ...pin(-0.0165, 0, -0.606))
  c.tag('sights')
  c.dt('sights', 6, ell(0, 0.0462, -0.706, 0.0032, 0.0032, 0.0032, ST, M, 10, 8), bar(-0.0025, 0.0025, 0.043, 0.0499, -0.2385, -0.2396), ring(0, 0.0425, -0.239, 0.006, 0.0012, ST))
}

function marksman(c: Ctx): void {
  const { K, S, Z, L, grip, mag } = c
  c.tag('stock')
  c.b(0, 0, L([
    { z: -0.014, w: 0.038, y0: -0.082, y1: 0.05, r: 0.009 }, { z: -0.04, w: 0.035, y0: -0.07, y1: 0.05, r: 0.009 }, { z: -0.08, w: 0.033, y0: -0.05, y1: 0.05, r: 0.008 },
    { z: -0.12, w: 0.032, y0: -0.034, y1: 0.047, r: 0.007 }, { z: -0.165, w: 0.032, y0: -0.02, y1: 0.044, r: 0.006 },
  ], D, P))
  c.b(0, 0, L([{ z: 0, w: 0.036, y0: -0.082, y1: 0.05, r: 0.009 }, { z: -0.008, w: 0.04, y0: -0.084, y1: 0.052, r: 0.009 }, { z: -0.016, w: 0.04, y0: -0.082, y1: 0.05, r: 0.009 }], RUB, FB))
  c.b(1, 0, S([-0.012, 0.012, 0.05, 0.058, -0.04, -0.15], 0.003, GUN_TOKENS.cheekPad, FB))
  for (let i = 0; i < 5; i++) c.b(2, 0, K([-0.0165, 0.0165, -0.055 + i * 0.016, -0.051 + i * 0.016, -0.02 - i * 0.026, -0.03 - i * 0.026], BL, FB))
  c.tag('receiver')
  c.edged(1, [{ z: -0.16, w: 0.036, y0: -0.04, y1: 0.034, r: 0.008 }, { z: -0.26, w: 0.04, y0: -0.04, y1: 0.034, r: 0.01 }, { z: -0.36, w: 0.04, y0: -0.04, y1: 0.034, r: 0.01 }], B, M)
  c.tag('handle')
  c.b(1, 1, K([-0.006, 0.006, 0.058, 0.0625, -0.0835, -0.0665], ST, M), S([-0.026, 0.026, 0.0625, 0.0715, -0.0865, -0.0635], 0.003, ST, M), cylX(0.026, 0.0335, 0.067, -0.075, 0.0065, 0.0065, 6, ST, M), cylX(-0.026, -0.0335, 0.067, -0.075, 0.0065, 0.0065, 6, ST, M)) // a T-bar on the top behind the scope, riding on the cheek rest
  c.tag('receiver')
  c.b(1, 1, K([0.021, 0.027, -0.012, 0.0, -0.17, -0.2], B, M), S([-0.0205, -0.0165, -0.03, -0.006, -0.265, -0.277], 0.002, D, M))
  c.b(2, 1, cylX(-0.0205, -0.0235, -0.05, -0.3, 0.0048, 0.0048, 8, D, M), K([-0.0165, -0.0145, 0.0, 0.026, -0.17, -0.355], BL, M))
  c.tag('grip')
  c.b(0, 5, grip(-0.035, -0.115, -0.196, -0.2, 0.028, 0.034, T))
  c.b(1, 5, K([-0.016, 0.016, -0.04, 0.0, -0.1, -0.16], D, P))
  guard(c, 1, -0.215, -0.26, -0.04, -0.082, 0.006)
  c.tag('magazine')
  c.b(0, 4, mag([[-0.04, -0.29], [-0.08, -0.296], [-0.115, -0.303], [-0.14, -0.31]], 0.026, 0.04))
  c.b(1, 4, K([-0.012, 0.012, -0.145, -0.14, -0.285, -0.33], B, M))
  c.tag('handguard')
  handguard(c, 2, 0.36, 0.58, 0.042, -0.03, 0.035, c.fp ? 5 : 4) // wide DMR handguard (0.092 across, the rifle's is 0.052): tells it from the rifle in top view
  c.tag('barrel')
  c.b(0, 3, Z(0, 0, -0.58, -0.72, 0.008, 0.008, B, M), K([-0.005, 0.005, 0.035, 0.062, -0.565, -0.585], D, M))
  c.b(1, 3, Z(0, 0, -0.69, -0.72, 0.012, 0.012, D, M))
  c.b(2, 3, ...[0, 1, 2].map((i) => K([-0.013, 0.013, -0.004, 0.004, -0.695 - i * 0.009, -0.699 - i * 0.009], BL, M)), Z(0, 0, -0.58, -0.6, 0.0115, 0.0115, B, M))
  c.tag('scope')
  scope(c, 0.058, -0.14, -0.34, 0.0165, 0.035)
  c.t(1, 6, c.S([-0.012, 0.012, 0.034, 0.042, -0.14, -0.57], 0.003, B, RL))
  c.tag('stock')
  butt(c, 0.019, -0.082, 0.05)
  c.tag('receiver')
  c.d('port', 1, ...port(-0.0202, -0.002, 0.018, -0.27, -0.325))
  c.d('pins', 1, ...pins(-0.02, [[-0.028, -0.19], [-0.028, -0.245], [0.02, -0.25], [-0.028, -0.345]]))
  c.d('guard', 1, bow(-0.216, -0.259, -0.04, -0.084), trigger(-0.235, -0.038, -0.062))
  c.tag('magazine')
  c.d('magazine', 4, ...crossRibs([[-0.04, -0.29], [-0.08, -0.296], [-0.115, -0.303], [-0.14, -0.31]], 0.026, 0.04, 4))
  c.tag('scope')
  c.dt('turrets', 6, ...[-0.0035, 0.0035].flatMap((dz) => [ring(0, 0.0865, -0.24 + dz, 0.0112, 0.0012, ST), ring(0.0285, 0.058, -0.24 + dz, 0.0112, 0.0012, ST)]))
  c.dt('rings', 6, ...[-0.21, -0.3].flatMap((z) => pin(-0.014, 0.047, z, 0.003)))
}

function sniper(c: Ctx): void {
  const { K, S, Z, L, grip } = c
  c.tag('stock')
  c.b(0, 0, L([
    { z: -0.016, w: 0.04, y0: -0.094, y1: 0.052, r: 0.009 }, { z: -0.045, w: 0.036, y0: -0.098, y1: 0.058, r: 0.009 }, { z: -0.1, w: 0.034, y0: -0.07, y1: 0.057, r: 0.008 },
    { z: -0.14, w: 0.032, y0: -0.05, y1: 0.05, r: 0.007 }, { z: -0.18, w: 0.032, y0: -0.03, y1: 0.034, r: 0.006 },
  ], c.fp ? W : D, c.fp ? WD : P)) // oiled wood in first person only (BL-196)
  c.b(0, 0, L([{ z: 0, w: 0.036, y0: -0.098, y1: 0.05, r: 0.009 }, { z: -0.008, w: 0.04, y0: -0.1, y1: 0.052, r: 0.009 }, { z: -0.016, w: 0.04, y0: -0.098, y1: 0.052, r: 0.009 }], RUB, FB))
  c.b(1, 0, S([-0.017, 0.017, 0.056, 0.064, -0.015, -0.12], 0.004, GUN_TOKENS.cheekPad, FB), S([-0.017, 0.017, -0.075, -0.067, -0.01, -0.17], 0.003, D, FB))
  c.b(2, 0, ...[-1, 1].map((s) => K([s * 0.008, s * 0.012, 0.045, 0.057, -0.05, -0.054], B, M)), ...[-1, 1].map((s) => Z(s * 0.0185, -0.02, -0.04, -0.14, 0.0035, 0.0035, B, M)))
  c.tag('receiver')
  c.edged(1, [{ z: -0.18, w: 0.04, y0: -0.03, y1: 0.035, r: 0.012 }, { z: -0.27, w: 0.042, y0: -0.032, y1: 0.037, r: 0.013 }, { z: -0.36, w: 0.04, y0: -0.03, y1: 0.035, r: 0.012 }], B, M)
  if (c.far) c.b(0, 1, K([0.016, 0.07, 0.004, 0.014, -0.244, -0.256], D, M))
  else {
    c.tag('bolt')
    c.b(0, 1, tube([V3(0.016, 0.01, -0.25), V3(0.036, 0.011, -0.25), V3(0.062, 0.008, -0.25)], 0.0042, D, M, 8, 4), ell(0.074, 0.008, -0.25, 0.0095, 0.0095, 0.0095, D, M, 10, 8)) // bolt handle and knob
    c.tag('receiver')
  }
  c.b(1, 1, Z(0, 0.012, -0.17, -0.19, 0.012, 0.012, D, M), K([-0.012, 0.012, -0.07, -0.03, -0.3, -0.34], D, M), K([-0.0085, 0.0085, 0.035, 0.045, -0.18, -0.36], D, RL))
  c.b(2, 1, S([-0.0015, 0.0015, 0.0355, 0.0365, -0.2, -0.34], 0.0005, BL, M), K([-0.004, 0.004, -0.075, -0.04, -0.205, -0.215], D, M))
  c.tag('grip')
  c.b(0, 5, grip(-0.03, -0.105, -0.215, -0.206, 0.026, 0.032, T))
  c.b(1, 5, S([-0.015, 0.015, -0.12, -0.105, -0.2, -0.245], 0.003, D, P))
  guard(c, 1, -0.235, -0.285, -0.032, -0.07, 0.006)
  c.tag('forend')
  c.b(0, 2, L([{ z: -0.36, w: 0.04, y0: -0.04, y1: 0.0, r: 0.01 }, { z: -0.43, w: 0.042, y0: -0.04, y1: 0.0, r: 0.01 }, { z: -0.5, w: 0.04, y0: -0.036, y1: 0.0, r: 0.01 }], D, P))
  for (let i = 0; i < 3; i++) c.b(i % 2 ? 2 : 1, 2, K([-0.0205, 0.0205, -0.03, 0.0, -0.37 - i * 0.04, -0.374 - i * 0.04], B, P))
  c.tag('barrel')
  c.b(0, 3, Z(0, 0, -0.36, -0.72, 0.009, 0.009, B, M), Z(0, 0, -0.36, -0.4, 0.0125, 0.0105, B, M))
  c.b(1, 3, Z(0, 0, -0.66, -0.72, 0.014, 0.014, D, M), ...[0, 1, 2].map((i) => Z(0, 0, -0.5 - i * 0.045, -0.505 - i * 0.045, 0.0108, 0.0108, D, M)))
  c.b(2, 3, ...[0, 1, 2, 3].map((i) => K([-0.0145, 0.0145, -0.004, 0.004, -0.672 - i * 0.012, -0.678 - i * 0.012], BL, M)))
  c.tag('scope')
  scope(c, 0.07, -0.1, -0.36, 0.026, 0.04)
  c.t(1, 6, S([-0.012, 0.012, 0.035, 0.045, -0.1, -0.36], 0.003, B, RL))
  c.t(2, 6, K([-0.034, -0.02, 0.05, 0.062, -0.2, -0.24], D, M), K([0.02, 0.034, 0.05, 0.062, -0.2, -0.24], D, M))
  c.tag('stock')
  butt(c, 0.019, -0.097, 0.051)
  c.tag('receiver')
  c.d('bolt', 1, ring(0, 0.012, -0.172, 0.012, 0.0018, ST), ring(0, 0.012, -0.183, 0.012, 0.0018, ST))
  c.d('pins', 1, ...pins(-0.0205, [[0.008, -0.2], [-0.02, -0.225], [0.008, -0.345], [-0.02, -0.33]]))
  c.d('guard', 1, bow(-0.236, -0.284, -0.031, -0.072), trigger(-0.257, -0.029, -0.052))
  c.tag('barrel')
  c.d('flutes', 3, ...flutes(0.0089, -0.405, -0.65))
  c.tag('scope')
  c.dt('turrets', 6, ...[-0.0035, 0.0035].flatMap((dz) => [ring(0, 0.108, -0.23 + dz, 0.0112, 0.0012, ST), ring(0.038, 0.07, -0.23 + dz, 0.0112, 0.0012, ST)]))
  c.dt('lens', 6, ring(0, 0.07, -0.1, 0.0222, 0.0018, ST), ring(0, 0.07, -0.359, 0.0372, 0.0017, ST))
}

function lmg(c: Ctx): void {
  const { K, S, Z, L, grip } = c
  c.tag('stock')
  c.b(0, 0, L([
    { z: -0.016, w: 0.04, y0: -0.078, y1: 0.05, r: 0.009 }, { z: -0.05, w: 0.036, y0: -0.07, y1: 0.048, r: 0.009 }, { z: -0.09, w: 0.034, y0: -0.055, y1: 0.046, r: 0.008 },
    { z: -0.16, w: 0.034, y0: -0.032, y1: 0.044, r: 0.007 },
  ], D, P))
  c.b(0, 0, L([{ z: 0, w: 0.036, y0: -0.08, y1: 0.05, r: 0.009 }, { z: -0.008, w: 0.04, y0: -0.082, y1: 0.052, r: 0.009 }, { z: -0.016, w: 0.04, y0: -0.08, y1: 0.05, r: 0.009 }], RUB, FB))
  c.b(2, 0, ...[0, 1, 2, 3].map((i) => K([-0.0175, 0.0175, -0.06 + i * 0.02, -0.056 + i * 0.02, -0.02 - i * 0.03, -0.034 - i * 0.03], BL, FB)))
  c.tag('receiver')
  c.b(0, 1, L([{ z: -0.16, w: 0.056, y0: -0.04, y1: 0.04, r: 0.01 }, { z: -0.26, w: 0.06, y0: -0.04, y1: 0.04, r: 0.012 }, { z: -0.36, w: 0.058, y0: -0.04, y1: 0.04, r: 0.012 }], B, M))
  c.tag('cover') // the feed cover plate, with its rail strip and comb below: a mover (BL-152, BL-155)
  c.b(1, 1, S([-0.026, 0.026, 0.04, 0.052, -0.2, -0.33], 0.004, D, M))
  c.tag('receiver')
  c.b(1, 1, S([-0.02, 0.02, -0.04, 0.0, -0.2, -0.3], 0.006, D, M))
  c.tag('handle') // the cocking handle: two slabs, a mover
  c.b(1, 1, S([-0.007, 0.007, 0.04, 0.054, -0.15, -0.134], 0.0015, ST, M), S([-0.028, 0.028, 0.054, 0.065, -0.1535, -0.1305], 0.003, ST, M), cylX(0.028, 0.0365, 0.0595, -0.142, 0.0075, 0.0075, 8, ST, M), cylX(-0.028, -0.0365, 0.0595, -0.142, 0.0075, 0.0075, 8, ST, M)) // a T-bar on the top behind the cover
  c.tag('receiver')
  c.b(2, 1, bolt(-0.0295, 0.02, -0.25, 'x', -1, 0.004), bolt(-0.0295, 0.02, -0.32, 'x', -1, 0.004), K([-0.03, -0.0285, -0.03, 0.03, -0.18, -0.19], BL, M))
  c.tag('grip')
  c.b(0, 5, grip(-0.04, -0.125, -0.215, -0.211, 0.03, 0.036, T))
  c.b(1, 5, K([-0.016, 0.016, -0.04, 0.0, -0.1, -0.16], D, P), K([-0.01, 0.01, -0.03, -0.012, -0.16, -0.2], D, M))
  guard(c, 1, -0.2, -0.245, -0.04, -0.075, 0.006)
  c.tag('box')
  c.b(0, 4, S([-0.05, 0.05, -0.145, -0.04, -0.26, -0.34], 0.012, D, P))
  for (let i = 0; i < 4; i++) c.b(i % 2 ? 2 : 1, 4, K([-0.0515, 0.0515, -0.14 + i * 0.022, -0.136 + i * 0.022, -0.265, -0.335], B, P))
  c.b(1, 4, S([-0.052, 0.052, -0.147, -0.135, -0.255, -0.345], 0.004, B, M))
  c.b(2, 4, ...[0, 1, 2, 3, 4, 5].map((i) => S([0.0505, 0.0585, -0.06 - i * 0.0045, -0.056 - i * 0.0045, -0.285 + (i % 2) * 0.01, -0.3 + (i % 2) * 0.01], 0.001, GUN_TOKENS.brass, M))) // belt links
  c.tag('shroud')
  c.b(0, 2, L([{ z: -0.36, w: 0.092, y0: -0.034, y1: 0.04, r: 0.016 }, { z: -0.46, w: 0.096, y0: -0.035, y1: 0.04, r: 0.016 }, { z: -0.56, w: 0.092, y0: -0.034, y1: 0.04, r: 0.016 }], B, M))
  for (const s of [-1, 1]) c.b(1, 2, plateH([[0.37, -0.03], [0.55, -0.03], [0.55, 0.036], [0.37, 0.036]], 0.004, s * 0.0485, D, M, [0, 1, 2, 3].flatMap((i) => [slot(0.4 + i * 0.045, 0.014, 0.03, 0.01), slot(0.4 + i * 0.045, -0.012, 0.03, 0.01)])))
  c.b(1, 2, S([-0.052, 0.052, -0.039, 0.044, -0.4, -0.415], 0.006, D, M), S([-0.052, 0.052, -0.039, 0.044, -0.47, -0.485], 0.006, D, M), S([-0.032, 0.032, -0.012, 0.012, -0.36, -0.4], 0.004, D, P))
  c.tag('barrel')
  c.b(0, 3, Z(0, 0, -0.56, -0.72, 0.009, 0.009, D, M), Z(0, 0, -0.7, -0.72, 0.014, 0.014, D, M))
  c.b(1, 3, Z(0, 0, -0.56, -0.575, 0.012, 0.012, D, M), ...[0, 1, 2, 3].map((i) => Z(0, 0, -0.585 - i * 0.03, -0.595 - i * 0.03, 0.0135, 0.0135, D, M)))
  c.tag('bipod')
  c.b(0, 3, K([-0.056, -0.044, -0.115, -0.035, -0.5, -0.53], D, M), K([0.044, 0.056, -0.115, -0.035, -0.5, -0.53], D, M), K([-0.056, 0.056, -0.05, -0.035, -0.5, -0.53], D, M))
  c.b(1, 3, Z(0, -0.11, -0.5, -0.53, 0.014, 0.014, D, M), K([-0.056, -0.044, -0.125, -0.115, -0.49, -0.54], B, M), K([0.044, 0.056, -0.125, -0.115, -0.49, -0.54], B, M))
  c.tag('top')
  c.t(0, 6, K([-0.008, 0.008, 0.04, 0.085, -0.4, -0.42], B, M), K([-0.008, 0.008, 0.04, 0.085, -0.5, -0.52], B, M), S([-0.013, 0.013, 0.085, 0.1, -0.4, -0.52], 0.005, B, M), K([-0.004, 0.004, 0.04, 0.06, -0.62, -0.63], D, M))
  c.tag('cover')
  c.t(1, 6, K([-0.012, 0.012, 0.04, 0.05, -0.2, -0.3], D, RL))
  c.t(2, 6, comb(0.0125, 0.052, 0.058, -0.2, -0.3, 6, D, RL))
  c.tag('top')
  c.t(2, 6, ...[0, 1, 2, 3].map((i) => K([-0.014, 0.014, 0.088, 0.098, -0.41 - i * 0.025, -0.414 - i * 0.025], B, M)))
  c.tag('stock')
  butt(c, 0.019, -0.079, 0.05)
  c.tag('cover')
  c.d('cover', 1, ...[-1, 1].map((s) => slab([s * 0.015, s * 0.022, 0.0508, 0.0545, -0.215, -0.315], 0.0012, B, M)), ...[-0.208, -0.322].flatMap((z) => pin(-0.026, 0.046, z, 0.0045)))
  c.tag('receiver')
  c.d('rivets', 1, ...[-0.18, -0.23, -0.28, -0.34].flatMap((z) => [-0.026, 0.028].map((y) => ell(-0.0285, y, z, 0.0022, 0.004, 0.004, ST, M, 8, 6))))
  c.d('guard', 1, bow(-0.2, -0.244, -0.038, -0.077), trigger(-0.219, -0.036, -0.058))
  c.tag('box')
  c.d('box', 4, ...[-0.278, -0.3, -0.322].map((z) => slab([-0.0525, -0.049, -0.132, -0.055, z - 0.004, z + 0.004], 0.0015, D, M, 2)), slab([-0.056, -0.049, -0.056, -0.042, -0.29, -0.31], 0.002, ST, M, 2))
  c.tag('barrel')
  c.d('band', 3, Z(0, 0, -0.655, -0.672, 0.0135, 0.0135, B, M), ...pin(-0.0132, 0, -0.6635, 0.0035))
  c.tag('top')
  c.dt('sights', 6, ring(0, 0.066, -0.625, 0.007, 0.0018))
}

function launcher(c: Ctx): void {
  const { K, S, Z, grip } = c
  const fp = c.fp
  const R = fp ? 0.0585 : 0.075
  const FL = fp ? 0.082 : 0.095
  c.tag('tube')
  c.b(0, 0, c.R(0, 0, [[-0.004, FL], [-0.03, FL * 0.93], [-0.1, R], [-0.62, R], [-0.636, R * 0.88], [-0.699, 0.05], [-0.7, 0.006]], T, P, 28))
  c.b(0, 0, Z(0, 0, 0.0, -0.03, FL * 0.78, FL * 0.78, D, P))
  c.b(1, 0, Z(0, 0, -0.1, -0.12, R + 0.004, R + 0.004, D, M), Z(0, 0, -0.62, -0.64, R + 0.004, R + 0.004, D, M), Z(0, 0, -0.3, -0.32, R + 0.004, R + 0.004, D, M), Z(0, 0, -0.5, -0.52, R + 0.004, R + 0.004, D, M))
  for (let i = 0; i < (fp ? 6 : 4); i++) c.b(i % 2 ? 2 : 1, 0, K([-R - 0.004, R + 0.004, -0.012, 0.012, -(fp ? 0.14 : 0.14) - i * 0.07, -(fp ? 0.14 : 0.14) - i * 0.07 - 0.008], D, P))
  c.b(1, 0, Z(0, 0, -0.66, -0.7, 0.036, 0.034, D, P))
  c.tag('grip')
  c.b(0, 5, grip(-0.055, -0.165, -0.275, -0.272, 0.032, 0.05, D))
  c.b(0, 5, S([-0.02, 0.02, -0.095, -0.055, -0.27, -0.36], 0.008, D, P))
  c.b(1, 5, S([-0.03, 0.03, -0.12, -0.085, -0.24, -0.27], 0.006, D, P), S([-0.014, 0.014, -0.165, -0.075, -0.3, -0.34], 0.004, D, P), S([-0.012, 0.012, -0.085, -0.055, -0.2, -0.27], 0.003, D, M))
  c.b(1, 5, S([-0.04, 0.04, -R - 0.012, -R + 0.006, 0, -0.1], 0.01, D, FB)) // shoulder pad
  c.tag('sight')
  c.t(0, 6, K([-0.008, 0.008, R, R + 0.03, -0.22, -0.235], D, M), K([-0.005, 0.005, R, R + 0.04, -0.58, -0.59], D, M))
  c.t(1, 6, K([-0.012, 0.012, R, R + 0.009, -0.2, -0.26], D, M), K([-0.004, 0.004, R + 0.04, R + 0.05, -0.58, -0.59], D, M))
  c.t(2, 6, ...(fp ? [S([-0.0105, 0.0105, R + 0.002, R + 0.016, -0.3, -0.5], 0.004, D, RL), K([-0.012, 0.012, R, R + 0.012, -0.22, -0.25], D, M)] : []))
  c.tag('tube')
  c.d('rivets', 0, ...[-0.11, -0.31, -0.51, -0.63].flatMap((z) => [1.75, 2.35, 2.95, 3.55].map((a) => ell(Math.cos(a) * (R + 0.0042), Math.sin(a) * (R + 0.0042), z, 0.0045, 0.0045, 0.0045, ST, M, 8, 6))))
  c.d('endcap', 0, ring(0, 0, 0.0004, 0.05, 0.0021, ST), ring(0, 0, 0.0004, 0.033, 0.0018, B), ring(0, 0, 0.0004, 0.016, 0.0018, ST))
  c.d('endcap', 0, ...Array.from({ length: 8 }, (_, i) => { const a = (i / 8) * Math.PI * 2; return cylK(Math.cos(a) * 0.0575, Math.sin(a) * 0.0575, 0.0024, -0.001, 0.0038, 0.0038, 8, ST, M) }))
  c.tag('grip')
  c.d('guard', 5, bow(-0.296, -0.345, -0.093, -0.128), trigger(-0.308, -0.092, -0.116))
  c.tag('sight')
  c.dt('sights', 6, ring(0, R + 0.0365, -0.2275, 0.0085, 0.0022), ring(0, R + 0.0405, -0.585, 0.0075, 0.0018))
}

function pistol(c: Ctx): void {
  const { K, S, Z, L, grip } = c
  c.tag('slide')
  c.b(0, 1, L([{ z: -0.002, w: 0.03, y0: -0.012, y1: 0.03, r: 0.007 }, { z: -0.04, w: 0.031, y0: -0.012, y1: 0.031, r: 0.007 }, { z: -0.1, w: 0.03, y0: -0.012, y1: 0.031, r: 0.007 }, { z: -0.16, w: 0.026, y0: -0.01, y1: 0.029, r: 0.007 }], ST, M))
  for (let i = 0; i < (c.fp ? 8 : 5); i++) c.b(i % 2 ? 2 : 1, 1, K([-0.0158, 0.0158, 0.0, 0.026, -0.02 - i * 0.007, -0.0235 - i * 0.007], ST, M))
  c.b(2, 1, ...[0, 1, 2, 3].map((i) => K([-0.0138, 0.0138, 0.0, 0.026, -0.125 - i * 0.007, -0.1285 - i * 0.007], ST, M)))
  c.tag('barrel') // the port block and the barrel tip stay in `gun` while the slide moves (BL-155, RR7)
  c.b(1, 1, K([0.0155, 0.017, -0.01, 0.026, -0.1, -0.13], D, M), Z(0, 0, -0.1, -0.18, 0.0075, 0.0075, D, M)) // the barrel runs from the slide's rear-stop front (z -0.10) to the tip, so it shows above the frame when the slide is back (inside the slide at rest)
  c.tag('frame')
  c.b(0, 1, L([{ z: -0.01, w: 0.024, y0: -0.036, y1: -0.01, r: 0.006 }, { z: -0.08, w: 0.024, y0: -0.036, y1: -0.01, r: 0.006 }, { z: -0.14, w: 0.022, y0: -0.034, y1: -0.01, r: 0.006 }], D, P))
  c.b(2, 1, S([-0.011, 0.011, -0.04, -0.034, -0.075, -0.14], 0.002, B, RL), cylX(-0.0125, -0.0155, -0.026, -0.05, 0.004, 0.004, 8, B, M), cylX(-0.012, -0.0145, -0.018, -0.115, 0.0035, 0.0035, 6, B, M))
  c.tag('grip')
  c.b(0, 5, grip(-0.02, -0.125, -0.048, -0.036, 0.027, 0.042, D))
  c.b(1, 5, S([-0.012, 0.012, -0.135, -0.12, -0.016, -0.06], 0.004, B, M))
  c.b(2, 5, S([-0.0175, -0.0155, -0.1, -0.04, -0.03, -0.062], 0.001, B, P), S([0.0155, 0.0175, -0.1, -0.04, -0.03, -0.062], 0.001, B, P), ...[0, 1, 2, 3, 4].map((i) => K([-0.0145, 0.0145, -0.11 + i * 0.012, -0.106 + i * 0.012, -0.0305 - 0.0, -0.0325], B, P)))
  guard(c, 1, -0.07, -0.112, -0.02, -0.049, 0.008)
  c.tag('sights')
  c.t(0, 6, K([-0.003, 0.003, 0.03, 0.04, -0.15, -0.16], D, M), K([-0.006, 0.006, 0.03, 0.04, -0.005, -0.016], D, M))
  c.t(1, 6, K([-0.0035, 0.0035, 0.012, 0.03, 0.0, -0.01], D, M), K([-0.0012, 0.0012, 0.0302, 0.038, -0.005, -0.016], LENS, LN))
  c.t(2, 6, Z(0, 0.038, -0.148, -0.155, 0.0035, 0.0035, D, M))
  c.tag('slide')
  c.d('port', 1, bar(-0.0112, -0.0015, 0.0298, 0.0316, -0.07, -0.108), bar(-0.0125, -0.0112, 0.029, 0.0318, -0.068, -0.11, ST), bar(-0.0112, -0.0015, 0.029, 0.0318, -0.068, -0.07, ST))
  c.d('grooves', 1, ...[0, 1, 2, 3, 4].map((i) => bar(-0.0085, 0.0085, 0.0296, 0.0315, -0.022 - i * 0.008, -0.025 - i * 0.008, ST)))
  c.tag('sights')
  c.dt('sights', 6, bar(-0.0015, 0.0015, 0.034, 0.04, -0.0046, -0.0052), bar(-0.001, 0.001, 0.036, 0.038, -0.1498, -0.1504, ST))
  c.tag('frame')
  c.d('pins', 1, ...pins(-0.0122, [[-0.023, -0.102], [-0.022, -0.033]], 0.0036), slab([-0.0152, -0.0118, -0.021, -0.0155, -0.068, -0.095], 0.0012, B, M, 2))
  c.tag('grip')
  c.d('guard', 5, bow(-0.071, -0.111, -0.022, -0.05), trigger(-0.085, -0.021, -0.041))
  c.d('grip', 5, ...[0, 1, 2, 3, 4, 5].map((i) => bar(-0.0146, -0.0128, -0.052 - i * 0.011, -0.0492 - i * 0.011, -0.03 + i * 0.0015, -0.062 + i * 0.0015, B, P)))
}

// ---- the Desert Eagle, class `heavypistol` (BL-130) ------------------------------------------------------------------------------
// The silhouette is the key-point table a.4 of specs/reference/looks-research-2026-12-17.md, in millimetres of the REAL Mark XIX with the 6 inch barrel
// (x forward from the rear of the slide, y above (+) or below (-) the bore axis), scaled by 260 / 273.1 = 0.952 so that the tang's tip is at z 0 and the
// muzzle at z -0.26: z = -(x + 31.8) * 0.952 / 1000. Plainly: they come from ONE side photograph of a chrome gun, scaled by the sourced overall length of
// 273.1 mm, measured to about +-3 to 5 mm (2 to 3 percent), perspective not removed; the bore axis is an estimate. The build is "close to the real
// pistol", not drawing-exact. Every width is UNSOURCED except the slide's 31.8 mm: the builder chose them. The parts too small for geometry (serrations,
// sight notches, rail slots, seams, screws, markings, stippling, rifling) are not drawn (BL-130); the photograph was used to measure only, never copied.
const HS = 0.952 / 1000
/** Real x (mm from the rear of the slide) to the forward distance `u` of a side plate (plateH) and to model z; real y (mm) to model y. */
const hu = (x: number): number => (x + 31.8) * HS
const hz = (x: number): number => -hu(x)
const hy = (y: number): number => y * HS
const hpts = (p: [number, number][], far = false): Pt[] => (far ? p.filter((_, i) => i % 2 === 0 || i === p.length - 1) : p).map(([x, y]): Pt => [hu(x), hy(y)])
/** The barrel block's sections: real x, top y, bottom y (the top is the barrel top, the bottom the shroud underside, then the muzzle face rising). */
const SHROUD: [number, number, number][] = [
  [85.4, 11.1, -32.7], [133.4, 11.4, -32.7], [172.8, 11.6, -31.9], [223.7, 11.8, -30.6], [231.3, 11.8, -30.5], [234.3, 11.8, -27.7],
  [236.4, 10.4, -22.6], [238.2, 7.0, -17.5], [239.7, 3.6, -9.9], [240.6, 1.8, -4.8], [241.3, 0.6, 0.0],
]

function heavypistol(c: Ctx): void {
  const { K } = c
  const W_SLIDE = 0.0303 // 31.8 mm real (sourced)
  c.tag('slide')
  const SLIDE: [number, number][] = [[0, -12], [3.7, 2.8], [6.4, 7.9], [9, 10.4], [12.2, 13], [16.5, 14.5], [18.6, 15.5], [31.8, 15.2], [45.7, 15.2], [85.1, 15.8]] // rear face leaning back, flat top, vertical front face
  if (c.far) c.b(0, 1, plateH(hpts([[0, -15.2], ...SLIDE.slice(1), [85.1, -15]]), W_SLIDE, 0, ST, M))
  else c.b(0, 1, c.L(SLIDE.map(([x, top]) => ({ z: hz(x), w: W_SLIDE, y0: hy(-15), y1: hy(top), r: 0.002 })), ST, M))
  c.tag('frame') // the frame under the slide with the beavertail tang
  c.b(0, 2, plateH(hpts([[-31.8, -27.7], [-30.4, -25.2], [-25.8, -22.6], [-18.3, -20.1], [-7.5, -17.5], [-4.6, -15], [86, -14.5], [86, -34], [114, -34], [114, -40.4], [-0.5, -40.4], [-27.7, -37.9], [-29.5, -32.8]], c.far), 0.0265, 0, B, M))
  c.tag('barrel') // the triangular barrel shroud: narrow on top, wide at the bottom, ending in the slanted muzzle face
  const fine: [number, number, number][] = c.fp ? SHROUD.flatMap((r, i) => (i > 0 && i < 4 ? [[(SHROUD[i - 1]![0] + r[0]) / 2, (SHROUD[i - 1]![1] + r[1]) / 2, (SHROUD[i - 1]![2] + r[2]) / 2], r] : [r])) : SHROUD
  const secs = c.far ? [0, 3, 6, 9, 10].map((i) => SHROUD[i]!) : fine
  c.b(0, 3, sweep(secs.map(([x]) => V3(0, 0, hz(x))), (i) => {
    const [x, top, bot] = secs[i]!
    const muzzle = x > 240 ? 0.4 : 1 // the last sections close to a ridge at the bore
    return [[-0.0135 * muzzle, hy(bot)], [0.0135 * muzzle, hy(bot)], [0.0075 * muzzle, hy(top)], [-0.0075 * muzzle, hy(top)]]
  }, V3(0, 1, 0), B, M, { dir: V3(0, 0, -1) }))
  c.tag('guard') // large rectangular-oval trigger guard merged into the shroud underside
  c.b(0, 2, plateH(hpts([[70.9, -40.4], [70.9, -64.6], [100.4, -64.6], [109.3, -64], [114.1, -61.4], [114.1, -54.4], [113.2, -49.3], [114.2, -44.2], [117, -40.4], [120.7, -37.4], [127.1, -34.1], [133.4, -32.7], [86, -32.7]]), 0.011, 0, B, M, c.far ? [] : [slot(hu(93.7), hy(-45.75), 28.2 * HS, 14.7 * HS)]))
  c.b(1, 2, plateH(hpts([[71.8, -43], [76, -43], [82.6, -52.5], [78.6, -52.5]]), 0.003, 0, B, M)) // trigger blade, 3 mm
  c.tag('grip')
  c.b(0, 5, plateH(hpts([[70.9, -40.4], [63.9, -69.6], [61.6, -79.8], [59.2, -90], [56.7, -100.1], [54.3, -110.3], [-24.5, -110.3], [-22.6, -100.1], [-17.3, -90], [-11.3, -79.8], [-6, -69.6], [-0.6, -59.5], [4.3, -49.3], [2.9, -43], [-0.5, -40.4]], c.far), 0.022, 0, B, M)) // the metal core with both straps
  const panel = hpts([[-18, -19], [61, -19], [44, -108], [-23, -108], [-22.6, -100.1], [-17.3, -90], [-11.3, -79.8], [-6, -69.6], [-0.6, -59.5], [4.3, -49.3], [2.9, -43], [-0.5, -40.4], [-27.7, -37.9], [-29.5, -32.8], [-25.8, -22.6]])
  for (const s of [-1, 1]) c.b(1, 5, plateH(panel, 0.0045, s * 0.01325, D, P)) // the black rubber panels
  if (c.fp) for (const s of [-1, 1]) c.b(2, 5, K([s * 0.0155, s * 0.0175, hy(-52), hy(-52) - 0.03, hz(30) + 0.007, hz(30) - 0.007], BL, P)) // the inset of each panel: a shape cue only
  c.tag('magazine')
  c.b(0, 4, plateH(hpts([[54.3, -108], [54.5, -115.4], [56.3, -120.5], [57.4, -125.6], [-14.7, -125.6], [-23.1, -125.6], [-24.5, -120.5], [-25, -115.4], [-24.5, -108]]), 0.0245, 0, D, P))
  c.b(0, 4, plateH(hpts([[-14.7, -130.6], [-4.1, -135.7], [0, -137.9], [33, -137.6], [53.5, -135.7], [59.3, -131.3], [57.4, -125.6], [-14.7, -125.6]]), 0.026, 0, B, M)) // the base plate, 74 mm long
  c.tag('controls')
  for (const s of [-1, 1]) {
    c.b(1, 1, cylX(s * 0.0150, s * 0.0175, hy(6), hz(20), 0.00665, 0.00665, c.fp ? 12 : 8, B, M)) // the safety's pivot plate, 13 mm across
    c.b(1, 1, plateH(hpts([[20, 6], [44, -5], [44, -8], [20, 1]]), 0.0025, s * 0.01625, B, M)) // its tab leaning forward
  }
  c.b(1, 2, c.S([-0.0176, -0.0128, hy(-21), hy(-16), hz(94.7), hz(113.7)], 0.0008, B, M)) // the slide release, on the left side only
  c.tag('spur') // exempt for the `part` mover: the slide passes through it (RR7, RR17)
  c.b(1, 1, plateH(hpts([[-10, -1.7], [-4, -17], [0, 2]]), 0.006, 0, B, M)) // the hammer spur behind the slide
  c.tag('controls')
  if (c.fp) for (const s of [-1, 1]) c.b(2, 3, cylX(s * 0.0108, s * 0.0138, hy(-17), hz(227), 0.00285, 0.00285, 10, B, M)) // gas cylinder plug on the lower front block
  c.b(1, 3, cylK(0, 0, -0.2563, -0.2587, 0.006, 0.006, c.fp ? 16 : 10, BL, P)) // the bore: a dark disc 0.001 into the muzzle face (review 2 R-n7: the face slants back from z -0.26, so at the bore centre the disc may sit 1.3 mm or more behind it and only a sliver shows; a check for look gate 2)
  c.tag('rail')
  c.t(1, 6, c.S([-0.008, 0.008, 0.009, 0.0112, hz(85), hz(222)], 0.0007, B, RL)) // one flat box from the slide front to behind the front sight, no slots
  c.tag('rearsight') // moves with the slide (BL-155)
  c.t(0, 6, c.S([-0.0055, 0.0055, 0.0135, hy(17.7), hz(18.6), hz(29.2)], 0.0006, BL, M)) // rear sight block, the highest vertex of the model
  c.tag('sights')
  c.t(0, 6, c.S([-0.002, 0.002, 0.011, 0.0132, hz(222.4), hz(228.7)], 0.0005, BL, M)) // front sight block, 2 mm above the rail
  c.tag('slide')
  c.d('grooves', 1, ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [-1, 1].map((s) => bar(s * 0.0148, s * 0.0158, hy(-11), hy(9), hz(6 + i * 4.2), hz(8 + i * 4.2), ST, M))))
  c.d('port', 1, bar(-0.012, -0.001, 0.0144, 0.0155, hz(46), hz(82), ST), bar(-0.0135, -0.012, 0.0136, 0.0158, hz(45), hz(83), ST))
  c.tag('grip')
  c.d('pins', 5, ...pins(-0.0154, [[hy(-55), hz(18)], [hy(-96), hz(8)]], 0.0038))
  c.tag('rearsight')
  c.dt('sights', 6, bar(-0.0015, 0.0015, 0.0142, hy(17.7), hz(18.4), hz(18.9), ST))
  c.tag('guard')
  c.d('guard', 2, tube([V3(0, hy(-40), hz(74)), V3(0, hy(-47), hz(75)), V3(0, hy(-54), hz(81))], 0.0026, ST, M, 8, 8), bow(hz(72), hz(118), hy(-58), hy(-66)))
}

// ---- the AWP, class `boltsniper` (BL-131) ----------------------------------------------------------------------------------------
// The silhouette is the key-point table of BL-131 (specs/requirements/guns.md), taken from specs/reference/looks-research-2026-12-17.md part b.5: the side
// view of an L115A3 photograph, moved to the AWP's short action (every station from the stock's B6 on reduced by 41 mm, the chassis front at 740) and scaled
// by 720 / 1,120 = 0.643 so that the brake's front is at z -0.72. The numbers below are already in millimetres of the MODEL (x forward from the back of the
// butt plate, y above (+) or below (-) the bore). Plainly: close to the real gun, from ONE photograph of a different rifle, accuracy about +-5 percent on
// the unshifted stations (butt, stock, grip), worse on the shifted ones, the bolt handle, the brake and the barrel taper; not drawing-exact. Every width is
// UNSOURCED (the builder chose them). The parts too small for geometry (screws on the receiver, rail slots, magazine ribs, ring bolts, tick marks, the
// reticle, bolt serrations, barrel flutes, finer brake slits) are not drawn; the photograph was used to measure only, never copied.
const bu = (v: number): number => v / 1000
/** A side-plate outline from model millimetres [x forward, y] to metres [forward distance u, y]. */
const bpts = (p: [number, number][]): Pt[] => p.map(([x, y]): Pt => [bu(x), bu(y)])
const BOLT_BUTT: [number, number][] = [[3.7, -5.5], [0.3, -95.9], [16, -94.5], [17.5, -7]] // B1 and B2, the rear face leaning so that its top is 3.4 mm forward of its bottom
const BOLT_SPACER: [number, number][] = [[17.5, -7], [16, -94.5], [49.6, -89.9], [49.6, -10.3]] // up to B3
/** The stock slab with the grip: the comb at y -10.3 to -11.8, B4 to B8 along the underside, B9 to B11 the grip. */
const BOLT_STOCK: [number, number][] = [[49.6, -10.3], [198.7, -11.8], [198.7, -59.9], [188.8, -99.9], [178.2, -99.9], [136.1, -92], [115, -83.6], [93.9, -68.5], [88.6, -68.3], [59.6, -74.3], [49.6, -89.9]]
const BOLT_CHEEK: [number, number][] = [[52.7, 3.7], [115.1, 1.9], [115.1, -9.7], [52.7, -7.9]] // 11.6 thick, top 14 above the comb
const BOLT_HOLE = { u: 155.8, y: -49.8, l: 42.2, h: 36.4 } // the thumbhole: z -0.1347 to -0.1769, y -31.6 to -68.0
const BOLT_RECEIVER: [number, number][] = [[198.7, 1], [198.7, 5], [203, 7.7], [215.1, 7.7], [225.7, 9.8], [352.2, 9.8], [352.2, 1]] // C5, C6, C7 (top 11.8 with the rail)
const BOLT_RAIL: [number, number][] = [[215.1, 7.7], [225.7, 11.8], [352.2, 11.8], [352.2, 14.8], [383.9, 14.8], [383.9, 1], [215.1, 1]] // C7, C8 and the block to z -0.3839 (top +14.8)
const BOLT_CHASSIS: [number, number][] = [[198.7, 1], [475.8, 1], [475.8, -34.8], [450.1, -33.5], [319.2, -45.3], [198.7, -45.3]] // top line, front face at z -0.4758, underside
const BOLT_PANEL: [number, number][] = [[300, -4], [470, -4], [470, -32], [450.1, -30.8], [319.2, -41.5], [300, -41.5]]
const BOLT_GUARD: [number, number][] = [[198.7, -44], [252.5, -44], [252.5, -56], [247, -64.3], [204.4, -64.3], [198.7, -60]] // ring bottom -64.3, opening z -0.2067 to -0.2449
const BOLT_MAG: [number, number][] = [[256.2, -44.3], [319.8, -44.3], [319.8, -69.6], [256.2, -74.3]] // the box shows 29 mm below the chassis; its top reaches 1 mm into the chassis (underside -45.3) so that it does not float
const BOLT_FLOOR: [number, number][] = [[255.2, -74.3], [320.8, -69.6], [320.8, -66.9], [255.2, -71.6]] // floor plate tilted 4.3 degrees
const BOLT_AXIS = 0.0377 // the scope's axis above the bore
/** The scope as frusta (z from, z to, radius from, radius to): ocular, tube, objective taper and bell (5-25x56 scaled by 0.643). */
const BOLT_SCOPE: [number, number, number, number][] = [[-0.1822, -0.1842, 0.0125, 0.014], [-0.1842, -0.2102, 0.014, 0.014], [-0.2102, -0.2202, 0.014, 0.0102], [-0.2202, -0.3852, 0.0102, 0.0102], [-0.3852, -0.4237, 0.0102, 0.0191], [-0.4237, -0.4655, 0.0191, 0.0191]]

function boltsniper(c: Ctx): void {
  const { K, Z } = c
  const sd = (p: [number, number][], w: number, hex: number, mk: number): Geo => side(bpts(p), w, 0.0015, hex, mk, c.far ? 0 : c.fp ? 3 : 2)
  const seg = c.far ? 6 : c.fp ? 16 : 12
  c.tag('stock') // polymer stock with the thumbhole: a plate with a see-through hole; the butt plate, its spacer, the cheek piece on two posts
  c.b(0, 0, plateH(bpts(BOLT_BUTT), 0.038, 0, RUB, P))
  c.b(1, 0, plateH(bpts(BOLT_SPACER), 0.036, 0, BL, P))
  c.b(0, 0, plateH(bpts(BOLT_STOCK), 0.04, 0, D, P, [slot(bu(BOLT_HOLE.u), bu(BOLT_HOLE.y), bu(BOLT_HOLE.l), bu(BOLT_HOLE.h))]))
  c.b(1, 0, plateH(bpts(BOLT_CHEEK), 0.03, 0, D, P), ...[-0.065, -0.1].map((z) => K([-0.007, 0.007, -0.0112, -0.0078, z + 0.003, z - 0.003], D, P)))
  c.tag('receiver') // the steel receiver, flat-sided, and the chassis forend with its polymer side panels
  c.b(0, 1, sd(BOLT_RECEIVER, 0.03, B, M))
  c.b(0, 2, sd(BOLT_CHASSIS, 0.032, B, M))
  for (const s of [-1, 1]) c.b(1, 2, plateH(bpts(BOLT_PANEL), 0.0025, s * 0.01725, D, P))
  if (c.fp) for (const s of [-1, 1]) for (const z of [-0.425, -0.455]) c.b(2, 2, cylX(s * 0.0185, s * 0.0207, -0.018, z, 0.003, 0.003, 10, B, M)) // 4 screw discs, 6 mm across
  c.tag('bolt') // the bolt handle bent rearward to the right, with its round knob (an ESTIMATE, BL-131)
  if (!c.far) c.b(1, 1, tube([V3(0.014, 0.004, -0.226), V3(0.034, 0.001, -0.214), V3(0.0527, -0.006, -0.203), V3(0.061, -0.011, -0.199)], 0.0025, B, M, 8, 6), ell(0.061, -0.011, -0.199, 0.00835, 0.00835, 0.00835, BL, P, 12, 8))
  c.tag('grip') // trigger guard ring, trigger blade
  c.b(0, 5, plateH(bpts(BOLT_GUARD), 0.008, 0, B, M, [slot(bu(225.8), bu(-52.6), bu(38.2), bu(11.8))]))
  c.b(1, 5, plateH(bpts([[214.5, -46.8], [218, -46.8], [220.5, -55.9], [217, -55.9]]), 0.003, 0, B, M))
  c.tag('magazine') // 5-round box magazine, floor plate
  c.b(0, 4, sd(BOLT_MAG, 0.024, B, M))
  c.b(1, 4, plateH(bpts(BOLT_FLOOR), 0.027, 0, D, P))
  c.tag('barrel') // 0.20 m of barrel in front of the chassis (z -0.4758 to -0.6752), the shank in the forend, the muzzle brake with three dark slot bars on each face
  c.b(0, 3, Z(0, 0, -0.3839, -0.4758, 0.00925, 0.00925, B, M), Z(0, 0, -0.4758, -0.6752, 0.00925, 0.0079, B, M), Z(0, 0, -0.6752, -0.72, 0.009, 0.009, B, M))
  for (const z of [-0.6855, -0.6975, -0.7095]) c.b(1, 3, K([-0.006, 0.006, 0.0085, 0.0105, z + 0.0016, z - 0.0016], BL, M), ...[-1, 1].map((s) => K([s * 0.0085, s * 0.0105, -0.005, 0.005, z + 0.0016, z - 0.0016], BL, M)))
  c.tag('rail') // the Picatinny rail with its block, in the top mesh
  c.t(1, 6, plateH(bpts(BOLT_RAIL), 0.02, 0, B, RL))
  c.tag('scope') // the telescopic sight: tube with ocular, objective taper and bell, a lens at each end, rings on the rail, the elevation turret and the side knobs
  const AY = BOLT_AXIS
  for (const [z0, z1, r0, r1] of BOLT_SCOPE) c.t(0, 6, Z(0, AY, z0, z1, r0, r1, BL, M))
  c.t(0, 6, Z(0, AY, -0.1812, -0.1832, 0.0105, 0.0105, LENS, LN), Z(0, AY, -0.4645, -0.4665, 0.017, 0.017, LENS, LN))
  for (const z of [-0.2739, -0.3414]) c.t(1, 6, Z(0, AY, z + 0.006, z - 0.006, 0.0125, 0.0125, BL, M), K([-0.008, 0.008, 0.0118, AY - 0.009, z + 0.006, z - 0.006], BL, M))
  c.t(1, 6, cylY(0.0452, 0.0705, 0, -0.31, 0.0085, 0.0085, seg, BL, M), cylY(0.0705, 0.0765, 0, -0.31, 0.0106, 0.0106, seg, BL, M)) // the elevation turret, its top at +0.0765
  c.t(1, 6, cylX(0.0085, 0.0215, AY, -0.31, 0.0093, 0.0093, seg, BL, M), cylX(-0.0215, -0.0085, AY, -0.31, 0.0093, 0.0093, seg, BL, M)) // the side knobs, 18.6 mm across
  c.tag('stock')
  butt(c, 0.019, -0.095, -0.006)
  c.tag('receiver')
  c.d('port', 1, ...port(-0.0153, 0.0015, 0.0086, -0.242, -0.302))
  c.d('pins', 1, ...pins(-0.0163, [[-0.01, -0.21], [-0.036, -0.21], [-0.01, -0.262], [-0.036, -0.284]], 0.0036), ...pins(-0.0186, [[-0.01, -0.335], [-0.027, -0.335], [-0.01, -0.385], [-0.027, -0.39]], 0.0036))
  c.d('guard', 5, bow(-0.205, -0.248, -0.056, -0.066), trigger(-0.221, -0.044, -0.058))
  c.tag('magazine')
  c.d('magazine', 4, ...[-1, 1].flatMap((s) => [-0.272, -0.288, -0.304].map((z) => slab([s * 0.0116, s * 0.0136, -0.069, -0.048, z - 0.0026, z + 0.0026], 0.0009, B, M, 2))))
  c.tag('barrel')
  c.d('flutes', 3, ...flutes(0.0086, -0.49, -0.66))
  c.d('slits', 3, ...[-0.691, -0.7035].flatMap((z) => [bar(-0.0094, 0.0094, -0.0012, 0.0012, z + 0.0014, z - 0.0014), bar(-0.0012, 0.0012, -0.0094, 0.0094, z + 0.0014, z - 0.0014)]))
  c.tag('rail')
  c.dt('rail', 6, ...Array.from({ length: 12 }, (_, i) => bar(-0.0101, 0.0101, 0.0104, 0.0121, -0.229 - i * 0.0105, -0.2335 - i * 0.0105)))
}

// ---- the AK-47, class `stamped` (BL-118) -----------------------------------------------------------------------------------------
// The silhouette is the key points of specs/reference/cs-rules-research-2026-12-17.md section b.7, in millimetres of the REAL AKM-pattern rifle
// (x along the bore from the rear of the butt plate, the muzzle at 880; y above (+) or below (-) the bore axis), scaled by 700 / 880 to the 0.70 m model.
// Plainly: they come from ONE side photograph of an unidentified AKM-pattern rifle, measured to about +-3 to 5 mm of the real rifle (2.4 to 4 mm on the model,
// perspective not removed); no dimensioned drawing exists. The build is "close to the real rifle", not drawing-exact. The widths (left to right) are UNSOURCED:
// the builder chose them (the research has only 32 mm for a replica magazine). The parts too small for geometry (selector lever, sight notch, rivets, ribs,
// compensator slits) are not drawn (BL-118); the pictures of the real rifle were used to measure only, never copied.
const AKS = 700 / 880 / 1000
/** Real x (mm from the butt) to model z; real y (mm) to model y; real x to the positive forward distance `u` of a side plate (plateH). */
const az = (x: number): number => -x * AKS
const ay = (y: number): number => y * AKS
const au = (x: number): number => x * AKS
/** A loft section from real mm: x, bottom y, top y, width (model m), corner radius. */
const sec = (x: number, y0: number, y1: number, w: number, r = 0.006): Section => ({ z: az(x), w, y0: ay(y0), y1: ay(y1), r })
/** A smooth curve through real-mm points: n + 1 samples. */
const smooth = (pts: Pt[], n: number): Pt[] => new THREE.CatmullRomCurve3(pts.map(([x, y]) => V3(x, y, 0)), false, 'centripetal').getPoints(n).map((p): Pt => [p.x, p.y])
/** A small loop (sling swivel): a stadium plate with a stadium hole, centre at real (x, y), thickness t across x. */
const loop = (x: number, y: number, t: number): Geo => plateH(slot(au(x), ay(y), 0.011, 0.0075), t, 0, D, M, [slot(au(x), ay(y), 0.0055, 0.0025)])

function stamped(c: Ctx): void {
  const { K, S } = c
  const Z = (x: number, y: number, z0: number, z1: number, r0: number, r1: number, hex: number, mk: number): Geo => cylK(x, y, z0, z1, r0, r1, c.far ? 6 : 16, hex, mk)
  const L = (s: Section[], hex: number, mk: number): Geo => (c.far ? c.L(s, hex, mk) : zloft(s, hex, mk, 2)) // round corners (12-point sections) on the near and first-person levels
  const W_MAG = 0.025
  c.tag('stock') // wooden stock, almost level with the bore, with a small drop to the toe; a metal butt plate on the back face
  c.b(0, 0, L([sec(8, -94, -1, 0.036, 0.008), sec(39, -89, -1, 0.0345, 0.008), sec(76, -78, -1, 0.033, 0.008), sec(113, -70, -1, 0.032, 0.007), sec(150, -59, -1, 0.031, 0.007), sec(165, -54, -3, 0.0308, 0.007), sec(187, -48, 1, 0.03, 0.006), sec(224, -39, 7, 0.03, 0.006), sec(236, -35, 9, 0.03, 0.005)], W, WD))
  c.b(0, 0, L([{ z: 0, w: 0.036, y0: ay(-93), y1: ay(-1), r: 0.008 }, { z: az(10), w: 0.037, y0: ay(-94.5), y1: ay(0), r: 0.008 }], B, M))
  c.b(1, 0, loop(56, -86, 0.003)) // rear sling loop under the stock
  c.tag('receiver') // the stamped body, its rounded dust cover and the front part that ends under the handguards
  c.b(0, 1, L([sec(236, -35, 8, 0.031, 0.004), sec(268, -35, 30, 0.031, 0.004), sec(445, -35, 30, 0.031, 0.004)], B, M))
  c.b(0, 1, L([sec(445, -12, 30, 0.031, 0.004), sec(535, -12, 30, 0.031, 0.004)], B, M))
  c.b(0, 1, L([sec(242, 10, 20, 0.029, 0.012), sec(268, 10, 37, 0.029, 0.012), sec(535, 10, 37, 0.029, 0.012)], D, M)) // dust cover: rises at the rear, flat on top
  c.tag('handle')
  c.b(1, 1, S([-0.034, 0.034, 0.0294, 0.0334, -0.2885, -0.2465], 0.0015, ST, M), K([0.034, 0.045, 0.0294, 0.0334, -0.281, -0.254], ST, M), K([-0.045, -0.034, 0.0294, 0.0334, -0.281, -0.254], ST, M)) // a T-bar on the dust cover (it was on the right, where the camera does not see it)
  c.tag('receiver')
  c.tag('grip') // wooden pistol grip, leaning back, wider at the top
  const GRIP: [number, number, number][] = [[-34, 277, 56], [-64, 271, 54], [-94, 267, 54], [-118, 262, 50], [-130, 262, 36]] // real y, centre x, depth
  const gp = c.far ? [GRIP[0]!, GRIP[4]!] : GRIP
  c.b(0, 5, sweep(gp.map(([y, x]) => V3(0, ay(y), az(x))), (i) => rrect(0.027, gp[i]![2] * AKS, 0.007, c.far ? 1 : 2, 0, 0), V3(0, 0, 1), W, WD))
  c.b(1, 5, S([-0.0125, 0.0125, ay(-131), ay(-125), az(285), az(240)], 0.003, B, M)) // grip cap
  c.tag('guard') // trigger guard as a loop, trigger blade
  const loopOutline: Pt[] = [[au(306), ay(-34)], [au(314), ay(-58)], [au(336), ay(-62)], [au(360), ay(-55)], [au(363), ay(-34)]]
  c.b(1, 1, plateH(loopOutline, 0.003, 0, D, M, [[[au(310), ay(-37)], [au(318), ay(-54)], [au(336), ay(-57.5)], [au(356), ay(-51)], [au(358), ay(-37)]]]))
  c.b(1, 1, K([-0.002, 0.002, ay(-55), ay(-34), az(331), az(323)], D, M))
  c.tag('magazine') // 30 round banana magazine: back and front edges through the key points, the foot well ahead of the top
  const edge = c.far ? 2 : c.fp ? 14 : 14
  const back = smooth([[390, -32], [393, -72], [412, -109], [445, -161], [487, -190]], edge)
  const front = smooth([[522, -146], [482, -117], [456, -72], [445, -35]], edge)
  const mag: Pt[] = [[390, -20], ...back, ...front, [445, -20]].map(([x, y]): Pt => [au(x!), ay(y!)])
  c.b(0, 4, plateH(mag, W_MAG, 0, D, M))
  c.b(1, 4, plateH([[487, -190], [522, -146], [517.3, -142.3], [482.3, -186.3]].map(([x, y]): Pt => [au(x!), ay(y!)]), W_MAG + 0.004, 0, B, M)) // floor plate, a little wider than the magazine
  c.tag('handguard') // wooden lower handguard with the palm swell at its rear, wooden upper handguard (heat shield) above the barrel
  c.b(0, 2, L([sec(482, 2, 18, 0.034, 0.012), sec(486, -18, 18, 0.034, 0.012), sec(493, -32, 18, 0.034, 0.012), sec(511, -34, 18, 0.034, 0.012), sec(534, -27, 18, 0.034, 0.012), sec(593, -23, 18, 0.034, 0.012), sec(644, -21, 18, 0.034, 0.012)], W, WD))
  c.b(0, 2, L([sec(535, 20, 40, 0.028, 0.01), sec(644, 20, 40, 0.028, 0.01)], W, WD))
  c.b(1, 2, S([-0.0175, 0.0175, ay(-24), ay(41), az(603), az(597)], 0.002, B, M)) // handguard retainer band (x about 600: UNSOURCED)
  c.tag('barrel') // barrel, gas tube above it, sloped gas block, cleaning rod, slant compensator
  c.b(0, 3, Z(0, 0, az(535), az(850), 0.006, 0.006, D, M)) // barrel diameter UNSOURCED
  c.b(0, 3, Z(0, ay(35) - 0.0075, az(644), az(722), 0.0075, 0.0075, B, M)) // gas tube, top at +35
  c.b(0, 3, plateH([[au(722), ay(35)], [au(737), ay(16)], [au(751), ay(5)], [au(751), -0.0085], [au(722), -0.0085]], 0.014, 0, B, M)) // gas block
  c.b(1, 3, Z(0, ay(-9.5), az(644), az(843), 0.0022, 0.0022, D, M), Z(0, ay(-9.5), az(741), az(756), 0.0035, 0.0035, D, M)) // cleaning rod and its swivel
  c.b(1, 3, loop(735, -22, 0.003)) // front sling loop under the gas block
  c.b(0, 3, L([{ z: az(843), w: 0.015, y0: -0.0075, y1: 0.0075, r: 0.0075 }, { z: az(865), w: 0.015, y0: -0.0075, y1: 0.0075, r: 0.0075 }, { z: -0.7, w: 0.015, y0: -0.0075, y1: -0.0048, r: 0.0075 }], D, M)) // slant compensator, the cut face descends forward at about 43 degrees
  c.tag('sights') // iron sights in the top mesh, so the first-person sight point follows them
  c.t(0, 6, plateH([[au(458), ay(37)], [au(458), ay(52)], [au(490), ay(50)], [au(515), ay(46)], [au(526), ay(40)], [au(535), ay(40)], [au(535), ay(37)]], 0.014, 0, D, M)) // rear sight base and leaf
  c.t(0, 6, S([-0.0065, 0.0065, ay(-9), ay(31), az(807), az(855)], 0.002, D, M)) // front sight base
  c.t(1, 6, K([-0.0015, 0.0015, ay(31), ay(45), az(822), az(838)], BL, M), K([-0.0058, -0.0033, ay(31), ay(42), az(822), az(838)], D, M), K([0.0033, 0.0058, ay(31), ay(42), az(822), az(838)], D, M)) // front post and its ears
  c.tag('stock')
  butt(c, 0.018, ay(-93), ay(-1))
  c.tag('receiver')
  c.d('cover', 1, ...[-0.312, -0.338, -0.364, -0.39].map((z) => slab([-0.0128, 0.0128, ay(36), ay(38.6), z - 0.004, z + 0.004], 0.0012, B, M, 2)))
  c.d('pins', 1, ...pins(-0.0155, [[-20, 272], [-20, 300], [-20, 332], [-28, 420], [-22, 441], [16, 292], [16, 330], [16, 400], [16, 430], [16, 505]].map(([y, x]): [number, number] => [ay(y!), az(x!)]), 0.0033))
  c.d('lever', 1, slab([-0.0192, -0.0152, ay(-9), ay(-1), az(398), az(306)], 0.0012, ST, M, 2), ...pin(-0.0192, ay(-5), az(312), 0.0055))
  const magRib = (t: number): THREE.CatmullRomCurve3 => {
    // a rib of the magazine at the share t between its back and front edges
    const back = smooth([[390, -32], [393, -72], [412, -109], [445, -161], [487, -190]], 8)
    const front = smooth([[522, -146], [482, -117], [456, -72], [445, -35]], 8).reverse()
    return new THREE.CatmullRomCurve3(back.map(([x, y], i) => V3(0, ay(y + (front[i]![1] - y) * t), az(x + (front[i]![0] - x) * t))))
  }
  c.tag('magazine')
  c.d('magazine', 4, ...[-1, 1].flatMap((s) => [0.22, 0.5, 0.78].map((t) => tube(magRib(t).getPoints(10).slice(1, 10).map((p) => V3(s * (W_MAG / 2), p.y, p.z)), 0.0019, B, M, 12, 6))))
  c.tag('barrel')
  c.d('slits', 3, ...[848, 856].map((x) => bar(-0.008, 0.008, 0.0028, 0.0052, az(x), az(x + 3.5))))
  c.tag('sights')
  c.dt('sights', 6, ...[-1, 1].map((s) => bar(s * 0.0015, s * 0.006, ay(49.5), ay(52), az(470), az(462), D, M)), ring(0, ay(34), az(830), 0.0085, 0.0014, B))
}

const BUILD: Record<GunClass, (c: Ctx) => void> = { rifle, smg, shotgun, marksman, sniper, lmg, launcher, pistol, stamped, heavypistol, boltsniper }

/** One class at a level: { body, top } part lists (not yet merged). */
function buildClass(cls: GunClass, level: Level): Ctx {
  const c = ctx(level)
  BUILD[cls](c)
  return c
}

// ---- first person ---------------------------------------------------------------------------------------------------------------

/** The support glove's rest point `S0` of a class (the game's hold table): `reload.ts` keeps a copy of it and `viewgun.test.ts` pins the copy (BL-151). */
export const supportRest = (cls: GunClass): Vec3 => [...HOLD[cls].support]
/** The glove and sleeve parts of both hands, tagged `glove` and `sleeve`; owner 10 is the grip hand, owner 11 the support hand (BL-155). */
export function handsFor(cls: GunClass): PartList {
  const hands = parts()
  const mk = (at: Vec3, side: number, owner: number): void => {
    const [x, y, z] = at
    const m = new THREE.Matrix4().makeBasis(V3(-side, 0, 0), V3(0, 0, -1), V3(0, -side, 0))
    m.setPosition(x, y, z + 0.045)
    hands.tag = 'glove'
    hands.add(owner, ...glove(-side).map((g) => g.applyMatrix4(m)))
    hands.tag = 'sleeve'
    hands.add(owner, ...sleeve(V3(x, y - 0.005, z + 0.07), V3(x + side * 0.05, y - 0.15, 0.03)))
  }
  mk(HOLD[cls].grip, 1, 10)
  mk(HOLD[cls].support, -1, 11)
  return hands
}

/** The tags of the parts that move in a reload: the magazine (box), the part (handle, bolt, cover) and the second part (the lmg's handle). Triangles are MOVED out of `gun` and `spare`, not copied (BL-155). */
const MOVERS: Record<GunClass, { mag: string; part: string[]; part2: string }> = {
  rifle: { mag: 'magazine', part: ['handle'], part2: '' },
  smg: { mag: 'magazine', part: ['handle'], part2: '' },
  marksman: { mag: 'magazine', part: ['handle'], part2: '' },
  stamped: { mag: 'magazine', part: ['handle'], part2: '' },
  pistol: { mag: '', part: ['slide', 'sights'], part2: '' },
  heavypistol: { mag: 'magazine', part: ['slide', 'rearsight'], part2: '' },
  sniper: { mag: '', part: ['bolt'], part2: '' },
  boltsniper: { mag: 'magazine', part: ['bolt'], part2: '' },
  lmg: { mag: 'box', part: ['cover'], part2: 'handle' },
  launcher: { mag: '', part: [], part2: '' },
  shotgun: { mag: '', part: [], part2: '' },
}
/**
 * The geometry the model lacks, for the `mag` mover (BL-154, BL-155). The pistol's magazine and the hidden body extensions sit in the model's own frame;
 * the Longwatch's clip (centre), the shotgun's shell (centre) and the Petrel's rocket (tail, nose toward -z) are built about their reference point
 * and `reload.ts` returns their absolute group-local point as `pos` (the file header there).
 */
function extraMag(cls: GunClass): Geo[] {
  switch (cls) {
    case 'pistol': // the new magazine, 0.024 x 0.085 x 0.030, hidden inside the grip at rest (the base plate stays in `gun`)
      return [kbox([-0.012, 0.012, -0.125, -0.04, -0.056, -0.026], D, P), kbox([-0.0105, 0.0105, -0.04, -0.034, -0.052, -0.03], B, M)]
    case 'heavypistol': // the body of the stub, extended up into the grip so a pulled magazine leaves no hole
      return [kbox([-0.009, 0.009, hy(-108), hy(-108) + 0.05, hz(36), hz(3.6)], D, P)]
    case 'boltsniper': // the body of the box, extended up into the chassis
      return [kbox([-0.0105, 0.0105, -0.0443, -0.0013, -0.3198, -0.2562], B, M)]
    case 'sniper': // a stripper clip: five brass rounds side by side along z, centred on its point (1.5 times the first size, so that it is seen: BL-151, Visibility)
      return [0, 1, 2, 3, 4].map((i) => kbox([-0.006, 0.006, -0.021, 0.021, (i - 2) * 0.0158 - 0.0068, (i - 2) * 0.0158 + 0.0068], GUN_TOKENS.brass, M))
    case 'shotgun': // one shell, 50 mm long, along z
      return [cylK(0, 0, 0.025, -0.025, 0.0095, 0.0095, 12, GUN_TOKENS.brass, M)]
    case 'launcher': // the rocket: body, nose cone and four fins, tail at the origin, 0.14 m long and 0.11 m across the body (the bore is 0.118 m: it was 0.068 m, too small to be seen at the launcher's 0.42 scale, BL-151, Visibility)
      return [
        cylK(0, 0, 0, -0.1, 0.055, 0.055, 12, B, M),
        paintMk(new THREE.ConeGeometry(0.055, 0.04, 12).rotateX(-Math.PI / 2).translate(0, 0, -0.12), D, M),
        kbox([-0.003, 0.003, 0.05, 0.085, 0, -0.04], D, M), kbox([-0.003, 0.003, -0.085, -0.05, 0, -0.04], D, M),
        kbox([0.05, 0.085, -0.003, 0.003, 0, -0.04], D, M), kbox([-0.085, -0.05, -0.003, 0.003, 0, -0.04], D, M),
      ]
    default:
      return []
  }
}

/** The first-person meshes of a class (BL-100, BL-155): `part` and `part2` are null where the class has no such mover. */
export interface FirstPerson {
  gun: Geo
  /** The top furniture; null where none is left (the pistol's sights moved into `part`). */
  spare: Geo | null
  hands: Geo
  support: Geo
  mag: Geo
  part: Geo | null
  part2: Geo | null
}
const fpCache = new Map<GunClass, FirstPerson>()
const sightBoxes = new Map<GunClass, THREE.Box3>()
/** The box of the sight triangles of a class as they were built in `spare`, before the pistols' sights moved into `part` (BL-155, RR3): the sight point of the ADS alignment boxes it (a copy: the cached box is not handed out). */
export function sightBoxOf(cls: GunClass): THREE.Box3 {
  buildFirstPerson(cls)
  return sightBoxes.get(cls)!.clone()
}
export function buildFirstPerson(cls: GunClass): FirstPerson {
  const cached = fpCache.get(cls)
  if (cached) return cached
  const c = buildClass(cls, 'fp')
  const px = prox(cls)
  const all: Part[] = [...c.body, ...c.top]
  const take = (tags: string[]): Part[] => {
    const l = all.filter((p) => tags.includes(p.g.userData.tag))
    for (const tag of tags) if (!l.some((p) => p.g.userData.tag === tag)) throw new Error(`gun class ${cls} has no part tagged ${tag}`) // a typo would silently leave the mover empty
    return l
  }
  const row = MOVERS[cls]
  const sightBox = new THREE.Box3() // the box of the triangles that were in `spare` before the slide mover was split off (BL-155, RR3): the ADS sight point of the pistols reads it
  for (const { g } of c.top) {
    g.computeBoundingBox()
    sightBox.union(g.boundingBox!)
  }
  sightBoxes.set(cls, sightBox)
  const [m, p, q] = [take(row.mag ? [row.mag] : []), take(row.part), take(row.part2 ? [row.part2] : [])]
  const moved = new Set<Part>([...m, ...p, ...q])
  const still = (l: Part[]): Part[] => l.filter((x) => !moved.has(x))
  const hands = handsFor(cls)
  const out: FirstPerson = {
    gun: finish(still(c.body), px),
    spare: still(c.top).length ? finish(still(c.top), px) : null,
    hands: finish(hands.filter((x) => x.owner === 10), px),
    support: finish(hands.filter((x) => x.owner === 11), px),
    mag: finish([...m, ...extraMag(cls).map((g): Part => ({ g, owner: 4 }))], px),
    part: p.length ? finish(p, px) : null,
    part2: q.length ? finish(q, px) : null,
  }
  fpCache.set(cls, out)
  return out
}
/** The un-merged parts of a class at a level (body and top lists), for the tests that measure single parts. */
export function partsOf(cls: GunClass, level: Level): { g: Geo; owner: number }[] {
  const c = buildClass(cls, level)
  return [...c.body, ...c.top]
}
const thirdCache = new Map<string, Geo>()
/** The soldier's gun at 'near' or 'far': ONE geometry in the gun frame, with `bao`. */
export function buildThird(cls: GunClass, level: 'near' | 'far'): Geo {
  const key = `${cls}/${level}`
  const cached = thirdCache.get(key)
  if (cached) return cached
  const c = buildClass(cls, level)
  const all = parts()
  for (const e of [...c.body, ...c.top]) all.push(e)
  all.tag = ''
  const g = finish(all, [])
  thirdCache.set(key, g)
  return g
}