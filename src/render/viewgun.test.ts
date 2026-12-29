import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { saltworks } from '../map/saltworks'
import { createState, equip } from '../sim/state'
import { NEUTRAL_TOKENS, TEAM_TOKENS } from './actors'
import { triangles } from './geo'
import { glove } from './hands'
import { GUN_LENGTH, GUN_TOKENS, type GunClass, gunClassOf, gunGeometry, sightBoxOf, silhouette, viewGunGeometry } from './guns'
import { GUN_DETAILS, partsOf, supportRest } from './gunparts'
import { gunRow, rackWindows, RELOAD, restPose, reloadPose, SUPPORT_S0 } from './reload'
import { CAMO_TOKENS, GUN_LOOK, MK } from './surface'
import { createViewGun, shellHead, VIEW_TOKENS } from './viewgun'
import { slab } from './kit'
import { DEFAULT_SETTINGS, verticalFov } from '../settings'
import { stubDetail } from '../testing/scenes'

const CLASSES: GunClass[] = ['rifle', 'smg', 'shotgun', 'marksman', 'sniper', 'lmg', 'launcher', 'pistol', 'stamped', 'heavypistol', 'boltsniper']
const GUN_OF: Record<GunClass, string> = { rifle: 'kestrel', smg: 'hornet', shotgun: 'breaker12', marksman: 'harrier', sniper: 'longwatch', lmg: 'gannet', launcher: 'petrel', pistol: 'p10', stamped: 'ak47', heavypistol: 'deagle', boltsniper: 'awp' }

/** The uniforms that the patch of `material` adds to the standard shader of three.js (the camo tones of the palette). */
function patchedUniforms(material: THREE.MeshStandardMaterial): Record<string, { value: THREE.Color }> {
  const std = THREE.ShaderLib.standard
  const shader = { vertexShader: std.vertexShader, fragmentShader: std.fragmentShader, uniforms: {} as Record<string, { value: THREE.Color }> }
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  return shader.uniforms
}
/** One gun id per class; the eighteen guns include the Petrel and the Hailstone, which bots never carry. */
const ALL_GUNS = ['kestrel', 'hornet', 'wren', 'breaker12', 'harrier', 'longwatch', 'gannet', 'hailstone', 'p10', 'petrel', 'ak47', 'glock18', 'deagle', 'awp', 'aug', 'p90', 'xm1014', 'm249']

