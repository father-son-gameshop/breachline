// BL-151 and BL-155, "Visibility" (Amended 2026-12-19, reload pass, picture round): the reload is SEEN. The real view gun is driven through every reload and its
// meshes are projected with the game's own camera constants; the gun, the support glove, the grip hand and the key mover are measured against the frame.
// Every loop asserts a count.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createState, equip } from '../sim/state'
import { GUNS, TICK_RATE } from '../sim/tuning'
import { DEFAULT_SETTINGS, verticalFov } from '../settings'
import { arena } from '../testing/helpers'
import { handsFor } from './gunparts'
import { GUN_CLASS, type GunClass, viewGunGeometry } from './guns'
import { cuesFor, RELOAD, rackWindows, stepWindows } from './reload'
import { createViewGun } from './viewgun'

/** The reference frustum (BL-151 S9): the default horizontal FOV at 16:9, through the game's own `verticalFov`. */
const ASPECT = 16 / 9
const TAN_V = Math.tan((verticalFov(DEFAULT_SETTINGS.fov, ASPECT) * Math.PI) / 360)
const TAN_H = TAN_V * ASPECT
const NEAR = 0.05

/** The thresholds of the rule (BL-151, Visibility). */
const VIS = {
  gunMinIn: 0.65, // (a) at least 65 percent of the gun's screen box is in the frame at every u (never more than 35 percent off screen)
  handMinIn: 0.25, // (b) a glove or a mover counts as seen when at least 25 percent of its vertices are in the frame
  mgSeen: 0.8, // (b) the machine guns: the share of each of box_off, fetch and box_on in which the hand or the box is seen
  gap: 0.15, // (b) the longest run of u in which neither is seen (the machine guns: 0.10)
  gapMg: 0.1,
  cover: 0.15, // (c) the union of all glove and sleeve triangles covers at most 15 percent of the frame (the first text had 20 and a measure that took the larger of two meshes)
  moverIn: 0.5, // (d) a rocket, clip or magazine counts as seen when at least half of its vertices are in the frame ...
  moverArea: 0.004, // ... and its screen box is at least 0.4 percent of the frame
  moverSeen: 0.5, // (d) in at least half of the ticks in which it is shown
}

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
const inFrame = (v: THREE.Vector3): boolean => v.z <= -NEAR && Math.abs(v.x) <= -v.z * TAN_H && Math.abs(v.y) <= -v.z * TAN_V

interface Parts {
  gun: V3[]
  spare: V3[]
  part: V3[]
  part2: V3[]
  support: V3[]
  glove: V3[]
  grip: V3[]
  mag: V3[]
  tris: { support: Float32Array; hands: Float32Array; glove: Float32Array; grip: Float32Array }
}
const cache = new Map<GunClass, Parts>()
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
const cat = (a: Float32Array[]): Float32Array => {
  const o = new Float32Array(a.reduce((n, x) => n + x.length, 0))
  let k = 0
  for (const x of a) (o.set(x, k), (k += x.length))
  return o
}
function partsOfClass(cls: GunClass): Parts {
  let c = cache.get(cls)
  if (!c) {
    const g = viewGunGeometry(cls)
    const gl = handsFor(cls).filter((x) => x.g.userData.tag === 'glove')
    const merge = (owner: number): V3[] => {
      const seen = new Set<string>()
      const out: V3[] = []
      for (const x of gl.filter((y) => y.owner === owner)) for (const v of uniqV(x.g)) if (!seen.has(v.join())) (seen.add(v.join()), out.push(v))
      return out
    }
    c = {
      gun: uniqV(g.gun),
      spare: g.spare ? uniqV(g.spare) : [],
      part: g.part ? uniqV(g.part) : [],
      part2: g.part2 ? uniqV(g.part2) : [],
      support: uniqV(g.support),
      glove: merge(11),
      grip: merge(10),
      mag: uniqV(g.mag),
      tris: {
        support: flat(g.support),
        hands: flat(g.hands),
        glove: cat(gl.filter((y) => y.owner === 11).map((x) => flat(x.g))),
        grip: cat(gl.filter((y) => y.owner === 10).map((x) => flat(x.g))),
      },
    }
    cache.set(cls, c)
  }
  return c
}

