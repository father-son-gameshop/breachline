// BL-162, "Visibility": the shot cycle is SEEN. The real view gun is driven through every tick of the cycle (and 12 ticks after it) with the game's own camera constants; the gun, the firing hand, the bolt
// handle and the casing are measured against the frame (the method of reloadvis.test.ts). Every loop asserts a count.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { BOLT, boltWindow } from '../sim/bolt'
import { createState, equip, type SimEvent } from '../sim/state'
import { BODY } from '../sim/tuning'
import { DEFAULT_SETTINGS, verticalFov } from '../settings'
import { arena } from '../testing/helpers'
import { CASING, casingFlight } from './casing'
import { handsFor } from './gunparts'
import { type GunClass, viewGunGeometry } from './guns'
import { BOLT_CYCLE } from './reload'
import { createViewGun } from './viewgun'
import type { Vec3 } from '../map/map'

const ASPECT = 16 / 9
const TAN_V = Math.tan((verticalFov(DEFAULT_SETTINGS.fov, ASPECT) * Math.PI) / 360)
const TAN_H = TAN_V * ASPECT
const NEAR = 0.05
const VIS = { gunMinIn: 0.65, handMinIn: 0.25, cover: 0.15, casingRun: 9 }

type V3 = [number, number, number]
const uniqV = (g: THREE.BufferGeometry): V3[] => {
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
const inFrame = (v: THREE.Vector3): boolean => v.z <= -NEAR && Math.abs(v.x) <= -v.z * TAN_H && Math.abs(v.y) <= -v.z * TAN_V
const frac = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let n = 0
  for (const p of vs) if (inFrame(v.set(p[0], p[1], p[2]).applyMatrix4(m))) n++
  return n / vs.length
}
const nearest = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let z = Infinity
  for (const p of vs) z = Math.min(z, -v.set(p[0], p[1], p[2]).applyMatrix4(m).z)
  return z
}
/** The share of the screen-space box of a part's vertices that lies inside the frame (a part behind the near plane counts as outside). */
const boxIn = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of vs) {
    v.set(p[0], p[1], p[2]).applyMatrix4(m)
    const z = Math.max(NEAR, -v.z)
    const sx = v.x / z / TAN_H
    const sy = v.y / z / TAN_V
    x0 = Math.min(x0, sx), x1 = Math.max(x1, sx), y0 = Math.min(y0, sy), y1 = Math.max(y1, sy)
  }
  const area = (x1 - x0) * (y1 - y0)
  const ix = Math.max(0, Math.min(1, x1) - Math.max(-1, x0))
  const iy = Math.max(0, Math.min(1, y1) - Math.max(-1, y0))
  return area > 0 ? (ix * iy) / area : 0
}
const GW = 64
const GH = 36
/** The share of the frame (a 64 x 36 grid of cell centres) covered by the UNION of the triangles of the given meshes, each triangle clipped to the near plane first (the measure of reloadvis.test.ts). */
function coverage(parts: [Float32Array, THREE.Matrix4][]): number {
  const hit = new Uint8Array(GW * GH)
  for (const [tris, m] of parts) {
    const pts: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    for (let t = 0; t + 8 < tris.length; t += 9) {
      for (let k = 0; k < 3; k++) pts[k]!.set(tris[t + 3 * k]!, tris[t + 3 * k + 1]!, tris[t + 3 * k + 2]!).applyMatrix4(m)
      const poly = pts.map((p) => p.clone())
      const out: THREE.Vector3[] = []
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!
        const b = poly[(i + 1) % poly.length]!
        const ain = a.z <= -NEAR
        const bin = b.z <= -NEAR
        if (ain) out.push(a)
        if (ain !== bin) out.push(a.clone().lerp(b, (-NEAR - a.z) / (b.z - a.z)))
      }
      if (out.length < 3) continue
      const sp = out.map((p) => [p.x / -p.z / TAN_H, p.y / -p.z / TAN_V])
      const x0 = Math.max(0, Math.floor(((Math.min(...sp.map((p) => p[0]!)) + 1) / 2) * GW - 0.5))
      const x1 = Math.min(GW - 1, Math.ceil(((Math.max(...sp.map((p) => p[0]!)) + 1) / 2) * GW - 0.5))
      const y0 = Math.max(0, Math.floor(((Math.min(...sp.map((p) => p[1]!)) + 1) / 2) * GH - 0.5))
      const y1 = Math.min(GH - 1, Math.ceil(((Math.max(...sp.map((p) => p[1]!)) + 1) / 2) * GH - 0.5))
      for (let i = x0; i <= x1; i++) {
        for (let j = y0; j <= y1; j++) {
          const px = ((i + 0.5) / GW) * 2 - 1
          const py = ((j + 0.5) / GH) * 2 - 1
          let pos = 0
          let neg = 0
          for (let k = 0; k < sp.length; k++) {
            const a = sp[k]!
            const b = sp[(k + 1) % sp.length]!
            const cr = (b[0]! - a[0]!) * (py - a[1]!) - (b[1]! - a[1]!) * (px - a[0]!)
            if (cr > 0) pos++
            else if (cr < 0) neg++
          }
          if (pos === 0 || neg === 0) hit[j * GW + i] = 1
        }
      }
    }
  }
  let n = 0
  for (const h of hit) n += h
  return n / (GW * GH)
}

