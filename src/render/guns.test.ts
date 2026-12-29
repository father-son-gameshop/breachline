import { createHash } from 'node:crypto'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { saltworks } from '../map/saltworks'
import { createBotBrains, spawnBots } from '../sim/bots'
import { createState } from '../sim/state'
import { GUNS } from '../sim/tuning'
import { createActorViews } from './actors'
import { triangles } from './geo'
import { GUN_CLASS, GUN_LENGTH, GUN_TOKENS, type GunClass, type GunLod, gunClassOf, gunGeometry, LENS, silhouette, viewGunGeometry } from './guns'
import { partsOf } from './gunparts'
import { MK } from './surface'
import { HANDLE_STEEL } from './tokens'

const CLASSES: GunClass[] = ['rifle', 'smg', 'shotgun', 'marksman', 'sniper', 'lmg', 'launcher', 'pistol', 'stamped', 'heavypistol', 'boltsniper']
const GUN_OF: Record<GunClass, string> = { rifle: 'kestrel', smg: 'hornet', shotgun: 'breaker12', marksman: 'harrier', sniper: 'longwatch', lmg: 'gannet', launcher: 'petrel', pistol: 'p10', stamped: 'ak47', heavypistol: 'deagle', boltsniper: 'awp' }
/** The triangle ranges of the table of BL-99 (2026-12-09): near and far, for the one merged mesh of a class. */
const NEAR_RANGE: Record<GunClass, [number, number]> = { pistol: [300, 700], smg: [1000, 1800], rifle: [2000, 2800], shotgun: [800, 1600], marksman: [1600, 2600], sniper: [1500, 2400], lmg: [1500, 2700], launcher: [800, 1600], stamped: [1600, 2800], heavypistol: [450, 1100], boltsniper: [1600, 2800] }
const FAR_RANGE: Record<GunClass, [number, number]> = { pistol: [100, 200], smg: [200, 450], rifle: [300, 500], shotgun: [200, 450], marksman: [250, 500], sniper: [250, 500], lmg: [250, 500], launcher: [100, 300], stamped: [250, 500], heavypistol: [120, 300], boltsniper: [250, 500] }
const LENGTH: Record<GunClass, number> = { pistol: 0.18, smg: 0.45, rifle: 0.7, shotgun: 0.72, marksman: 0.72, sniper: 0.72, lmg: 0.72, launcher: 0.7, stamped: 0.7, heavypistol: 0.26, boltsniper: 0.72 }
const LEVELS: GunLod[] = ['near', 'far']

/** 1 minus intersection over union of two cell sets. */
function difference(a: Set<string>, b: Set<string>): number {
  let both = 0
  for (const k of a) if (b.has(k)) both++
  return 1 - both / (a.size + b.size - both)
}
const sil = (c: GunClass, view: 'side' | 'top', cell = 0.02, level: GunLod = 'near'): Set<string> => silhouette([gunGeometry(c, level)], view, cell)

/** The vertices of a geometry that have a material kind of BL-104. */
function ofKind(g: THREE.BufferGeometry, kind: number): THREE.Vector3[] {
  const mk = g.getAttribute('mk')
  const p = g.getAttribute('position')
  return Array.from({ length: p.count }, (_, i) => i).filter((i) => mk.getX(i) === kind).map((i) => new THREE.Vector3().fromBufferAttribute(p, i))
}

/** Gap in metres between two boxes: the largest per-axis gap, 0 when they overlap. */
function boxGap(a: THREE.Box3, b: THREE.Box3): number {
  return Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x, a.min.y - b.max.y, b.min.y - a.max.y, a.min.z - b.max.z, b.min.z - a.max.z)
}

/** The names (`tag`) of the parts of a class at a level whose bounding box is more than 0.0005 m from the box of every other named part: parts that float. */
function floatingParts(cls: GunClass, level: 'near' | 'far' | 'fp'): string[] {
  const boxes = new Map<string, THREE.Box3>()
  for (const { g } of partsOf(cls, level)) {
    g.computeBoundingBox()
    const tag = String(g.userData.tag)
    boxes.set(tag, (boxes.get(tag) ?? new THREE.Box3()).union(g.boundingBox!))
  }
  return [...boxes].filter(([tag, box]) => ![...boxes].some(([other, ob]) => other !== tag && boxGap(box, ob) <= 0.0005)).map(([tag]) => tag)
}

/**
 * World z extent of the `gun` mesh of a figure holding `weapon` at its class pocket, relative to the figure's feet; `pose` edits the actor first,
 * `sway` the upper-body lean; the player stands 5 m (near) or 20 m (far) away, so the mesh holds that level of the gun.
 */
function mountedMinZ(weapon: string, level: GunLod, pose: (bot: ReturnType<typeof setup>['bot']) => void, sway = 0): number {
  const { state, bot, views } = setup()
  bot.weapon = weapon
  pose(bot)
  state.player.pos = [bot.pos[0] + (level === 'near' ? 5 : 20), bot.pos[1], bot.pos[2]]
  views.update(state)
  const root = views.group.children.find((r) => r.userData.actorId === bot.id)!
  const upper = root.getObjectByName('upper')!
  if (sway) upper.rotation.x = sway
  root.updateMatrixWorld(true)
  const gun = root.getObjectByName('gun') as THREE.Mesh
  expect(gun.userData.lod).toBe(level)
  return new THREE.Box3().setFromObject(gun, true).min.z - bot.pos[2]
}
function setup() {
  const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
  spawnBots(state, createBotBrains(1), saltworks)
  const views = createActorViews()
  return { state, views, bot: state.bots[0]! }
}