/** A view gun showing the class of `gun`, as the player's weapon. */
function viewWith(gun: string) {
  const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
  equip(state.player, gun, 'p10')
  const view = createViewGun()
  view.update(state)
  return { state, view }
}
const mesh = (view: ReturnType<typeof createViewGun>, name: string) => view.object.getObjectByName(name) as THREE.Mesh
const sample = (g: THREE.BufferGeometry): THREE.Vector3[] => {
  const p = g.getAttribute('position')
  return Array.from({ length: p.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(p, i))
}
const tokenIndices = (g: THREE.BufferGeometry, hex: number): number[] => {
  const c = new THREE.Color(hex)
  const a = g.getAttribute('color')
  return Array.from({ length: a.count }, (_, i) => i).filter((i) => Math.abs(a.getX(i) - c.r) < 1e-4 && Math.abs(a.getY(i) - c.g) < 1e-4 && Math.abs(a.getZ(i) - c.b) < 1e-4)
}
const bbox = (g: THREE.BufferGeometry): THREE.Box3 => new THREE.Box3().setFromBufferAttribute(g.getAttribute('position') as THREE.BufferAttribute)

describe('first-person gun per class (BL-100)', () => {
  it("each class's first-person model is a group of the named meshes of BL-155: 6 for the rifle, smg, marksman, stamped, boltsniper, sniper and heavypistol, 7 for the lmg, 5 for the pistol (gun, hands, support, mag, part), shotgun and launcher, each count between 5 and 7", () => {
    const names: Record<GunClass, string[]> = {
      rifle: ['gun', 'hands', 'spare', 'support', 'mag', 'part'], smg: ['gun', 'hands', 'spare', 'support', 'mag', 'part'], marksman: ['gun', 'hands', 'spare', 'support', 'mag', 'part'],
      stamped: ['gun', 'hands', 'spare', 'support', 'mag', 'part'], boltsniper: ['gun', 'hands', 'spare', 'support', 'mag', 'part'], sniper: ['gun', 'hands', 'spare', 'support', 'mag', 'part'],
      lmg: ['gun', 'hands', 'spare', 'support', 'mag', 'part', 'part2'], pistol: ['gun', 'hands', 'support', 'mag', 'part'], heavypistol: ['gun', 'hands', 'spare', 'support', 'mag', 'part'],
      shotgun: ['gun', 'hands', 'spare', 'support', 'mag'], launcher: ['gun', 'hands', 'spare', 'support', 'mag'],
    }
    let n = 0
    for (const cls of CLASSES) {
      const { view } = viewWith(GUN_OF[cls])
      expect(view.object.isGroup).toBe(true)
      const meshes: THREE.Mesh[] = []
      view.object.traverse((o) => ((o as THREE.Mesh).isMesh ? meshes.push(o as THREE.Mesh) : 0))
      expect(meshes.map((m) => m.name).sort(), cls).toEqual([...names[cls]].sort())
      expect(meshes.length, cls).toBeGreaterThanOrEqual(5)
      expect(meshes.length, cls).toBeLessThanOrEqual(7)
      n++
    }
    expect(n).toBe(11)
    // a class change takes the movers it lacks out of the group again
    const { state, view } = viewWith('gannet')
    equip(state.player, 'p10', 'p10')
    view.update(state)
    expect(view.object.children.map((o) => o.name).sort()).toEqual(['gun', 'hands', 'mag', 'part', 'support'])
  })

  it("for each of the 11 classes the group's triangles are at least today's total plus 300 and at most plus 2,500, total at most 12,000, gun 900 to 6,000, spare 100 to 2,200, hands plus support 2,000 to 3,000, no mesh empty; for the pistol and the heavypistol the gun and spare floors are read on gun + part + spare (BL-155, BL-198)", () => {
    const today: Record<GunClass, number> = { rifle: 7592, smg: 5338, shotgun: 4834, marksman: 6002, sniper: 5548, lmg: 5574, launcher: 4124, pistol: 3726, stamped: 4408, heavypistol: 3904, boltsniper: 4876 }
    const seen = new Set<GunClass>()
    for (const id of ALL_GUNS) {
      const cls = gunClassOf(id)
      const g = viewGunGeometry(cls)
      const t = (x: THREE.BufferGeometry | null): number => (x ? triangles(x) : 0)
      const [gun, hands, support, spare] = [t(g.gun), t(g.hands), t(g.support), t(g.spare)]
      const slide = cls === 'pistol' || cls === 'heavypistol' // the slide mover took its triangles out of gun and spare: the floors are read on the three together
      const [gunF, spareF] = slide ? [gun + t(g.part) + spare, gun + t(g.part) + spare] : [gun, spare]
      expect(gunF, `${id} gun`).toBeGreaterThanOrEqual(900)
      expect(gun, `${id} gun`).toBeLessThanOrEqual(6000)
      expect(hands + support, `${id} hands plus support`).toBeGreaterThanOrEqual(2000)
      expect(hands + support, `${id} hands plus support`).toBeLessThanOrEqual(3000)
      expect(spareF, `${id} spare`).toBeGreaterThanOrEqual(100)
      expect(spare, `${id} spare`).toBeLessThanOrEqual(2200)
      for (const m of [g.hands, g.support, g.mag, g.part, g.part2, g.gun, g.spare]) if (m) expect(t(m), id).toBeGreaterThan(0)
      const total = gun + spare + hands + support + t(g.mag) + t(g.part) + t(g.part2)
      expect(total, id).toBeLessThanOrEqual(12_000)
      expect(total, id).toBeGreaterThanOrEqual(today[cls] + 300)
      expect(total, id).toBeLessThanOrEqual(today[cls] + 2500)
      seen.add(cls)
    }
    expect([...seen].sort()).toEqual([...CLASSES].sort())
    expect(viewGunGeometry('pistol').spare).toBeNull()
  })

  it('the movers and the hands share the existing materials: gun, spare, mag, part and part2 one MeshStandardMaterial, hands and support one other; no new material exists', () => {
    for (const cls of CLASSES) {
      const { view } = viewWith(GUN_OF[cls])
      const mat = (n: string): unknown => (view.object.getObjectByName(n) as THREE.Mesh | undefined)?.material
      for (const n of ['spare', 'mag', 'part', 'part2']) if (view.object.getObjectByName(n)) expect(mat(n), `${cls} ${n}`).toBe(mat('gun'))
      expect(mat('support'), cls).toBe(mat('hands'))
      expect(mat('hands'), cls).not.toBe(mat('gun'))
    }
  })

  it('the support glove sits in the support mesh and the grip glove in hands: two non-empty glove clusters over the two meshes (x below 0 and above 0), each within 0.10 m of the gun or spare bounding box', () => {
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      const boxes = [bbox(g.gun), ...(g.spare ? [bbox(g.spare)] : []), ...(g.part ? [bbox(g.part)] : [])]
      for (const [mesh_, sign] of [[g.hands, 1], [g.support, -1]] as const) {
        const p = mesh_.getAttribute('position')
        const glove = tokenIndices(mesh_, VIEW_TOKENS.glove)
        expect(glove.length, `${cls} ${sign > 0 ? 'hands' : 'support'} glove`).toBeGreaterThan(0)
        expect(Math.sign(glove.reduce((a, i) => a + p.getX(i), 0) / glove.length), `${cls} ${sign > 0 ? 'hands' : 'support'} glove cluster side`).toBe(sign)
        for (const i of glove) {
          const v = new THREE.Vector3().fromBufferAttribute(p, i)
          expect(Math.min(...boxes.map((b) => b.distanceToPoint(v))), `${cls} glove vertex ${i}`).toBeLessThanOrEqual(0.1)
        }
      }
    }
  })

  it('every vertex of every mesh of the group (gun, hands, spare, support, mag, part, part2) has the attributes mk and bao, and the lmg part mesh holds the cover plate, the rail strip and the comb (its top at y 0.058) while its spare mesh holds none of them', () => {
    let n = 0
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      for (const [name, geo] of Object.entries(g) as [string, THREE.BufferGeometry | null][]) {
        if (!geo) continue
        for (const attr of ['mk', 'bao']) expect(geo.getAttribute(attr).count, `${cls} ${name} ${attr}`).toBe(geo.getAttribute('position').count)
        n++
      }
    }
    expect(n).toBe(7 * 6 + 7 + 3 * 5) // seven classes of 6 meshes (the heavypistol's too), the lmg's 7, the pistol's 5 (no spare), the shotgun's and the launcher's 5
    const lmg = viewGunGeometry('lmg')
    expect(bbox(lmg.part!).max.y).toBeCloseTo(0.058, 4)
    expect(bbox(lmg.spare!).max.y, 'the carry handle is still in spare').toBeGreaterThan(0.09)
    // the plate, the rail strip and the comb are at x within 0.026 and z -0.2 to -0.33; no vertex of spare lies there at y 0.04 to 0.06
    const sp = sample(lmg.spare!)
    expect(sp.filter((v) => v.y > 0.04 && v.y < 0.06 && Math.abs(v.x) <= 0.026 && v.z <= -0.2 && v.z >= -0.33)).toHaveLength(0)
  })

  it('mover contents (BL-155): per class, each first-person mesh (gun, spare, mag, part, part2) holds exactly the pinned triangles inside the pinned bounding box (x0, y0, z0, x1, y1, z1), so a part of the gun that sits under a mover tag by mistake (the smg trigger guard, the AK-47 grip cap) fails', () => {
    // triangles and box of the model frame, measured at the build of the first-person detail (BL-198; the box trigger left out in the review fix, -32 on the seven guard() classes)
    const MESHES: Record<GunClass, Record<string, [number, number[]]>> = {
  rifle: {
    gun: [4064, [-0.0345, -0.158, -0.7, 0.0345, 0.0505, 0.0025]],
    spare: [1492, [-0.0275, 0.0295, -0.634, 0.0345, 0.104, -0.19]],
    mag: [540, [-0.0155, -0.2195, -0.3952, 0.0155, -0.0591, -0.32]],
    part: [160, [-0.036, 0.0408, -0.2245, 0.036, 0.065, -0.1995]],
  },
  smg: {
    gun: [3226, [-0.0265, -0.109, -0.45, 0.03, 0.036, 0.0025]],
    spare: [844, [-0.0178, 0.034, -0.285, 0.0178, 0.079, -0.035]],
    mag: [768, [-0.0151, -0.1733, -0.1827, 0.0151, -0.0298, -0.135]],
    part: [160, [-0.0335, 0.0465, -0.1465, 0.0335, 0.0645, -0.1235]],
  },
  shotgun: {
    gun: [2966, [-0.0268, -0.0858, -0.72, 0.031, 0.046, 0.0025]],
    spare: [608, [-0.01, 0.029, -0.712, 0.01, 0.05, -0.2379]],
    mag: [48, [-0.0095, -0.0095, -0.025, 0.0095, 0.0095, 0.025]],
  },
  marksman: {
    gun: [2866, [-0.0448, -0.1159, -0.72, 0.0448, 0.062, 0.0025]],
    spare: [1748, [-0.0247, 0.0336, -0.57, 0.042, 0.1005, -0.138]],
    mag: [444, [-0.0148, -0.1578, -0.3349, 0.0148, -0.0371, -0.2702]],
    part: [108, [-0.0335, 0.058, -0.0865, 0.0335, 0.0726, -0.0635]],
  },
  sniper: {
    gun: [2824, [-0.0229, -0.12, -0.72, 0.0223, 0.064, 0.0025]],
    spare: [1980, [-0.039, 0.0316, -0.361, 0.0515, 0.122, -0.098]],
    mag: [60, [-0.006, -0.021, -0.0384, 0.006, 0.021, 0.0384]],
    part: [204, [0.0158, -0.0015, -0.259, 0.0835, 0.0175, -0.241]],
  },
  lmg: {
    gun: [3538, [-0.056, -0.1259, -0.72, 0.056, 0.052, 0.0025]],
    spare: [272, [-0.014, 0.04, -0.63, 0.014, 0.1, -0.4]],
    mag: [624, [-0.056, -0.147, -0.345, 0.0585, -0.04, -0.255]],
    part: [300, [-0.0286, 0.04, -0.33, 0.026, 0.058, -0.2]],
    part2: [160, [-0.0365, 0.04, -0.1535, 0.0365, 0.067, -0.1305]],
  },
  launcher: {
    gun: [3412, [-0.082, -0.1657, -0.7, 0.082, 0.082, 0.0024]],
    spare: [388, [-0.012, 0.0585, -0.59, 0.012, 0.1085, -0.2]],
    mag: [120, [-0.085, -0.085, -0.14, 0.085, 0.085, 0]],
  },
  pistol: {
    gun: [1070, [-0.0175, -0.135, -0.18, 0.0175, 0.026, -0.01]],
    mag: [24, [-0.012, -0.125, -0.056, 0.012, -0.034, -0.026]],
    part: [472, [-0.0158, -0.012, -0.16, 0.0158, 0.0415, 0]],
  },
  stamped: {
    gun: [2656, [-0.0223, -0.1042, -0.7, 0.0203, 0.0326, 0.0025]],
    spare: [272, [-0.0099, -0.0072, -0.6801, 0.0099, 0.0414, -0.3643]],
    mag: [1000, [-0.0145, -0.1511, -0.4152, 0.0145, -0.0159, -0.3102]],
    part: [72, [-0.045, 0.0294, -0.2885, 0.045, 0.0334, -0.2465]],
  },
  heavypistol: {
    gun: [1136, [-0.0176, -0.105, -0.26, 0.0175, 0.0124, 0]],
    spare: [96, [-0.008, 0.009, -0.248, 0.008, 0.0132, -0.1112]],
    mag: [72, [-0.013, -0.1313, -0.0867, 0.013, -0.0528, -0.0065]],
    part: [516, [-0.0158, -0.0143, -0.1113, 0.0158, 0.0169, -0.0303]],
  },
  boltsniper: {
    gun: [2244, [-0.0216, -0.0999, -0.72, 0.0216, 0.0105, 0.0025]],
    spare: [1088, [-0.0215, 0.001, -0.4665, 0.0215, 0.0765, -0.1812]],
    mag: [372, [-0.0136, -0.0743, -0.3208, 0.0136, -0.0013, -0.2552]],
    part: [264, [0.0127, -0.0193, -0.2279, 0.0693, 0.0065, -0.1907]],
  },
    }
    const present = (g: ReturnType<typeof viewGunGeometry>): string[] => (['gun', 'spare', 'mag', 'part', 'part2'] as const).filter((n) => g[n])
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      expect(present(g), cls).toEqual(Object.keys(MESHES[cls]))
      for (const name of present(g)) {
        const geo = g[name as 'gun']!
        const [tri, box] = MESHES[cls][name]!
        expect(triangles(geo), `${cls} ${name} triangles`).toBe(tri)
        const b = bbox(geo)
        ;[b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].forEach((v, i) => expect(v, `${cls} ${name} box ${i}`).toBeCloseTo(box[i]!, 4))
      }
    }
  })

  it('a first-person gun has one trigger: the box trigger of the near and far gun is left out where the curved one is drawn (BL-198)', () => {
    // guard(): z of its two roots and y of its top and bottom, per class that calls it
    const GUARD: [GunClass, number, number, number][] = [['rifle', -0.236, -0.056, -0.102], ['smg', -0.108, -0.03, -0.068], ['shotgun', -0.2, -0.04, -0.085], ['marksman', -0.215, -0.04, -0.082], ['sniper', -0.235, -0.032, -0.07], ['lmg', -0.2, -0.04, -0.075], ['pistol', -0.07, -0.02, -0.049]]
    for (const [cls, a, ytop, ybot] of GUARD) {
      // the vertices of that box trigger, built with guard()'s own numbers, must not all be in the gun mesh
      const box = sample(slab([-0.003, 0.003, ybot + 0.012, ytop, a - 0.028, a - 0.036], 0.001, 0, 0, 1))
      const gun = sample(viewGunGeometry(cls).gun)
      expect(box.filter((v) => gun.some((g) => g.distanceTo(v) < 1e-6)).length, cls).toBe(0)
    }
  })

  it("the P-10's barrel body stays in `gun` from the slide's front at the rear stop (z -0.10) to the tip (z -0.18), so the slide that goes back 0.06 m shows a barrel and not a hole above the frame (BL-155, review round 1)", () => {
    const { view } = viewWith('p10')
    const pos = mesh(view, 'gun').geometry.getAttribute('position')
    const ring = (z: number): boolean => Array.from({ length: pos.count }, (_, i) => i).some((i) => Math.abs(pos.getX(i)) < 1e-4 && Math.abs(pos.getY(i) - 0.0075) < 1e-4 && Math.abs(pos.getZ(i) - z) < 1e-4)
    expect(ring(-0.1), 'the barrel top at z -0.10').toBe(true)
    expect(ring(-0.18), 'the barrel top at the tip').toBe(true)
  })

  it("the heavypistol (BL-130): its first-person offset is the pistol's (-0.06, 0.10, -0.10) with scale 1, the gun mesh has 900 to 2,200 triangles and the spare mesh (rear sight, front sight, rail) 100 to 400, the sight point follows the rear sight (y +0.0169 within 0.003), and the glove tokens and mk and bao are present on every vertex", () => {
    expect(restPos('heavypistol')).toEqual(restPos('pistol'))
    expect(restScale('heavypistol')).toBe(1)
    const { view } = viewWith('deagle')
    const g = triangles(mesh(view, 'gun').geometry) + triangles(mesh(view, 'part').geometry) + triangles(mesh(view, 'spare').geometry) // the slide mover took triangles out of gun and spare (BL-155): the floor is read on the three together
    const sp = triangles(mesh(view, 'spare').geometry)
    expect(g).toBeGreaterThanOrEqual(900)
    expect(g).toBeLessThanOrEqual(2200)
    expect(sp).toBeGreaterThan(0)
    expect(sp).toBeLessThanOrEqual(400)
    expect(Math.abs(sightOf('heavypistol')[1] - 0.0169)).toBeLessThanOrEqual(0.003) // the sight point is that of the box kept from before the split (RR3)
    // literal pins, read from the old sight box of commit b716e09 (the box of the pre-split `spare` triangles: the pistol x +-0.006, y 0.012 to 0.0415, z -0.16 to 0; the Deagle x +-0.008, y 0.009 to 0.01685, z -0.248 to -0.048), not from the code under test
    const pin = (cls: 'pistol' | 'heavypistol', y: number, z: number): void => {
      const s = sightOf(cls)
      expect(Math.abs(s[0]), `${cls} sight x`).toBeLessThanOrEqual(0.001)
      expect(Math.abs(s[1] - y), `${cls} sight y`).toBeLessThanOrEqual(0.001)
      expect(Math.abs(s[2] - z), `${cls} sight z`).toBeLessThanOrEqual(0.001)
    }
    pin('pistol', 0.0415, -0.08)
    pin('heavypistol', 0.01685, -0.14799)
    // `sightBoxOf` hands out a copy: a caller that moves the box does not move the cached one
    const bx = sightBoxOf('pistol')
    bx.translate(new THREE.Vector3(1, 1, 1))
    expect(sightBoxOf('pistol').max.y).toBeCloseTo(0.0415, 4)
    for (const n of ['gun', 'spare', 'hands']) {
      const geo = mesh(view, n).geometry
      expect(geo.getAttribute('mk').count, `${n} mk`).toBe(geo.getAttribute('position').count)
      expect(geo.getAttribute('bao').count, `${n} bao`).toBe(geo.getAttribute('position').count)
    }
  })

  it("the boltsniper (BL-131): its first-person offset is the sniper's (0.06, 0.10, -0.10) with scale 1, the gun mesh has 900 to 3,200 triangles and the spare mesh 700 to 1,400, the scope, the rail and the turrets are in the spare mesh and not in the gun mesh, the sight point is the top of spare (y +0.0765 within 0.005), and mk and bao are on every vertex", () => {
    expect(restPos('boltsniper')).toEqual(restPos('sniper'))
    expect(restScale('boltsniper')).toBe(1)
    const { view } = viewWith('awp')
    const gun = mesh(view, 'gun').geometry
    const spare = mesh(view, 'spare').geometry
    expect(gunClassOf('awp')).toBe('boltsniper')
    expect(gun).toBe(viewGunGeometry('boltsniper').gun)
    expect(triangles(gun)).toBeGreaterThanOrEqual(900) // the bolt and the magazine moved out (BL-155): 904
    expect(triangles(gun)).toBeLessThanOrEqual(3200)
    expect(triangles(spare)).toBeGreaterThanOrEqual(700)
    expect(triangles(spare)).toBeLessThanOrEqual(1400)
    const kinds = (g: THREE.BufferGeometry): Set<number> => new Set(Array.from({ length: g.getAttribute('mk').count }, (_, i) => g.getAttribute('mk').getX(i)))
    expect(kinds(spare).has(MK.lens), 'scope lenses in spare').toBe(true)
    expect(kinds(spare).has(MK.rail), 'rail in spare').toBe(true)
    expect(kinds(gun).has(MK.lens), 'no lens in gun').toBe(false)
    expect(kinds(gun).has(MK.rail), 'no rail in gun').toBe(false)
    expect(bbox(gun).max.y, 'nothing of the scope in gun').toBeLessThanOrEqual(0.0105)
    expect(Math.abs(bbox(spare).max.y - 0.0765)).toBeLessThanOrEqual(0.005)
    expect(Math.abs(sightOf('boltsniper')[1] - 0.0765)).toBeLessThanOrEqual(0.005)
    for (const n of ['gun', 'spare', 'hands']) {
      const geo = mesh(view, n).geometry
      expect(geo.getAttribute('mk').count, `${n} mk`).toBe(geo.getAttribute('position').count)
      expect(geo.getAttribute('bao').count, `${n} bao`).toBe(geo.getAttribute('position').count)
    }
  })

  it("the model follows the player's weapon: after a weapon switch the gun mesh's geometry is the one of the new class, and two guns of the same class (Hornet and Wren; Gannet and Hailstone) have the same geometry object", () => {
    const { state, view } = viewWith('kestrel')
    expect(mesh(view, 'gun').geometry).toBe(viewGunGeometry('rifle').gun)
    equip(state.player, 'longwatch', 'p10')
    view.update(state)
    expect(mesh(view, 'gun').geometry).toBe(viewGunGeometry('sniper').gun)
    expect(mesh(view, 'spare').geometry).toBe(viewGunGeometry('sniper').spare)
    expect(mesh(view, 'hands').geometry).toBe(viewGunGeometry('sniper').hands)
    const geo = (id: string) => mesh(viewWith(id).view, 'gun').geometry
    expect(geo('hornet')).toBe(geo('wren'))
    expect(geo('gannet')).toBe(geo('hailstone'))
    expect(geo('hornet')).not.toBe(geo('kestrel'))
    // no rebuild per frame: the same update twice keeps the geometry
    const before = mesh(view, 'gun').geometry
    view.update(state)
    expect(mesh(view, 'gun').geometry).toBe(before)
    // an unknown weapon gives the rifle
    state.player.weapon = null
    view.update(state)
    expect(mesh(view, 'gun').geometry).toBe(viewGunGeometry('rifle').gun)
  })

  it('the 11 first-person classes can be told apart by outline', () => {
    // the gun at rest: its body, its top and the movers that are drawn at rest (the clip, the rocket and the shell wait out of the picture)
    const sil = (c: GunClass) => {
      const g = viewGunGeometry(c)
      return silhouette([g.gun, ...(g.spare ? [g.spare] : []), ...(['sniper', 'launcher', 'shotgun'].includes(c) ? [] : [g.mag]), ...(g.part ? [g.part] : []), ...(g.part2 ? [g.part2] : [])], 'side', 0.01)
    }
    for (let i = 0; i < CLASSES.length; i++) {
      for (let j = i + 1; j < CLASSES.length; j++) {
        const [a, b] = [sil(CLASSES[i]!), sil(CLASSES[j]!)]
        let both = 0
        for (const k of a) if (b.has(k)) both++
        const diff = 1 - both / (a.size + b.size - both)
        expect(diff, `${CLASSES[i]}-${CLASSES[j]}`).toBeGreaterThanOrEqual(0.2)
      }
    }
  })

  it("the hands and support meshes are gloved and camo-sleeved: per class, together they have VIEW_TOKENS.glove vertices in two non-empty clusters (hands x above 0, support x below 0), every non-glove vertex has the kind camo, fabric, poly or web, no vertex has the team token or is nearer than 0.10 m to the camera, and each material's camo uniforms equal CAMO_TOKENS.A (BL-100, BL-155)", () => {
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      let sleeve = 0
      for (const [name, geo, sign] of [['hands', g.hands, 1], ['support', g.support, -1]] as const) {
        const p = geo.getAttribute('position')
        const kinds = geo.getAttribute('mk')
        const glove = tokenIndices(geo, VIEW_TOKENS.glove)
        expect(glove.length, `${cls} ${name} glove`).toBeGreaterThan(0)
        expect(Math.sign(glove.reduce((a, i) => a + p.getX(i), 0) / glove.length), `${cls} ${name} glove cluster side`).toBe(sign)
        // every vertex is exactly one of: a glove vertex (the glove token, kind leather), a sleeve vertex (white, kind camo), an elastic cuff band vertex (GUN_TOKENS.dark, kind fabric),
        // or a dark glove part: the knuckle plate and its ridges (NEUTRAL_TOKENS.black, kind poly) and the strap and tab (black, kind web); never a team token
        const glovesSet = new Set(glove)
        expect(tokenIndices(geo, TEAM_TOKENS.A).length, `${cls} ${name} Meridian team token`).toBe(0)
        expect(tokenIndices(geo, TEAM_TOKENS.B).length, `${cls} ${name} Ashfall team token`).toBe(0)
        const white = new Set(tokenIndices(geo, 0xffffff))
        const cuff = new Set(tokenIndices(geo, GUN_TOKENS.dark))
        const black = new Set(tokenIndices(geo, NEUTRAL_TOKENS.black))
        for (let i = 0; i < p.count; i++) {
          const k = kinds.getX(i)
          const roles = [glovesSet.has(i) && k === MK.leather, white.has(i) && k === MK.camo, cuff.has(i) && k === MK.fabric, black.has(i) && (k === MK.poly || k === MK.web)]
          expect(roles.filter(Boolean).length, `${cls} ${name} vertex ${i} is exactly one of glove, sleeve, cuff band, dark glove part`).toBe(1)
          if (k === MK.camo) sleeve++
        }
        // camera distance: the group's own matrix places the model in camera space
        const { view } = viewWith(GUN_OF[cls])
        view.object.updateMatrix()
        for (const v of sample(geo)) expect(v.applyMatrix4(view.object.matrix).length(), `${cls} ${name}`).toBeGreaterThanOrEqual(0.1)
        const uniforms = patchedUniforms(mesh(view, name).material as THREE.MeshStandardMaterial)
        for (let i = 0; i < 4; i++) expect(uniforms[`camo${i}`]!.value.equals(new THREE.Color(CAMO_TOKENS.A[i]!)), `${cls} ${name} camo${i}`).toBe(true)
      }
      expect(sleeve, `${cls} sleeve vertices`).toBeGreaterThan(200)
    }
  })

  it('every vertex of the group is at least 0.10 m in front of the camera (z at most -0.10 in camera space) and at most 1.2 m from it, for every class and every mesh drawn at rest (the movers mag, part and part2 included, at their rest pose)', () => {
    let meshes = 0
    for (const cls of CLASSES) {
      const { view } = viewWith(GUN_OF[cls])
      view.object.updateMatrix()
      for (const n of ['gun', 'hands', 'spare', 'support', 'mag', 'part', 'part2']) {
        const m = view.object.getObjectByName(n) as THREE.Mesh | undefined
        if (!m || !m.visible) continue // a mover that is hidden at rest (the clip, the rocket, the shell) is not drawn
        m.updateMatrix()
        const world = view.object.matrix.clone().multiply(m.matrix)
        for (const v of sample(m.geometry)) {
          const c = v.applyMatrix4(world)
          expect(c.z, `${cls} ${n}`).toBeLessThanOrEqual(-0.1)
          expect(c.length(), `${cls} ${n}`).toBeLessThanOrEqual(1.2)
        }
        meshes++
      }
    }
    expect(meshes).toBe(61) // gun, hands and support of every class, the spare of 10 (not the pistol), the magazine of 8 classes, the part of 9 and the lmg's part2
  })

  it('draw calls at rest per class (BL-155, review B2 S11): the meshes drawn are 6 for the rifle, smg, marksman, stamped, boltsniper and heavypistol, 7 for the lmg, 5 for the Longwatch and the pistol, and 4 for the shotgun and the launcher (their shell and rocket are hidden, so are not drawn), never above 7', () => {
    const want: Record<GunClass, number> = { rifle: 6, smg: 6, marksman: 6, stamped: 6, boltsniper: 6, lmg: 7, sniper: 5, pistol: 5, heavypistol: 6, shotgun: 4, launcher: 4 }
    let n = 0
    for (const cls of CLASSES) {
      const { view } = viewWith(GUN_OF[cls])
      let drawn = 0
      view.object.traverseVisible((o) => ((o as THREE.Mesh).isMesh ? drawn++ : 0))
      expect(drawn, cls).toBe(want[cls])
      expect(drawn, cls).toBeLessThanOrEqual(7)
      n++
    }
    expect(n).toBe(11)
  })

  it('every first-person gun lies inside the view on a 3.9:1 window', () => {
    // Share of the gun mesh's vertices inside the picture at the default FOV. The grip may reach under the bottom edge by
    // design, so the share is compared with a 16:9 window: a wide window must show at least as much of each gun.
    const inView = (view: ReturnType<typeof createViewGun>, aspect: number): number => {
      const camera = new THREE.PerspectiveCamera(verticalFov(DEFAULT_SETTINGS.fov, aspect), aspect, 0.05, 2000)
      view.object.updateMatrix()
      const pts = sample(mesh(view, 'gun').geometry).map((v) => v.applyMatrix4(view.object.matrix).applyMatrix4(camera.projectionMatrix))
      return pts.filter((p) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1).length / pts.length
    }
    for (const id of ['kestrel', 'hornet', 'breaker12', 'harrier', 'longwatch', 'gannet', 'petrel', 'p10']) {
      const { view } = viewWith(id)
      const normal = inView(view, 16 / 9)
      expect(normal, id).toBeGreaterThan(0.5)
      expect(inView(view, 3840 / 992), id).toBeGreaterThanOrEqual(normal)
    }
  })

  it("each class's first-person length is not more than 0.10 m longer than the third-person length of that class", () => {
    for (const c of CLASSES) {
      const g = viewGunGeometry(c)
      const fp = new THREE.Box3().union(bbox(g.gun))
      for (const m of [g.spare, g.part]) if (m) fp.union(bbox(m))
      gunGeometry(c).computeBoundingBox()
      const third = -gunGeometry(c).boundingBox!.min.z
      expect(-fp.min.z, c).toBeLessThanOrEqual(third + 0.1)
      expect(GUN_LENGTH[c]).toBeGreaterThanOrEqual(third - 1e-6)
    }
  })

  it("every class's first-person offset is within 0.10 m and 0.05 rad", () => {
    const BASE = [0.18, -0.2, -0.2]
    for (const c of CLASSES) {
      const { view } = viewWith({ rifle: 'kestrel', smg: 'hornet', shotgun: 'breaker12', marksman: 'harrier', sniper: 'longwatch', lmg: 'gannet', launcher: 'petrel', pistol: 'p10', stamped: 'ak47', heavypistol: 'deagle', boltsniper: 'awp' }[c])
      const p = view.object.position.toArray()
      for (let i = 0; i < 3; i++) expect(Math.abs(p[i]! - BASE[i]!), `${c} axis ${i}`).toBeLessThanOrEqual(0.1 + 1e-9)
      expect(Math.abs(view.object.rotation.x - 0.04), c).toBeLessThanOrEqual(0.05)
      expect(Math.abs(view.object.rotation.y - 0.08), c).toBeLessThanOrEqual(0.05)
    }
  })

  it("the launcher's first-person group has the uniform scale 0.42", () => {
    expect(viewWith('petrel').view.object.scale.toArray()).toEqual([0.42, 0.42, 0.42])
    expect(viewWith('kestrel').view.object.scale.toArray()).toEqual([1, 1, 1])
  })

  it('the first-person launcher is refined (owner 2026-12-06): its tube is at most 0.12 m wide, and the flared rear end is wider than the tube', () => {
    const g = viewGunGeometry('launcher').gun
    const p = sample(g)
    // the tube is the tube-coloured prism, from z -0.1 to the muzzle; the flare sits behind it at z > -0.1
    const tube = tokenIndices(g, GUN_TOKENS.tube).map((i) => p[i]!).filter((v) => v.z <= -0.1 + 1e-6)
    expect(tube.length).toBeGreaterThan(0)
    const tubeHalf = Math.max(...tube.map((v) => Math.abs(v.x)))
    expect(tubeHalf).toBeLessThanOrEqual(0.06)
    expect(Math.max(...p.filter((v) => v.z > -0.1).map((v) => Math.abs(v.x)))).toBeGreaterThan(Math.max(tubeHalf, 0.075))
  })

  it('the gun and spare meshes share one MeshStandardMaterial whose colour is white by default, and the hands mesh has a material of its own', () => {
    const { view } = viewWith('kestrel')
    const [g, s, h] = ['gun', 'spare', 'hands'].map((n) => mesh(view, n).material as THREE.MeshStandardMaterial)
    expect(g).toBe(s)
    expect(g).toBeInstanceOf(THREE.MeshStandardMaterial)
    expect(h).toBeInstanceOf(THREE.MeshStandardMaterial)
    expect(g!.color.getHex()).toBe(0xffffff)
    expect(g!.vertexColors).toBe(true)
    expect(h).not.toBe(g)
    expect(h!.vertexColors).toBe(true)
  })

  it('the first-person stock of the rifle-like classes is polymer and slim, and the right glove is seen: for the rifle, smg, marksman, sniper, lmg and shotgun every vertex of the gun mesh in the stock zone (model z at least -0.05 for the smg, at least -0.14 for the others) carries a polymer or fabric token (GUN_TOKENS.dark, GUN_TOKENS.buttPad, GUN_TOKENS.cheekPad, GUN_TOKENS.black) or is a metal-kind vertex of GUN_TOKENS.body (the rifle\'s sling stud), never GUN_TOKENS.tube, and lies within |x| 0.026 (0.05 m wide plus 0.001 m float margin), and for every class except the launcher at least 24 of the VIEW_TOKENS.glove vertices of hands with x above 0 are inside the 16:9 view and not hidden by the gun or spare mesh (a ray from the camera to the vertex meets neither mesh nearer than the vertex less 0.004 m)', () => {
    const stockEnd: Partial<Record<GunClass, number>> = { rifle: -0.14, smg: -0.05, shotgun: -0.14, marksman: -0.14, sniper: -0.14, lmg: -0.14, boltsniper: -0.14 }
    const camera = new THREE.PerspectiveCamera(verticalFov(DEFAULT_SETTINGS.fov, 16 / 9), 16 / 9, 0.05, 2000)
    const ray = new THREE.Raycaster()
    for (const cls of CLASSES) {
      const { view } = viewWith(GUN_OF[cls])
      view.object.updateMatrixWorld(true) // the group sits in the camera frame, so its world matrix is the camera-space one
      const end = stockEnd[cls]
      if (end !== undefined) {
        const g = mesh(view, 'gun').geometry
        const p = g.getAttribute('position')
        const soft = new Set([GUN_TOKENS.dark, GUN_TOKENS.buttPad, GUN_TOKENS.cheekPad, GUN_TOKENS.black].flatMap((h) => tokenIndices(g, h)))
        const body = new Set(tokenIndices(g, GUN_TOKENS.body))
        const tube = new Set(tokenIndices(g, GUN_TOKENS.tube))
        // The first-person shotgun's side-saddle shells (z -0.10 to -0.153, half of them in the zone, and the widest |x| 0.025 is theirs) are allowed as metal-kind brass,
        // like the sling stud (owner decision 2026-12-09, picture gate; BL-100).
        const brass = new Set(tokenIndices(g, GUN_TOKENS.brass))
        // BL-196: the shotgun's and the Longwatch's stocks are oiled wood in first person
        const wood = new Set(cls === 'shotgun' || cls === 'sniper' ? tokenIndices(g, GUN_TOKENS.wood) : [])
        const mk = g.getAttribute('mk')
        let inZone = 0
        for (let i = 0; i < p.count; i++) {
          if (p.getZ(i) < end) continue
          inZone++
          expect(tube.has(i), `${cls} stock vertex ${i} is not the tan tube token`).toBe(false)
          expect(soft.has(i) || (wood.has(i) && mk.getX(i) === MK.wood) || ((body.has(i) || (cls === 'shotgun' && brass.has(i))) && mk.getX(i) === MK.metal), `${cls} stock vertex ${i} is polymer, fabric, a metal stud or a brass shell`).toBe(true)
          expect(Math.abs(p.getX(i)), `${cls} stock vertex ${i} width`).toBeLessThanOrEqual(0.026)
        }
        expect(inZone, `${cls} stock zone`).toBeGreaterThan(100)
      }
      if (cls === 'launcher') continue
      const h = mesh(view, 'hands').geometry.getAttribute('position')
      const glove = new Set(tokenIndices(mesh(view, 'hands').geometry, VIEW_TOKENS.glove))
      const blockers = ['gun', 'spare', ...(cls === 'pistol' || cls === 'heavypistol' ? ['part'] : [])].filter((n) => view.object.getObjectByName(n)).map((n) => mesh(view, n)) // the pistols' slide and sights are the `part` mover (BL-155)
      let seen = 0
      for (const i of glove) {
        if (h.getX(i) <= 0) continue
        const v = new THREE.Vector3().fromBufferAttribute(h, i).applyMatrix4(view.object.matrix)
        const ndc = v.clone().applyMatrix4(camera.projectionMatrix)
        if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) continue
        ray.set(new THREE.Vector3(), v.clone().normalize())
        const hit = ray.intersectObjects(blockers, false)[0]
        if (!hit || hit.distance >= v.length() - 0.004) seen++
      }
      expect(seen, `${cls} right glove vertices seen`).toBeGreaterThanOrEqual(24)
    }
  })

  it('the first-person stamped stock is wood and slim, and the right glove is seen: every gun-mesh vertex in the stock zone (model z at least -0.14) is GUN_TOKENS.wood or a metal-kind vertex of GUN_TOKENS.body or GUN_TOKENS.dark (the butt plate and its screws) and lies within |x| 0.026 (BL-118)', () => {
    // the glove half of the rule runs for every class but the launcher in the test above
    const { view } = viewWith('ak47')
    const g = mesh(view, 'gun').geometry
    const p = g.getAttribute('position')
    const mk = g.getAttribute('mk')
    const wood = new Set(tokenIndices(g, GUN_TOKENS.wood))
    const metal = new Set([GUN_TOKENS.body, GUN_TOKENS.dark].flatMap((h) => tokenIndices(g, h)))
    let inZone = 0
    let woodInZone = 0
    for (let i = 0; i < p.count; i++) {
      if (p.getZ(i) < -0.14) continue
      inZone++
      if (wood.has(i)) {
        woodInZone++
        expect(mk.getX(i), `stamped stock vertex ${i} is kind wood (BL-124)`).toBe(MK.wood)
      }
      expect(wood.has(i) || (metal.has(i) && mk.getX(i) === MK.metal), `stamped stock vertex ${i} is wood or a metal part`).toBe(true)
      expect(Math.abs(p.getX(i)), `stamped stock vertex ${i} width`).toBeLessThanOrEqual(0.026)
    }
    expect(inZone).toBeGreaterThan(100)
    expect(woodInZone).toBeGreaterThan(100) // the stock itself is wood (the butt plate is metal)
  })

  it('every vertex of the gun mesh and of the spare mesh has an mk attribute (a finite number of the kinds of BL-104), for each of the 11 classes', () => {
    const kinds = new Set<number>(Object.values(MK))
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      for (const [name, geo] of [['gun', g.gun], ['spare', g.spare]] as const) {
        if (!geo) continue // the pistol has no spare mesh (its sights are in `part`)
        const mk = geo.getAttribute('mk')
        expect(mk, `${cls} ${name} has mk`).toBeDefined()
        expect(mk.count, `${cls} ${name}`).toBe(geo.getAttribute('position').count)
        for (let i = 0; i < mk.count; i++) {
          expect(Number.isFinite(mk.getX(i)), `${cls} ${name} vertex ${i} finite`).toBe(true)
          expect(kinds.has(mk.getX(i)), `${cls} ${name} vertex ${i} is a kind of BL-104`).toBe(true)
        }
      }
    }
  })

  it('every vertex of the gun, spare and hands meshes has the attribute bao', () => {
    for (const cls of CLASSES) {
      const g = viewGunGeometry(cls)
      for (const [name, geo] of [['gun', g.gun], ['spare', g.spare], ['hands', g.hands]] as const) {
        if (!geo) continue
        const bao = geo.getAttribute('bao')
        expect(bao, `${cls} ${name} has bao`).toBeDefined()
        expect([bao.itemSize, bao.count], `${cls} ${name}`).toEqual([1, geo.getAttribute('position').count])
        for (let i = 0; i < bao.count; i++) {
          const v = bao.getX(i)
          if (!(Number.isFinite(v) && v >= 0.3 - 1e-6 && v <= 1)) throw new Error(`${cls} ${name} vertex ${i}: bao ${v}`)
        }
      }
    }
  })

  it('the first-person glove takes its colour from VIEW_TOKENS.glove: `glove(ts)` without a colour paints its leather with the token, also when the token is changed (changed for the check, restored), while a colour passed in wins (the third-person soldier\'s gloves)', () => {
    const colourOf = (g: THREE.BufferGeometry): THREE.Color => new THREE.Color().fromBufferAttribute(g.getAttribute('color'), 0)
    const tokens = VIEW_TOKENS as { glove: number }
    const original = tokens.glove
    try {
      for (const hex of [original, 0x123456]) {
        tokens.glove = hex
        expect(colourOf(glove(1)[0]!).getHex(), `token 0x${hex.toString(16)}`).toBe(new THREE.Color(hex).getHex())
      }
    } finally {
      tokens.glove = original
    }
    expect(colourOf(glove(1, NEUTRAL_TOKENS.gloves)[0]!).getHex()).toBe(new THREE.Color(NEUTRAL_TOKENS.gloves).getHex())
  })

  it('the occlusion bake happens on the first-person hands of every class: a minimum bao under 0.8 and at least 5 % of the vertices under 1 (a bake that does nothing leaves every vertex at 1)', () => {
    for (const cls of CLASSES) {
      let min = 1
      let shaded = 0
      let count = 0
      for (const geo of [viewGunGeometry(cls).hands, viewGunGeometry(cls).support]) {
        const bao = geo.getAttribute('bao')
        for (let i = 0; i < bao.count; i++) {
          min = Math.min(min, bao.getX(i))
          if (bao.getX(i) < 1) shaded++
        }
        count += bao.count
      }
      expect(min, `${cls} hands darkest vertex`).toBeLessThan(0.8)
      expect(shaded / count, `${cls} hands share of vertices under 1`).toBeGreaterThanOrEqual(0.05)
    }
  })

  it('the first-person materials hold uDetail 1 with a stub FigureDetail and 0 with null: createViewGun(envMap, detail) gives the gun, spare and hands materials material.userData.uDetail.value equal to (detail !== null ? 1 : 0), read before any compile, and the same set is bound to the five sampler uniforms (read from a fake shader that onBeforeCompile fills)', () => {
    const detail = stubDetail()
    for (const set of [detail, null]) {
      const view = createViewGun(null, set)
      for (const n of ['gun', 'spare', 'hands', 'support', 'mag']) {
        const m = mesh(view, n).material as THREE.MeshStandardMaterial
        expect(m.userData.uDetail.value, `${n} ${set ? 'with a set' : 'with null'}`).toBe(set !== null ? 1 : 0)
        const u = patchedUniforms(m) as unknown as Record<string, { value: THREE.Texture }>
        if (set) expect([u.tFab!.value, u.tWeb!.value, u.tLea!.value, u.tPoly!.value, u.tMet!.value], n).toEqual([set.fab, set.web, set.lea, set.poly, set.met])
        else for (const s of ['tFab', 'tWeb', 'tLea', 'tPoly', 'tMet']) expect(u[s]!.value, `${n} ${s} is a flat stand-in`).toBeInstanceOf(THREE.DataTexture)
      }
    }
  })
})