interface Parts {
  gun: V3[]
  grip: V3[]
  support: V3[]
  part: V3[]
  mag: V3[]
  tris: { support: Float32Array; hands: Float32Array }
}
const cache = new Map<GunClass, Parts>()
function partsOfClass(cls: GunClass): Parts {
  let c = cache.get(cls)
  if (!c) {
    const g = viewGunGeometry(cls)
    const glove = (owner: number): V3[] => {
      const seen = new Set<string>()
      const out: V3[] = []
      for (const x of handsFor(cls).filter((y) => y.g.userData.tag === 'glove' && y.owner === owner)) for (const v of uniqV(x.g)) if (!seen.has(v.join())) (seen.add(v.join()), out.push(v))
      return out
    }
    c = { gun: [...uniqV(g.gun), ...uniqV(g.spare!)], grip: glove(10), support: glove(11), part: uniqV(g.part!), mag: uniqV(g.mag), tris: { support: flat(g.support), hands: flat(g.hands) } }
    cache.set(cls, c)
  }
  return c
}

interface Sample {
  s: number
  v: number
  adsT: number
  gun: number
  grip: number
  part: number
  cover: number
  near: number
}
const shotOf = (tick: number, weapon: string): SimEvent => ({ type: 'shot', tick, actorId: 1, weapon, suppressed: false })
/** The cycle of `weapon`, tick by tick from the shot (tick 100) to `W + 12`; `ads(s)` is the aim progress of the sim at tick `s`. */
function measure(weapon: string, cls: GunClass, ads: (s: number) => number, last: number): Sample[] {
  const P = partsOfClass(cls)
  const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  state.player.pos = [0, 0, 0]
  equip(state.player, weapon, 'p10')
  state.tick = 100
  const view = createViewGun()
  view.update(state, 0)
  const W = boltWindow(weapon)
  const mat = (name: string): { m: THREE.Matrix4; visible: boolean } => {
    const o = view.object.getObjectByName(name)!
    o.updateMatrix()
    return { m: view.object.matrix.clone().multiply(o.matrix), visible: o.visible }
  }
  const out: Sample[] = []
  for (let s = 0; s <= last; s++) {
    state.tick = 100 + s
    state.player.adsT = ads(s)
    view.update(state, 1 / 60, s === 0 ? [shotOf(100, weapon)] : [])
    view.object.updateMatrix()
    const gun = mat('gun').m
    const hands = mat('hands')
    const sup = mat('support')
    const part = mat('part')
    const mag = mat('mag')
    const near = Math.min(nearest(P.gun, gun), nearest(P.grip, hands.m), nearest(P.support, sup.m), nearest(P.part, part.m), mag.visible ? nearest(P.mag, mag.m) : Infinity)
    out.push({ s, v: s / W, adsT: state.player.adsT, gun: boxIn(P.gun, gun), grip: frac(P.grip, hands.m), part: frac(P.part, part.m), cover: coverage([[P.tris.support, sup.m], [P.tris.hands, hands.m]]), near })
  }
  return out
}
const GUNS: [string, GunClass][] = [['longwatch', 'sniper'], ['awp', 'boltsniper']]
const simAds = (s: number): number => Math.max(0, 1 - (s + 1) / BOLT.dropTicks) // the sim: 1 falling by 1/6 a tick, then 0
const memo = new Map<string, Sample[]>()
const run = (weapon: string, cls: GunClass, kind: 'sim' | 0 | 0.5 | 1): Sample[] => {
  const k = `${weapon}-${kind}`
  if (!memo.has(k)) memo.set(k, kind === 'sim' ? measure(weapon, cls, simAds, boltWindow(weapon) + 12) : measure(weapon, cls, () => kind, 6))
  return memo.get(k)!
}
const each = (f: (weapon: string, cls: GunClass, kind: 'sim' | 0 | 0.5 | 1, s: Sample[]) => void): number => {
  let n = 0
  for (const [w, c] of GUNS) for (const kind of ['sim', 0, 0.5, 1] as const) (f(w, c, kind, run(w, c, kind)), n++)
  return n
}