describe('gun models v3 (BL-99)', () => {
  it('the near shotgun has its ventilated rib and rear sight: a part reaches y 0.05 (the rear sight, above the 0.045 bead sight) and one lies along the barrel top, 0.37 to 0.69 m ahead of the receiver; the far one has neither', () => {
    const rib = (g: THREE.BufferGeometry): number => {
      const p = g.getAttribute('position')
      return Array.from({ length: p.count }, (_, i) => i).filter((i) => p.getY(i) > 0.0365 && p.getY(i) < 0.0375 && p.getZ(i) < -0.4 && p.getZ(i) > -0.65).length
    }
    const near = gunGeometry('shotgun', 'near')
    expect(near.boundingBox!.max.y).toBeGreaterThanOrEqual(0.049)
    expect(rib(near)).toBeGreaterThan(0)
    expect(gunGeometry('shotgun', 'far').boundingBox!.max.y).toBeLessThan(0.049)
  })

  it('GUN_CLASS has a row for every gun id in GUNS and for no other id, and the classes used are exactly the 11 names: rifle, smg, shotgun, marksman, sniper, lmg, launcher, pistol, stamped, heavypistol, boltsniper (BL-118, BL-130, BL-131)', () => {
    expect(Object.keys(GUN_CLASS).sort()).toEqual(Object.keys(GUNS).sort())
    expect([...new Set(Object.values(GUN_CLASS))].sort()).toEqual([...CLASSES].sort())
  })

  it('the class of each of the eighteen guns follows the table above (kestrel rifle, hornet, wren and p90 smg, breaker12 and xm1014 shotgun, harrier and aug marksman, longwatch sniper, awp boltsniper, gannet, hailstone and m249 lmg, p10, glock18 pistol, deagle heavypistol, petrel launcher, ak47 stamped; BL-129, BL-130), and gunClassOf(null) and gunClassOf(\'nope\') are rifle', () => {
    const table: Record<string, GunClass> = {
      kestrel: 'rifle', hornet: 'smg', wren: 'smg', breaker12: 'shotgun', harrier: 'marksman', longwatch: 'sniper', gannet: 'lmg', hailstone: 'lmg', p10: 'pistol', petrel: 'launcher', ak47: 'stamped',
      glock18: 'pistol', deagle: 'heavypistol', awp: 'boltsniper', aug: 'marksman', p90: 'smg', xm1014: 'shotgun', m249: 'lmg',
    }
    expect(Object.keys(table)).toHaveLength(18)
    for (const [id, cls] of Object.entries(table)) expect(gunClassOf(id), id).toBe(cls)
    expect(gunClassOf(null)).toBe('rifle')
    expect(gunClassOf('nope')).toBe('rifle')
    expect(gunClassOf('constructor')).toBe('rifle') // a prototype key is no gun
  })

  it("each class's third-person gun is one merged geometry with the near triangle count of its row in the table above, and its far geometry (BL-103) has the far count of its row", () => {
    for (const c of CLASSES) {
      for (const [level, range] of [['near', NEAR_RANGE[c]], ['far', FAR_RANGE[c]]] as const) {
        const g = gunGeometry(c, level)
        expect(g.getAttribute('color'), `${c} ${level}`).toBeDefined() // one merged, vertex-coloured geometry
        const t = triangles(g)
        expect(t, `${c} ${level}`).toBeGreaterThanOrEqual(range[0])
        expect(t, `${c} ${level}`).toBeLessThanOrEqual(range[1])
      }
    }
  })

  it("each class's gun is at most 0.72 m long and its bounding box does not go beyond z -0.80, both modelled and mounted at its class pocket (GUN_MOUNT[cls]), standing, crouched, sprinting and at the extremes of the idle sway, for the near and the far geometry", () => {
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const g = gunGeometry(c, level)
        g.computeBoundingBox()
        expect(-g.boundingBox!.min.z, `${c} ${level} length`).toBeLessThanOrEqual(0.72 + 1e-6) // float32 vertices
        expect(g.boundingBox!.max.z, `${c} ${level} rear`).toBeLessThanOrEqual(1e-6)
        expect(g.boundingBox!.min.z, `${c} ${level} modelled`).toBeGreaterThanOrEqual(-0.8)
        const w = GUN_OF[c]
        expect(mountedMinZ(w, level, () => {}), `${c} ${level} standing`).toBeGreaterThanOrEqual(-0.8)
        expect(mountedMinZ(w, level, (b) => (b.stance = 'crouch')), `${c} ${level} crouched`).toBeGreaterThanOrEqual(-0.8)
        expect(mountedMinZ(w, level, (b) => ((b.sprinting = true), (b.vel = [0, 0, -6.5]))), `${c} ${level} sprinting`).toBeGreaterThanOrEqual(-0.8)
        expect(mountedMinZ(w, level, () => {}, 0.012), `${c} ${level} sway +`).toBeGreaterThanOrEqual(-0.8)
        expect(mountedMinZ(w, level, () => {}, -0.012), `${c} ${level} sway -`).toBeGreaterThanOrEqual(-0.8)
      }
    }
  })

  it('each gun length is the table value minus 0.03 m up to the table value, never above it (so 0.72 never becomes 0.75) (pistol 0.18, smg 0.45, rifle 0.70, shotgun 0.72, marksman 0.72, sniper 0.72, lmg 0.72, launcher 0.70)', () => {
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const g = gunGeometry(c, level)
        g.computeBoundingBox()
        const len = -g.boundingBox!.min.z
        expect(len, `${c} ${level}`).toBeLessThanOrEqual(LENGTH[c] + 1e-6)
        expect(len, `${c} ${level}`).toBeGreaterThanOrEqual(LENGTH[c] - 0.03 - 1e-6)
        expect(GUN_LENGTH[c]).toBe(LENGTH[c])
      }
    }
  })

  it('all 11 classes (55 pairs) can be told apart by outline: the side silhouettes (the geometry projected onto the z-y plane, rasterised as filled triangles in 0.02 m cells by the test) differ pairwise by at least 25% of the union of their cells (1 minus intersection over union), and the same holds at 15 % (owner decision D2, option A) for the top silhouettes of the three pairs that are closest in side view and of the pairs pistol-heavypistol (BL-130) and sniper-boltsniper (BL-131)', () => {
    const pairs: { name: string; a: GunClass; b: GunClass; side: number }[] = []
    for (let i = 0; i < CLASSES.length; i++) {
      for (let j = i + 1; j < CLASSES.length; j++) {
        const [a, b] = [CLASSES[i]!, CLASSES[j]!]
        pairs.push({ name: `${a}-${b}`, a, b, side: difference(sil(a, 'side'), sil(b, 'side')) })
      }
    }
    for (const p of pairs) expect(p.side, `side ${p.name}`).toBeGreaterThanOrEqual(0.25)
    expect(pairs).toHaveLength(55)
    for (const p of [...pairs].sort((x, y) => x.side - y.side).slice(0, 3)) expect(difference(sil(p.a, 'top'), sil(p.b, 'top')), `top ${p.name}`).toBeGreaterThanOrEqual(0.15)
    expect(difference(sil('pistol', 'top'), sil('heavypistol', 'top')), 'top pistol-heavypistol').toBeGreaterThanOrEqual(0.15)
    expect(difference(sil('sniper', 'top'), sil('boltsniper', 'top')), 'top sniper-boltsniper').toBeGreaterThanOrEqual(0.15)
  })

  describe('the Desert Eagle, class heavypistol (BL-130)', () => {
    const levels = ['near', 'far'] as const
    it('GUN_CLASS.deagle is heavypistol and GUN_LENGTH.heavypistol is 0.26; the model z range is 0.23 to 0.26 and not above it, near and far', () => {
      expect(gunClassOf('deagle')).toBe('heavypistol')
      expect(GUN_LENGTH.heavypistol).toBe(0.26)
      for (const level of levels) {
        const g = gunGeometry('heavypistol', level)
        g.computeBoundingBox()
        expect(-g.boundingBox!.min.z, level).toBeLessThanOrEqual(0.26 + 1e-6)
        expect(-g.boundingBox!.min.z, level).toBeGreaterThanOrEqual(0.23)
      }
    })

    it('the heavypistol class has the cues of its row: no lens, wood or fabric kind vertex; rail-kind vertices on top of the barrel block (y at least +0.0100, z from -0.1113 to -0.2420, within 0.005) and poly-kind vertices (the grip panels); colour tokens body, dark, black and the handle steel (the slide, BL-151 rule (f4)) only; its lowest y (the base plate) is -0.1313 (within 0.005) with every vertex within 0.001 of it at z -0.0113 to -0.0917, and its highest vertex (the rear sight) is +0.0169 (within 0.003) at z -0.045 to -0.060', () => {
      const allowed = [GUN_TOKENS.body, GUN_TOKENS.dark, GUN_TOKENS.black, HANDLE_STEEL].map((t) => new THREE.Color(t))
      for (const level of levels) {
        const g = gunGeometry('heavypistol', level)
        for (const kind of [MK.lens, MK.wood, MK.fabric]) expect(ofKind(g, kind), `${level} kind ${kind}`).toHaveLength(0)
        const rails = ofKind(g, MK.rail)
        if (level === 'near') {
          expect(rails.length, 'rail').toBeGreaterThan(0)
          for (const v of rails) expect(v.y, 'rail on top').toBeGreaterThanOrEqual(0.0085)
          const top = rails.filter((v) => v.y >= 0.01)
          expect(top.length).toBeGreaterThan(0)
          for (const v of top) {
            expect(v.z, 'rail z').toBeLessThanOrEqual(-0.1113 + 0.005)
            expect(v.z, 'rail z').toBeGreaterThanOrEqual(-0.242 - 0.005)
          }
          expect(ofKind(g, MK.poly).length, 'poly grip panels').toBeGreaterThan(0)
        } else expect(rails, 'far has no rail').toHaveLength(0)
        const col = g.getAttribute('color')
        for (let i = 0; i < col.count; i++) expect(allowed.some((a) => Math.abs(col.getX(i) - a.r) < 1e-4 && Math.abs(col.getY(i) - a.g) < 1e-4 && Math.abs(col.getZ(i) - a.b) < 1e-4), `${level} vertex ${i} token`).toBe(true)
        const p = g.getAttribute('position')
        let low = 0
        let high = 0
        for (let i = 1; i < p.count; i++) {
          if (p.getY(i) < p.getY(low)) low = i
          if (p.getY(i) > p.getY(high)) high = i
        }
        expect(Math.abs(p.getY(low) + 0.1313), `${level} lowest y`).toBeLessThanOrEqual(0.005)
        for (let i = 0; i < p.count; i++) if (p.getY(i) - p.getY(low) < 0.001) {
          expect(p.getZ(i), `${level} base plate z`).toBeLessThanOrEqual(-0.0113 + 1e-6)
          expect(p.getZ(i), `${level} base plate z`).toBeGreaterThanOrEqual(-0.0917 - 1e-6)
        }
        expect(Math.abs(p.getY(high) - 0.0169), `${level} highest y (rear sight)`).toBeLessThanOrEqual(0.003)
        expect(p.getZ(high), `${level} rear sight z`).toBeLessThanOrEqual(-0.045)
        expect(p.getZ(high), `${level} rear sight z`).toBeGreaterThanOrEqual(-0.06)
      }
    })

    it('the heavypistol silhouette follows the key points table: the muzzle is at z -0.2600 (within 0.005, never beyond) and the tang at z 0 (within 0.005); side view: slide top +0.0150, barrel block bottom -0.0295, trigger guard bottom -0.0615, base plate bottom -0.1313, each within 0.005; the slide front face is at z -0.1113 (within 0.005) and the barrel block reaches at least 0.14 m ahead of it; every vertex has |x| at most 0.020', () => {
      for (const level of levels) {
        const g = gunGeometry('heavypistol', level)
        g.computeBoundingBox()
        const box = g.boundingBox!
        expect(Math.abs(box.min.z + 0.26), `${level} muzzle`).toBeLessThanOrEqual(0.005)
        expect(box.min.z, `${level} not beyond -0.26`).toBeGreaterThanOrEqual(-0.26 - 1e-6)
        expect(Math.abs(box.max.z), `${level} tang`).toBeLessThanOrEqual(0.005)
        expect(Math.max(-box.min.x, box.max.x), `${level} width`).toBeLessThanOrEqual(0.02)
        const p = g.getAttribute('position')
        const at = (z0: number, z1: number, pick: (a: number, b: number) => number, from: number): number => {
          let r = from
          for (let i = 0; i < p.count; i++) if (p.getZ(i) <= z0 && p.getZ(i) >= z1) r = pick(r, p.getY(i))
          return r
        }
        expect(Math.abs(at(-0.04, -0.1, Math.max, -1) - 0.015), `${level} slide top`).toBeLessThanOrEqual(0.005)
        expect(Math.abs(at(-0.15, -0.2, Math.min, 1) + 0.0295), `${level} barrel block bottom`).toBeLessThanOrEqual(0.005)
        expect(Math.abs(at(-0.1, -0.13, Math.min, 1) + 0.0615), `${level} trigger guard bottom`).toBeLessThanOrEqual(0.005)
        // the slide's front face: the last z of vertices that reach the slide top (+0.0150 within 0.0006) without being the rail or the front sight
        const frontOfSlide = Math.min(...Array.from({ length: p.count }, (_, i) => i).filter((i) => Math.abs(p.getY(i) - 0.015) < 0.0006).map((i) => p.getZ(i)))
        expect(Math.abs(frontOfSlide + 0.1113), `${level} slide front face`).toBeLessThanOrEqual(0.005)
        expect(box.min.z - frontOfSlide, `${level} barrel block ahead of the slide`).toBeLessThanOrEqual(-0.14)
      }
    })

    it('the heavypistol draws none of the parts too small for geometry: no part thinner than 0.0019 m (the 2.0 mm front sight and trigger blade meet it; no serration, notch, slot, screw or seam), measured by the bounding box of each part', () => {
      for (const level of ['near', 'far', 'fp'] as const) {
        for (const [i, { g }] of partsOf('heavypistol', level).entries()) {
          if (g.userData.detail) continue // the first-person detail of BL-198 is small by design
          g.computeBoundingBox()
          const s = g.boundingBox!.getSize(new THREE.Vector3())
          expect(Math.min(s.x, s.y, s.z), `${level} part ${i} (${String(g.userData.tag)}) thinnest side`).toBeGreaterThanOrEqual(0.0019 - 1e-6)
        }
      }
    })

    it('every vertex of the heavypistol has bao (the baked occlusion, in the first-person geometry too) and mk', () => {
      const v = viewGunGeometry('heavypistol')
      for (const [name, g] of [['near', gunGeometry('heavypistol', 'near')], ['far', gunGeometry('heavypistol', 'far')], ['fp gun', v.gun], ['fp spare', v.spare!], ['fp part', v.part!]] as const) {
        expect(g.getAttribute('bao').count, `${name} bao`).toBe(g.getAttribute('position').count)
        expect(g.getAttribute('mk').count, `${name} mk`).toBe(g.getAttribute('position').count)
      }
    })

    it('the heavypistol far silhouette is within 15 % of the near one (side, 0.02 m cells), and the far guard fills the trigger guard hole of the near model (review 2 R5; the boltsniper has the same bound)', () => {
      expect(difference(sil('heavypistol', 'side', 0.02, 'near'), sil('heavypistol', 'side', 0.02, 'far'))).toBeLessThanOrEqual(0.15)
      // the window of the near trigger guard (about 27 x 14 mm, centre z -0.122, y -0.044; read from the near side silhouette at 4 mm cells) is a hole in it; the far plate has no window
      const filled = (level: 'near' | 'far'): number => {
        const cells = silhouette([gunGeometry('heavypistol', level)], 'side', 0.002)
        let n = 0
        for (let z = -0.128; z <= -0.116; z += 0.002) for (let y = -0.047; y <= -0.041; y += 0.002) if (cells.has(`${Math.floor(z / 0.002)},${Math.floor(y / 0.002)}`)) n++
        return n
      }
      expect(filled('near'), 'the near window is open').toBe(0)
      expect(filled('far'), 'the far guard fills it').toBeGreaterThanOrEqual(15) // of the 28 cells scanned (18 today)
    })

    it('the first-person heavypistol (gun and spare) keeps the model bounds and colour tokens of the third-person one: z from -0.26 to 0 (within 0.005), width at most 0.02, tokens body, dark, black and the handle steel (the slide) only (review 2 R5)', () => {
      const v = viewGunGeometry('heavypistol')
      const allowed = [GUN_TOKENS.body, GUN_TOKENS.dark, GUN_TOKENS.black, HANDLE_STEEL].map((t) => new THREE.Color(t))
      for (const [name, g] of [['gun', v.gun], ['spare', v.spare!], ['part', v.part!]] as const) {
        const col = g.getAttribute('color')
        for (let i = 0; i < col.count; i++) expect(allowed.some((a) => Math.abs(col.getX(i) - a.r) < 1e-4 && Math.abs(col.getY(i) - a.g) < 1e-4 && Math.abs(col.getZ(i) - a.b) < 1e-4), `fp ${name} vertex ${i} token`).toBe(true)
      }
      const b = new THREE.Box3()
      for (const g of [v.gun, v.spare!, v.part!]) { // the slide mover is part of the model at rest
        g.computeBoundingBox()
        b.union(g.boundingBox!)
      }
      expect(Math.abs(b.min.z + 0.26), 'fp muzzle').toBeLessThanOrEqual(0.005)
      expect(b.min.z, 'fp not beyond -0.26').toBeGreaterThanOrEqual(-0.26 - 1e-6)
      expect(Math.abs(b.max.z), 'fp tang').toBeLessThanOrEqual(0.005)
      expect(Math.max(-b.min.x, b.max.x), 'fp width').toBeLessThanOrEqual(0.02)
    })

    it('the heavypistol is told apart from the pistol: side 25 % (0.02 m cells) and top 15 %', () => {
      expect(difference(sil('pistol', 'side'), sil('heavypistol', 'side'))).toBeGreaterThanOrEqual(0.25)
      expect(difference(sil('pistol', 'top'), sil('heavypistol', 'top'))).toBeGreaterThanOrEqual(0.15)
    })
  })

  describe('the AWP, class boltsniper (BL-131)', () => {
    const levels = ['near', 'far'] as const
    const verts = (g: THREE.BufferGeometry): THREE.Vector3[] => Array.from({ length: g.getAttribute('position').count }, (_, i) => new THREE.Vector3().fromBufferAttribute(g.getAttribute('position'), i))
    const box = (g: THREE.BufferGeometry): THREE.Box3 => new THREE.Box3().setFromBufferAttribute(g.getAttribute('position') as THREE.BufferAttribute)
    const scopeLength = (c: GunClass): number => {
      const zs = ofKind(gunGeometry(c, 'near'), MK.lens).map((v) => v.z)
      return Math.max(...zs) - Math.min(...zs)
    }

    it('GUN_CLASS.awp is boltsniper and the Longwatch stays sniper; GUN_LENGTH.boltsniper is 0.72 and the model z range is 0.69 to 0.72, not above it, near and far', () => {
      expect(gunClassOf('awp')).toBe('boltsniper')
      expect(gunClassOf('longwatch')).toBe('sniper')
      expect(GUN_LENGTH.boltsniper).toBe(0.72)
      for (const level of levels) {
        const b = box(gunGeometry('boltsniper', level))
        expect(-b.min.z, level).toBeLessThanOrEqual(0.72 + 1e-6)
        expect(-b.min.z, level).toBeGreaterThanOrEqual(0.69)
      }
    })

    it('the boltsniper class has the cues of its row: no wood or fabric kind vertex; lens-kind vertices at both ends of the scope, a scope (the z range of the lens-kind vertices) of 0.2836 within 0.005 and longer than the sniper\'s by at least 0.01; rail-kind vertices on top of the receiver; the stock is kind poly; a metal-kind magazine box whose lowest vertex is at y -0.0743 within 0.005 and z -0.256 to -0.320; a bolt knob (x at least +0.045) between z -0.17 and -0.24; colour tokens body, dark, black and buttPad only (and the lens colour on lens-kind vertices)', () => {
      const allowed = [GUN_TOKENS.body, GUN_TOKENS.dark, GUN_TOKENS.black, GUN_TOKENS.buttPad].map((t) => new THREE.Color(t))
      const lens = new THREE.Color(LENS)
      for (const level of levels) {
        const g = gunGeometry('boltsniper', level)
        for (const kind of [MK.wood, MK.fabric]) expect(ofKind(g, kind), `${level} kind ${kind}`).toHaveLength(0)
        const l = ofKind(g, MK.lens)
        expect(l.some((v) => v.z > -0.19), `${level} ocular lens`).toBe(true)
        expect(l.some((v) => v.z < -0.46), `${level} objective lens`).toBe(true)
        const col = g.getAttribute('color')
        const mk = g.getAttribute('mk')
        for (let i = 0; i < col.count; i++) {
          const near = (a: THREE.Color): boolean => Math.abs(col.getX(i) - a.r) < 1e-4 && Math.abs(col.getY(i) - a.g) < 1e-4 && Math.abs(col.getZ(i) - a.b) < 1e-4
          expect(mk.getX(i) === MK.lens ? near(lens) : allowed.some(near), `${level} vertex ${i} token`).toBe(true)
        }
      }
      expect(Math.abs(scopeLength('boltsniper') - 0.2836)).toBeLessThanOrEqual(0.005)
      expect(scopeLength('boltsniper') - scopeLength('sniper')).toBeGreaterThanOrEqual(0.01)
      const g = gunGeometry('boltsniper', 'near')
      const rails = ofKind(g, MK.rail).filter((v) => v.y >= 0.0115)
      expect(rails.length, 'rail on top of the receiver').toBeGreaterThan(0)
      for (const v of rails) {
        expect(v.z).toBeLessThanOrEqual(-0.2257 + 0.005)
        expect(v.z).toBeGreaterThanOrEqual(-0.3839 - 0.005)
      }
      const poly = ofKind(g, MK.poly).filter((v) => v.y <= -0.012 && v.y >= -0.1 && v.z >= -0.19)
      expect(poly.length, 'the stock is poly').toBeGreaterThan(0)
      const mag = ofKind(g, MK.metal).filter((v) => v.z <= -0.256 + 1e-4 && v.z >= -0.32 - 1e-4)
      expect(Math.abs(Math.min(...mag.map((v) => v.y)) + 0.0743), 'magazine bottom').toBeLessThanOrEqual(0.005)
      const knob = verts(g).filter((v) => v.x >= 0.045)
      expect(knob.length, 'bolt knob').toBeGreaterThan(0)
      for (const v of knob) {
        expect(v.z).toBeLessThanOrEqual(-0.17)
        expect(v.z).toBeGreaterThanOrEqual(-0.24)
      }
    })

    it('the boltsniper silhouette follows the key points table: the muzzle is at z -0.720 (within 0.005, never beyond) and the back of the butt plate at z 0 (within 0.005); side view: the highest vertex (the elevation turret, in spare) at y +0.0765, the grip bottom at -0.0999, the chassis front face at z -0.4758 and the comb at y -0.0118, each within 0.005; the cell of the thumbhole centre (z -0.156, y -0.050) is empty in the near side silhouette at 0.01 m cells', () => {
      for (const level of levels) {
        const g = gunGeometry('boltsniper', level)
        const b = box(g)
        expect(Math.abs(b.min.z + 0.72), `${level} muzzle`).toBeLessThanOrEqual(0.005)
        expect(b.min.z, `${level} not beyond -0.72`).toBeGreaterThanOrEqual(-0.72 - 1e-6)
        expect(Math.abs(b.max.z), `${level} butt plate back`).toBeLessThanOrEqual(0.005)
        expect(Math.abs(b.min.y + 0.0999), `${level} grip bottom`).toBeLessThanOrEqual(0.005)
        const p = verts(g)
        const front = Math.max(...p.filter((v) => v.y <= -0.032 && v.z < -0.4).map((v) => v.z)) // the chassis front face's lower corner (the barrel and the brake are above y -0.01)
        expect(front, `${level} chassis underside beyond z -0.4`).toBeLessThanOrEqual(-0.4)
        expect(Math.abs(Math.min(...p.filter((v) => v.y <= -0.032 && v.z < -0.4).map((v) => v.z)) + 0.4758), `${level} chassis front face`).toBeLessThanOrEqual(0.005)
        const comb = Math.max(...p.filter((v) => v.z <= -0.19 && v.z >= -0.2 && v.y <= -0.005 && v.y >= -0.02 && Math.abs(v.x) <= 0.021).map((v) => v.y))
        expect(Math.abs(comb + 0.0118), `${level} comb`).toBeLessThanOrEqual(0.005)
      }
      expect(Math.abs(box(gunGeometry('boltsniper', 'near')).max.y - 0.0765), 'highest vertex').toBeLessThanOrEqual(0.005)
      const side = silhouette([gunGeometry('boltsniper', 'near')], 'side', 0.01)
      expect(side.has(`${Math.floor(-0.156 / 0.01)},${Math.floor(-0.05 / 0.01)}`), 'thumbhole cell').toBe(false)
      expect(side.has(`${Math.floor(-0.156 / 0.01)},${Math.floor(-0.045 / 0.01)}`), 'a cell in the thumbhole').toBe(false)
      expect(side.has(`${Math.floor(-0.17 / 0.01)},${Math.floor(-0.08 / 0.01)}`), 'a cell of the stock below the hole is filled').toBe(true)
    })

    it("the boltsniper's muzzle brake is the last 0.045 m: vertices at z -0.676 or beyond are within |y| 0.011 of the bore (and |x| 0.011), and the barrel in front of the chassis is 0.20 m long (rings at z -0.4758 and -0.6752, within 0.0005)", () => {
      for (const level of levels) {
        const p = verts(gunGeometry('boltsniper', level))
        for (const v of p.filter((q) => q.z <= -0.676)) {
          expect(Math.abs(v.y), `${level} brake y`).toBeLessThanOrEqual(0.011)
          expect(Math.abs(v.x), `${level} brake x`).toBeLessThanOrEqual(0.011)
        }
        const ring = p.filter((q) => Math.abs(q.x) <= 0.0093 && Math.abs(q.y) <= 0.0093 && q.z < -0.4)
        for (const z of [-0.4758, -0.6752]) expect(ring.some((q) => Math.abs(q.z - z) <= 0.0005), `${level} barrel ring at z ${z}`).toBe(true)
      }
    })

    it('no named part of the heavypistol or the boltsniper floats: each part box is within 0.0005 m of another part box (the AWP magazine once hung 2.7 mm below the chassis)', () => {
      for (const cls of ['heavypistol', 'boltsniper'] as const) {
        for (const level of ['near', 'far', 'fp'] as const) {
          // the far AWP is an outline of tier-0 parts under a 500-triangle limit: its rail and scope rings are tier 1 and are dropped, so its scope floats 13.9 mm
          // above the receiver (the tube's underside at y 0.0237 m, the receiver top at 0.0098 m) by design; BL-131 says so; if the "far within 15 % of near"
          // bound ever tightens, this gap breaks first (review 2 R6)
          const floating = floatingParts(cls, level).filter((tag) => !(cls === 'boltsniper' && level === 'far' && tag === 'scope'))
          expect(floating, `${cls} ${level} floating parts`).toEqual([])
        }
      }
    })

    it('the boltsniper draws none of the parts too small for geometry: no part thinner than 0.0019 m (a float tolerance: the 2.0 mm trigger blade, brake bars and lens discs meet it; no screw but the four chassis discs, rail slot, rib, bolt serration, brake slit finer than the three bars, reticle or tick mark), measured by the bounding box of each part', () => {
      for (const level of ['near', 'far', 'fp'] as const) {
        for (const [i, { g }] of partsOf('boltsniper', level).entries()) {
          if (g.userData.detail) continue // the first-person detail of BL-198 is small by design
          g.computeBoundingBox()
          const s = g.boundingBox!.getSize(new THREE.Vector3())
          expect(Math.min(s.x, s.y, s.z), `${level} part ${i} (${String(g.userData.tag)}) thinnest side`).toBeGreaterThanOrEqual(0.0019 - 1e-6)
        }
      }
      // the chassis screw discs exist in first person only: 4 of them, 6 mm across
      const discs = (level: 'near' | 'fp'): number => partsOf('boltsniper', level).filter(({ g }) => {
        g.computeBoundingBox()
        const s = g.boundingBox!.getSize(new THREE.Vector3())
        return Math.abs(s.y - 0.006) < 4e-4 && Math.abs(s.z - 0.006) < 4e-4 && s.x < 0.0025
      }).length
      expect(discs('fp')).toBe(4)
      expect(discs('near')).toBe(0)
    })

    it("the boltsniper's third-person near geometry has 1,600 to 2,800 triangles and its far geometry 250 to 500, far within 15 % of the near silhouette, no rail teeth, mk and bao on every vertex", () => {
      expect(triangles(gunGeometry('boltsniper', 'near'))).toBeGreaterThanOrEqual(1600)
      expect(triangles(gunGeometry('boltsniper', 'near'))).toBeLessThanOrEqual(2800)
      expect(triangles(gunGeometry('boltsniper', 'far'))).toBeGreaterThanOrEqual(250)
      expect(triangles(gunGeometry('boltsniper', 'far'))).toBeLessThanOrEqual(500)
      expect(difference(sil('boltsniper', 'side', 0.02, 'near'), sil('boltsniper', 'side', 0.02, 'far'))).toBeLessThanOrEqual(0.15)
      expect(teethOf([gunGeometry('boltsniper', 'far')]).zs.length).toBeLessThanOrEqual(2)
      const v = viewGunGeometry('boltsniper')
      for (const [name, g] of [['near', gunGeometry('boltsniper', 'near')], ['far', gunGeometry('boltsniper', 'far')], ['fp gun', v.gun], ['fp spare', v.spare!]] as const) {
        expect(g.getAttribute('bao').count, `${name} bao`).toBe(g.getAttribute('position').count)
        expect(g.getAttribute('mk').count, `${name} mk`).toBe(g.getAttribute('position').count)
      }
    })

    it('the muzzle at GUN_MOUNT.boltsniper is at z -0.79 or nearer standing, crouched, sprinting and at the sway extremes, near and far (the combined worst case of the mount shift of BL-131)', () => {
      for (const level of levels) {
        expect(mountedMinZ('awp', level, () => {}), `${level} standing`).toBeGreaterThanOrEqual(-0.79)
        expect(mountedMinZ('awp', level, (b) => (b.stance = 'crouch')), `${level} crouched`).toBeGreaterThanOrEqual(-0.79)
        expect(mountedMinZ('awp', level, (b) => ((b.sprinting = true), (b.vel = [0, 0, -6.5]))), `${level} sprinting`).toBeGreaterThanOrEqual(-0.79)
        expect(mountedMinZ('awp', level, () => {}, 0.012), `${level} sway +`).toBeGreaterThanOrEqual(-0.79)
        expect(mountedMinZ('awp', level, () => {}, -0.012), `${level} sway -`).toBeGreaterThanOrEqual(-0.79)
      }
    })

    it('the boltsniper is told apart from the sniper: side 25 % (0.02 m cells) and top 15 %, and from every other class on the side outline', () => {
      expect(difference(sil('sniper', 'side'), sil('boltsniper', 'side'))).toBeGreaterThanOrEqual(0.25)
      expect(difference(sil('sniper', 'top'), sil('boltsniper', 'top'))).toBeGreaterThanOrEqual(0.15)
    })
  })

  it("the marksman is shorter than or as long as the sniper, and its scope is shorter than the sniper's scope; the lmg has vertices with y at most -0.08 in its front third (z at most -2/3 of its length); the rifle has none there (the bipod)", () => {
    const len = (c: GunClass): number => {
      const g = gunGeometry(c, 'near')
      g.computeBoundingBox()
      return -g.boundingBox!.min.z
    }
    // the scope: the z range of the lens-kind vertices (a lens at each end of the sight)
    const scope = (c: GunClass): number => {
      const zs = ofKind(gunGeometry(c, 'near'), MK.lens).map((v) => v.z)
      expect(zs.length, `${c} has lens-kind vertices`).toBeGreaterThan(0)
      return Math.max(...zs) - Math.min(...zs)
    }
    expect(len('marksman')).toBeLessThanOrEqual(len('sniper'))
    expect(scope('marksman')).toBeLessThan(scope('sniper'))
    expect(scope('marksman')).toBeGreaterThan(0.15) // about 0.20 long
    expect(scope('sniper')).toBeGreaterThan(0.22) // about 0.26 long
    const low = (c: GunClass): number => {
      const p = gunGeometry(c, 'near').getAttribute('position')
      const third = (-2 / 3) * len(c)
      let n = 0
      for (let i = 0; i < p.count; i++) if (p.getY(i) <= -0.08 && p.getZ(i) <= third) n++
      return n
    }
    expect(low('lmg')).toBeGreaterThan(0)
    expect(low('rifle')).toBe(0)
  })

  it("each class's geometry is built once and reused: two calls for the same class return the same object", () => {
    for (const level of LEVELS) for (const c of CLASSES) expect(gunGeometry(c, level), `${c} ${level}`).toBe(gunGeometry(c, level))
    for (const c of CLASSES) {
      expect(gunGeometry(c), `${c} default is near`).toBe(gunGeometry(c, 'near'))
      expect(gunGeometry(c, 'far'), `${c} far is its own geometry`).not.toBe(gunGeometry(c, 'near'))
    }
  })

  it('the GUNS rows of the eighteen guns equal the literals of BL-17, BL-81, BL-83, BL-89, BL-118, BL-125 to BL-128 and the gun-balance table of BL-176 (the render pass of BL-99 changed none of them; BL-176 changed ten)', () => {
    const rows = {
      kestrel: { damageNear: 30, damageFar: 22, rangeNear: 25, rangeFar: 45, rpm: 750, mag: 30, reserve: 90, reload: 2.2, ads: 0.25, pen: 0.7 },
      hornet: { damageNear: 25, damageFar: 13, rangeNear: 12, rangeFar: 25, rpm: 900, mag: 32, reserve: 96, reload: 1.9, ads: 0.18, pen: 0.6 },
      breaker12: { damageNear: 21, damageFar: 8, rangeNear: 8, rangeFar: 14, rpm: 70, mag: 6, reserve: 24, reload: 0.5, ads: 0.22, pen: 0.8, pellets: 8, coneDeg: 5 },
      longwatch: { damageNear: 103, damageFar: 103, rangeNear: 0, rangeFar: 0, rpm: 45, mag: 5, reserve: 15, reload: 3.0, ads: 0.45, pen: 0.975 },
      p10: { damageNear: 34, damageFar: 25, rangeNear: 10, rangeFar: 20, rpm: 0, mag: 12, reserve: 36, reload: 1.4, ads: 0.15, pen: 0.5 },
      harrier: { damageNear: 48, damageFar: 40, rangeNear: 30, rangeFar: 60, rpm: 300, mag: 15, reserve: 45, reload: 2.4, ads: 0.3, pen: 0.85 },
      gannet: { damageNear: 34, damageFar: 26, rangeNear: 20, rangeFar: 40, rpm: 500, mag: 60, reserve: 120, reload: 4.2, ads: 0.35, pen: 0.8 },
      wren: { damageNear: 30, damageFar: 18, rangeNear: 15, rangeFar: 30, rpm: 620, mag: 20, reserve: 60, reload: 1.6, ads: 0.12, pen: 0.6 },
      hailstone: { damageNear: 83, damageFar: 83, rangeNear: 40, rangeFar: 80, rpm: 900, mag: 100, reserve: 200, reload: 3.0, ads: 0.25, pen: 0.8 },
      petrel: { damageNear: 200, damageFar: 0, rangeNear: 0, rangeFar: 7, rpm: 18, mag: 2, reserve: 4, reload: 3.0, ads: 0.35, missile: true },
      ak47: { damageNear: 50, damageFar: 38, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 50, reserve: 150, reload: 2.5, ads: 0.28, pen: 0.775 },
      glock18: { damageNear: 30, damageFar: 22, rangeNear: 10, rangeFar: 20, rpm: 0, mag: 20, reserve: 60, reload: 2.3, ads: 0.15, pen: 0.47 },
      deagle: { damageNear: 75, damageFar: 55, rangeNear: 12, rangeFar: 28, rpm: 0, mag: 7, reserve: 21, reload: 2.2, ads: 0.2, pen: 0.93, semiInterval: 0.23 },
      awp: { damageNear: 115, damageFar: 115, rangeNear: 0, rangeFar: 0, rpm: 41, mag: 5, reserve: 10, reload: 3.7, ads: 0.5, pen: 0.975 },
      aug: { damageNear: 27, damageFar: 20, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 30, reserve: 90, reload: 3.0, ads: 0.3, pen: 0.9 },
      p90: { damageNear: 24, damageFar: 12, rangeNear: 10, rangeFar: 22, rpm: 855, mag: 50, reserve: 100, reload: 3.3, ads: 0.15, pen: 0.69 },
      xm1014: { damageNear: 19, damageFar: 9, rangeNear: 6, rangeFar: 13, rpm: 170, mag: 7, reserve: 32, reload: 0.5, ads: 0.22, pen: 0.8, pellets: 6, coneDeg: 6 },
      m249: { damageNear: 29, damageFar: 22, rangeNear: 20, rangeFar: 42, rpm: 750, mag: 100, reserve: 200, reload: 5.7, ads: 0.4, pen: 0.8 },
    }
    expect(GUNS).toEqual(rows)
  })

  it('the far geometry of each class has a side silhouette that differs from the near one by at most 15 % of the union (0.02 m cells)', () => {
    for (const c of CLASSES) expect(difference(sil(c, 'side', 0.02, 'near'), sil(c, 'side', 0.02, 'far')), c).toBeLessThanOrEqual(0.15)
  })

  it('every vertex of a third-person gun has an mk attribute, and the cue kinds exist: the rifle has rail-kind vertices on top and lens-kind vertices in its optic; the shotgun and the lmg have none that are lens kind', () => {
    const kinds = new Set<number>(Object.values(MK))
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const g = gunGeometry(c, level)
        const mk = g.getAttribute('mk')
        expect(mk, `${c} ${level} has mk`).toBeDefined()
        expect(mk.count, `${c} ${level}`).toBe(g.getAttribute('position').count)
        for (let i = 0; i < mk.count; i++) expect(kinds.has(mk.getX(i)), `${c} ${level} vertex ${i} has a kind of BL-104`).toBe(true)
      }
      const rifle = gunGeometry('rifle', level)
      const rails = ofKind(rifle, MK.rail)
      expect(rails.length, `rifle ${level} rail`).toBeGreaterThan(0)
      expect(rails.filter((v) => v.y >= 0.03).length, `rifle ${level} has rail-kind vertices on top`).toBeGreaterThan(0)
      const lens = ofKind(rifle, MK.lens)
      expect(lens.length, `rifle ${level} optic`).toBeGreaterThan(0)
      expect(Math.min(...lens.map((v) => v.y)), `rifle ${level} optic is above the receiver`).toBeGreaterThanOrEqual(0.05)
      for (const c of ['shotgun', 'lmg'] as const) expect(ofKind(gunGeometry(c, level), MK.lens).length, `${c} ${level} has no lens-kind vertex`).toBe(0)
    }
  })

  /**
   * The tooth rule of BL-99: the rail-kind vertices with |x| at most 0.02 and y from 0.03 to 0.07, the highest y level among them (rounded to 0.0005 m),
   * the distinct z values at that level (rounded to 0.0005 m), sorted; taken two by two they are the teeth (start and end of each top face); a run is a
   * chain of teeth whose gap to the next tooth is at most one tooth's own length. Returns the distinct z values and the teeth of the longest run.
   */
  function teethOf(geometries: THREE.BufferGeometry[]): { zs: number[]; longest: number } {
    const round = (v: number): number => Math.round(v / 0.0005)
    const verts = geometries.flatMap((g) => ofKind(g, MK.rail)).filter((v) => Math.abs(v.x) <= 0.02 && v.y >= 0.03 && v.y <= 0.07)
    if (!verts.length) return { zs: [], longest: 0 }
    const top = Math.max(...verts.map((v) => round(v.y)))
    const zs = [...new Set(verts.filter((v) => round(v.y) === top).map((v) => round(v.z) * 0.0005))].sort((a, b) => a - b)
    let longest = 0
    let run = 0
    for (let k = 0; k + 1 < zs.length; k += 2) {
      const len = zs[k + 1]! - zs[k]!
      const gap = k + 2 < zs.length ? zs[k + 2]! - zs[k + 1]! : Infinity
      run++
      longest = Math.max(longest, run)
      if (gap > len + 1e-9) run = 0
    }
    return { zs, longest }
  }

  it('the far geometry has no more than 500 triangles and no rail teeth (the rail is one flat box)', () => {
    for (const c of CLASSES) {
      const g = gunGeometry(c, 'far')
      expect(triangles(g), `${c} far triangles`).toBeLessThanOrEqual(500)
      expect(teethOf([g]).zs.length, `${c} far rail: at most 2 distinct top-level z values, that is at most 1 tooth`).toBeLessThanOrEqual(2)
    }
  })

  it('rail teeth are geometry: the rifle and the smg, the two classes with a toothed top rail in the near view, have 8 to 10 teeth in the longest run of their near geometry and 14 to 18 in their first-person gun and spare meshes together (prototype: rifle 10 and 18, smg 8 and 14, the `n` argument of `comb`, `gun.js` lines 177 and 218)', () => {
    for (const [c, near, fp] of [['rifle', 10, 18], ['smg', 8, 14]] as const) {
      const n = teethOf([gunGeometry(c, 'near')]).longest
      expect(n, `${c} near teeth`).toBeGreaterThanOrEqual(8)
      expect(n, `${c} near teeth`).toBeLessThanOrEqual(10)
      expect(n, `${c} near teeth: the prototype's count`).toBe(near)
      const v = viewGunGeometry(c)
      const m = teethOf([v.gun, v.spare!]).longest
      expect(m, `${c} first-person teeth`).toBeGreaterThanOrEqual(14)
      expect(m, `${c} first-person teeth`).toBeLessThanOrEqual(18)
      expect(m, `${c} first-person teeth: the prototype's count`).toBe(fp)
    }
  })

  it('the stamped class has the cues of its row: no lens-kind and no rail-kind vertex, vertices of kind wood with GUN_TOKENS.wood in the near and the far geometry, and its lowest vertex (the magazine foot) at model y -0.151 (within 0.005) and z -0.387 (within 0.010) (BL-118)', () => {
    const wood = new THREE.Color(GUN_TOKENS.wood)
    for (const level of LEVELS) {
      const g = gunGeometry('stamped', level)
      expect(ofKind(g, MK.lens), `${level} lens`).toHaveLength(0)
      expect(ofKind(g, MK.rail), `${level} rail`).toHaveLength(0)
      const col = g.getAttribute('color')
      const woodCount = Array.from({ length: col.count }, (_, i) => i).filter((i) => Math.abs(col.getX(i) - wood.r) < 1e-4 && Math.abs(col.getY(i) - wood.g) < 1e-4 && Math.abs(col.getZ(i) - wood.b) < 1e-4).length
      expect(woodCount, `${level} wood`).toBeGreaterThan(0)
      const p = g.getAttribute('position')
      let low = 0
      for (let i = 1; i < p.count; i++) if (p.getY(i) < p.getY(low)) low = i
      expect(Math.abs(p.getY(low) + 0.1511), `${level} magazine foot y`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(p.getZ(low) + 0.3874), `${level} magazine foot z`).toBeLessThanOrEqual(0.01)
      expect(ofKind(g, MK.wood).length, `${level} wood-kind vertices`).toBeGreaterThan(0)
    }
  })

  it('the stamped silhouette follows the key points table: the muzzle is at z -0.700 (within 0.005) and the butt plate\'s back at z 0 (within 0.005); in the side view (x dropped) the top of the receiver is at y +0.0294, the highest vertex (rear sight) at +0.0414, the pistol grip bottom at -0.1034 and the highest point of the stock at +0.0072, each within 0.005 m (BL-118)', () => {
    for (const level of LEVELS) {
      const g = gunGeometry('stamped', level)
      g.computeBoundingBox()
      const box = g.boundingBox!
      expect(Math.abs(box.min.z + 0.7), `${level} muzzle`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(box.max.z), `${level} butt plate back`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(box.max.y - 0.0414), `${level} highest vertex (rear sight)`).toBeLessThanOrEqual(0.005)
      const p = g.getAttribute('position')
      const band = (z0: number, z1: number, pick: (a: number, b: number) => number, from: number): number => {
        let r = from
        for (let i = 0; i < p.count; i++) if (p.getZ(i) <= z0 && p.getZ(i) >= z1) r = pick(r, p.getY(i))
        return r
      }
      expect(Math.abs(band(-0.2, -0.3, Math.max, -1) - 0.0294), `${level} receiver top`).toBeLessThanOrEqual(0.005) // the flat top of the receiver begins at z -0.2132 (the geometry has vertices at its sections only)
      expect(Math.abs(band(-0.19, -0.245, Math.min, 1) + 0.1034), `${level} pistol grip bottom`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(band(0, -0.19, Math.max, -1) - 0.0072), `${level} highest point of the stock`).toBeLessThanOrEqual(0.005)
    }
  })

  it('the stamped class draws none of the parts too small for geometry: no feature thinner than 0.002 m (no selector lever, sight post, rivet, rib or compensator slit); the test measures each part by its bounding box (BL-118)', () => {
    for (const level of ['near', 'far', 'fp'] as const) {
      for (const [i, { g }] of partsOf('stamped', level).entries()) {
        if (g.userData.detail) continue // the first-person detail of BL-198 is small by design
        g.computeBoundingBox()
        const s = g.boundingBox!.getSize(new THREE.Vector3())
        expect(Math.min(s.x, s.y, s.z), `${level} part ${i} (${String(g.userData.tag)}) thinnest side`).toBeGreaterThanOrEqual(0.002 - 1e-6)
      }
    }
  })

  it('the wood parts of the stamped gun are the stock, the pistol grip and the two handguards: every wood-kind vertex lies in the box of one of those four parts of the key points table (0.003 m slack) and no metal part has a wood-kind vertex (BL-118)', () => {
    const k = 0.7955 / 1000
    const box = (x0: number, x1: number, y0: number, y1: number) => ({ z0: -x1 * k, z1: -x0 * k, y0: y0 * k, y1: y1 * k })
    const boxes = [box(0, 236, -94, 9), box(237, 305, -130, -30), box(482, 644, -34, 18), box(535, 644, 20, 40)]
    for (const level of LEVELS) {
      const g = gunGeometry('stamped', level)
      const p = g.getAttribute('position')
      const mk = g.getAttribute('mk')
      const col = g.getAttribute('color')
      const wood = new THREE.Color(GUN_TOKENS.wood)
      for (let i = 0; i < p.count; i++) {
        if (mk.getX(i) !== MK.wood) {
          const isWoodColour = Math.abs(col.getX(i) - wood.r) < 1e-4 && Math.abs(col.getY(i) - wood.g) < 1e-4 && Math.abs(col.getZ(i) - wood.b) < 1e-4
          expect(isWoodColour, `${level} vertex ${i}: a metal vertex has no wood token`).toBe(false)
          continue
        }
        const tol = 0.003
        const inBox = boxes.some((b) => p.getZ(i) >= b.z0 - tol && p.getZ(i) <= b.z1 + tol && p.getY(i) >= b.y0 - tol && p.getY(i) <= b.y1 + tol)
        expect(inBox, `${level} wood vertex ${i} (z ${p.getZ(i).toFixed(4)}, y ${p.getY(i).toFixed(4)}) is in one of the four wooden parts`).toBe(true)
      }
    }
  })

  it('the wood parts of the AK-47 have kind wood (9) and GUN_TOKENS.wood, in the near and far geometry, and no other class has a wood-kind vertex (BL-118, BL-124)', () => {
    const wood = new THREE.Color(GUN_TOKENS.wood)
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const g = gunGeometry(c, level)
        const col = g.getAttribute('color')
        const mk = g.getAttribute('mk')
        const kindWood = ofKind(g, MK.wood)
        if (c !== 'stamped') {
          expect(kindWood, `${c} ${level} has no wood-kind vertex`).toHaveLength(0)
          continue
        }
        expect(kindWood.length, `${level} wood-kind vertices`).toBeGreaterThan(0)
        for (let i = 0; i < col.count; i++) {
          const isWoodColour = Math.abs(col.getX(i) - wood.r) < 1e-4 && Math.abs(col.getY(i) - wood.g) < 1e-4 && Math.abs(col.getZ(i) - wood.b) < 1e-4
          expect(mk.getX(i) === MK.wood, `${level} vertex ${i}: the wood token and the wood kind go together`).toBe(isWoodColour)
        }
      }
    }
  })

  it('every vertex of every third-person gun, near and far, has the attribute bao (BL-107)', () => {
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const g = gunGeometry(c, level)
        const bao = g.getAttribute('bao')
        expect(bao, `${c} ${level} has bao`).toBeDefined()
        expect([bao.itemSize, bao.count], `${c} ${level}`).toEqual([1, g.getAttribute('position').count])
        for (let i = 0; i < bao.count; i++) {
          const v = bao.getX(i)
          if (!(Number.isFinite(v) && v >= 0.3 - 1e-6 && v <= 1)) throw new Error(`${c} ${level} vertex ${i}: bao ${v}`)
        }
      }
    }
  })

  it('a third-person gun is built with no occlusion proxies, so its bao is exactly 1 on every vertex (the prototype\'s buildThird passes none), near and far', () => {
    for (const level of LEVELS) {
      for (const c of CLASSES) {
        const bao = gunGeometry(c, level).getAttribute('bao')
        for (let i = 0; i < bao.count; i++) if (bao.getX(i) !== 1) throw new Error(`${c} ${level} vertex ${i}: bao ${bao.getX(i)}`)
      }
    }
  })
})