// ---- BL-114: first-person gun motion --------------------------------------------------------------------------------------------
import { actInput, createGame, debugState, startMatch, stepTicks, takeEvents } from '../game'
import { arena } from '../testing/helpers'
import { adsZoom } from '../sim/selectors'
import { GUNS, SWITCH_TIME, TICK_RATE } from '../sim/tuning'
import type { SimEvent } from '../sim/state'
import { MOTION } from './motion'
import { muzzleDistance, restPos, restScale, sightOf } from './viewgun'

describe('first-person gun motion (BL-114)', () => {
  const CLS: GunClass[] = ['pistol', 'smg', 'rifle', 'lmg', 'marksman', 'shotgun', 'sniper', 'launcher', 'stamped', 'heavypistol', 'boltsniper']
  const ID: Record<GunClass, string> = { rifle: 'kestrel', smg: 'hornet', shotgun: 'breaker12', marksman: 'harrier', sniper: 'longwatch', lmg: 'gannet', launcher: 'petrel', pistol: 'p10', stamped: 'ak47', heavypistol: 'deagle', boltsniper: 'awp' }
  const fresh = (cls: GunClass, opts: Parameters<typeof createViewGun>[2] = {}) => {
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    state.player.pos = [0, 0, 0]
    state.player.aimYaw = 0
    equip(state.player, ID[cls], 'p10')
    const view = createViewGun(null, null, opts)
    view.update(state, 0)
    return { state, view }
  }
  const cam = (view: ReturnType<typeof createViewGun>, point: THREE.Vector3): THREE.Vector3 => {
    view.object.updateMatrix()
    return point.applyMatrix4(view.object.matrix)
  }
  const frames = (view: ReturnType<typeof createViewGun>, state: ReturnType<typeof createState>, n: number, events: SimEvent[] = []): void => {
    for (let i = 0; i < n; i++) view.update(state, 1 / 60, i === 0 ? events : [])
  }
  const shot = (tick = 1, actorId = 1): SimEvent => ({ type: 'shot', tick, actorId, weapon: 'kestrel', suppressed: false })

  it("at rest (not aiming, not moving, no shot, no reload) the group's position equals BL-100's rest pose, so the existing offset, length, 3.9:1 window and stock tests still hold", () => {
    // the pinned BL-100 numbers: group position (0.18, -0.20, -0.20) + the class offset
    expect(restPos('rifle')).toEqual([0.18 + 0.06, -0.2 + 0.1, -0.2 + -0.1])
    for (const [cls, want] of [['pistol', [0.12, -0.1, -0.3]], ['launcher', [0.14, -0.1, -0.3]]] as const) restPos(cls).forEach((v, i) => expect(v, cls).toBeCloseTo(want[i]!, 12))
    for (const cls of CLS) {
      const { state, view } = fresh(cls)
      frames(view, state, 120)
      expect(view.object.position.toArray(), cls).toEqual(restPos(cls))
      expect(view.object.scale.x, cls).toBe(restScale(cls))
    }
  })

  it("with adsT 1 the gun's centre line is on the screen centre within 0.01 m and its apparent size at zoom 3 is within 5 % of its size at zoom 1 (tolerance proposed)", () => {
    for (const cls of CLS) {
      const { state, view } = fresh(cls)
      const p = state.player
      p.ads = true
      p.adsT = 1
      frames(view, state, 2)
      const zoom = adsZoom(state, p.id)
      expect(zoom, cls).toBeGreaterThan(1)
      const S = sightOf(cls)
      const sight = cam(view, new THREE.Vector3(...S))
      expect(Math.hypot(sight.x, sight.y), `${cls} sight off the view axis`).toBeLessThan(0.01)
      const hip = fresh(cls)
      expect(Math.abs((view.object.scale.x * zoom) / hip.view.object.scale.x - 1), `${cls} apparent size`).toBeLessThan(0.05)
      // the sight keeps its camera-space depth
      expect(Math.abs(-sight.z - -cam(hip.view, new THREE.Vector3(...S)).z), `${cls} sight depth`).toBeLessThan(0.005)
    }
    // zoom 3 in particular (the marksman) and zoom 1 (hip) have the same apparent size
    const { state, view } = fresh('marksman')
    state.player.adsT = 1
    state.player.ads = true
    frames(view, state, 2)
    expect(adsZoom(state, 1)).toBe(3)
    expect(view.object.scale.x).toBeCloseTo(1 / 3, 9)
  })

  /** Every vertex of every visible mesh of the group (the movers and the support hand included) in camera space. */
  const allVerts = (view: ReturnType<typeof createViewGun>, sleeves = true): THREE.Vector3[] => {
    view.object.updateMatrix()
    const out: THREE.Vector3[] = []
    for (const o of view.object.children as THREE.Mesh[]) {
      if (!o.visible) continue
      o.updateMatrix()
      const m = view.object.matrix.clone().multiply(o.matrix)
      const mk = o.geometry.getAttribute('mk')
      // the sleeve is a rigid skin that reaches back to the shoulder: its far end is cut by the near plane when the hand reaches in (BL-151, near plane)
      out.push(...sample(o.geometry).filter((_, i) => sleeves || mk.getX(i) !== MK.camo).map((v) => v.applyMatrix4(m)))
    }
    return out
  }

  it('in every class, pose and zoom no vertex is nearer to the camera than 0.05 m', () => {
    const near = MOTION.near
    for (const cls of CLS) {
      const poses: { name: string; set: (s: ReturnType<typeof createState>) => void; boxes?: { min: [number, number, number]; max: [number, number, number] }[] }[] = [
        { name: 'rest', set: () => {} },
        { name: 'ads', set: (s) => ((s.player.ads = true), (s.player.adsT = 1)) },
        { name: 'half ads', set: (s) => ((s.player.ads = true), (s.player.adsT = 0.5)) },
        { name: 'sprint', set: (s) => (s.player.sprinting = true) },
        { name: 'reload', set: (s) => ((s.player.reloading = true), (s.player.reloadTicks = (GUNS[ID[cls]]!.reload * TICK_RATE) / 2)) },
        { name: 'reload end of an empty start (charging pull)', set: (s) => ((s.player.reloading = true), (s.player.mag = 0), (s.player.reloadTicks = Math.round(0.1 * TICK_RATE))) },
        { name: 'switch', set: (s) => (s.player.switchLock = 12) },
        ...[0.05, 0.2, 0.5, 0.8].map((d) => ({ name: `wall at ${d}`, set: () => {}, boxes: [{ min: [-5, -5, -d - 0.5] as [number, number, number], max: [5, 5, -d] as [number, number, number] }] })),
      ]
      for (const pose of poses) {
        const { state, view } = fresh(cls, { boxes: pose.boxes })
        pose.set(state)
        frames(view, state, 30, [shot()])
        for (const v of allVerts(view, !pose.name.startsWith('reload'))) expect(v.z, `${cls} ${pose.name}`).toBeLessThanOrEqual(-near + 1e-9)
      }
    }
  }, 10_000) // 11 classes x 11 poses: about 1 s alone, but it timed out at the default 5 s once while a robot match used the CPU

  it('the kick row of heavypistol (back 3.0 cm, pitch 3.0 degrees, 0.5 s) is at least twice the pistol\'s on the back and the pitch (P9, BL-114, BL-125)', () => {
    const h = MOTION.kick.heavypistol
    const p = MOTION.kick.pistol
    expect(h.back * 100).toBeCloseTo(3, 9)
    expect((h.pitch * 180) / Math.PI).toBeCloseTo(3, 9)
    expect(h.settle).toBe(0.5)
    expect(h.back).toBeGreaterThanOrEqual(2 * p.back - 1e-12)
    expect(h.pitch).toBeGreaterThanOrEqual(2 * p.pitch - 1e-12)
  })
  it("the kick row of boltsniper (back 3.5 cm, pitch 3.0 degrees, 0.6 s) equals the sniper's, and so does its G2 sway weight (BL-114, BL-131)", () => {
    expect(MOTION.kick.boltsniper).toEqual(MOTION.kick.sniper)
    expect(MOTION.kick.boltsniper.back * 100).toBeCloseTo(3.5, 9)
    expect((MOTION.kick.boltsniper.pitch * 180) / Math.PI).toBeCloseTo(3, 9)
    expect(MOTION.kick.boltsniper.settle).toBe(0.6)
    expect(MOTION.sway.heavy.boltsniper).toBe(MOTION.sway.heavy.sniper)
  })
  it("in each of the 11 classes a shot event of the player moves the gun back by that class's row of the MOTION table (peak within 10 %) and pitches it up by the row's angle, and it returns to within 10 % of the kick within the row's time (0.4 s, 0.5 s for heavypistol, or 0.6 s for shotgun, sniper, boltsniper and launcher); a bot's shot moves nothing", () => {
    // the first table of BL-114, pinned: kick back (cm), pitch up (degrees), time to return (s)
    const TABLE: Record<GunClass, [number, number, number]> = { pistol: [1.5, 1.5, 0.4], smg: [1.0, 0.8, 0.4], rifle: [1.5, 1.2, 0.4], lmg: [1.5, 1.0, 0.4], marksman: [2.0, 1.8, 0.4], shotgun: [3.0, 2.5, 0.6], sniper: [3.5, 3.0, 0.6], launcher: [4.0, 3.5, 0.6], stamped: [1.8, 1.6, 0.4], heavypistol: [3.0, 3.0, 0.5], boltsniper: [3.5, 3.0, 0.6] }
    for (const cls of CLS) {
      const row = MOTION.kick[cls]
      expect(row.back * 100, `${cls} table back`).toBeCloseTo(TABLE[cls][0], 9)
      expect((row.pitch * 180) / Math.PI, `${cls} table pitch`).toBeCloseTo(TABLE[cls][1], 9)
      expect(row.settle, `${cls} table time`).toBe(TABLE[cls][2])
      const { state, view } = fresh(cls)
      const twin = fresh(cls) // the same view without the shot: the breathing drift is in both and cancels
      const step = (events: SimEvent[]): { back: number; pitch: number } => {
        view.update(state, 1 / 60, events)
        twin.view.update(twin.state, 1 / 60)
        return { back: view.object.position.z - twin.view.object.position.z, pitch: view.object.rotation.x - twin.view.object.rotation.x }
      }
      const bot = step([shot(1, 2)]) // a bot's shot
      expect(bot.back, `${cls} bot`).toBe(0)
      expect(bot.pitch, `${cls} bot`).toBe(0)
      let peak = 0
      let pitch = 0
      let n = 1
      for (let i = 0; i < 12; i++, n++) {
        const d = step(i === 0 ? [shot(2, 1)] : [])
        peak = Math.max(peak, d.back)
        pitch = Math.max(pitch, d.pitch)
      }
      expect(peak / row.back, `${cls} back`).toBeGreaterThan(0.9)
      expect(peak / row.back, `${cls} back`).toBeLessThan(1.1)
      expect(pitch / row.pitch, `${cls} pitch`).toBeGreaterThan(0.9)
      expect(pitch / row.pitch, `${cls} pitch`).toBeLessThan(1.1)
      expect([0.4, 0.5, 0.6]).toContain(row.settle)
      // back to within 10 % of the kick after the row's time, counted from the shot
      let last = { back: 0, pitch: 0 }
      for (let i = 12; i < Math.round(row.settle * 60); i++) last = step([])
      expect(last.back, `${cls} returns`).toBeLessThan(0.1 * row.back)
      expect(last.pitch, `${cls} returns`).toBeLessThan(0.1 * row.pitch)
      void n
    }
    expect(['shotgun', 'sniper', 'launcher'].every((c) => MOTION.kick[c as GunClass].settle === 0.6)).toBe(true)
  })

  it("the frame of the player's shot draws the full kick row whatever the frame time is: at dt 0.1 s the peak is within 10 % of the row (code review 1 F1, BL-114 G3)", () => {
    for (const cls of ['rifle', 'sniper'] as const) {
      const row = MOTION.kick[cls]
      const { state, view } = fresh(cls)
      const twin = fresh(cls)
      view.update(state, 0.1)
      twin.view.update(twin.state, 0.1)
      view.update(state, 0.1, [shot(1, 1)])
      twin.view.update(twin.state, 0.1)
      const back = view.object.position.z - twin.view.object.position.z
      const pitch = view.object.rotation.x - twin.view.object.rotation.x
      expect(back / row.back, `${cls} back`).toBeGreaterThan(0.9)
      expect(pitch / row.pitch, `${cls} pitch`).toBeGreaterThan(0.9)
    }
  })

  it('a respawn at a new yaw does not swing the gun: the first frame after it has no turn lag (code review 2 B4, BL-114 G2)', () => {
    const { state, view } = fresh('rifle')
    for (let i = 0; i < 5; i++) view.update(state, 1 / 60)
    state.player.alive = false
    state.player.aimYaw = Math.PI // the death frames, then the respawn at the new yaw
    view.update(state, 1 / 60)
    state.player.alive = true
    view.update(state, 1 / 60)
    expect(view.object.rotation.y).toBeCloseTo(0.08, 9) // BL-100's rest yaw, nothing added
  })

  it('the sight point of a class is computed once, not on every frame (code review 1 C1)', () => {
    for (const cls of CLS) expect(sightOf(cls), cls).toBe(sightOf(cls))
  })

  // ---- BL-123, amended by BL-149 to BL-155: the reload animation ----
  type Pose = { y: number; z: number; rx: number; rz: number }
  /** The gun channel after one frame of a reload of `gun` at progress `u` (a fresh view, so the pose is a function of the progress), and the same view with no reload. */
  const reloadFrame = (gun: GunClass, u: number, over: { mag?: number; reducedShake?: boolean } = {}): { pose: Pose; rest: Pose } => {
    const read = (v: ReturnType<typeof createViewGun>): Pose => ({ y: v.object.position.y, z: v.object.position.z, rx: v.object.rotation.x, rz: v.object.rotation.z })
    const r = fresh(gun, { settings: { reducedShake: over.reducedShake ?? false } })
    const twin = fresh(gun, { settings: { reducedShake: over.reducedShake ?? false } })
    const secs = GUNS[ID[gun]]!.reload
    if (over.mag !== undefined) r.state.player.mag = over.mag
    r.state.player.reloading = true
    r.state.player.reloadTicks = Math.round((1 - u) * secs * TICK_RATE)
    r.view.update(r.state, 1 / 60)
    twin.view.update(twin.state, 1 / 60)
    return { pose: read(r.view), rest: read(twin.view) }
  }
  const DEG = Math.PI / 180
  type View = ReturnType<typeof createViewGun>
  const freshGun = (id: string, opts: Parameters<typeof createViewGun>[2] = {}) => {
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    state.player.pos = [0, 0, 0]
    state.player.aimYaw = 0
    equip(state.player, id, 'p10')
    const view = createViewGun(null, null, opts)
    view.update(state, 0)
    return { state, view }
  }
  type Rig = ReturnType<typeof freshGun>
  const NAMES = ['hands', 'support', 'mag', 'part', 'part2'] as const
  const kids = (v: View): THREE.Object3D[] => NAMES.map((n) => v.object.getObjectByName(n)).filter((o): o is THREE.Object3D => o !== undefined)
  /** The group's gun channel and every hand and mover mesh's position and rotation as one list (the floors of BL-151 follow: gun 1 mm and 0.2 degrees, hand and mover 5 mm and 1 degree). */
  const snap = (v: View): number[] => [v.object.position.y, v.object.rotation.x, v.object.rotation.z, ...kids(v).flatMap((o) => [o.position.x, o.position.y, o.position.z, o.rotation.x, o.rotation.y, o.rotation.z])]
  const floorsOf = (v: View): number[] => [0.001, 0.2 * DEG, 0.2 * DEG, ...kids(v).flatMap(() => [0.005, 0.005, 0.005, DEG, DEG, DEG])]
  const shown = (v: View): boolean[] => kids(v).map((o) => o.visible)
  /** 9 frames (0.15 s) of a blend after `last` was drawn: no channel steps by more than 1.875 x |last - rest| / 9 plus its floor, and the pose after them is the rest pose. Returns the largest step of the dip as a share of its residual. */
  function blend(r: Rig, twin: Rig, last: number[], label: string): void {
    let prev = last
    let cur = last
    for (let i = 0; i < 9; i++) {
      r.view.update(r.state, 1 / 60)
      twin.view.update(twin.state, 1 / 60)
      cur = snap(r.view)
      const rest = snap(twin.view)
      const fl = floorsOf(r.view)
      const there = shown(twin.view) // a mover that is hidden at rest is hidden for the blend: nothing of it is drawn, so its pose has no step limit
      cur.forEach((x, k) => {
        if (k >= 3 && !there[Math.floor((k - 3) / 6)]) return
        expect(Math.abs(x - prev[k]!), `${label} frame ${i} channel ${k}`).toBeLessThanOrEqual((1.875 * Math.abs(last[k]! - rest[k]!)) / 9 + fl[k]! + 1e-9)
      })
      prev = cur
    }
    const rest = snap(twin.view)
    cur.forEach((x, k) => expect(Math.abs(x - rest[k]!), `${label} rest channel ${k}`).toBeLessThan(1e-6))
  }

  it('the gun channel of a reload is the pose of reload.ts at every class: the dip is lowered by the row (rotation.z = -roll, rotation.x raised by the pitch), for all 16 non-pellet guns, empty and partial, and the first frame of a shotgun reload is the rest pose (BL-151, BL-149)', () => {
    let n = 0
    for (const id of ALL_GUNS) {
      const cls = gunClassOf(id)
      if (cls === 'shotgun') continue
      const T = GUNS[id]!.reload
      for (const [mag, empty] of [[0, true], [3, false]] as const) {
        for (const u of [0, 0.25, 0.5, 0.75, 1]) {
          const r = freshGun(id)
          const twin = freshGun(id)
          r.state.player.mag = mag
          r.state.player.reloading = true
          const N = Math.round(T * TICK_RATE)
          r.state.player.reloadTicks = Math.round((1 - u) * N)
          r.view.update(r.state, 1 / 60)
          twin.view.update(twin.state, 1 / 60)
          const want = reloadPose(cls, Math.round((1 - Math.round((1 - u) * N) / N) * 1e9) / 1e9, T, empty, 1)
          expect(twin.view.object.position.y - r.view.object.position.y, `${id} ${u} dip`).toBeCloseTo(want.gun.dip, 9)
          expect(-(r.view.object.rotation.z - twin.view.object.rotation.z), `${id} ${u} roll`).toBeCloseTo(want.gun.roll * DEG, 9)
          expect(r.view.object.rotation.x - twin.view.object.rotation.x, `${id} ${u} pitch`).toBeCloseTo(want.gun.pitch * DEG, 9)
          n++
        }
      }
    }
    expect(n).toBe(16 * 2 * 5)
    const { pose, rest } = reloadFrame('shotgun', 0, { mag: 0 })
    for (const k of ['y', 'z', 'rx', 'rz'] as const) expect(Math.abs(pose[k] - rest[k]), `shotgun ${k}`).toBeLessThan(1e-9)
  })

  it('a Kestrel reload from a part-full magazine is at the rest pose at progress 0 and 1 (within 1e-6) and in the middle is down by the class row (0.057 m) and rolled by the row (17.4 degrees, within the 0.93 degree wobble) with the muzzle up by the row (4 degrees, within half the wobble) (BL-123 as amended, BL-151)', () => {
    for (const u of [0, 1]) {
      const { pose, rest } = reloadFrame('rifle', u, { mag: 10 })
      for (const k of ['y', 'z', 'rx', 'rz'] as const) expect(Math.abs(pose[k] - rest[k]), `u ${u} ${k}`).toBeLessThan(1e-6)
    }
    const { pose, rest } = reloadFrame('rifle', 0.5, { mag: 10 })
    expect(rest.y - pose.y).toBeCloseTo(gunRow('rifle').dip, 9)
    expect(Math.abs(-(pose.rz - rest.rz) / DEG - 17.4)).toBeLessThanOrEqual(0.93 + 1e-9)
    expect(Math.abs((pose.rx - rest.rx) / DEG - 4)).toBeLessThanOrEqual(0.465 + 1e-9)
    expect(pose.rz - rest.rz, 'positive roll tips the right edge down: three.js rotation.z is negative').toBeLessThan(0)
  })

  it('the gun channel is monotone inside its ease-in (the first two steps, progress 0 to 0.30 for the Kestrel) and its ease-out (the last step, from 0.88), in the dip (BL-123 as amended, BL-151)', () => {
    const N = Math.round(GUNS.kestrel!.reload * TICK_RATE)
    const dip = Array.from({ length: N + 1 }, (_, i) => { const f = reloadFrame('rifle', i / N, { mag: 10 }); return f.rest.y - f.pose.y })
    let n = 0
    for (let i = 1; i <= N; i++) {
      const u = i / N
      if (u <= 0.3) expect(dip[i]!, `in ${u}`).toBeGreaterThanOrEqual(dip[i - 1]! - 1e-12)
      if (u >= 0.88) expect(dip[i]!, `out ${u}`).toBeLessThanOrEqual(dip[i - 1]! + 1e-12)
      n++
    }
    expect(n).toBe(N)
    // the row 0.057 m is pinned at rest above (u 0.5); the rack kick (BL-151 rule (f3)) is pinned here as the difference of the dip at shake 1 and at shake 0.25 (reducedShake), which is 0.75 of the kick,
    // at every tick, against the spec numbers: 8 mm x sin^2(pi t / 0.12) for 0 < t < 0.12 s after the forward impact and half of it after the rear stop
    const T = GUNS.kestrel!.reload
    const rw = rackWindows('rifle', RELOAD.rifle.partial)
    const spec = (u: number): number => {
      const bump = (at: number): number => ((u - at) * T > 0 && (u - at) * T < 0.12 ? Math.sin((Math.PI * (u - at) * T) / 0.12) ** 2 : 0)
      return 0.008 * (bump(rw.fwd[1]) + 0.5 * bump(rw.back[1]))
    }
    let peak = 0
    for (let i = 0; i <= N; i++) {
      const f = reloadFrame('rifle', i / N, { mag: 10, reducedShake: true })
      const delta = dip[i]! - (f.rest.y - f.pose.y)
      expect(delta, `kick delta at tick ${i}`).toBeCloseTo(0.75 * spec(i / N), 6)
      peak = Math.max(peak, delta)
    }
    expect(peak, 'the sampled kick peak (0.75 of 8 mm at the best tick)').toBeGreaterThan(0.75 * 0.0075)
  })

  it('with settings.reducedShake true the secondary channels (the wobble of the roll and the pitch) are a quarter of their values with it false, and the primary rows are equal (BL-151)', () => {
    let n = 0
    for (const u of [0.1, 0.3, 0.5, 0.7]) {
      for (const [reduced, shake] of [[false, 1], [true, 0.25]] as const) {
        const { pose, rest } = reloadFrame('rifle', u, { mag: 10, reducedShake: reduced })
        const N = Math.round(GUNS.kestrel!.reload * TICK_RATE)
        const want = reloadPose('rifle', Math.round((1 - Math.round((1 - u) * N) / N) * 1e9) / 1e9, GUNS.kestrel!.reload, false, shake)
        expect(-(pose.rz - rest.rz) / DEG).toBeCloseTo(want.gun.roll, 6)
        expect((pose.rx - rest.rx) / DEG).toBeCloseTo(want.gun.pitch, 6)
        n++
      }
    }
    expect(n).toBe(8)
  })

  it("a reload that began with mag 0 and one that began with mag 1 or more draw the same pose in the rifle, smg, marksman, stamped, pistol, heavypistol and lmg, and so do the boltsniper's two lists (D1) (BL-150, BL-151)", () => {
    // Amended 2026-12-20 (rack on every reload), RK7, D1: the old test had the rack step differ (the handle moved on an empty start only); there is one pull on both starts now
    let n = 0
    for (const id of ['kestrel', 'hornet', 'wren', 'p90', 'harrier', 'aug', 'ak47', 'p10', 'glock18', 'deagle', 'gannet', 'hailstone', 'm249', 'awp']) {
      const secs = GUNS[id]!.reload
      const N = Math.round(secs * TICK_RATE)
      const at = (mag: number, tick: number): number[] => {
        const r = freshGun(id)
        r.state.player.mag = mag
        r.state.player.reloading = true
        r.state.player.reloadTicks = N - tick
        r.view.update(r.state, 1 / 60)
        return [...snap(r.view), ...shown(r.view).map(Number)]
      }
      for (let tick = 1; tick < N; tick += 3) {
        expect(at(1, tick), `${id} tick ${tick}`).toEqual(at(0, tick))
        n++
      }
    }
    expect(n).toBeGreaterThan(500)
    // the charging handle is back on both starts (the rifle: the handle is the fourth mover mesh, along z)
    const partZ = (mag: number, u: number): number => {
      const r = freshGun('kestrel')
      r.state.player.mag = mag
      r.state.player.reloading = true
      r.state.player.reloadTicks = Math.round((1 - u) * Math.round(GUNS.kestrel!.reload * TICK_RATE))
      r.view.update(r.state, 1 / 60)
      return snap(r.view)[3 + 6 * 3 + 2]!
    }
    expect(partZ(0, 0.775)).toBeGreaterThan(0.04)
    expect(partZ(10, 0.775)).toBeGreaterThan(0.04)
  })

  it("the shotgun's head: h is smootherstep(elapsed / 0.15) with elapsed = (k + c) x 0.5 s, clipped to 1; the first frame of a reload is the rest pose; the first cycle's hand and dip have no frame step beyond 84.6 mm and 12.5 mm (within 0.15; 82.2 with the first keys); the gun holds the dropped pose while reloading, shows one shell per cycle (from c 0.22, hidden at 0.88), has no pull, and the end of the reload is the interruption blend (BL-151, BL-154)", () => {
    expect(shellHead(0, 0, 0.5)).toBe(0)
    expect(shellHead(0, 0.15, 0.5)).toBeCloseTo(0.5, 12) // 0.075 s of 0.15
    expect(shellHead(0, 0.3, 0.5)).toBeCloseTo(1, 12)
    expect(shellHead(2, 0.4, 0.5)).toBe(1)
    expect(shellHead(0, 0.3, 0.25), 'the seconds a shell come from the gun, not a constant').toBeCloseTo(0.5, 12)
    for (let i = 1; i <= 20; i++) expect(shellHead(0, i / 100, 0.5)).toBeGreaterThanOrEqual(shellHead(0, (i - 1) / 100, 0.5))
    let cycles = 0
    for (const id of ['breaker12', 'xm1014']) {
      const r = freshGun(id)
      const twin = freshGun(id)
      const sup = r.view.object.getObjectByName('support')!
      const shell = r.view.object.getObjectByName('mag')!
      r.state.player.mag = 0
      r.state.player.reloading = true
      let handStep = 0
      let dipStep = 0
      let prevHand: THREE.Vector3 | null = null
      let prevDip = 0
      for (let k = 0; k < 3; k++) {
        let appeared = 0
        let wasShown = false
        for (let t = 30; t >= 1; t--) {
          r.state.player.reloadTicks = t
          r.view.update(r.state, 1 / 60)
          twin.view.update(twin.state, 1 / 60)
          const c = 1 - t / 30
          const dip = twin.view.object.position.y - r.view.object.position.y
          if (k === 0 && t === 30) {
            expect(sup.position.length(), `${id} first frame hand`).toBeLessThan(1e-9)
            expect(shell.visible).toBe(false)
            expect(Math.abs(dip)).toBeLessThan(1e-9)
          }
          expect(shell.visible, `${id} k ${k} c ${c}`).toBe(c >= 0.22 - 1e-9 && c < 0.88 - 1e-9)
          if (shell.visible && !wasShown) appeared++
          wasShown = shell.visible
          expect(Math.abs(r.view.object.position.z - twin.view.object.position.z), 'no pull').toBeLessThan(1e-9)
          if (k === 0) {
            if (prevHand) handStep = Math.max(handStep, sup.position.distanceTo(prevHand))
            if (t < 30) dipStep = Math.max(dipStep, Math.abs(dip - prevDip))
            prevHand = sup.position.clone()
            prevDip = dip
          }
          if (k >= 1 || t <= 15) expect(dip, `${id} k ${k} c ${c} held`).toBeGreaterThanOrEqual(0.058)
        }
        expect(appeared, `${id} shells in cycle ${k}`).toBe(1)
        r.state.player.mag += 1
        cycles++
      }
      expect(handStep * 1000, `${id} head hand step`).toBeLessThanOrEqual(84.6 + 0.15)
      expect(handStep * 1000, `${id} head hand step is the moving blend, not a trickle`).toBeGreaterThan(40)
      expect(dipStep * 1000, `${id} dip step`).toBeLessThanOrEqual(12.5 + 0.15)
      // the end: reloading false, the blend takes the hand, the shell and the gun channel back together within 0.15 s
      r.state.player.reloading = false
      blend(r, twin, snap(r.view), `${id} end`)
      expect(shell.visible).toBe(false)
    }
    expect(cycles).toBe(6)
  })

  it('a reload cancelled at progress 0.5 returns every mover and the support hand to its rest pose within 0.15 s with no channel step larger than 1.875 x |residual| / 9 plus the floors, a mover that is visible at rest and hidden at the cancel is shown at the start of the blend and one that is not visible at rest (rocket, clip) is hidden at the start, for all 16 non-pellet guns; a death does the same (BL-151)', () => {
    let n = 0
    let shownAtStart = 0
    let hiddenAtStart = 0
    for (const id of ALL_GUNS) {
      const cls = gunClassOf(id)
      if (cls === 'shotgun') continue
      for (const u of cls === 'lmg' ? [0.5, 0.37] : [0.5]) {
        for (const how of ['cancel', 'death'] as const) {
          const r = freshGun(id)
          const twin = freshGun(id)
          const N = Math.round(GUNS[id]!.reload * TICK_RATE)
          r.state.player.mag = 5
          r.state.player.reloading = true
          r.state.player.reloadTicks = Math.round((1 - u) * N)
          for (let i = 0; i < 3; i++) {
            r.view.update(r.state, 1 / 60)
            twin.view.update(twin.state, 1 / 60)
          }
          const last = snap(r.view)
          const wasShown = shown(r.view)
          const restShown = shown(twin.view)
          if (how === 'cancel') {
            r.state.player.reloading = false
            r.state.player.reloadTicks = 0
          } else {
            r.state.player.alive = false
            twin.state.player.alive = false
          }
          // the first frame of the blend
          r.view.update(r.state, 1 / 60)
          twin.view.update(twin.state, 1 / 60)
          expect(shown(r.view), `${id} ${how} ${u} the blend shows the rest visibility`).toEqual(restShown)
          wasShown.forEach((w, i) => {
            if (w && !restShown[i]) hiddenAtStart++
            if (!w && restShown[i]) shownAtStart++
          })
          // the same blend from the top: a fresh run so `blend` sees every frame
          const r2 = freshGun(id)
          const twin2 = freshGun(id)
          r2.state.player.mag = 5
          r2.state.player.reloading = true
          r2.state.player.reloadTicks = Math.round((1 - u) * N)
          for (let i = 0; i < 3; i++) {
            r2.view.update(r2.state, 1 / 60)
            twin2.view.update(twin2.state, 1 / 60)
          }
          if (how === 'cancel') {
            r2.state.player.reloading = false
            r2.state.player.reloadTicks = 0
          } else {
            r2.state.player.alive = false
            twin2.state.player.alive = false
          }
          blend(r2, twin2, last, `${id} ${how} ${u}`)
          n++
        }
      }
    }
    expect(n).toBe((16 + 3) * 2)
    expect(hiddenAtStart, 'the rocket and the clip are hidden at the start of the blend (two guns, cancel and death)').toBe(4)
    expect(shownAtStart, 'the lmg box (hidden at 0.37) is shown at the start of the blend (three guns, cancel and death)').toBe(6)
  })

  it('a reload restarted 0.05 s into a blend continues the blend into progress 0 with no jump, and a switch during the reload blends only the gun channel on the new gun while the new gun movers start at rest (BL-151, BL-123 as amended)', () => {
    for (const id of ['kestrel', 'gannet', 'longwatch']) {
      const r = freshGun(id)
      const twin = freshGun(id)
      const N = Math.round(GUNS[id]!.reload * TICK_RATE)
      r.state.player.mag = 5
      r.state.player.reloading = true
      r.state.player.reloadTicks = Math.round(0.5 * N)
      for (let i = 0; i < 3; i++) {
        r.view.update(r.state, 1 / 60)
        twin.view.update(twin.state, 1 / 60)
      }
      const last = snap(r.view)
      r.state.player.reloading = false
      let prev = last
      for (let i = 0; i < 3; i++) {
        r.view.update(r.state, 1 / 60)
        twin.view.update(twin.state, 1 / 60)
        prev = snap(r.view)
      }
      r.state.player.reloading = true // the restart, at u 0
      r.state.player.reloadTicks = N
      r.view.update(r.state, 1 / 60)
      twin.view.update(twin.state, 1 / 60)
      const now = snap(r.view)
      const rest = snap(twin.view)
      const fl = floorsOf(r.view)
      now.forEach((x, k) => expect(Math.abs(x - prev[k]!), `${id} restart channel ${k}`).toBeLessThanOrEqual((1.875 * Math.abs(last[k]! - rest[k]!)) / 9 + fl[k]! + 1e-9))
      // and the blend still ends: the pose at u 0 is the rest pose, so after 0.15 s in all the residual is gone
      for (let i = 0; i < 6; i++) {
        r.state.player.reloadTicks = N
        r.view.update(r.state, 1 / 60)
        twin.view.update(twin.state, 1 / 60)
      }
      const end = snap(r.view)
      const restEnd = snap(twin.view)
      end.forEach((x, k) => expect(Math.abs(x - restEnd[k]!), `${id} end channel ${k}`).toBeLessThan(1e-6))
    }
    // a switch: the reload ends at the key press, the gun changes in the same frame (no switch lock here)
    const r = freshGun('kestrel')
    r.state.player.mag = 5
    r.state.player.reloading = true
    r.state.player.reloadTicks = Math.round(0.5 * GUNS.kestrel!.reload * TICK_RATE)
    const twin0 = freshGun('kestrel')
    for (let i = 0; i < 3; i++) {
      r.view.update(r.state, 1 / 60)
      twin0.view.update(twin0.state, 1 / 60)
    }
    const dipBefore = restPos('rifle')[1] - r.view.object.position.y
    expect(dipBefore).toBeGreaterThan(0.05)
    equip(r.state.player, 'hornet', 'p10')
    r.state.player.reloading = false
    r.state.player.reloadTicks = 0
    const twin = freshGun('hornet')
    for (let i = 0; i < 3; i++) twin.view.update(twin.state, 1 / 60) // the same time as the view has run
    r.view.update(r.state, 1 / 60)
    twin.view.update(twin.state, 1 / 60)
    expect(mesh(r.view, 'gun').geometry).toBe(viewGunGeometry('smg').gun)
    const dip = twin.view.object.position.y - r.view.object.position.y
    expect(dip, 'the gun channel residual keeps blending on the new gun').toBeGreaterThan(0.5 * dipBefore)
    expect(Math.abs(r.view.object.rotation.z - twin.view.object.rotation.z), 'and its roll').toBeGreaterThan(0.1)
    for (const n of NAMES) {
      const o = r.view.object.getObjectByName(n)
      const t = twin.view.object.getObjectByName(n)
      expect(Boolean(o), n).toBe(Boolean(t))
      if (o && t) {
        expect(o.position.distanceTo(t.position), `${n} at rest on the new gun`).toBeLessThan(1e-9)
        expect(o.rotation.x + o.rotation.y + o.rotation.z).toBeCloseTo(t.rotation.x + t.rotation.y + t.rotation.z, 9)
        expect(o.visible).toBe(t.visible)
      }
    }
    for (let i = 0; i < 9; i++) {
      r.view.update(r.state, 1 / 60)
      twin.view.update(twin.state, 1 / 60)
    }
    expect(Math.abs(twin.view.object.position.y - r.view.object.position.y)).toBeLessThan(1e-6)
  })

  it('a switch to another gun of the SAME class during a reload (the Hornet to the Wren) does not go through show(), so the movers and both hands keep blending to the rest pose over 0.15 s as in a cancel, with no channel step beyond the blend limit and no jump on the frame of the switch: intended, the model is the same and the switch drop hides it (BL-151, review A2 N5)', () => {
    const r = freshGun('hornet')
    const twin = freshGun('wren')
    const N = Math.round(GUNS.hornet!.reload * TICK_RATE)
    r.state.player.mag = 0
    r.state.player.reloading = true
    r.state.player.reloadTicks = Math.round(0.5 * N)
    for (let i = 0; i < 3; i++) {
      r.view.update(r.state, 1 / 60)
      twin.view.update(twin.state, 1 / 60)
    }
    const last = snap(r.view)
    const handAway = r.view.object.getObjectByName('support')!.position.length()
    expect(handAway, 'the support hand is away from its rest at the switch').toBeGreaterThan(0.01)
    equip(r.state.player, 'wren', 'p10')
    r.state.player.reloading = false
    r.state.player.reloadTicks = 0
    r.view.update(r.state, 1 / 60)
    twin.view.update(twin.state, 1 / 60)
    expect(mesh(r.view, 'gun').geometry, 'the same model').toBe(viewGunGeometry('smg').gun)
    expect(r.view.object.getObjectByName('support')!.position.length(), 'the hand is still on its way back, not dropped to rest').toBeGreaterThan(0.5 * handAway)
    const rest = snap(twin.view)
    const fl = floorsOf(r.view)
    let prev = snap(r.view)
    prev.forEach((x, k) => expect(Math.abs(x - last[k]!), `switch frame channel ${k}`).toBeLessThanOrEqual((1.875 * Math.abs(last[k]! - rest[k]!)) / 9 + fl[k]! + 1e-9))
    for (let i = 0; i < 9; i++) {
      r.view.update(r.state, 1 / 60)
      twin.view.update(twin.state, 1 / 60)
      const now = snap(r.view)
      now.forEach((x, k) => expect(Math.abs(x - prev[k]!), `channel ${k} frame ${i}`).toBeLessThanOrEqual((1.875 * Math.abs(last[k]! - rest[k]!)) / 9 + fl[k]! + 1e-9))
      prev = now
    }
    prev.forEach((x, k) => expect(Math.abs(x - snap(twin.view)[k]!), `channel ${k} at rest`).toBeLessThan(1e-6))
  })

  it('a normal finish (reloading true to false at progress 1 - 1/N) and a finish seen at a lower frame rate (the last progress 0.97) both blend from the last drawn pose over 0.15 s with no channel step beyond the blend limit, and the pose after 0.15 s is the rest pose; and with dt 0 (a pause) the pose does not move (BL-151)', () => {
    let n = 0
    for (const id of ['kestrel', 'p10', 'awp', 'gannet', 'petrel', 'longwatch']) {
      for (const stop of [1, 0.97]) {
        const r = freshGun(id)
        const twin = freshGun(id)
        const N = Math.round(GUNS[id]!.reload * TICK_RATE)
        r.state.player.mag = 0
        r.state.player.reloading = true
        const lastTick = stop === 1 ? 1 : Math.round(0.03 * N)
        for (let t = N; t >= lastTick; t--) {
          r.state.player.reloadTicks = t
          r.view.update(r.state, 1 / 60)
          twin.view.update(twin.state, 1 / 60)
        }
        const last = snap(r.view)
        // a pause: dt 0 draws the same pose
        r.view.update(r.state, 0)
        expect(snap(r.view), `${id} pause`).toEqual(last)
        r.state.player.reloading = false
        r.state.player.reloadTicks = 0
        blend(r, twin, last, `${id} finish ${stop}`)
        n++
      }
    }
    expect(n).toBe(12)
  })

  it("with MOTION.enabled false the group and every mover stay at BL-100's rest pose during a reload (H6, BL-123)", () => {
    MOTION.enabled = false
    try {
      let n = 0
      for (const cls of CLS) {
        const r = freshGun(ID[cls])
        const twin = freshGun(ID[cls])
        r.state.player.mag = 0
        r.state.player.reloading = true
        for (const u of [0.1, 0.5, 0.9]) {
          r.state.player.reloadTicks = Math.round((1 - u) * Math.round(GUNS[ID[cls]]!.reload * TICK_RATE))
          r.view.update(r.state, 1 / 60)
          twin.view.update(twin.state, 1 / 60)
          expect(snap(r.view), `${cls} ${u}`).toEqual(snap(twin.view))
          expect(shown(r.view), `${cls} ${u} visible`).toEqual(shown(twin.view))
          expect(r.view.object.position.toArray()).toEqual(restPos(cls))
          n++
        }
      }
      expect(n).toBe(33)
    } finally {
      MOTION.enabled = true
    }
  })

  it("a hidden mover is not counted: during the lmg's fetch step the box mesh is not visible and the group draws 6 meshes (7 at rest), and the S0 table of reload.ts equals supportRest(cls) of gunparts.ts for all 11 classes (BL-155, BL-151)", () => {
    const r = freshGun('gannet')
    const drawn = (): number => {
      let own = 0
      r.view.object.traverseVisible((o) => ((o as THREE.Mesh).isMesh ? own++ : 0))
      return own
    }
    expect(drawn()).toBe(7)
    r.state.player.reloading = true
    r.state.player.mag = 0
    r.state.player.reloadTicks = Math.round(0.63 * Math.round(GUNS.gannet!.reload * TICK_RATE)) // u 0.37: the fetch step (0.35 to 0.45), the box is shown from 0.40
    r.view.update(r.state, 1 / 60)
    expect(mesh(r.view, 'mag').visible).toBe(false)
    expect(drawn()).toBe(6)
    let n = 0
    for (const cls of CLASSES) {
      expect(SUPPORT_S0[cls], cls).toEqual(supportRest(cls))
      expect(restPose(cls).support.pos, cls).toEqual([0, 0, 0])
      n++
    }
    expect(n).toBe(11)
  })

  it('R with reserve 0 (no reload event) moves nothing (BL-123, BL-122)', () => {
    const game = createGame(saltworks)
    startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 3 })
    const p = game.state.player
    p.mag = 5
    p.reserve[0] = 0
    const view = createViewGun()
    view.update(game.state, 1 / 60)
    const rest = view.object.position.toArray()
    const restRot = view.object.rotation.toArray()
    actInput(game, { buttons: { reload: true } })
    stepTicks(game, 1)
    const events = takeEvents(game)
    expect(events.filter((e) => e.type === 'reload')).toEqual([])
    expect(p.reloading).toBe(false)
    for (let i = 0; i < 20; i++) view.update(game.state, 1 / 60, i === 0 ? events : [])
    expect(view.object.position.toArray()[1]).toBeCloseTo(rest[1]!, 9)
    expect(view.object.rotation.z).toBe(restRot[2])
  })

  it('with MOTION.enabled false the group stays at BL-100\'s rest pose during a reload (H6, BL-123)', () => {
    MOTION.enabled = false
    try {
      for (const u of [0.1, 0.5, 0.9]) {
        const { pose } = reloadFrame('rifle', u, { mag: 0 })
        expect([pose.y, pose.z]).toEqual([restPos('rifle')[1], restPos('rifle')[2]])
        expect(pose.rz).toBe(0)
      }
    } finally {
      MOTION.enabled = true
    }
  })

  it('with MOTION.enabled false the group stays at the rest pose during a reload of a second class too (pistol, boltsniper) (H6, BL-123, review 2 R5)', () => {
    MOTION.enabled = false
    try {
      for (const cls of ['pistol', 'boltsniper'] as GunClass[]) {
        for (const u of [0.1, 0.5, 0.9]) {
          const { pose } = reloadFrame(cls, u, { mag: 0 })
          expect([pose.y, pose.z], `${cls} ${u}`).toEqual([restPos(cls)[1], restPos(cls)[2]])
          expect(pose.rz).toBe(0)
        }
      }
    } finally {
      MOTION.enabled = true
    }
  })

  it('a reload writes no state: the state object is equal before and after the view gun has drawn a whole reload (H2, BL-123)', () => {
    const r = fresh('rifle')
    r.state.player.mag = 0
    r.state.player.reloading = true
    const total = Math.round(GUNS.kestrel!.reload * TICK_RATE)
    for (let t = total; t >= 0; t--) {
      r.state.player.reloadTicks = t
      const snap = JSON.stringify(r.state)
      r.view.update(r.state, 1 / 60)
      expect(JSON.stringify(r.state)).toBe(snap)
    }
  })

  it("sprinting lowers the gun by an eased amount within 0.15 s; a reload moves it for GUNS[weapon].reload seconds; a switch drops and raises it over 0.4 s", () => {
    // sprint: at least 80 % of the row of the second MOTION table (4 cm down, 15 degrees of pitch, 20 degrees of roll)
    const s = fresh('rifle')
    const y0 = s.view.object.position.y
    const x0 = s.view.object.rotation.x
    s.state.player.sprinting = true
    frames(s.view, s.state, 3)
    const early = y0 - s.view.object.position.y
    expect(early).toBeGreaterThan(0) // eased: on its way
    expect(early).toBeLessThan(0.04) // and not there yet
    frames(s.view, s.state, 7) // 0.167 s in all
    expect(y0 - s.view.object.position.y).toBeGreaterThanOrEqual(0.8 * 0.04)
    expect(x0 - s.view.object.rotation.x).toBeGreaterThanOrEqual(0.8 * ((15 * Math.PI) / 180))
    expect(Math.abs(s.view.object.rotation.z)).toBeGreaterThanOrEqual(0.8 * ((20 * Math.PI) / 180))
    s.state.player.sprinting = false
    frames(s.view, s.state, 12)
    expect(s.view.object.position.y).toBeCloseTo(y0, 9)
    // reload: the dip and the tilt are held over the reload time, then the gun is back
    for (const id of ['kestrel', 'breaker12', 'longwatch']) {
      const cls = gunClassOf(id)
      const r = fresh(cls)
      const secs = GUNS[id]!.reload
      const base = r.view.object.position.y
      r.state.player.reloading = true
      let maxDip = 0
      let maxTilt = 0
      let moving = 0
      const total = Math.round(secs * TICK_RATE)
      for (let i = 0; i <= total; i++) {
        r.state.player.reloadTicks = total - i
        r.view.update(r.state, 1 / 60)
        maxDip = Math.max(maxDip, base - r.view.object.position.y)
        maxTilt = Math.max(maxTilt, Math.abs(r.view.object.rotation.z))
        if (Math.abs(r.view.object.position.y - base) > 1e-4) moving++
      }
      expect(maxDip, id).toBeGreaterThanOrEqual(0.8 * 0.045) // the class rows of BL-151: rifle 0.057 m and 17.4 degrees, shotgun 0.06 and 12, sniper 0.045 and 14 (the picture round)
      expect(maxTilt, id).toBeGreaterThanOrEqual(0.8 * ((12 * Math.PI) / 180))
      expect(moving / total, id).toBeGreaterThan(0.8) // it moves for the reload time
      r.state.player.reloading = false
      frames(r.view, r.state, 12) // the eased return takes 0.15 s (BL-123)
      expect(Math.abs(r.view.object.position.y - base), id).toBeLessThan(1e-9)
    }
    // switch: the old gun drops 15 cm and the new one rises, 0.4 s in all
    const w = fresh('rifle')
    const base = w.view.object.position.y
    const total = Math.round(SWITCH_TIME * TICK_RATE)
    equip(w.state.player, 'hornet', 'p10')
    let drop = 0
    let swapped = -1
    for (let i = 0; i <= total; i++) {
      w.state.player.switchLock = total - i
      w.view.update(w.state, 1 / 60)
      drop = Math.max(drop, base - restPos('rifle')[1] + restPos('rifle')[1] - w.view.object.position.y)
      if (swapped < 0 && mesh(w.view, 'gun').geometry === viewGunGeometry('smg').gun) swapped = i
    }
    expect(drop).toBeGreaterThanOrEqual(0.8 * 0.15)
    expect(swapped).toBeGreaterThan(total / 2 - 2) // the new gun appears at the bottom of the drop, after 0.2 s
    expect(swapped).toBeLessThan(total / 2 + 2)
    frames(w.view, w.state, 3)
    expect(w.view.object.position.toArray()).toEqual(restPos('smg'))
  })

  it("in each class, with a wall 0.1 m nearer than the rest-pose muzzle (rifle 0.90 m from the eye, pistol 0.38 m, heavypistol 0.46 m, smg 0.65 m, shotgun, marksman, sniper and lmg 0.92 m, launcher by the built group; the rest muzzle would be 0.1 m inside the wall) the muzzle is at least 0.05 m short of the wall (the wall-lowering pose), and 0.5 m beyond the trigger distance the pose equals the rest pose", () => {
    const expected: Partial<Record<GunClass, number>> = { rifle: 0.9, pistol: 0.38, heavypistol: 0.46, smg: 0.65, shotgun: 0.92, marksman: 0.92, sniper: 0.92, boltsniper: 0.92, lmg: 0.92, stamped: 0.9 }
    for (const cls of CLS) {
      const muzzle = muzzleDistance(cls)
      if (expected[cls] !== undefined) expect(muzzle - 0.1, cls).toBeCloseTo(expected[cls]!, 9)
      const wallAt = (t: number) => [{ min: [-5, -5, -t - 0.5] as [number, number, number], max: [5, 5, -t] as [number, number, number] }]
      const { state, view } = fresh(cls, { boxes: wallAt(muzzle - 0.1) })
      frames(view, state, 3)
      const L = GUN_LENGTH[cls]
      const m = cam(view, new THREE.Vector3(0, 0, -L))
      expect(-m.z, `${cls} muzzle depth`).toBeLessThanOrEqual(muzzle - 0.1 - 0.05 + 1e-9)
      // 0.5 m beyond the trigger distance (muzzle + 0.3): the rest pose
      const far = fresh(cls, { boxes: wallAt(muzzle + 0.3 + 0.5) })
      frames(far.view, far.state, 3)
      expect(far.view.object.position.toArray(), cls).toEqual(restPos(cls))
      expect(Math.abs(far.view.object.rotation.x - 0.04), cls).toBeLessThanOrEqual(MOTION.sway.breath) // only the breathing drift
    }
  })

  it('G7: a glass box alone within the trigger distance gives no wall lowering (the pose equals the rest pose); the same box with a solid material lowers the gun; a glass box in front of a solid wall within the trigger distance still lowers it', () => {
    const muzzle = muzzleDistance('rifle')
    const pane = (t: number, material: string) => ({ min: [-5, -5, -t - 0.02] as [number, number, number], max: [5, 5, -t] as [number, number, number], material })
    const glass = fresh('rifle', { boxes: [pane(muzzle - 0.1, 'glass')] })
    frames(glass.view, glass.state, 3)
    expect(glass.view.object.position.toArray(), 'glass alone').toEqual(restPos('rifle'))
    const solid = fresh('rifle', { boxes: [pane(muzzle - 0.1, 'concrete')] })
    frames(solid.view, solid.state, 3)
    expect(solid.view.object.position.toArray(), 'the same box, solid').not.toEqual(restPos('rifle'))
    const both = fresh('rifle', { boxes: [pane(0.3, 'glass'), pane(muzzle - 0.1, 'concrete')] })
    frames(both.view, both.state, 3)
    expect(both.view.object.position.toArray(), 'glass in front of a near wall').not.toEqual(restPos('rifle'))
  })

  it('the G2 amplitudes (turn lag, bob, breathing drift, the sniper\'s extra weight) are the values of the one MOTION table, pinned in the test, and a walk at constant speed makes the bob peak equal the table\'s bob amplitude within 10 %', () => {
    // the table, pinned as literals (proposed values)
    expect(MOTION.bob).toEqual({ y: 0.008, x: 0.005, ads: 0.3 })
    expect(MOTION.sway).toEqual({ lagSec: 0.008, follow: 14, breath: 0.002, breathHz: 0.25, heavy: { sniper: 1.6, boltsniper: 1.6 } })
    // the minimums: a table of zeros must not pass
    expect(MOTION.bob.y).toBeGreaterThanOrEqual(0.005)
    const { state, view } = fresh('rifle')
    state.player.vel = [0, 0, -4.5] // a walk at constant speed
    const y0 = view.object.position.y
    let peak = 0
    for (let i = 0; i < 240; i++) {
      state.player.pos[2] -= 4.5 / 60
      view.update(state, 1 / 60)
      peak = Math.max(peak, Math.abs(view.object.position.y - y0))
    }
    expect(Math.abs(peak / MOTION.bob.y - 1)).toBeLessThan(0.1)
    expect(peak).toBeGreaterThanOrEqual(0.005)
    // a turn of 90 degrees per second: the gun lags by at least 0.3 degrees
    const t = fresh('rifle')
    const yaw0 = t.view.object.rotation.y
    for (let i = 0; i < 60; i++) {
      t.state.player.aimYaw += (Math.PI / 2) / 60
      t.view.update(t.state, 1 / 60)
    }
    expect(((yaw0 - t.view.object.rotation.y) * 180) / Math.PI).toBeGreaterThanOrEqual(0.3)
    // the sniper is heavier: more lag for the same turn
    const sn = fresh('sniper')
    const sy0 = sn.view.object.rotation.y
    for (let i = 0; i < 60; i++) {
      sn.state.player.aimYaw += (Math.PI / 2) / 60
      sn.view.update(sn.state, 1 / 60)
    }
    expect(sy0 - sn.view.object.rotation.y).toBeGreaterThan((yaw0 - t.view.object.rotation.y) * 1.3)
  })

  it('aiming down the sights shrinks the walking bob to MOTION.bob.ads of the hip bob (within 10 %)', () => {
    // verify round 2 (2026-12-10): removing the ADS factor from the bob left every test green; this pins the "smaller in ADS" clause of G2
    const bobRange = (ads: number): number => {
      const { state, view } = fresh('rifle')
      state.player.adsT = ads
      state.player.vel = [0, 0, -4.5] // a walk at constant speed
      for (let i = 0; i < 30; i++) view.update(state, 1 / 60) // let the ADS pose settle
      let lo = Infinity
      let hi = -Infinity
      for (let i = 0; i < 240; i++) {
        state.player.pos[2] -= 4.5 / 60
        view.update(state, 1 / 60)
        lo = Math.min(lo, view.object.position.y)
        hi = Math.max(hi, view.object.position.y)
      }
      return hi - lo
    }
    const hip = bobRange(0)
    const aimed = bobRange(1)
    expect(hip).toBeGreaterThan(0)
    expect(Math.abs(aimed / hip / MOTION.bob.ads - 1)).toBeLessThan(0.1)
  })

  it('with settings.reducedShake true the G2 sway and bob and the G3 kick peaks are 0.25 of their values with it false (within 1e-6)', () => {
    const run = (reduced: boolean) => {
      const { state, view } = fresh('rifle', { settings: { reducedShake: reduced } })
      const base = view.object.position.clone()
      const baseRot = view.object.rotation.clone()
      state.player.vel = [0, 0, -4.5]
      let bob = 0
      let kickBack = 0
      let kickPitch = 0
      let sway = 0
      for (let i = 0; i < 120; i++) {
        state.player.aimYaw += 0.01
        view.update(state, 1 / 60, i === 0 ? [shot(1, 1)] : [])
        bob = Math.max(bob, Math.abs(view.object.position.y - base.y))
        sway = Math.max(sway, Math.abs(view.object.rotation.y - baseRot.y))
      }
      // the kick alone, from rest
      const k = fresh('rifle', { settings: { reducedShake: reduced } })
      const b = k.view.object.position.z
      const r = k.view.object.rotation.x
      k.view.update(k.state, 0, [shot(1, 1)])
      kickBack = k.view.object.position.z - b
      kickPitch = k.view.object.rotation.x - r
      return { bob, sway, kickBack, kickPitch }
    }
    const full = run(false)
    const quarter = run(true)
    for (const key of ['bob', 'sway', 'kickBack', 'kickPitch'] as const) {
      expect(full[key], key).toBeGreaterThan(0)
      expect(Math.abs(quarter[key] - 0.25 * full[key]), key).toBeLessThan(1e-6)
    }
  })

  it('the group is still 5 to 7 meshes, and no motion writes state: a seeded match is equal with the viewgun attached and not', () => {
    const run = (attach: boolean): string => {
      const game = createGame(arena())
      startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 5 })
      const view = createViewGun(null, null, { boxes: game.map.boxes, settings: game.settings })
      for (let i = 0; i < 100; i++) {
        stepTicks(game, 6)
        const events = takeEvents(game)
        if (attach) {
          view.update(game.state, 0.1, events)
          const meshes: THREE.Mesh[] = []
          view.object.traverse((o) => ((o as THREE.Mesh).isMesh ? meshes.push(o as THREE.Mesh) : 0))
          expect(meshes.length).toBeGreaterThanOrEqual(5)
          expect(meshes.length).toBeLessThanOrEqual(7)
        }
      }
      return JSON.stringify(debugState(game))
    }
    const a = run(false)
    expect(JSON.parse(a).tick).toBe(600)
    expect(run(true)).toBe(a)
  })
})

