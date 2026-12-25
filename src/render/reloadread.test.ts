// BL-151, "Visibility" rule (f) (Amended 2026-12-20, rack readability, phase 5b): the pull is READABLE, not only in the frame. Owner, 2026-12-20: "security trigger is not clear enough".
// The real view gun is driven through every reload; the moving part (the handle, the pistols' slide, the lmg's `part2`) is projected with the game's own camera at the
// reference frustum (FOV 90 at 16:9, 1280 x 720) at the rear stop and at the forward impact of the rack. Every loop asserts a count.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createState, equip } from '../sim/state'
import { GUNS, TICK_RATE } from '../sim/tuning'
import { DEFAULT_SETTINGS, verticalFov } from '../settings'
import { arena } from '../testing/helpers'
import { GUN_CLASS, type GunClass, viewGunGeometry } from './guns'
import { GUN_TOKENS } from './tokens'
import { gunRow, lmgDipTerms, RELOAD, rackKick, rackWindows, reloadPose } from './reload'
import { createViewGun } from './viewgun'

const ASPECT = 16 / 9
const TAN_V = Math.tan((verticalFov(DEFAULT_SETTINGS.fov, ASPECT) * Math.PI) / 360)
const TAN_H = TAN_V * ASPECT
const NEAR = 0.05
const PX_W = 1280
const PX_H = 720
/** The rule (f) numbers, BL-151: the starting values. */
const READ = {
  travelPx: { rifle: 60, smg: 60, marksman: 60, stamped: 60, lmg: 60, pistol: 40, heavypistol: 40 } as Record<string, number>, // (f1) the part's centroid moves this many px between the rear stop and the forward impact
  inFrame: 0.9, // (f2) at the rear stop at least this share of the part's vertices is in the frame
  coverMax: 0.5, // (f2) at the rear stop at most this share of the part's projected area is covered by something nearer
  steelGap: 0.2, // (f4) the part's mean vertex luminance exceeds that of the body token by at least this
}
const RACK_CLASSES = ['rifle', 'smg', 'marksman', 'stamped', 'pistol', 'heavypistol', 'lmg']
const RACK_GUNS = Object.keys(GUN_CLASS).filter((id) => RACK_CLASSES.includes(GUN_CLASS[id]!))