describe('BL-162, Visibility: the shot cycle is seen, with the real view gun and the reference frustum', () => {
  it('(a) the gun stays on screen: the screen box of the gun and spare vertices is at least 65 percent inside the frame at every tick of the window and the 12 ticks after it, for both guns, at the sim aim and at adsT 1, 0.5 and 0 for s 0 to 6', () => {
    let ticks = 0
    const n = each((w, _c, kind, s) => {
      for (const x of s) expect(x.gun, `${w} ${kind} s ${x.s}`).toBeGreaterThanOrEqual(VIS.gunMinIn)
      ticks += s.length
    })
    expect(n).toBe(8)
    expect(ticks).toBe(57 + 61 + 3 * 7 * 2)
  })

  it('(b) the firing hand is seen at every tick of the window (25 percent of the distinct glove vertices in the frame), and the bolt handle at every tick from v 0.06 to 0.91', () => {
    let hand = 0
    let handle = 0
    each((w, _c, kind, s) => {
      for (const x of s) {
        if (x.s <= boltWindow(w)) {
          expect(x.grip, `${w} ${kind} s ${x.s} (the firing hand)`).toBeGreaterThanOrEqual(VIS.handMinIn)
          hand++
        }
        if (kind === 'sim' && x.v >= BOLT_CYCLE.up[0] && x.v <= BOLT_CYCLE.dn[1]) {
          expect(x.part, `${w} s ${x.s} v ${x.v.toFixed(3)} (the bolt handle)`).toBeGreaterThanOrEqual(VIS.handMinIn)
          handle++
        }
      }
    })
    expect(hand).toBe(45 + 49 + 3 * 7 * 2)
    expect(handle).toBeGreaterThan(60)
  })

  it('(c) the union of the glove and sleeve triangles of both hands covers at most 15 percent of the frame at any tick', () => {
    let worst = 0
    let n = 0
    each((w, _c, kind, s) => {
      for (const x of s) {
        expect(x.cover, `${w} ${kind} s ${x.s}`).toBeLessThanOrEqual(VIS.cover)
        worst = Math.max(worst, x.cover)
        n++
      }
    })
    expect(n).toBe(57 + 61 + 3 * 7 * 2)
    expect(worst).toBeGreaterThan(0.03) // the measure sees the sleeves
  })

  it('(d) the casing is in the frame at least 9 ticks in a row from the ejection for each of the eight corners of the throw scale (0.75 and 1.25 on each axis); the minimum over the corners is asserted', () => {
    let corners = 0
    for (const [weapon] of GUNS) {
      const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
      equip(state.player, weapon, 'p10')
      const view = createViewGun()
      view.update(state, 0) // the gun at its rest transform, the camera at the origin: yaw 0, pitch 0, standing still
      const port = view.portCamera(new THREE.Vector3()).toArray() as Vec3
      const floorY = -BODY.eyeStand // the floor is the eye height below the camera
      const runs: number[] = []
      for (const sx of [0.75, 1.25]) {
        for (const sy of [0.75, 1.25]) {
          for (const sz of [0.75, 1.25]) {
            const v0: Vec3 = [CASING.thrown[0] * sx, CASING.thrown[1] * sy, CASING.thrown[2] * sz]
            let run = 0
            for (let k = 0; k < 120; k++) {
              const f = casingFlight(k / 60, port, v0, floorY, 1)
              if (!inFrame(new THREE.Vector3(...f.pos))) break
              run++
            }
            runs.push(run)
            corners++
          }
        }
      }
      expect(runs.length).toBe(8)
      expect(Math.min(...runs), `${weapon} runs ${runs.join(',')}`).toBeGreaterThanOrEqual(VIS.casingRun)
      expect(BOLT.eject[weapon]).toBeGreaterThan(0)
      // the nominal throw is in the frame longer than the worst corner (the measure is not vacuous)
      let nominal = 0
      for (let k = 0; k < 120 && inFrame(new THREE.Vector3(...casingFlight(k / 60, port, CASING.thrown, floorY, 1).pos)); k++) nominal++
      expect(nominal).toBeGreaterThan(Math.min(...runs) - 1)
      expect(Math.min(...runs), `${weapon}: a run that never ends is a broken inFrame`).toBeLessThan(120)
    }
    expect(corners).toBe(16)
  })

  it('(e) no vertex of the gun, the movers and the gloves is nearer to the camera than 0.05 m at any tick (the sleeve exempt), at the sim aim and at adsT 1, 0.5 and 0 for s 0 to 6', () => {
    let n = 0
    each((w, _c, kind, s) => {
      for (const x of s) {
        expect(x.near, `${w} ${kind} s ${x.s}`).toBeGreaterThanOrEqual(NEAR)
        n++
      }
    })
    expect(n).toBe(57 + 61 + 3 * 7 * 2)
  })
})
