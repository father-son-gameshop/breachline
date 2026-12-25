// BL-162 and BL-165: the pure pose of the shot cycle of the Longwatch and the AWP (`boltPose` in reload.ts), the port, the flag. No browser. Every loop asserts a count.
import { readdirSync, readFileSync } from 'node:fs'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { BOLT, BOLT_GUNS, boltWindow } from '../sim/bolt'
import { deepest, KEEP, keepBoxes } from '../testing/keepboxes'
import { BOLT_FX, boltFxActive, EJECT_PORT } from './boltcycle'
import { FX } from './fxflag'
import { handsFor, partsOf } from './gunparts'
import { GUN_CLASS, type GunClass, viewGunGeometry } from './guns'
import { MOTION } from './motion'
import { BOLT_CYCLE, BOLT_HAND, boltPose, boltReach, boltTracks, cubicOut, RELOAD, type ReloadPose, reloadPose, restPose, smootherstep, stepWindows } from './reload'

type V3 = [number, number, number]
type Cls = 'sniper' | 'boltsniper'
const CLASSES: Cls[] = ['sniper', 'boltsniper']
const GUN_OF: Record<Cls, string> = { sniper: 'longwatch', boltsniper: 'awp' }
const RAD = Math.PI / 180
const CTX = { T: 1, s: 0 }

/** Every channel of a pose as one list of numbers. */
const chan = (p: ReloadPose): number[] => [p.gun.dip, p.gun.pitch, p.gun.roll, ...p.support.pos, p.support.roll, ...p.grip.pos, ...p.mag.pos, ...p.mag.rot, ...(p.part ? [...p.part.pos, ...p.part.rot] : [])]
const ticks = (cls: Cls): number[] => Array.from({ length: boltWindow(GUN_OF[cls]) + 1 }, (_, s) => s / boltWindow(GUN_OF[cls]))
const dist = (a: number[], b: number[]): number => Math.hypot(...a.map((x, i) => x - b[i]!))