type V3 = [number, number, number]
const verts = (g: THREE.BufferGeometry): V3[] => {
  const seen = new Set<string>()
  const out: V3[] = []
  const p = g.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    const key = `${Math.round(p.getX(i) * 1e5)},${Math.round(p.getY(i) * 1e5)},${Math.round(p.getZ(i) * 1e5)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push([p.getX(i), p.getY(i), p.getZ(i)])
  }
  return out
}
const flat = (g: THREE.BufferGeometry): Float32Array => {
  const p = g.getAttribute('position')
  const idx = g.index
  const n = idx ? idx.count : p.count
  const a = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const k = idx ? idx.getX(i) : i
    a.set([p.getX(k), p.getY(k), p.getZ(k)], i * 3)
  }
  return a
}

/** Screen pixels (1280 x 720, origin the frame centre, y up) of a camera-space point; a point nearer than the near plane is projected as if at the near plane. */
const px = (v: THREE.Vector3): [number, number] => {
  const z = Math.max(NEAR, -v.z)
  return [(v.x / z / TAN_H) * (PX_W / 2), (v.y / z / TAN_V) * (PX_H / 2)]
}
const inFrame = (v: THREE.Vector3): boolean => v.z <= -NEAR && Math.abs(v.x) <= -v.z * TAN_H && Math.abs(v.y) <= -v.z * TAN_V

/** (f1) The projected vertex centroid of a part, in pixels. */
function centroid(vs: V3[], m: THREE.Matrix4): [number, number] {
  const v = new THREE.Vector3()
  let sx = 0
  let sy = 0
  for (const p of vs) {
    const [x, y] = px(v.set(p[0], p[1], p[2]).applyMatrix4(m))
    sx += x
    sy += y
  }
  return [sx / vs.length, sy / vs.length]
}
const share = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let n = 0
  for (const p of vs) if (inFrame(v.set(p[0], p[1], p[2]).applyMatrix4(m))) n++
  return n / vs.length
}

// ---- (f2) the depth-aware cover: a 640 x 360 grid, the part's nearest depth per cell against the nearest depth of the occluders
const GW = 640
const GH = 360
/** Rasterise triangles (clipped to the near plane) into `buf`, keeping the nearest depth (metres) per cell. */
function raster(tris: Float32Array, m: THREE.Matrix4, buf: Float32Array): void {
  const P = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  for (let t = 0; t + 8 < tris.length; t += 9) {
    for (let k = 0; k < 3; k++) P[k]!.set(tris[t + 3 * k]!, tris[t + 3 * k + 1]!, tris[t + 3 * k + 2]!).applyMatrix4(m)
    let poly = P.map((p) => p.clone())
    const out: THREE.Vector3[] = []
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!
      const b = poly[(i + 1) % poly.length]!
      const ain = a.z <= -NEAR
      const bin = b.z <= -NEAR
      if (ain) out.push(a)
      if (ain !== bin) out.push(a.clone().lerp(b, (-NEAR - a.z) / (b.z - a.z)))
    }
    poly = out
    if (poly.length < 3) continue
    // cell coordinates and 1/depth (linear in screen space)
    const s = poly.map((p) => ({ x: ((p.x / -p.z / TAN_H + 1) / 2) * GW, y: ((p.y / -p.z / TAN_V + 1) / 2) * GH, w: 1 / -p.z }))
    for (let f = 1; f + 1 < s.length; f++) {
      const a = s[0]!, b = s[f]!, c = s[f + 1]!
      const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y)
      if (Math.abs(den) < 1e-12) continue
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))), x1 = Math.min(GW - 1, Math.ceil(Math.max(a.x, b.x, c.x)))
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))), y1 = Math.min(GH - 1, Math.ceil(Math.max(a.y, b.y, c.y)))
      for (let i = x0; i <= x1; i++) {
        for (let j = y0; j <= y1; j++) {
          const X = i + 0.5, Y = j + 0.5
          const l1 = ((b.y - c.y) * (X - c.x) + (c.x - b.x) * (Y - c.y)) / den
          const l2 = ((c.y - a.y) * (X - c.x) + (a.x - c.x) * (Y - c.y)) / den
          const l3 = 1 - l1 - l2
          if (l1 < 0 || l2 < 0 || l3 < 0) continue
          const d = 1 / (l1 * a.w + l2 * b.w + l3 * c.w)
          if (d < buf[j * GW + i]!) buf[j * GW + i] = d
        }
      }
    }
  }
}
/** The share of the part's cells (inside the frame) with an occluder cell nearer than the part by more than 2 mm. */
function covered(part: [Float32Array, THREE.Matrix4][], occl: [Float32Array, THREE.Matrix4][]): number {
  const pb = new Float32Array(GW * GH).fill(Infinity)
  const ob = new Float32Array(GW * GH).fill(Infinity)
  for (const [t, m] of part) raster(t, m, pb)
  for (const [t, m] of occl) raster(t, m, ob)
  let n = 0
  let hit = 0
  for (let i = 0; i < pb.length; i++) {
    if (pb[i] === Infinity) continue
    n++
    if (ob[i]! < pb[i]! - 0.002) hit++
  }
  return n ? hit / n : 0
}

interface Read {
  id: string
  cls: GunClass
  /** (f1) pixels between the rear stop and the forward impact. */
  travel: number
  /** (f2) share of the part's vertices in the frame at the rear stop. */
  inFrame: number
  /** (f2) share of the part's area covered at the rear stop. */
  cover: number
}

/** Drive the real view gun to u (tick-resolution), return the part's matrix, and the matrices and triangles of everything that could stand in front of it. */
function at(id: string, empty: boolean, us: number[]): Read {
  const cls = GUN_CLASS[id]!
  const G = viewGunGeometry(cls)
  const pg = cls === 'lmg' ? G.part2! : G.part!
  const vs = verts(pg)
  const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  state.player.pos = [0, 0, 0]
  equip(state.player, id, 'p10')
  state.player.mag = empty ? 0 : 1
  const view = createViewGun()
  view.update(state, 0)
  const N = Math.round(GUNS[id]!.reload * TICK_RATE)
  state.player.reloading = true
  const mat = (name: string): { m: THREE.Matrix4; visible: boolean } => {
    const o = view.object.getObjectByName(name)!
    o.updateMatrix()
    return { m: view.object.matrix.clone().multiply(o.matrix), visible: o.visible }
  }
  const stops = us.map((u) => Math.round(u * N))
  const got: { m: THREE.Matrix4; cover: number; inF: number }[] = []
  const tris = { gun: flat(G.gun), spare: G.spare ? flat(G.spare) : null, support: flat(G.support), hands: flat(G.hands), mag: flat(G.mag), part: G.part ? flat(G.part) : null, part2: G.part2 ? flat(G.part2) : null }
  for (let i = 0; i <= N; i++) {
    state.player.reloadTicks = N - i
    view.update(state, 1 / 60)
    view.object.updateMatrix()
    if (!stops.includes(i)) continue
    const pm = mat(cls === 'lmg' ? 'part2' : 'part')
    expect(pm.visible, `${id} ${empty ? 'E' : 'P'} the part mesh is visible at tick ${i}`).toBe(true)
    if (cls === 'lmg') expect(mat('part').visible, `${id} the lmg's part mesh is visible at tick ${i}`).toBe(true)
    const occl: [Float32Array, THREE.Matrix4][] = [[tris.gun, mat('gun').m], [tris.support, mat('support').m], [tris.hands, mat('hands').m]]
    if (tris.spare) occl.push([tris.spare, mat('spare').m])
    const mg = mat('mag')
    if (mg.visible) occl.push([tris.mag, mg.m])
    if (cls === 'lmg' && tris.part) occl.push([tris.part, mat('part').m])
    got.push({ m: pm.m, cover: covered([[flat(pg), pm.m]], occl), inF: share(vs, pm.m) })
  }
  const [a, b] = [got[0]!, got[1]!]
  const ca = centroid(vs, a.m)
  const cb = centroid(vs, b.m)
  return { id, cls, travel: Math.hypot(ca[0] - cb[0], ca[1] - cb[1]), inFrame: a.inF, cover: a.cover }
}