describe('the muzzle flash pulse of the gun (BL-113)', () => {
  it("the pulse brightens the gun body in its own hue (its base colour times 0.3 plus at most 0.01 of a warm tint), within 8 CIE76 of its normal colour; the hands and sleeves get none; it is off outside the flash", async () => {
    const { PULSE, pulseColor } = await import('./viewgun')
    const { cie76 } = await import('../testing/colour')
    expect(PULSE.factor).toBe(0.3)
    expect(PULSE.tint).toBeLessThanOrEqual(0.01)
    expect(PULSE.warm).toBe(0xffb060)
    const { view } = viewWith('kestrel')
    const gun = mesh(view, 'gun').material as THREE.MeshStandardMaterial
    const hands = mesh(view, 'hands').material as THREE.MeshStandardMaterial
    view.pulse(1)
    const base = new THREE.Color(PULSE.base)
    const warm = new THREE.Color(PULSE.warm)
    for (const [i, ch] of (['r', 'g', 'b'] as const).entries()) {
      void i
      expect(gun.emissive[ch], ch).toBeCloseTo(base[ch] * 0.3 + warm[ch] * PULSE.tint, 9)
    }
    expect(gun.emissiveIntensity).toBe(1)
    expect(hands.emissiveIntensity).toBe(0)
    const lit = [base.r + gun.emissive.r, base.g + gun.emissive.g, base.b + gun.emissive.b] as [number, number, number]
    expect(cie76([base.r, base.g, base.b], lit)).toBeLessThanOrEqual(8)
    expect(pulseColor(0).getHex()).toBe(0)
    view.pulse(0)
    expect(gun.emissive.getHex()).toBe(0)
  })
})