const GW = 64
const GH = 36
/** The share of the frame (a 64 x 36 grid of cell centres) covered by the UNION of the triangles of the given meshes, each triangle clipped to the near plane 0.05 m first (picture round 2: the first measure took the larger of two meshes, not their union). */
function coverage(parts: [Float32Array, THREE.Matrix4][]): number {
  const hit = new Uint8Array(GW * GH)
  for (const [tris, m] of parts) {
  const pts: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  for (let t = 0; t + 8 < tris.length; t += 9) {
    for (let k = 0; k < 3; k++) pts[k]!.set(tris[t + 3 * k]!, tris[t + 3 * k + 1]!, tris[t + 3 * k + 2]!).applyMatrix4(m)
    // clip the triangle against z <= -NEAR (Sutherland-Hodgman), then project to the screen plane (x / -z / TAN_H, y / -z / TAN_V)
    let poly = pts.map((p) => p.clone())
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
    const sp = poly.map((p) => [p.x / -p.z / TAN_H, p.y / -p.z / TAN_V])
    const x0 = Math.max(0, Math.floor(((Math.min(...sp.map((p) => p[0]!)) + 1) / 2) * GW - 0.5))
    const x1 = Math.min(GW - 1, Math.ceil(((Math.max(...sp.map((p) => p[0]!)) + 1) / 2) * GW - 0.5))
    const y0 = Math.max(0, Math.floor(((Math.min(...sp.map((p) => p[1]!)) + 1) / 2) * GH - 0.5))
    const y1 = Math.min(GH - 1, Math.ceil(((Math.max(...sp.map((p) => p[1]!)) + 1) / 2) * GH - 0.5))
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const px = ((i + 0.5) / GW) * 2 - 1
        const py = ((j + 0.5) / GH) * 2 - 1
        // inside every edge of the (convex) polygon, either winding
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

interface Sample {
  u: number
  step: string
  contact: boolean
  loud: boolean
  gun: number
  glove: number
  mover: number | null
  moverArea: number
  seen: boolean
  cover: number
  /** The rack's moving part (the handle, the slide, the lmg's cocking handle): the in-frame share of its vertices, the gap of its screen box to the frame and whether its mesh(es) are shown. Null for the other classes. */
  rack: { part: number; gap: number; visible: boolean } | null
  /** True from the start of the back stroke to the impact. */
  pull: boolean
}
/** The share of the screen-space box of a part's vertices that lies inside the frame (a part behind the near plane counts as outside). */
const boxIn = (vs: V3[], m: THREE.Matrix4, share = true): number => {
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
  // `share` false: the part's frame share, i.e. the area of the box inside the frame as a share of the frame (the frame is 2 x 2 in these units)
  return share ? (area > 0 ? (ix * iy) / area : 0) : (ix * iy) / 4
}
/** The in-frame share of the screen box of several meshes together (BL-151 (a), RR4: the gun, the part as posed and the spare). */
const boxInAll = (list: [V3[], THREE.Matrix4][]): number => {
  const v = new THREE.Vector3()
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const [vs, m] of list) {
    for (const p of vs) {
      v.set(p[0], p[1], p[2]).applyMatrix4(m)
      const z = Math.max(NEAR, -v.z)
      x0 = Math.min(x0, v.x / z / TAN_H), x1 = Math.max(x1, v.x / z / TAN_H), y0 = Math.min(y0, v.y / z / TAN_V), y1 = Math.max(y1, v.y / z / TAN_V)
    }
  }
  const area = (x1 - x0) * (y1 - y0)
  return area > 0 ? (Math.max(0, Math.min(1, x1) - Math.max(-1, x0)) * Math.max(0, Math.min(1, y1) - Math.max(-1, y0))) / area : 0
}
/** How far the screen box of a part lies outside the frame: the larger of the x gap and the y gap, both in frame widths (the frame is 2 wide in these units); 0 when it touches the frame. */
const frameGap = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of vs) {
    v.set(p[0], p[1], p[2]).applyMatrix4(m)
    const z = Math.max(NEAR, -v.z)
    x0 = Math.min(x0, v.x / z / TAN_H), x1 = Math.max(x1, v.x / z / TAN_H), y0 = Math.min(y0, v.y / z / TAN_V), y1 = Math.max(y1, v.y / z / TAN_V)
  }
  return Math.max(0, x0 - 1, -1 - x1, y0 - 1, -1 - y1) / 2
}
const frac = (vs: V3[], m: THREE.Matrix4): number => {
  const v = new THREE.Vector3()
  let n = 0
  for (const p of vs) if (inFrame(v.set(p[0], p[1], p[2]).applyMatrix4(m))) n++
  return n / vs.length
}