describe('BL-162: the pose of the shot cycle', () => {
  it('boltPose is the rest pose in every channel at v 0 and v 1 within 1e-9 for both classes', () => {
    let n = 0
    for (const cls of CLASSES) {
      for (const v of [0, 1]) {
        const a = chan(boltPose(cls, v))
        const b = chan(restPose(cls))
        expect(a.length).toBe(b.length)
        a.forEach((x, i) => expect(Math.abs(x - b[i]!), `${cls} v ${v} channel ${i}`).toBeLessThan(1e-9))
        n++
      }
      expect(boltPose(cls, -3).grip.pos).toEqual(boltPose(cls, 0).grip.pos) // clamped
      expect(boltPose(cls, 7).grip.pos).toEqual(boltPose(cls, 1).grip.pos)
    }
    expect(n).toBe(4)
  })

  it('the windows table: the handle is 40 (sniper) and 60 (boltsniper) degrees up at v 0.19 and down at v 0.91, the bolt is 0.07 m back (within 1 mm) at v 0.425 and forward again at v 0.74, the grip hand is on the knob key at v 0.08 and back at 0 at v 1, and the bolt part z at the midpoint v 0.3225 is 61.25 mm within 1 mm (0.07 x cubicOut(0.5); a smootherstep or a linear stroke gives 35 mm and fails)', () => {
    let n = 0
    for (const cls of CLASSES) {
      const deg = cls === 'sniper' ? 40 : 60
      expect(boltPose(cls, 0.19).part!.rot[2], cls).toBeCloseTo(deg, 6)
      expect(boltPose(cls, 0.91).part!.rot[2], cls).toBeCloseTo(0, 6)
      expect(Math.abs(boltPose(cls, 0.425).part!.pos[2] - 0.07), cls).toBeLessThan(0.001)
      expect(Math.abs(boltPose(cls, 0.74).part!.pos[2]), cls).toBeLessThan(0.001)
      expect(Math.abs(boltPose(cls, (BOLT_CYCLE.back[0] + BOLT_CYCLE.back[1]) / 2).part!.pos[2] - 0.07 * cubicOut(0.5)), cls).toBeLessThan(1e-9)
      expect(Math.abs(boltPose(cls, 0.3225).part!.pos[2] - 0.06125), cls).toBeLessThan(0.001)
      // the hand is on the knob key at v 0.08: the key plus the first 3 percent of the handle's turn
      const G0 = BOLT_HAND[cls].G0
      expect(dist(boltPose(cls, 0.08).grip.pos, G0), cls).toBeLessThan(0.003)
      expect(dist(boltPose(cls, 1).grip.pos, [0, 0, 0]), cls).toBeLessThan(1e-9)
      n++
    }
    expect(n).toBe(2)
  })

  it('the shot cycle and the reload share the bolt tracks: the part pose of boltPose at its up, stop, impact and lock keys equals the reload part pose at the matching keys of the reload table (the end of bolt_up, the stop, the impact, the lock of reloadPose, empty start) within 1e-6', () => {
    let n = 0
    for (const cls of CLASSES) {
      const list = RELOAD[cls].empty
      const w = stepWindows(list)
      const T = 3
      const at = (id: string, f: number): number => w[id]![0] + f * (w[id]![1] - w[id]![0])
      const keys: [number, number][] = [
        [at('bolt_up', 0.9), BOLT_CYCLE.up[1]], // handle up
        [at('bolt_back', 0.75), BOLT_CYCLE.back[1]], // the rear stop
        [at('bolt_fwd', 0.8), BOLT_CYCLE.fwd[1]], // the impact
        [at('bolt_down', 0.85), BOLT_CYCLE.dn[1]], // the lock
      ]
      for (const [u, v] of keys) {
        const a = reloadPose(cls, u, T, true, 1).part!
        const b = boltPose(cls, v).part!
        ;[...a.pos, ...a.rot].forEach((x, i) => expect(Math.abs(x - [...b.pos, ...b.rot][i]!), `${cls} u ${u} v ${v} i ${i}`).toBeLessThan(1e-6))
        n++
      }
    }
    expect(n).toBe(8)
  })

  /** One tick of progress at both guns: the step of each channel. */
  const steps = (cls: Cls): { angle: number[]; z: number[]; grip: number[]; dip: number[]; roll: number[]; v: number[] } => {
    const vs = ticks(cls)
    const ps = vs.map((v) => boltPose(cls, v))
    const d = (f: (p: ReloadPose) => number[]): number[] => ps.slice(1).map((p, i) => dist(f(p), f(ps[i]!)))
    return {
      angle: d((p) => [p.part!.rot[2]]),
      z: d((p) => [p.part!.pos[2]]),
      grip: d((p) => p.grip.pos),
      dip: d((p) => [p.gun.dip]),
      roll: d((p) => [p.gun.roll]),
      v: vs.slice(1),
    }
  }
  /** The kick of the back stroke and the impact of the forward stroke: the ticks around them are exempt from the smoothness rules. */
  const kickAt = (v: number): boolean => Math.abs(v - BOLT_CYCLE.back[0]) < 0.045 || Math.abs(v - BOLT_CYCLE.fwd[1]) < 0.045

  it('continuity: sampled at 1/60 s no channel changes by more than the per-frame limit of the table (the handle, bolt, grip and the floors: dip 1 mm, roll 0.2 degrees) except at the kick of the back stroke and the impact of the forward stroke', () => {
    let n = 0
    for (const cls of CLASSES) {
      const s = steps(cls)
      const lim = LIMITS[cls]
      s.v.forEach((v, i) => {
        const where = `${cls} v ${v.toFixed(3)}`
        expect(s.dip[i]! * 1000, where).toBeLessThanOrEqual(1)
        expect(s.roll[i]!, where).toBeLessThanOrEqual(0.2)
        expect(s.angle[i]!, where).toBeLessThanOrEqual(Math.max(lim.up, lim.down) + 0.15)
        expect(s.z[i]! * 1000, where).toBeLessThanOrEqual(Math.max(lim.back, lim.fwd) + 0.15)
        expect(s.grip[i]! * 1000, where).toBeLessThanOrEqual(Math.max(lim.reach, lim.ride, lim.ret, lim.back) + 0.15)
        n++
      })
    }
    expect(n).toBe(44 + 48)
  })

  it('the hand speed is under 75 mm per frame and the second difference of every position channel is within the derived bound outside the kick and the impact', () => {
    let n = 0
    for (const cls of CLASSES) {
      const s = steps(cls)
      const W = boltWindow(GUN_OF[cls])
      // the derived bound of a move of D over m ticks: smootherstep peaks at 10 sqrt(3) D / m^2, a cubic ease at 6 D / m^2 (acceleration; the second difference of a sampled path is at most that, 5 percent over)
      const b = (D: number, win: [number, number], k = 5.7735): number => (1.05 * k * D) / (W * (win[1] - win[0])) ** 2
      const P = (v: number): ReloadPose => boltPose(cls, v)
      const zD = 0.07
      const hand = cls === 'sniper' ? BOLT_HAND.sniper.G0 : BOLT_HAND.boltsniper.G0
      const move = (win: [number, number]) => dist(P(win[1]).grip.pos, P(win[0]).grip.pos)
      const bounds = {
        z: b(zD, BOLT_CYCLE.back, 6) + b(zD, BOLT_CYCLE.fwd, 6),
        angle: b(cls === 'sniper' ? 40 : 60, BOLT_CYCLE.up) + b(cls === 'sniper' ? 40 : 60, BOLT_CYCLE.dn),
        // the grip's second difference: the sum of every move that can overlap (the reach, the ride on the turns, the strokes)
        grip: b(Math.hypot(...hand), [0, BOLT_REACH_ON]) + b(Math.hypot(...hand), [BOLT_REACH_OFF, 1]) + b(move(BOLT_CYCLE.up), BOLT_CYCLE.up) + b(move(BOLT_CYCLE.dn), BOLT_CYCLE.dn) + b(zD, BOLT_CYCLE.back, 6) + b(zD, BOLT_CYCLE.fwd, 6),
      }
      expect(Math.max(...s.grip), cls).toBeLessThan(0.075)
      const dd = (xs: number[]): number[] => xs.slice(1).map((x, i) => Math.abs(x - xs[i]!))
      const ps = ticks(cls).map((v) => boltPose(cls, v))
      const v = ticks(cls)
      const second = (f: (p: ReloadPose) => number[]): number[] => ps.slice(2).map((p, i) => dist(f(p).map((x, j) => x - 2 * f(ps[i + 1]!)[j]! + f(ps[i]!)[j]!), f(p).map(() => 0)))
      const sz = second((p) => [p.part!.pos[2]])
      const sa = second((p) => [p.part!.rot[2]])
      const sg = second((p) => p.grip.pos)
      sz.forEach((x, i) => {
        if (kickAt(v[i + 1]!)) return
        expect(x, `${cls} z second difference at v ${v[i + 1]!.toFixed(3)}`).toBeLessThanOrEqual(bounds.z)
        expect(sa[i]!, `${cls} angle second difference at v ${v[i + 1]!.toFixed(3)}`).toBeLessThanOrEqual(bounds.angle)
        expect(sg[i]!, `${cls} grip second difference at v ${v[i + 1]!.toFixed(3)}`).toBeLessThanOrEqual(bounds.grip)
        n++
      })
      expect(dd(s.z).length).toBe(W - 1)
    }
    expect(n).toBeGreaterThan(60)
  })

  it('the limits table above bounds the sampled peak of both guns: sampled <= table + 0.15 and sampled >= 0.7 x table, per row (the grip rows are the 3D step of the summed grip)', () => {
    let rows = 0
    for (const cls of CLASSES) {
      const s = steps(cls)
      const peak = (xs: number[], lo: number, hi: number, scale = 1): number => Math.max(...xs.filter((_, i) => s.v[i]! > lo && s.v[i]! <= hi + 1e-9)) * scale
      const got: Record<string, number> = {
        up: peak(s.angle, BOLT_CYCLE.up[0], BOLT_CYCLE.up[1] + 0.02),
        down: peak(s.angle, BOLT_CYCLE.dn[0] - 0.02, BOLT_CYCLE.dn[1]),
        back: peak(s.z, 0.2, BOLT_CYCLE.back[1], 1000),
        fwd: peak(s.z, BOLT_CYCLE.fwd[0] - 0.02, 0.76, 1000),
        reach: peak(s.grip, 0, 0.19, 1000),
        ride: peak(s.grip, 0.81, 0.91, 1000),
        ret: peak(s.grip, 0.91, 1, 1000),
      }
      for (const [row, table] of Object.entries(LIMITS[cls])) {
        if (row === 'dip' || row === 'roll') continue
        expect(got[row]!, `${cls} ${row} sampled ${got[row]}`).toBeLessThanOrEqual(table + 0.15)
        expect(got[row]!, `${cls} ${row} sampled ${got[row]}`).toBeGreaterThanOrEqual(0.7 * table)
        rows++
      }
      expect(Math.max(...s.dip) * 1000).toBeLessThanOrEqual(LIMITS[cls].dip + 0.01)
      expect(Math.max(...s.roll)).toBeLessThanOrEqual(LIMITS[cls].roll + 0.01)
    }
    expect(rows).toBe(2 * 7)
  })

  it('the support hand, the mag and the clip are at their rest pose at every v; part2 is null', () => {
    let n = 0
    for (const cls of CLASSES) {
      const rest = restPose(cls)
      for (let i = 0; i < 400; i++) {
        const p = boltPose(cls, i / 399)
        expect(p.support, `${cls} ${i}`).toEqual(rest.support)
        expect(p.mag, `${cls} ${i}`).toEqual(rest.mag)
        expect(p.part2).toBeNull()
        expect(p.gun.pitch).toBe(0)
        n++
      }
    }
    expect(n).toBe(800)
    expect(restPose('sniper').mag.visible).toBe(false) // the Longwatch's clip stays hidden
    expect(restPose('boltsniper').mag.visible).toBe(true) // the AWP's magazine stays seated and visible
  })

  it('the hand rides the bolt: grip z minus the grip z at v 0.19 is within 8 mm of the part z at every tick from v 0.19 to 0.91 for both guns (the raw z differs by 35 mm for the Longwatch)', () => {
    let n = 0
    for (const cls of CLASSES) {
      const z0 = boltPose(cls, 0.19).grip.pos[2]
      let worst = 0
      for (const v of ticks(cls).filter((x) => x >= 0.19 - 1e-9 && x <= 0.91 + 1e-9)) {
        const p = boltPose(cls, v)
        const err = Math.abs(p.grip.pos[2] - z0 - p.part!.pos[2])
        worst = Math.max(worst, err)
        expect(err, `${cls} v ${v.toFixed(3)}`).toBeLessThanOrEqual(0.008)
        n++
      }
      // measured: the Longwatch's hand rides the bolt exactly, the AWP's is 5.4 mm off at worst (its own handle key G1, BL-162); the 8 mm of the spec is the slack, so a hand that lags 7 mm more fails here
      expect(worst, cls).toBeLessThan(cls === 'sniper' ? 0.001 : 0.0055)
    }
    expect(boltPose('sniper', 0.5).grip.pos[2] - boltPose('sniper', 0.5).part!.pos[2]).toBeLessThan(-0.03) // the raw z is 35 mm off
    expect(n).toBeGreaterThan(40)
  })

  it('grip is the sum of the reach and the ride delta: at v 0.07 and 0.5 it equals reach(v) x G0 + (ride(v) - G0) (Longwatch) and reach(v) x G0 + (G1 - G0) x turn(v) / 60 + (0, 0, travel(v)) (AWP) within 1e-9, and the sampled AWP reach step is 27.6 mm, not the 30.0 of a cut reach', () => {
    let n = 0
    const lw = boltTracks('sniper', BOLT_CYCLE)
    const awp = boltTracks('boltsniper', BOLT_CYCLE)
    for (const v of [0.07, 0.5]) {
      const k = boltReach(v)
      expect(k).toBeCloseTo(v === 0.07 ? smootherstep(0.07 / 0.08) : 1, 12)
      const G0 = BOLT_HAND.sniper.G0
      const r = lw.ride!(v, CTX)
      const a = boltPose('sniper', v).grip.pos
      for (let i = 0; i < 3; i++) expect(Math.abs(a[i]! - (k * G0[i]! + (r[i]! - G0[i]!))), `sniper ${v} ${i}`).toBeLessThan(1e-9)
      const A0 = BOLT_HAND.boltsniper.G0
      const A1 = BOLT_HAND.boltsniper.G1
      const b = boltPose('boltsniper', v).grip.pos
      const want = [0, 1, 2].map((i) => k * A0[i]! + (A1[i]! - A0[i]!) * (awp.angle(v, CTX) / 60) + (i === 2 ? awp.travel(v, CTX) : 0))
      for (let i = 0; i < 3; i++) expect(Math.abs(b[i]! - want[i]!), `awp ${v} ${i}`).toBeLessThan(1e-9)
      n++
    }
    // the AWP's reach with the first handle ride: the largest 3D step over v 0 to 0.19 is 27.6 mm, not the 30.0 of a reach cut at v 0.06
    const s = steps('boltsniper')
    const reachStep = Math.max(...s.grip.filter((_, i) => s.v[i]! <= 0.19)) * 1000
    expect(reachStep).toBeGreaterThan(27.4)
    expect(reachStep).toBeLessThan(27.8)
    expect(n).toBe(2)
  })

  it('the picture and the sound share the contacts: boltPose evaluated at v = contact x 60 / W (BOLT.cues[gun].contact is in seconds) of each cue has the handle at 10 +/- 1 degrees (bolt_lift), the bolt at the rear stop within 1 mm (bolt_back), at the impact (bolt_fwd) and the handle at 0 at the lock (bolt_lock), for both guns', () => {
    let n = 0
    for (const cls of CLASSES) {
      const gun = GUN_OF[cls]
      const W = boltWindow(gun)
      const cue = (kind: string): number => BOLT.cues[gun]!.find((c) => c.kind === kind)!.contact
      const at = (kind: string): ReloadPose => boltPose(cls, (cue(kind) * 60) / W)
      expect(Math.abs(at('bolt_lift').part!.rot[2] - 10), cls).toBeLessThanOrEqual(1)
      expect(Math.abs(at('bolt_back').part!.pos[2] - 0.07), cls).toBeLessThan(0.001)
      expect(Math.abs(at('bolt_fwd').part!.pos[2]), cls).toBeLessThan(0.001)
      expect(Math.abs(at('bolt_lock').part!.rot[2]), cls).toBeLessThan(1e-6)
      n++
    }
    expect(n).toBe(2)
  })
})