const memo = new Map<string, Read>()
const read = (id: string, empty: boolean): Read => {
  const k = `${id}-${empty}`
  if (!memo.has(k)) {
    const cls = GUN_CLASS[id]!
    const rw = rackWindows(cls, empty ? RELOAD[cls].empty : RELOAD[cls].partial)
    memo.set(k, at(id, empty, [rw.back[1], rw.fwd[1]]))
  }
  return memo.get(k)!
}

/** The luminance of an authored colour: Rec. 709 weights on the sRGB values, 0 to 1. */
const lum = (hex: number): number => (0.2126 * ((hex >> 16) & 255) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255)) / 255

describe('BL-151 rule (f), rack readability: the pull is readable (phase 5b)', () => {
  it('(f1) the part moves on screen by at least 60 px (the pistols 40 px) between the rear stop and the forward impact, at 1280 x 720, for all 13 guns of the seven rack classes, empty and partial', () => {
    let n = 0
    for (const id of RACK_GUNS) {
      for (const empty of [true, false]) {
        expect(read(id, empty).travel, `${id} ${empty ? 'E' : 'P'} travel in px`).toBeGreaterThanOrEqual(READ.travelPx[GUN_CLASS[id]!]!)
        n++
      }
    }
    expect(n).toBe(26)
    expect(RACK_GUNS.length).toBe(13)
  }, 120_000)

  it('(f2) at the rear stop at least 90 percent of the part is inside the frame and at most 50 percent of its projected area is covered by a glove, a sleeve or the gun in front of it (depth-aware), 13 guns, empty and partial', () => {
    let n = 0
    for (const id of RACK_GUNS) {
      for (const empty of [true, false]) {
        const r = read(id, empty)
        expect(r.inFrame, `${id} ${empty ? 'E' : 'P'} share of the part in the frame`).toBeGreaterThanOrEqual(READ.inFrame)
        expect(r.cover, `${id} ${empty ? 'E' : 'P'} share of the part covered`).toBeLessThanOrEqual(READ.coverMax)
        n++
      }
    }
    expect(n).toBe(26)
  }, 120_000)

  it('(f4) the part (the handle, the slide, the lmg cocking handle) is a lighter steel than the receiver: its mean vertex luminance is at least 0.20 above that of the body token, in all seven rack classes', () => {
    let n = 0
    const body = lum(GUN_TOKENS.body)
    for (const cls of RACK_CLASSES as GunClass[]) {
      const G = viewGunGeometry(cls)
      const g = cls === 'lmg' ? G.part2! : G.part!
      const c = g.getAttribute('color')
      let s = 0
      for (let i = 0; i < c.count; i++) {
        s += lum(new THREE.Color(c.getX(i), c.getY(i), c.getZ(i)).getHex(THREE.SRGBColorSpace))
      }
      expect(s / c.count - body, `${cls}: luminance gap of the part to the body token`).toBeGreaterThanOrEqual(READ.steelGap)
      n++
    }
    expect(n).toBe(7)
  })

  it('(f3) the kick: the gun channel gets a bump of dip +8 mm and pitch +1.5 degrees at the forward impact of the rack, decaying to 0 over 0.12 s, and half of it at the rear stop; reloadPose carries it, scaled by shake', () => {
    const TMIN: Record<string, number> = { rifle: 2.2, smg: 1.6, marksman: 2.4, stamped: 2.5, pistol: 1.4, heavypistol: 2.2, lmg: 3.0 } // the shortest gun of each class
    let n = 0
    for (const cls of RACK_CLASSES as GunClass[]) {
      const T = TMIN[cls]!
      const list = RELOAD[cls].empty
      const rw = rackWindows(cls, list)
      const f = rackKick(cls, rw.fwd[1], T, list)
      expect(f.dip).toBe(0)
      expect(f.pitch).toBe(0)
      let pk = 0
      let pp = 0
      for (let t = 0; t <= 0.13; t += 0.001) {
        const k = rackKick(cls, rw.fwd[1] + t / T, T, list)
        pk = Math.max(pk, k.dip)
        pp = Math.max(pp, k.pitch)
        if (t >= 0.12) expect(k.dip, `${cls} dip at ${t}`).toBeCloseTo(0, 12)
      }
      expect(pk, `${cls} impact dip`).toBeCloseTo(0.008, 4)
      expect(pp, `${cls} impact pitch`).toBeCloseTo(1.5, 3)
      let hb = 0
      for (let t = 0; t <= 0.13; t += 0.001) hb = Math.max(hb, rackKick(cls, rw.back[1] + t / T, T, list).dip)
      expect(hb, `${cls} rear stop dip`).toBeCloseTo(0.004, 4)
      // the pose carries it: the difference of the gun channel between shake 1 and shake 0 at the peak instant is the kick (plus the lmg's own weight bumps), a quarter of it at shake 0.25
      const u = rw.fwd[1] + 0.06 / T
      const lmgTerms = cls === 'lmg' ? lmgDipTerms(u, T) : { rise: 0, seat: 0, settle: 0 }
      const extra = lmgTerms.rise + lmgTerms.seat + lmgTerms.settle
      const d1 = reloadPose(cls, u, T, true, 1).gun.dip - reloadPose(cls, u, T, true, 0).gun.dip
      const d4 = reloadPose(cls, u, T, true, 0.25).gun.dip - reloadPose(cls, u, T, true, 0).gun.dip
      expect(d1 - extra, `${cls} pose dip`).toBeCloseTo(0.008, 9)
      expect(d4 - 0.25 * extra, `${cls} pose dip at shake 0.25`).toBeCloseTo(0.002, 9)
      // the pitch half: the same pose difference on the pitch channel, against the spec's own numbers (1.5 degrees x sin^2(pi t / 0.12), t the seconds after the instant; half of it at the rear stop).
      // The pitch also carries the wobble term 0.5 x shake x wobble x g x cos(pi u T) (the class row's wobble; g, the gun's share, is the shake-0 dip over the row's dip), which is taken out.
      for (const [at, size] of [[rw.fwd[1], 1], [rw.back[1], 0.5]] as const) {
        for (const t of [0.03, 0.06, 0.09]) {
          const uk = at + t / T
          const want = 1.5 * size * Math.sin((Math.PI * t) / 0.12) ** 2
          const g = reloadPose(cls, uk, T, true, 0).gun.dip / gunRow(cls).dip
          for (const sh of [1, 0.25]) {
            const dp = reloadPose(cls, uk, T, true, sh).gun.pitch - reloadPose(cls, uk, T, true, 0).gun.pitch
            const wobble = 0.5 * sh * gunRow(cls).wobble * g * Math.cos(Math.PI * uk * T)
            expect(dp - wobble, `${cls} pose pitch kick at ${size === 1 ? 'the forward impact' : 'the rear stop'} + ${t} s, shake ${sh}`).toBeCloseTo(sh * want, 6)
          }
        }
      }
      n++
    }
    // the classes without a rack carry none
    for (const cls of ['sniper', 'boltsniper', 'launcher', 'shotgun'] as GunClass[]) expect(rackKick(cls, 0.8, 3, RELOAD[cls].empty)).toEqual({ dip: 0, pitch: 0 })
    expect(n).toBe(7)
  })
})