/** The reload of one gun, every tick: the real view gun is driven through the sim's timer (u = 1 - reloadTicks / N) and its meshes measured. */
function measure(id: string, empty: boolean): Sample[] {
  const cls = GUN_CLASS[id]!
  const P = partsOfClass(cls)
  const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
  state.player.pos = [0, 0, 0]
  equip(state.player, id, 'p10')
  state.player.mag = empty ? 0 : 1
  const view = createViewGun()
  view.update(state, 0)
  const N = Math.round(GUNS[id]!.reload * TICK_RATE)
  state.player.reloading = true
  const list = RELOAD[cls][empty ? 'empty' : 'partial']
  const w = stepWindows(list)
  const rackOf = ['rifle', 'smg', 'marksman', 'stamped', 'pistol', 'heavypistol', 'lmg'].includes(cls) ? rackWindows(cls, list) : null
  const loudSteps = new Set(cuesFor(cls, empty).filter((q) => q.loud).map((q) => q.step))
  const out: Sample[] = []
  const mat = (name: string): { m: THREE.Matrix4; local: THREE.Matrix4; visible: boolean } => {
    const o = view.object.getObjectByName(name)!
    o.updateMatrix()
    return { m: view.object.matrix.clone().multiply(o.matrix), local: o.matrix.clone(), visible: o.visible }
  }
  const restMag = mat('mag').local // the mover's own matrix in the group: the group itself dips and sways with the gun channel
  for (let i = 0; i <= N; i++) {
    state.player.reloadTicks = N - i
    view.update(state, 1 / 60)
    view.object.updateMatrix()
    const u = i / N
    const s = list.find((x) => u >= w[x.id]![0] - 1e-12 && u <= w[x.id]![1] + 1e-12) ?? list[list.length - 1]!
    const gunM = mat('gun').m
    const sup = mat('support')
    const mag = mat('mag')
    const hands = mat('hands')
    const part = view.object.getObjectByName('part') ? mat('part') : null
    const part2 = view.object.getObjectByName('part2') ? mat('part2') : null
    const spare = view.object.getObjectByName('spare') ? mat('spare') : null
    const gun = boxInAll([[P.gun, gunM], [P.spare, spare ? spare.m : gunM], [P.part, part ? part.m : gunM]])
    const glove = frac(P.glove, sup.m)
    const mover = mag.visible ? frac(P.mag, mag.m) : null
    const moverArea = mag.visible ? boxIn(P.mag, mag.m, false) : 0
    const cover = coverage([[P.tris.support, sup.m], [P.tris.hands, hands.m]])
    // a magazine that sits at its rest pose (the old one in present, the seated one in seat and settle) is not news: the hand must be in the frame then, so only a mover that has left its rest pose counts as seen
    const moving = mag.visible && !mag.local.equals(restMag)
    const pm = cls === 'lmg' ? part2 : part
    const pv = cls === 'lmg' ? P.part2 : P.part
    out.push({
      u, step: s.id, contact: s.contact, loud: loudSteps.has(s.id), gun, glove, mover, moverArea,
      seen: glove >= VIS.handMinIn || (moving && mover !== null && mover >= VIS.handMinIn), cover,
      rack: rackOf && pm ? { part: frac(pv, pm.m), gap: frameGap(pv, pm.m), visible: pm.visible && (cls !== 'lmg' || !part || part.visible) } : null,
      pull: rackOf !== null && u >= rackOf.back[0] - 1e-12 && u <= rackOf.fwd[1] + 1e-12,
    })
  }
  return out
}

const GUN_IDS = Object.keys(GUN_CLASS).filter((id) => GUN_CLASS[id] !== 'shotgun')
const memo = new Map<string, Sample[]>()
const run = (id: string, empty: boolean): Sample[] => {
  const k = `${id}-${empty ? 'E' : 'P'}`
  if (!memo.has(k)) memo.set(k, measure(id, empty))
  return memo.get(k)!
}
const each = (f: (id: string, empty: boolean, s: Sample[]) => void): number => {
  let n = 0
  for (const id of GUN_IDS) for (const empty of [true, false]) (f(id, empty, run(id, empty)), n++)
  return n
}
/** The longest run of u over which `seen` is false (the u of the first unseen sample back to the next seen one). */
const longestGap = (s: Sample[]): number => {
  let best = 0
  let from = -1
  for (let i = 0; i < s.length; i++) {
    if (!s[i]!.seen) from = from < 0 ? s[Math.max(0, i - 1)]!.u : from
    else {
      if (from >= 0) best = Math.max(best, s[i]!.u - from)
      from = -1
    }
  }
  return from >= 0 ? Math.max(best, 1 - from) : best
}