describe('BL-162: keep-out, hand versus mover and the near plane over the cycle (BL-151 rules)', () => {
  const uniq = (gs: THREE.BufferGeometry[]): V3[] => {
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
  const gripGlove = (cls: GunClass): V3[] => uniq(handsFor(cls).filter((x) => x.g.userData.tag === 'glove' && x.owner === 10).map((x) => x.g))
  const gripAt = (cls: GunClass, p: ReloadPose): V3[] => gripGlove(cls).map(([x, y, z]) => [x + p.grip.pos[0], y + p.grip.pos[1], z + p.grip.pos[2]])
  const matrix = (m: { pos: V3; rot: V3 }): THREE.Matrix4 => new THREE.Matrix4().compose(new THREE.Vector3(...m.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(m.rot[0] * RAD, m.rot[1] * RAD, m.rot[2] * RAD, 'YXZ')), new THREE.Vector3(1, 1, 1))
  const moved = (vs: V3[], m: { pos: V3; rot: V3 }): V3[] => vs.map((v) => new THREE.Vector3(...v).applyMatrix4(matrix(m)).toArray() as V3)
  const sinks = (local: THREE.Box3, m: { pos: V3; rot: V3 }, vs: V3[]): number => {
    const inv = matrix(m).invert()
    return deepest(local, vs.map((v) => new THREE.Vector3(...v).applyMatrix4(inv).toArray() as V3))
  }
  it('the glove of the firing hand keeps out of the keep-out boxes (rest overlap plus 8 mm), sinks at most 25 mm into the handle and bolt, and the handle and bolt penetrate no keep-out box by more than their rest depth plus 3 mm, at 400 sampled v for both guns', () => {
    let n = 0
    for (const cls of CLASSES) {
      const boxes = keepBoxes(cls)
      expect([...boxes.keys()].sort(), cls).toEqual([...KEEP[cls]].sort())
      const part = uniq([viewGunGeometry(cls).part!])
      const local = new THREE.Box3().setFromPoints(part.map((v) => new THREE.Vector3(...v)))
      const rest = restPose(cls)
      const overlap = new Map([...boxes].map(([tag, b]) => [tag, deepest(b, gripAt(cls, rest))]))
      const restDepth = new Map([...boxes].map(([tag, b]) => [tag, deepest(b, moved(part, rest.part!))]))
      for (let i = 0; i < 400; i++) {
        const p = boltPose(cls, i / 399)
        const grip = gripAt(cls, p)
        for (const [tag, b] of boxes) {
          expect(deepest(b, grip), `${cls} v ${(i / 399).toFixed(4)} ${tag} (grip hand)`).toBeLessThanOrEqual(overlap.get(tag)! + 0.008)
          if (cls === 'sniper' && tag === 'receiver') continue // the Longwatch's bolt sits in its receiver (its well, as in reload.test.ts)
          expect(deepest(b, moved(part, p.part!)), `${cls} v ${(i / 399).toFixed(4)} part in ${tag}`).toBeLessThanOrEqual(restDepth.get(tag)! + 0.003)
        }
        expect(sinks(local, p.part!, grip), `${cls} v ${(i / 399).toFixed(4)} grip in part`).toBeLessThanOrEqual(0.025)
        n++
      }
    }
    expect(n).toBe(800)
  })
})

describe('BL-162: the ejection port', () => {
  it('EJECT_PORT lies within 6 mm of the right face of the receiver-tagged vertices at its z slice for both classes', () => {
    let n = 0
    for (const cls of CLASSES) {
      const port = EJECT_PORT[cls]
      // the right face at the port's z: the largest x of the receiver parts whose z range holds the port's z
      const xs: number[] = []
      for (const { g } of partsOf(cls, 'fp')) {
        if (g.userData.tag !== 'receiver') continue
        const p = g.getAttribute('position')
        const zs = Array.from({ length: p.count }, (_, i) => p.getZ(i))
        if (Math.min(...zs) > port[2] || Math.max(...zs) < port[2]) continue
        for (let i = 0; i < p.count; i++) xs.push(p.getX(i))
      }
      expect(xs.length, cls).toBeGreaterThan(0)
      expect(Math.abs(port[0] - Math.max(...xs)), cls).toBeLessThanOrEqual(0.006)
      n++
    }
    expect(n).toBe(2)
    expect(BOLT_GUNS.map((g) => GUN_CLASS[g]).sort()).toEqual(['boltsniper', 'sniper'])
  })
})

describe('BL-165: the flag', () => {
  it('boltFxActive() is false when BOLT_FX.enabled, MOTION.enabled or FX.enabled is false and true with all three', () => {
    const keep = [BOLT_FX.enabled, MOTION.enabled, FX.enabled]
    try {
      expect(boltFxActive()).toBe(true)
      let n = 0
      for (const off of [() => (BOLT_FX.enabled = false), () => (MOTION.enabled = false), () => (FX.enabled = false)]) {
        BOLT_FX.enabled = MOTION.enabled = FX.enabled = true
        off()
        expect(boltFxActive()).toBe(false)
        n++
      }
      expect(n).toBe(3)
    } finally {
      ;[BOLT_FX.enabled, MOTION.enabled, FX.enabled] = keep as [boolean, boolean, boolean]
    }
    expect(boltFxActive()).toBe(true)
  })
})

/** The per-frame limits table of BL-162 (Longwatch, AWP): degrees, millimetres; regenerated from the sampled sum when a key is tuned. */
const LIMITS: Record<Cls, { up: number; down: number; back: number; fwd: number; reach: number; ride: number; ret: number; dip: number; roll: number }> = {
  sniper: { up: 12.9, down: 15.8, back: 19.3, fwd: 17.3, reach: 45.0, ride: 20.3, ret: 37.5, dip: 0.43, roll: 0.18 },
  boltsniper: { up: 16.9, down: 22.4, back: 17.5, fwd: 16.3, reach: 27.6, ride: 25.4, ret: 26.0, dip: 0.39, roll: 0.17 },
}
const BOLT_REACH_ON = 0.08
const BOLT_REACH_OFF = 0.91

describe('BL-158: the spec cites real tests (review B1)', () => {
  it('every `file.test.ts › title` that specs/requirements/bolt-cycle.md cites is a title (or the start of one, or "..."-separated parts of one) of a running test of that file, an it.each title included, and the spec cites at least 60', () => {
    // Amended 2026-12-20 (reload sounds), BL-171: the guard reads reload-sound.md too
    const spec = ['bolt-cycle.md', 'reload-sound.md'].map((f) => readFileSync(new URL(`../../specs/requirements/${f}`, import.meta.url), 'utf8')).join('\n')
    const src = new URL('../', import.meta.url)
    const files = new Map<string, string[]>()
    for (const rel of readdirSync(src, { recursive: true }) as string[]) {
      if (!rel.endsWith('.test.ts')) continue
      const text = readFileSync(new URL(rel, src), 'utf8')
      const plain = /\bit(?:\.(?!todo|skip|each)\w+)?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs
      const each = /\bit\.each\([\s\S]*?\)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g
      const titles = [...text.matchAll(plain), ...text.matchAll(each)].map((m) => m[2]!.replace(/\\(['"`])/g, '$1'))
      const name = rel.split('/').pop()!
      files.set(name, [...(files.get(name) ?? []), ...titles])
    }
    const cites = [...spec.matchAll(/`([\w./-]+\.test\.ts) › ([^`]+)`/g)]
    // reload-sound.md alone cites at least 18 titles (its own floor, so the guard cannot go blind on that file)
    expect([...readFileSync(new URL('../../specs/requirements/reload-sound.md', import.meta.url), 'utf8').matchAll(/`([\w./-]+\.test\.ts) › ([^`]+)`/g)].length).toBeGreaterThanOrEqual(18)
    const missing: string[] = []
    for (const [, file, title] of cites) {
      const parts = title!.split('...').map((x) => x.trim()).filter(Boolean)
      if (!(files.get(file!) ?? []).some((t) => parts.every((p) => t.includes(p)))) missing.push(`${file} › ${title!.slice(0, 120)}`)
    }
    expect(missing).toEqual([])
    expect(cites.length).toBeGreaterThanOrEqual(60)
  })
})