// ---- BL-162: the shot cycle of the bolt snipers, drawn by the view gun ---------------------------------------------------------------
import { BOLT, boltWindow } from '../sim/bolt'
import { BOLT_FX, EJECT_PORT } from './boltcycle'
import { boltPose } from './reload'

describe('the shot cycle of the Longwatch and the AWP in the view gun (BL-162)', () => {
  const ID: Record<'sniper' | 'boltsniper', string> = { sniper: 'longwatch', boltsniper: 'awp' }
  const fresh = (gun: 'longwatch' | 'awp' = 'longwatch') => {
    const state = createState(arena(), { mode: 'tdm', difficulty: 'regular', seed: 1 })
    state.player.pos = [0, 0, 0]
    state.player.aimYaw = 0
    equip(state.player, gun, 'p10')
    state.tick = 100
    const view = createViewGun()
    view.update(state, 0)
    return { state, view }
  }
  const shotOf = (tick: number, weapon = 'longwatch', actorId = 1): SimEvent => ({ type: 'shot', tick, actorId, weapon, suppressed: false })
  /** Draws the frame of tick `tick` (one tick after the last), with `events` on it. */
  type Fresh = ReturnType<typeof fresh>
  const frame = (f: Fresh, tick: number, dt = 1 / 60, events: SimEvent[] = []): void => {
    f.state.tick = tick
    f.view.update(f.state, dt, events)
  }
  /** Plays the cycle tick by tick: the shot at tick 100 (s = 0), then one frame a tick up to `s`. */
  const play = (f: Fresh, s: number, weapon = 'longwatch'): void => {
    frame(f, 100, 1 / 60, [shotOf(100, weapon)])
    for (let k = 1; k <= s; k++) frame(f, 100 + k)
  }
  const v3 = (o: THREE.Object3D): number[] => o.position.toArray()
  const restHands = (f: Fresh): number[] => v3(mesh(f.view, 'hands'))

  it('after a take the first-person gun is the taken gun', () => {
    const f = fresh()
    equip(f.state.player, 'awp', 'p10') // as the sim leaves it after a take: the new gun in hand, the switch lock running out
    for (let k = 1; k <= 30; k++) frame(f, 100 + k, 1 / 60, k === 1 ? [{ type: 'gun_pickup', tick: 101, actorId: 1, weapon: 'awp', pos: [0, 0, 0] }] : [])
    const want = fresh('awp')
    expect(f.view.muzzleCamera(new THREE.Vector3()).z).toBeCloseTo(want.view.muzzleCamera(new THREE.Vector3()).z, 3)
    expect(mesh(f.view, 'part').geometry).toBe(mesh(want.view, 'part').geometry)
  })

  it('a take of a bolt gun of the same id mid-bolt ends the old bolt pose', () => {
    const f = fresh('awp')
    play(f, 22, 'awp')
    const rest = fresh('awp')
    expect(restHands(f)).not.toEqual(restHands(rest))
    f.state.player.lastShotWeapon = null
    frame(f, 123, 1 / 60, [{ type: 'gun_pickup', tick: 123, actorId: 1, weapon: 'awp', pos: [0, 0, 0] }])
    expect(restHands(f)).toEqual(restHands(rest))
    frame(f, 124)
    expect(restHands(f)).toEqual(restHands(rest))
  })

  it("a shot event of the player's Longwatch starts the cycle: at s = 22 the group draws the rest pose plus the cycle pose, at s = 44 the rest pose within 1e-9 and at once (a frame at s = 44 with dt 0.1 shows the rest pose, not a fading one); a shot of another gun or another actor starts none; with MOTION.enabled false or BOLT_FX.enabled false the pose is the rest pose", () => {
    const f = fresh()
    play(f, 22)
    const want = boltPose('sniper', 22 / 44)
    v3(mesh(f.view, 'hands')).forEach((x, i) => expect(x, `hands ${i}`).toBeCloseTo(want.grip.pos[i]!, 9))
    v3(mesh(f.view, 'part')).forEach((x, i) => expect(x, `part ${i}`).toBeCloseTo(want.part!.pos[i]!, 9))
    expect(mesh(f.view, 'part').rotation.z).toBeCloseTo((want.part!.rot[2] * Math.PI) / 180, 9)
    // the gun channel: the group dips by the cycle's dip and cants by its roll
    const base = fresh()
    base.view.update(base.state, 1 / 60)
    expect(base.view.object.position.y - f.view.object.position.y).toBeCloseTo(want.gun.dip, 9)
    expect(base.view.object.rotation.z - f.view.object.rotation.z).toBeCloseTo((want.gun.roll * Math.PI) / 180, 9)
    // the end: s = 44 is the rest pose at once, with a long frame
    frame(f, 143)
    frame(f, 144, 0.1)
    const rest = fresh()
    expect(restHands(f)).toEqual(restHands(rest))
    expect(v3(mesh(f.view, 'part'))).toEqual(v3(mesh(rest.view, 'part')))
    expect(Math.abs(f.view.object.position.y - rest.view.object.position.y)).toBeLessThan(1e-9) // (the recoil kick on z and pitch is its own spring)
    expect(Math.abs(f.view.object.rotation.z - rest.view.object.rotation.z)).toBeLessThan(1e-9)
    // no cycle for another gun's shot, another actor's shot, or with a switch off
    const other = fresh()
    frame(other, 100, 1 / 60, [shotOf(100, 'kestrel')])
    frame(other, 122)
    expect(restHands(other)).toEqual(restHands(rest))
    const bot = fresh()
    frame(bot, 100, 1 / 60, [shotOf(100, 'longwatch', 7)])
    frame(bot, 122)
    expect(restHands(bot)).toEqual(restHands(rest))
    for (const off of ['bolt', 'motion'] as const) {
      const keep = [BOLT_FX.enabled, MOTION.enabled]
      try {
        if (off === 'bolt') BOLT_FX.enabled = false
        else MOTION.enabled = false
        const g = fresh()
        play(g, 22)
        expect(restHands(g), off).toEqual(restHands(rest))
        expect(g.view.takeEject(), off).toBe(false)
      } finally {
        ;[BOLT_FX.enabled, MOTION.enabled] = keep as [boolean, boolean]
      }
    }
  })

  it('a reload started at s = 20 continues from the cycle pose with no jump (on the frame it becomes active the residual is set to last - rest and t to 0); a switch inside the cycle blends only the gun channel on the new gun; a death hides the gun and the record is gone on the respawn; with dt 0 and no new tick the pose does not move', () => {
    const f = fresh()
    play(f, 20)
    const before = restHands(f)
    const cyc = boltPose('sniper', 20 / 44).grip.pos
    expect(Math.hypot(before[0]! - 0, before[1]! - 0, before[2]! - 0)).toBeGreaterThan(0.05) // the hand is far from the rest at v 0.45: a jump to the reload's u 0 would be big
    f.state.player.reloading = true
    f.state.player.reloadTicks = Math.round(3 * 60)
    frame(f, 121)
    const after = restHands(f)
    const resid = Math.hypot(cyc[0], cyc[1], cyc[2])
    const step = Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!)
    // the blend limit 1.875 |residual| / 9 plus the reload's own present step of the Longwatch (12.4 mm a frame) and the floors
    expect(step, 'the reload starts from the cycle pose, not from u 0').toBeLessThanOrEqual((1.875 * resid) / 9 + 0.0124 + 0.001)
    expect(step).toBeGreaterThan(0)
    // dt 0 and no new tick: the pose does not move
    const frozen = restHands(f)
    f.view.update(f.state, 0)
    f.view.update(f.state, 0)
    expect(restHands(f)).toEqual(frozen)
    // a switch inside the cycle: only the gun channel's residual blends, on the new gun; the old gun's hand is dropped
    const s = fresh()
    play(s, 20)
    const kes = s.state.player
    equip(kes, 'kestrel', 'p10')
    frame(s, 121)
    expect(restHands(s)).toEqual(restHands(fresh('longwatch'))) // the new gun's hand is at its rest (the rifle's rest hand is the same group-local zero)
    expect(v3(mesh(s.view, 'part'))).toEqual([0, 0, 0])
    // a death hides the gun, and on the respawn it starts at rest: the record is gone
    const d = fresh()
    play(d, 20)
    d.view.takeEject() // the renderer takes the flag every frame
    d.state.player.alive = false
    frame(d, 121)
    expect(d.view.object.visible).toBe(false)
    d.state.player.alive = true
    frame(d, 125)
    expect(restHands(d)).toEqual(restHands(fresh()))
    expect(d.view.takeEject()).toBe(false)
  })

  it('the auto reload at s = W records no residual: the frame at s = W with the reload active draws the reload pose at u 0 exactly (the hand is at the rest, there is no 0.15 s fade of the last cycle pose), for both guns', () => {
    let n = 0
    for (const [gun, reloadS] of [['longwatch', 3.0], ['awp', 3.7]] as const) {
      const W = boltWindow(gun)
      const f = fresh(gun)
      play(f, W - 1, gun)
      expect(Math.hypot(...restHands(f)), `${gun}: the last cycle frame is not quite at rest`).toBeGreaterThan(0.001)
      f.state.player.reloading = true
      f.state.player.reloadTicks = Math.round(reloadS * 60) // u = 0: the first frame of the reload
      frame(f, 100 + W)
      // the control: the same reload from the rest, no cycle before it
      const c = fresh(gun)
      c.state.player.reloading = true
      c.state.player.reloadTicks = Math.round(reloadS * 60)
      frame(c, 100 + W)
      for (const k of ['hands', 'part', 'mag', 'support'] as const) {
        mesh(f.view, k).position.toArray().forEach((x, i) => expect(x, `${gun} ${k} ${i}`).toBeCloseTo(mesh(c.view, k).position.toArray()[i]!, 9))
      }
      n++
    }
    expect(n).toBe(2)
  })

  it('a frame that jumps from before the casing instant to past the end of the window (a debug or robot step of many ticks) still reports the casing once', () => {
    for (const gun of ['longwatch', 'awp'] as const) {
      const f = fresh(gun)
      frame(f, 100, 1 / 60, [shotOf(100, gun)])
      frame(f, 105)
      f.view.takeEject()
      frame(f, 100 + boltWindow(gun) + 5, 0.1)
      expect(f.view.takeEject(), gun).toBe(true)
      expect(f.view.takeEject(), `${gun} once`).toBe(false)
    }
  })

  it('a real timed switch inside the cycle (switchLock > 0, the old gun still shown and dropping): the old gun eases to rest over 0.15 s and does not snap in one frame, and nothing of the cycle is left when the new gun is shown', () => {
    const s = fresh()
    play(s, 20)
    const before = restHands(s)
    const resid = Math.hypot(before[0]!, before[1]!, before[2]!)
    expect(resid).toBeGreaterThan(0.05)
    equip(s.state.player, 'kestrel', 'p10')
    s.state.player.switchLock = 24
    frame(s, 121)
    const first = restHands(s)
    const step = Math.hypot(first[0]! - before[0]!, first[1]! - before[1]!, first[2]! - before[2]!)
    expect(step, 'the first frame of the switch moves the hand by the blend step, not all the way to the rest').toBeLessThanOrEqual((1.875 * resid) / 9 + 0.001)
    expect(step).toBeGreaterThan(0)
    expect(mesh(s.view, 'part').position.toArray(), 'the old gun still has its bolt: it drops, it does not lose it in one frame').not.toEqual([0, 0, 0])
    // ticks pass with the lock running down; after 0.15 s the hand is at the rest and the gun is swapped at half the lock
    for (let k = 1; k <= 24; k++) {
      s.state.player.switchLock = 24 - k
      frame(s, 121 + k)
    }
    expect(restHands(s)).toEqual(restHands(fresh('longwatch')))
    expect(v3(mesh(s.view, 'part'))).toEqual([0, 0, 0])
  })

  it('takeEject is true once, in the frame that crosses tick 19 (Longwatch) and 20 (AWP), also when one frame holds several ticks and on the frame that starts the record (previous s = -1), and false otherwise (also false when a reload, a switch or a death ended the cycle before that tick); portCamera follows the motion layer and the ADS blend and reads a fresh matrix', () => {
    let n = 0
    for (const cls of ['sniper', 'boltsniper'] as const) {
      const gun = ID[cls]
      const at = BOLT.eject[gun]!
      expect(at).toBe(cls === 'sniper' ? 19 : 20)
      // tick by tick: true in exactly the frame of tick `at`
      const f = fresh(gun as 'longwatch')
      frame(f, 100, 1 / 60, [shotOf(100, gun)])
      expect(f.view.takeEject(), `${gun} s 0`).toBe(false)
      const seen: number[] = []
      for (let s = 1; s <= boltWindow(gun) + 3; s++) {
        frame(f, 100 + s)
        if (f.view.takeEject()) seen.push(s)
      }
      expect(seen, gun).toEqual([at])
      // one frame that holds several ticks
      const g = fresh(gun as 'longwatch')
      frame(g, 100, 1 / 60, [shotOf(100, gun)])
      frame(g, 100 + at - 5)
      expect(g.view.takeEject()).toBe(false)
      frame(g, 100 + at + 4, 0.1)
      expect(g.view.takeEject(), 'several ticks in one frame').toBe(true)
      expect(g.view.takeEject(), 'once').toBe(false)
      // the frame that starts the record is already past the instant (previous s is -1)
      const h = fresh(gun as 'longwatch')
      frame(h, 100 + at + 2, 1 / 60, [shotOf(100, gun)])
      expect(h.view.takeEject(), 'the starting frame').toBe(true)
      // a reload, a switch and a death before the instant end the cycle: no ejection
      for (const cut of ['reload', 'switch', 'death'] as const) {
        const c = fresh(gun as 'longwatch')
        frame(c, 100, 1 / 60, [shotOf(100, gun)])
        frame(c, 105)
        if (cut === 'reload') (c.state.player.reloading = true), (c.state.player.reloadTicks = 100)
        else if (cut === 'switch') equip(c.state.player, 'kestrel', 'p10')
        else c.state.player.alive = false
        frame(c, 110)
        frame(c, 100 + at + 3)
        expect(c.view.takeEject(), `${gun} ${cut}`).toBe(false)
      }
      n++
    }
    expect(n).toBe(2)
    // portCamera: the port of the shown gun through the group's matrix, fresh in the frame of a new motion offset and with the ADS blend
    const p = fresh()
    const out = new THREE.Vector3()
    p.view.portCamera(out)
    const expectAt = (): THREE.Vector3 => {
      p.view.object.updateMatrix()
      return new THREE.Vector3(...EJECT_PORT.sniper).applyMatrix4(p.view.object.matrix)
    }
    expect(out.distanceTo(expectAt())).toBeLessThan(1e-9)
    p.state.player.adsT = 0.5
    p.state.player.sprinting = true
    p.state.player.vel = [0, 0, -5]
    for (let k = 0; k < 6; k++) p.view.update(p.state, 1 / 60) // the sprint pose and the ADS blend move the group; `matrixAutoUpdate` only runs at render time
    const stale = p.view.object.matrix.clone()
    const port = p.view.portCamera(new THREE.Vector3())
    const want = expectAt()
    expect(port.distanceTo(want)).toBeLessThan(1e-9)
    expect(p.view.object.matrix.equals(stale), 'the matrix was one frame old before portCamera').toBe(false)
    expect(port.distanceTo(out), 'the port moved with the motion layer').toBeGreaterThan(0.005)
  })

  it('the record is dropped when state.tick falls (a new match) or s is negative, and a second shot event of the player restarts the cycle at s = 0 with the rest pose', () => {
    const f = fresh()
    play(f, 20)
    expect(restHands(f)).not.toEqual(restHands(fresh()))
    frame(f, 50) // a new match: the tick fell below the last frame's
    expect(restHands(f)).toEqual(restHands(fresh()))
    // a negative s: a record from the future
    const n = fresh()
    frame(n, 100, 1 / 60, [shotOf(100)])
    frame(n, 90)
    expect(restHands(n)).toEqual(restHands(fresh()))
    // a second shot at s = 20 restarts at s = 0: the hand is at the rest, the ejection comes 19 ticks later
    const r = fresh()
    play(r, 20)
    expect(r.view.takeEject()).toBe(true) // the first cycle's casing at 19
    frame(r, 121, 1 / 60, [shotOf(121)])
    restHands(r).forEach((x, i) => expect(Math.abs(x - restHands(fresh())[i]!), `hands ${i}`).toBeLessThan(1e-9))
    for (let k = 1; k <= 18; k++) frame(r, 121 + k)
    expect(r.view.takeEject()).toBe(false)
    frame(r, 121 + 19)
    expect(r.view.takeEject()).toBe(true)
  })

  it('the cycle writes no state: a seeded match is equal with the view gun attached and not (H2), and the group is still 5 to 7 meshes with no new mesh', () => {
    const run = (attach: boolean): string => {
      const f = fresh()
      for (let k = 0; k < 50; k++) {
        f.state.tick = 100 + k
        if (attach) f.view.update(f.state, 1 / 60, k === 0 ? [shotOf(100)] : [])
      }
      return JSON.stringify(f.state)
    }
    expect(run(true)).toBe(run(false))
    const f = fresh()
    play(f, 22)
    const meshes = f.view.object.children.filter((c) => (c as THREE.Mesh).isMesh)
    expect(meshes.length).toBeGreaterThanOrEqual(5)
    expect(meshes.length).toBeLessThanOrEqual(7)
    expect(meshes.map((m) => m.name).sort()).toEqual(['gun', 'hands', 'mag', 'part', 'spare', 'support'])
  })
})