describe('near and far guns are not touched by the first-person detail (BL-198)', () => {
  it('near and far guns are unchanged: the hash of positions, colours and kinds of each of the 11 classes at both levels equals the value taken before this work', () => {
    const taken: Record<string, string> = {}
    for (const cls of CLASSES) {
      for (const level of ['near', 'far'] as const) {
        const g = gunGeometry(cls, level)
        const h = createHash('sha256')
        for (const name of ['position', 'color', 'mk']) {
          const a = g.getAttribute(name).array as Float32Array
          h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
        }
        taken[`${cls}/${level}`] = h.digest('hex').slice(0, 16)
      }
    }
    // taken on commit 6c6db0a, before the first-person detail work
    expect(taken).toEqual({
      'boltsniper/far': '9080f1cc37d5901e', 'boltsniper/near': 'd5b4ebc24e096186',
      'heavypistol/far': '31bafae6c5025608', 'heavypistol/near': '360247d42aedd55e',
      'launcher/far': '714107af5e8c473c', 'launcher/near': 'f3d0873916d7d81e',
      'lmg/far': '7e3d6a94f70b0934', 'lmg/near': '150bbecef39ae95b',
      'marksman/far': 'a2daab433c3c7049', 'marksman/near': '1b74b928309f6a37',
      'pistol/far': 'b57c07fdeaf3c51d', 'pistol/near': '6ea549b52a0dd660',
      'rifle/far': '6a8d85ecd1554ea0', 'rifle/near': 'dc81292d5009cf15',
      'shotgun/far': '47fc9054cdb281a7', 'shotgun/near': 'aa95e4545e0b82d5',
      'smg/far': 'c98d4688f249531b', 'smg/near': 'bf05f233947ecbc8',
      'sniper/far': '1ec5bdc79bb9b96a', 'sniper/near': '2f439102975bbacc',
      'stamped/far': '7899088e12d22b44', 'stamped/near': 'a09f78750a354a90',
    })
  })
})