describe('BL-151 and BL-155, Visibility (picture round, 2026-12-19): the reload is seen, with the real view gun and the reference frustum', () => {
  it('(a) the gun stays on screen: the screen box of the gun and spare vertices is at least 65 percent inside the frame at every tick of every reload, 16 guns, empty and partial', () => {
    let ticks = 0
    const n = each((id, empty, s) => {
      for (const x of s) expect(x.gun, `${id} ${empty ? 'E' : 'P'} u ${x.u.toFixed(3)}`).toBeGreaterThanOrEqual(VIS.gunMinIn)
      ticks += s.length
    })
    expect(n).toBe(32)
    expect(ticks).toBeGreaterThan(4000)
  }, 120_000)

  it('(b) in every step marked contact the support glove or the key mover is seen (25 percent of its vertices inside the frame) at every tick, and in no step that carries a loud cue is there a tick where neither is', () => {
    let contactTicks = 0
    let loudTicks = 0
    each((id, empty, s) => {
      for (const x of s) {
        if (x.contact) {
          expect(x.seen, `${id} ${empty ? 'E' : 'P'} u ${x.u.toFixed(3)} ${x.step}`).toBe(true)
          contactTicks++
        }
        if (x.loud) {
          expect(x.seen, `${id} ${empty ? 'E' : 'P'} u ${x.u.toFixed(3)} ${x.step} (loud cue)`).toBe(true)
          loudTicks++
        }
      }
    })
    expect(contactTicks).toBeGreaterThan(3000)
    expect(loudTicks).toBeGreaterThan(1500)
  }, 120_000)

  it('(b) the hand or the mover is never out of the frame for longer than 0.15 of the reload in one go, and for the machine guns never for longer than 0.10', () => {
    let worst = 0
    const n = each((id, empty, s) => {
      const gap = longestGap(s)
      worst = Math.max(worst, gap)
      expect(gap, `${id} ${empty ? 'E' : 'P'}`).toBeLessThanOrEqual(GUN_CLASS[id] === 'lmg' ? VIS.gapMg : VIS.gap)
    })
    expect(n).toBe(32)
    expect(worst).toBeGreaterThan(0) // the guns do send the hand out of the frame in a fetch step: the rule is not vacuous
  }, 120_000)

  it('(b) the machine guns: the box swap is seen: the hand or the box is seen for at least 80 percent of each of box_off, fetch and box_on', () => {
    let steps = 0
    for (const id of GUN_IDS.filter((x) => GUN_CLASS[x] === 'lmg')) {
      for (const empty of [true, false]) {
        const s = run(id, empty)
        for (const step of ['box_off', 'fetch', 'box_on']) {
          const inStep = s.filter((x) => x.step === step)
          expect(inStep.length, `${id} ${step}`).toBeGreaterThan(8)
          const share = inStep.filter((x) => x.seen).length / inStep.length
          expect(share, `${id} ${empty ? 'E' : 'P'} ${step}`).toBeGreaterThanOrEqual(VIS.mgSeen)
          steps++
        }
      }
    }
    expect(steps).toBe(3 * 2 * 3)
  }, 60_000)

  it('(c) the union of the glove and sleeve triangles of both hands covers at most 15 percent of the frame at any tick', () => {
    let worst = 0
    const n = each((id, empty, s) => {
      for (const x of s) {
        expect(x.cover, `${id} ${empty ? 'E' : 'P'} u ${x.u.toFixed(3)}`).toBeLessThanOrEqual(VIS.cover)
        worst = Math.max(worst, x.cover)
      }
    })
    expect(n).toBe(32)
    expect(worst).toBeGreaterThan(0.1) // the measure sees the sleeves (the largest are the pistols' slide step and the machine guns' cover step)
  }, 60_000)

  it('(c) the measure is the union of the clipped triangles: a triangle across the near plane counts for its front part, one behind it for nothing, two meshes are not the larger of the two, and the P-10 slide frame of commit 2d0404b is rejected', () => {
    const I = new THREE.Matrix4()
    // a triangle that starts 1 m behind the camera and ends 1 m in front of it, across the whole width: its front part (z <= -0.05) is a big triangle
    const across = new Float32Array([-1, -1, 1, 1, -1, -1, 0, 1, -1])
    const crossing = coverage([[across, I]])
    expect(crossing).toBeGreaterThan(0.1)
    expect(coverage([[new Float32Array([-1, -1, 0.5, 1, -1, 0.5, 0, 1, 0.5]), I]])).toBe(0)
    // two disjoint patches in two meshes add up (the first measure took the larger)
    const left = new Float32Array([-0.9, -0.9, -1, -0.5, -0.9, -1, -0.9, -0.5, -1])
    const right = new Float32Array([0.5, 0.5, -1, 0.9, 0.5, -1, 0.5, 0.9, -1])
    const one = coverage([[left, I]])
    const two = coverage([[right, I]])
    expect(coverage([[left, I], [right, I]])).toBeCloseTo(one + two, 6)
    expect(one).toBeGreaterThan(0)
    // the frame of the P-10 at u 0.714 as it was at 2d0404b (support and hands matrices read from the view gun, empty reload): 17 percent, a frame the pictures show as too big
    const P = partsOfClass('pistol')
    const sup = new THREE.Matrix4().fromArray([0.980206, -0.172695, -0.096813, 0, 0.181328, 0.979401, 0.088843, 0, 0.079476, -0.104639, 0.99133, 0, 0.09934, 0.047266, -0.237112, 1])
    const hands = new THREE.Matrix4().fromArray([0.980206, -0.172695, -0.096813, 0, 0.181328, 0.979401, 0.088843, 0, 0.079476, -0.104639, 0.99133, 0, 0.12, -0.055, -0.3, 1])
    const old = coverage([[P.tris.support, sup], [P.tris.hands, hands]])
    expect(old).toBeGreaterThan(VIS.cover)
    expect(old).toBeGreaterThan(Math.max(coverage([[P.tris.support, sup]]), coverage([[P.tris.hands, hands]])) + 0.02)
  })

  // Amended 2026-12-20 (rack on every reload), RK8 and RR4: the seven rack classes (13 guns); where the part cannot be in the frame at the rear stop, ONE bounded relaxation: its screen box lies at most RELAX of the frame width outside the frame.
  it('(e) in the pull of every rack (back start to impact) the support glove and the part are both seen at every tick, 13 guns, empty and partial, and each loop asserts how many guns and ticks it ran', () => {
    const RELAX = 0.1 // RR4: a constant of this test
    let guns = 0
    let ticks = 0
    const relaxed = new Map<string, number>()
    for (const id of GUN_IDS.filter((x) => ['rifle', 'smg', 'marksman', 'stamped', 'pistol', 'heavypistol', 'lmg'].includes(GUN_CLASS[x]!))) {
      for (const empty of [true, false]) {
        let n = 0
        for (const x of run(id, empty)) {
          if (!x.pull) continue
          const where = `${id} ${empty ? 'E' : 'P'} u ${x.u.toFixed(3)} ${x.step}`
          expect(x.glove, `${where}: the support glove`).toBeGreaterThanOrEqual(VIS.handMinIn)
          expect(x.rack!.visible, `${where}: the part mesh is shown`).toBe(true)
          if (x.rack!.part < VIS.handMinIn) {
            expect(x.rack!.gap, `${where}: the part is ${x.rack!.gap.toFixed(3)} of the frame width outside the frame (the relaxation allows ${RELAX})`).toBeLessThanOrEqual(RELAX)
            relaxed.set(`${id} ${empty ? 'E' : 'P'}`, (relaxed.get(`${id} ${empty ? 'E' : 'P'}`) ?? 0) + 1)
          }
          n++
        }
        expect(n, `${id} ${empty ? 'E' : 'P'} ticks in the pull`).toBeGreaterThan(8)
        // the relaxation is for a part that is partly out of the frame (under 25 percent of its vertices in): it may cover at most half of the pull, so the part is fully read in the other half
        expect(relaxed.get(`${id} ${empty ? 'E' : 'P'}`) ?? 0, `${id} ${empty ? 'E' : 'P'} relaxed ticks of ${n}`).toBeLessThanOrEqual(n / 2)
        ticks += n
      }
      guns++
    }
    if (relaxed.size) console.log(`rule (e) relaxation used (RR4), guns and ticks: ${[...relaxed].map(([k, v]) => `${k} ${v}`).join(', ')}`)
    expect(guns).toBe(13)
    expect(ticks).toBeGreaterThan(300)
  }, 120_000)

  it('(d) the Petrel rocket, the Longwatch clip and the AWP magazine are seen (at least 50 percent of their vertices in the frame and a screen box of at least 0.4 percent of the frame) in at least half of the ticks in which they are shown', () => {
    let classes = 0
    for (const id of GUN_IDS.filter((x) => ['launcher', 'sniper', 'boltsniper'].includes(GUN_CLASS[x]!))) {
      for (const empty of [true, false]) {
        const shown = run(id, empty).filter((x) => x.mover !== null && x.step !== 'settle')
        expect(shown.length, id).toBeGreaterThan(20)
        const seen = shown.filter((x) => x.mover! >= VIS.moverIn && x.moverArea >= VIS.moverArea).length / shown.length
        expect(seen, `${id} ${empty ? 'E' : 'P'}`).toBeGreaterThanOrEqual(VIS.moverSeen)
        classes++
      }
    }
    expect(classes).toBe(6)
  }, 60_000)
})