describe('first-person gun detail, wood and metal (BL-196 to BL-198)', () => {
  it('for each of the 11 classes every name of GUN_DETAILS is on at least one first-person part and on no near or far part', () => {
    for (const cls of CLASSES) {
      const names = (level: 'fp' | 'near' | 'far'): Set<string> => new Set(partsOf(cls, level).map(({ g }) => g.userData.detail as string | undefined).filter((n): n is string => !!n))
      expect([...names('fp')].sort(), cls).toEqual([...GUN_DETAILS[cls]].sort())
      expect([...names('near'), ...names('far')], cls).toEqual([])
    }
  })

  it('the butt end of every class with a stock has metal vertices and at least 4 distinct rib heights within 2.5 mm of z 0', () => {
    for (const cls of ['rifle', 'stamped', 'marksman', 'sniper', 'boltsniper', 'smg', 'shotgun', 'lmg'] as GunClass[]) {
      const parts = partsOf(cls, 'fp').filter(({ g }) => g.userData.detail === 'butt').map(({ g }) => g)
      expect(parts.some((g) => g.getAttribute('mk').getX(0) === MK.metal), `${cls} metal`).toBe(true)
      const heights = new Set<number>()
      for (const g of parts) {
        const b = bbox(g)
        expect(b.max.z, `${cls} stands out`).toBeLessThanOrEqual(0.0025 + 1e-6)
        expect(Math.max(-b.min.x, b.max.x), `${cls} width`).toBeLessThanOrEqual(0.026)
        const size = b.getSize(new THREE.Vector3())
        if (size.y < 0.005 && size.x > 0.01 && b.max.z > 0) heights.add(Math.round(((b.min.y + b.max.y) / 2) * 1000))
      }
      expect(heights.size, `${cls} rib heights`).toBeGreaterThanOrEqual(4)
    }
  })

  it("in first person the shotgun's stock, wrist, forend and bands and the Longwatch's stock are GUN_TOKENS.wood of kind wood, every wood vertex has that token, and no other vertex of the two classes is kind wood (BL-196)", () => {
    const token = new THREE.Color(GUN_TOKENS.wood)
    for (const [cls, tags, count] of [['shotgun', ['stock', 'wrist', 'forend'], 14], ['sniper', ['stock'], 1]] as const) {
      const woodParts = partsOf(cls, 'fp').filter(({ g }) => g.getAttribute('mk').getX(0) === MK.wood)
      // the Longwatch: the stock loft alone; the shotgun: the stock loft, 5 bands, the wrist and the forend loft with its 6 ribs
      expect(woodParts.length, cls).toBe(count)
      for (const { g } of woodParts) {
        expect(tags, `${cls} wood part tag`).toContain(g.userData.tag)
        const c = g.getAttribute('color')
        const mk = g.getAttribute('mk')
        for (let i = 0; i < c.count; i++) {
          expect(mk.getX(i), cls).toBe(MK.wood)
          expect([c.getX(i) - token.r, c.getY(i) - token.g, c.getZ(i) - token.b].every((d) => Math.abs(d) < 1e-4), `${cls} wood colour`).toBe(true)
        }
      }
    }
  })

  it('uGun is 1 and envMapIntensity 1.2 on the gun meshes\' material only; the hands material has 0 and 0.45', () => {
    const { view } = viewWith('kestrel')
    const gun = mesh(view, 'gun').material as THREE.MeshStandardMaterial
    const hands = mesh(view, 'hands').material as THREE.MeshStandardMaterial
    expect([gun.userData.uGun.value, gun.envMapIntensity]).toEqual([1, GUN_LOOK.envMapIntensity])
    expect([hands.userData.uGun.value, hands.envMapIntensity]).toEqual([0, 0.45])
  })
})
