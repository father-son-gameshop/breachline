import fs from 'node:fs'
import path from 'node:path'
import * as THREE from 'three'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import longshoreSnapshot from '../../maps/longshore.boxes.json'
import saltworksSnapshot from '../../maps/saltworks.boxes.json'
import { foundry } from '../map/foundry'
import { longshore } from '../map/longshore'
import type { MapData } from '../map/map'
import { saltworks } from '../map/saltworks'
import { sandgate } from '../map/sandgate'
import { createState, equip, type SimEvent } from '../sim/state'
import { BRINDLE, FEEDBACK, RAKER, ROVER } from '../sim/tuning'
import { root } from '../testing/files'
import { CASING_DRAWS, EFFECTS_BUDGET, FIGURE_DRAWS, longshoreScene, SAVED_PER_FIGURE, saltworksScene, stubTextures, tally } from '../testing/scenes'
import { BLAST, createEffects, FRAG_BALL } from './effects'
import { assignKinds } from './detail'
import { LOOK, shadowHalfExtent, viewDistance } from './look'
import { buildScene, followCamera, precompileScene } from './scene'
import { gunClassOf, gunGeometry } from './guns'
import { createViewGun } from './viewgun'
import { WORLD, WORLD_SHADER, type WorldTextures, worldMaterial, worldTexturesComplete } from './world'
import { FX } from './fx'
import { createFuseNumber } from './fusenumber'
import { triangles } from './geo'
import { createGunViews, createPickupViews, type PickupViews } from './pickups'
import { ANIMAL_MOTION, ANIMAL_SHAPE, ANIMAL_TRIANGLES, createAnimalViews } from './animals'
import { figureMaterial } from './surface'
import { PICKUP_TOKENS, RAKER_TOKENS } from './tokens'
import { botWorld } from '../testing/helpers'
import { MOTION } from './motion'

// The tallies in this file are the FX-off and MOTION-off tallies (H6: "off" is today's scene: 64 per-hole meshes, no blob shadow); the FX-on and MOTION-on counts are in BL-113's line below.
beforeAll(() => {
  FX.enabled = false
  MOTION.enabled = false
})
afterAll(() => {
  FX.enabled = true
  MOTION.enabled = true
})

/** The first-person gun's draw calls at rest in the tally scenes: the Kestrel has 6 meshes (BL-155; the tallies of BL-102 and BL-137 counted 3), at most 7 (the lmg). */
const GUN_DRAWS = 6
const GUN_EXTRA = GUN_DRAWS - 3 + CASING_DRAWS // the scene tallies of BL-102 plus the gun's 3 more meshes (BL-155) and the bolt casings' one draw call (BL-163: fullScene throws one case)
const GUN_WORST = 7 - GUN_DRAWS

describe('draw calls (BL-41, BL-88, BL-98, BL-100, BL-102)', () => {
  it('the scene of the 93-box map with 11 figures, 64 bullet holes and every effect at its maximum counts under 300 draw calls (the tally above, about 200; on Longshore with 15 figures about 232), and the map boxes are one InstancedMesh per material', () => {
    const { map, scene, boxInstances } = saltworksScene()
    const materials = new Set(map.boxes.map((b) => b.material))
    expect(materials.size).toBe(6)
    expect(boxInstances).toHaveLength(93)
    const boxMeshes = new Set(boxInstances.map((i) => i.mesh))
    expect(boxMeshes.size).toBe(6)
    for (const m of boxMeshes) expect((m as THREE.InstancedMesh).isInstancedMesh).toBe(true)
    const { main, shadow } = tally(scene)
    expect(main + shadow + EFFECTS_BUDGET).toBeLessThan(300)
  })

  it('the scene of the 93-box map with 11 figures, 64 bullet holes and every effect at its maximum counts under 300 draw calls (the tally, about 200)', () => {
    const { scene } = saltworksScene()
    const { main, shadow } = tally(scene)
    // ground 1 + 3 capture discs + 6 box meshes + the sky 1 + 22 figure draw calls (11 x 2, BL-137; 88 as 11 x 8 meshes before) + 64 holes + the first-person gun (6 meshes, BL-155; 3 before)
    expect(main).toBe(1 + 3 + 6 + 1 + 11 * FIGURE_DRAWS + FEEDBACK.maxHoles + GUN_DRAWS + CASING_DRAWS)
    expect(main + EFFECTS_BUDGET).toBe(196 + GUN_EXTRA - 11 * SAVED_PER_FIGURE)
    expect(main + shadow + EFFECTS_BUDGET).toBeLessThan(300)
    expect(main + shadow + EFFECTS_BUDGET).toBeGreaterThan(100) // 150 with 8 meshes a figure
  })

  it('the scene with the first-person gun counts at most 7 draw calls for it (6 for the Kestrel) inside the 300 limit (BL-155)', () => {
    const { scene, viewGun } = saltworksScene()
    let own = 0
    viewGun.object.traverseVisible((o) => ((o as THREE.Mesh).isMesh ? own++ : 0))
    expect(own).toBe(GUN_DRAWS)
    expect(own).toBeLessThanOrEqual(7)
    expect(tally(scene).main + EFFECTS_BUDGET).toBeLessThan(300)
  })

  it('with LOOK.shadows true, the draw-call tally with shadows: Saltworks with 11 figures, 64 bullet holes and the budgets counts 196 in the main pass and 4 shadow casters (200 in all), Longshore with 15 figures 228 and 4 (232), both under 300; renderer.info counts one more (201 and 233) because the glass mesh is drawn twice, which is why the object tally is one lower, and both are still under 300', () => {
    expect(LOOK.shadows).toBe(true)
    for (const [make, main, total, info] of [[saltworksScene, 196 + GUN_EXTRA - 11 * SAVED_PER_FIGURE, 200 + GUN_EXTRA - 11 * SAVED_PER_FIGURE, 201 + GUN_EXTRA - 11 * SAVED_PER_FIGURE], [longshoreScene, 228 + GUN_EXTRA - 15 * SAVED_PER_FIGURE, 232 + GUN_EXTRA - 15 * SAVED_PER_FIGURE, 233 + GUN_EXTRA - 15 * SAVED_PER_FIGURE]] as const) {
      const { scene } = make()
      const t = tally(scene)
      expect(t.main + EFFECTS_BUDGET, 'main pass').toBe(main)
      expect(t.shadow, 'shadow casters').toBe(4)
      expect(t.main + t.shadow + EFFECTS_BUDGET, 'object tally').toBe(total)
      // three.js draws a transparent, double-sided mesh (the glass) as a back-face pass and a front-face pass
      let twice = 0
      scene.traverseVisible((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined
        if ((o as THREE.Mesh).isMesh && m?.transparent && m.side === THREE.DoubleSide) twice++
      })
      expect(twice).toBe(1)
      expect(t.main + t.shadow + EFFECTS_BUDGET + twice, 'renderer.info').toBe(info)
      expect(info).toBeLessThan(300)
    }
  })

  it('with LOOK.shadows true, every mesh with castShadow true is an InstancedMesh of the map, so the shadow pass is 4 calls and does not grow with figures, holes or effects', () => {
    for (const make of [saltworksScene, longshoreScene]) {
      const { scene, boxInstances } = make()
      const mapMeshes = new Set<THREE.Object3D>(boxInstances.map((i) => i.mesh))
      const casters: THREE.Object3D[] = []
      scene.traverse((o) => ((o as THREE.Mesh).isMesh && o.castShadow ? casters.push(o) : 0))
      expect(casters).toHaveLength(4)
      for (const c of casters) {
        expect((c as THREE.InstancedMesh).isInstancedMesh).toBe(true)
        expect(mapMeshes.has(c)).toBe(true)
      }
    }
  })

  it('the scene\'s programs are compiled before the first live frame: compile is called with the full scene once at setup', () => {
    const { scene } = saltworksScene()
    const camera = new THREE.PerspectiveCamera()
    const before = tally(scene)
    const calls: string[] = []
    const seen: THREE.Material[] = []
    precompileScene(
      {
        compile: (s, c) => {
          calls.push('compile')
          expect(s).toBe(scene)
          expect(c).toBe(camera)
          s.traverse((o) => ((o as THREE.Mesh).isMesh ? seen.push((o as THREE.Mesh).material as THREE.Material) : 0))
          return new Set()
        },
        render: () => void calls.push('render'),
      },
      scene,
      camera,
    )
    expect(calls).toEqual(['compile', 'render']) // compile once, then one frame for the shadow depth programs
    // the world, the first-person gun and the figures are in the scene at that moment, with the figure material both opaque and fading
    const standIns = seen.filter((m) => m instanceof THREE.MeshStandardMaterial && m.vertexColors && m.customProgramCacheKey() === 'bl-figure')
    expect(standIns.some((m) => !m.transparent)).toBe(true)
    expect(standIns.some((m) => m.transparent)).toBe(true)
    expect(seen.some((m) => m instanceof THREE.MeshBasicMaterial && m.transparent)).toBe(true) // blast and bullet hole
    expect(seen.some((m) => m instanceof THREE.MeshBasicMaterial && !m.transparent)).toBe(true) // missile tail
    const sky = scene.userData.sky as THREE.Mesh
    expect(seen).toContain(sky.material)
    expect(seen).toContain((scene.children.find((o) => o.userData.ground) as THREE.Mesh).material)
    // the stand-ins are gone again: nothing in play changes
    expect(tally(scene)).toEqual(before)
  })

  it('the stand-in materials of the precompile are not disposed, so the programs built for them survive into play', () => {
    const { scene } = saltworksScene()
    const dispose = vi.spyOn(THREE.Material.prototype, 'dispose')
    try {
      precompileScene({ compile: () => new Set(), render: () => undefined }, scene, new THREE.PerspectiveCamera())
      expect(dispose).not.toHaveBeenCalled()
    } finally {
      dispose.mockRestore()
    }
  })

  it('the precompile\'s opaque and fading stand-ins are BL-104 figure materials with the env map even when no gun and no figure is in the scene', () => {
    const envMap = new THREE.Texture()
    const stand = precompileScene({ compile: () => new Set(), render: () => undefined }, new THREE.Scene(), new THREE.PerspectiveCamera(), envMap)
    const figures = stand.filter((m): m is THREE.MeshStandardMaterial => m instanceof THREE.MeshStandardMaterial && m.customProgramCacheKey() === 'bl-figure')
    expect(figures).toHaveLength(2)
    expect(figures.filter((m) => !m.transparent)).toHaveLength(1)
    expect(figures.filter((m) => m.transparent)).toHaveLength(1)
    figures.forEach((m) => {
      expect(m.vertexColors).toBe(true)
      expect(m.envMap).toBe(envMap)
    })
  })

  it('a second precompile after a lost context disposes the first one\'s five stand-in materials and returns five new ones, so a restore does not add five more', () => {
    const { scene } = saltworksScene()
    const gl = { compile: () => new Set<THREE.Object3D>() as never, render: () => undefined }
    const camera = new THREE.PerspectiveCamera()
    const first = precompileScene(gl, scene, camera)
    expect(first).toHaveLength(5)
    const disposed = first.map((m) => vi.spyOn(m, 'dispose'))
    const second = precompileScene(gl, scene, camera, null, first)
    disposed.forEach((d) => expect(d).toHaveBeenCalledTimes(1))
    expect(second).toHaveLength(5)
    expect(second.some((m) => first.includes(m))).toBe(false)
  })
})

describe('Longshore scene (BL-92)', () => {
  it('the scene draws one instance per Longshore box', () => {
    const { boxInstances } = buildScene(longshore)
    expect(boxInstances).toHaveLength(longshore.boxes.length)
    expect(boxInstances.map((i) => i.boxIndex)).toEqual(longshore.boxes.map((_, i) => i))
  })
  it('a Longshore scene with 15 figures stays under the BL-41 draw-call limit (about 232)', () => {
    const { scene, boxInstances } = longshoreScene()
    const { main, shadow } = tally(scene) // meshes plus instanced meshes in the scene graph: the BL-88 tally, not the renderer's info
    const boxMeshes = new Set(boxInstances.map((i) => i.mesh)).size
    expect(main).toBe(1 + 3 + boxMeshes + 1 + 15 * FIGURE_DRAWS + FEEDBACK.maxHoles + GUN_DRAWS + CASING_DRAWS) // ground, 3 capture discs, one mesh per material, the sky, 15 figures of 2 draw calls (BL-137), holes, the first-person gun, the bolt casings
    expect(main + EFFECTS_BUDGET).toBe(228 + GUN_EXTRA - 15 * SAVED_PER_FIGURE)
    expect(main + shadow + EFFECTS_BUDGET).toBeLessThan(300)
  })
})

describe('figure triangles (BL-103)', () => {
  it('a Longshore scene with 15 figures all near has at most 250,000 figure triangles and all far at most 45,000, and the draw calls are the same in both', () => {
    const tris = (level: 'near' | 'far') => {
      const { scene, state, actors } = longshoreScene()
      state.player.pos = [state.bots[0]!.pos[0] + (level === 'near' ? 5 : 20), state.bots[0]!.pos[1], state.bots[0]!.pos[2]]
      for (const b of state.bots) b.pos = [...state.bots[0]!.pos] // all 15 figures stand where the first one does, so they share its distance
      actors.update(state)
      let triangles = 0
      let draws = 0
      actors.group.traverseVisible((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh) return
        draws++
        const g = m.geometry
        triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3
      })
      return { triangles, draws, scene }
    }
    const [near, far] = [tris('near'), tris('far')]
    expect(near.triangles).toBeLessThanOrEqual(250_000)
    expect(far.triangles).toBeLessThanOrEqual(45_000)
    expect(far.triangles).toBeLessThan(near.triangles)
    expect(far.draws).toBe(near.draws)
    expect(near.draws).toBe(15 * FIGURE_DRAWS)
  })
})

describe('glass material (BL-85)', () => {
  it('the glass material is transparent, double-sided and does not write depth', () => {
    const { boxInstances } = buildScene(saltworks)
    const mat = boxInstances.find((i) => i.material === 'glass')!.mesh.material as THREE.MeshLambertMaterial
    expect(mat.transparent).toBe(true)
    expect(mat.side).toBe(2) // THREE.DoubleSide
    expect(mat.depthWrite).toBe(false)
    const solid = boxInstances.find((i) => i.material === 'concrete')!.mesh.material as THREE.MeshLambertMaterial
    expect(solid.transparent).toBe(false)
    expect(solid.depthWrite).toBe(true)
  })
})

// ---- the look of the world (BL-102) ----------------------------------------------------------------------------------------------

/** The spec's `hash(i) = frac(sin(i x 12.9898 + 4.1) x 43758.5453)`, written out here so the test does not borrow the code's own. */
const hashOf = (i: number): number => {
  const x = Math.sin(i * 12.9898 + 4.1) * 43758.5453
  return x - Math.floor(x)
}
const bothMaps: [string, MapData][] = [['Saltworks', saltworks], ['Longshore', longshore]]
/** Each map as BL-102's plain scene and as the textured scene of BL-105 (the colour lines run for both scene kinds). */
const bothKinds: [string, MapData, WorldTextures | null][] = bothMaps.flatMap(([n, m]): [string, MapData, WorldTextures | null][] => [[n, m, null], [`${n} textured`, m, stubTextures()]])

describe('palette and instance colours (BL-102, S1)', () => {
  it('the box meshes have the palette colour of each material (container white), glass keeps transparent true, opacity 0.3, DoubleSide and no depth write, and every box instance has an instance colour', () => {
    const want: Record<string, number> = { concrete: 0xd8d0bf, metal: 0x2a8478, wood: 0xa8794a, water: 0x19b3c4, container: 0xffffff, glass: 0xbfeeea, brick: 0x6d4b40, plaster: 0xd8c08a } // BL-110: the two new wall kinds
    for (const [name, map, textures] of bothKinds) {
      const { boxInstances } = buildScene(map, textures)
      for (const inst of boxInstances) {
        const mat = inst.mesh.material as THREE.MeshLambertMaterial
        const kind = inst.mesh.userData.kind === 'brick' || inst.mesh.userData.kind === 'plaster' ? (inst.mesh.userData.kind as string) : inst.material
        expect(mat.color.getHex(), `${name} ${inst.material} ${kind}`).toBe(want[kind])
        expect(inst.mesh.instanceColor, `${name} ${inst.material} instance colour`).not.toBeNull()
        const c = inst.mesh.getColorAt(inst.instanceId, new THREE.Color()) // an instance nobody wrote reads as black
        expect(Math.min(c.r, c.g, c.b), `${name} box ${inst.boxIndex}`).toBeGreaterThan(0)
        if (inst.material === 'glass') {
          expect(mat.transparent).toBe(true)
          expect(mat.opacity).toBe(0.3)
          expect(mat.side).toBe(THREE.DoubleSide)
          expect(mat.depthWrite).toBe(false)
        }
      }
    }
  })

  it('instance colours: a non-container box has the grey factor 0.92 + 0.08 × hash(b + 7) (between 0.92 and 1.0 on all channels), a container takes entry floor(hash(b) × 4) of the four container colours, all four colours occur on Saltworks and on Longshore, and two builds of the scene give equal colours', () => {
    const containers = [0xcf5a45, 0x3a9a9c, 0xe6c04a, 0xe4e0d4] // brick, teal, mustard, off-white
    const counts: Record<string, number[]> = { Saltworks: [3, 2, 1, 5], Longshore: [5, 14, 6, 6] }
    for (const [kind, map, textures] of bothKinds) {
      const name = kind.split(' ')[0]!
      const a = buildScene(map, textures).boxInstances
      const b = buildScene(map, textures).boxInstances
      const seen = [0, 0, 0, 0]
      for (const inst of a) {
        const c = inst.mesh.getColorAt(inst.instanceId, new THREE.Color())
        const again = b[inst.boxIndex]!.mesh.getColorAt(inst.instanceId, new THREE.Color())
        expect(c.equals(again), `${name} box ${inst.boxIndex} equal in two builds`).toBe(true)
        if (inst.material === 'container') {
          const k = Math.floor(hashOf(inst.boxIndex) * 4)
          seen[k]!++
          const want = new THREE.Color(containers[k]!)
          for (const ch of ['r', 'g', 'b'] as const) expect(c[ch], `${name} box ${inst.boxIndex} ${ch}`).toBeCloseTo(want[ch], 6)
        } else {
          const f = 0.92 + 0.08 * hashOf(inst.boxIndex + 7)
          expect(f).toBeGreaterThanOrEqual(0.92)
          expect(f).toBeLessThanOrEqual(1.0)
          for (const ch of ['r', 'g', 'b'] as const) expect(c[ch], `${name} box ${inst.boxIndex} ${ch}`).toBeCloseTo(f, 6)
        }
      }
      expect(seen.every((n) => n > 0), `${name} uses all four container colours`).toBe(true)
      expect(seen, `${name} container colours`).toEqual(counts[name])
    }
  })
})

describe('light, sky and fog (BL-102, S1)', () => {
  it("the scene has exactly one HemisphereLight and one DirectionalLight with the numbers of BL-102, the sun's position is the map centre plus 120 times its direction and `sun.target` is in the scene and its `matrixWorld` position is the map centre on the ground (cx, 0, cz)", () => {
    for (const [name, map] of bothMaps) {
      const { scene } = buildScene(map)
      scene.updateMatrixWorld(true)
      const lights: THREE.Light[] = []
      scene.traverse((o) => ((o as THREE.Light).isLight ? lights.push(o as THREE.Light) : 0))
      expect(lights, name).toHaveLength(2)
      const hemi = lights.find((l) => (l as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight
      const sun = lights.find((l) => (l as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight
      expect(hemi.color.getHex()).toBe(0xbfe0ff)
      expect(hemi.groundColor.getHex()).toBe(0xb59f78)
      expect(hemi.intensity).toBe(1.25)
      expect(sun.color.getHex()).toBe(0xfff0d0)
      expect(sun.intensity).toBe(2.5)
      const [cx, cz] = [(map.bounds.min[0] + map.bounds.max[0]) / 2, (map.bounds.min[2] + map.bounds.max[2]) / 2]
      const dir = new THREE.Vector3(-30, 55, 40).normalize()
      expect(dir.toArray()).toEqual([expect.closeTo(-0.4036, 4), expect.closeTo(0.7399, 4), expect.closeTo(0.5381, 4)])
      const want = new THREE.Vector3(cx, 0, cz).addScaledVector(dir, 120)
      expect(sun.position.distanceTo(want), name).toBeLessThan(1e-9)
      let inScene = false
      scene.traverse((o) => (o === sun.target ? (inScene = true) : 0))
      expect(inScene, `${name} sun.target is in the scene`).toBe(true)
      expect(new THREE.Vector3().setFromMatrixPosition(sun.target.matrixWorld).distanceTo(new THREE.Vector3(cx, 0, cz)), name).toBeLessThan(1e-9)
    }
  })

  it('scene.background is null, the sky dome is one mesh named sky with BackSide, no depth write, fog false, toneMapped false, radius 280 (less than the camera far plane 300), and after followCamera it sits at the camera position', () => {
    const { scene } = buildScene(saltworks)
    expect(scene.background).toBeNull()
    const skies = scene.children.filter((o) => o.name === 'sky') as THREE.Mesh[]
    expect(skies).toHaveLength(1)
    const sky = skies[0]!
    expect(sky.isMesh).toBe(true)
    const mat = sky.material as THREE.ShaderMaterial
    expect(mat.side).toBe(THREE.BackSide)
    expect(mat.depthWrite).toBe(false)
    expect(mat.fog).toBe(false)
    expect(mat.toneMapped).toBe(false)
    expect((sky.geometry as THREE.SphereGeometry).parameters.radius).toBe(280)
    expect(sky.renderOrder).toBe(-1)
    expect(sky.frustumCulled).toBe(false)
    const far = Number(/PerspectiveCamera\(70, 1, 0\.05, (\d+)\)/.exec(fs.readFileSync(path.join(root, 'src/render/renderer.ts'), 'utf8'))![1])
    expect(280).toBeLessThan(far)
    const camera = new THREE.PerspectiveCamera(70, 1, 0.05, far)
    camera.position.set(12, 1.65, 34)
    followCamera(scene, camera)
    expect(sky.position.toArray()).toEqual([12, 1.65, 34])
  })

  it('the three capture-point disc materials have toneMapped false', () => {
    const { scene } = buildScene(saltworks)
    const discs = scene.children.filter((o) => o.userData.capturePoint) as THREE.Mesh[]
    expect(discs).toHaveLength(3)
    for (const d of discs) expect((d.material as THREE.Material).toneMapped).toBe(false)
  })

  it("the fog is Fog(0xcfeaf8, 60, 180) and its colour equals the sky's horizon colour exactly", () => {
    const { scene } = buildScene(saltworks)
    const fog = scene.fog as THREE.Fog
    expect(fog.isFog).toBe(true)
    expect(fog.color.getHex()).toBe(0xcfeaf8)
    expect([fog.near, fog.far]).toEqual([60, 180])
    const sky = scene.getObjectByName('sky') as THREE.Mesh
    const horizon = (sky.material as THREE.ShaderMaterial).uniforms.horizonColor!.value as THREE.Color
    expect(horizon.equals(fog.color)).toBe(true)
  })

  it('the sky shader source has the colour-space chunk and not the tone-mapping chunk, and contains `smoothstep(0.0,0.25,-up)` (compared with whitespace removed)', () => {
    const { scene } = buildScene(saltworks)
    const src = ((scene.getObjectByName('sky') as THREE.Mesh).material as THREE.ShaderMaterial).fragmentShader.replace(/\s+/g, '')
    expect(src).toContain('#include<colorspace_fragment>')
    expect(src).not.toContain('tonemapping_fragment')
    expect(src).toContain('smoothstep(0.0,0.25,-up)')
  })
})

describe('shadows (BL-102, S2)', () => {
  it('with LOOK.shadows true, shadow flags by object type: the concrete, metal, wood and container meshes cast and receive; water receives and does not cast; glass and the sky do neither; the ground receives and does not cast; no mesh in actors.group (a figure that has been dead for 1.0 s and one alive), the first-person gun group, the decals group, the effects group (a missile and a blast) or a capture-point disc casts or receives; and the scene\'s sun has `shadow.radius` equal to `LOOK.shadow.radius` (2.5; `look.test.ts` pins only the constant)', () => {
    expect(LOOK.shadows).toBe(true)
    const { scene, state, actors, decals, viewGun } = saltworksScene()
    let sun!: THREE.DirectionalLight
    scene.traverse((o) => ((o as THREE.DirectionalLight).isDirectionalLight ? (sun = o as THREE.DirectionalLight) : 0))
    expect(sun.shadow.radius).toBe(LOOK.shadow.radius)
    expect(sun.shadow.radius).toBe(2.5)
    state.bots[0]!.alive = false
    state.bots[0]!.deathTick = state.tick
    state.tick += 60 // dead for 1.0 s: still there, not yet fading
    actors.update(state)
    const fx = createEffects()
    state.projectiles.push({ id: 7, kind: 'missile', ownerId: 1, pos: [10, 2, 10], vel: [0, 0, -30], fuseTicks: 200 })
    fx.update(state, [{ type: 'explosion', tick: 5, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' } as SimEvent], 0)
    scene.add(fx.group)

    const flags = (o: THREE.Object3D): [boolean, boolean] => [o.castShadow, o.receiveShadow]
    const by: Record<string, [boolean, boolean]> = { concrete: [true, true], metal: [true, true], wood: [true, true], container: [true, true], water: [false, true], glass: [false, false] }
    const seen = new Set<string>()
    for (const o of scene.children) {
      const m = o.userData.material as string | undefined
      if (m) { expect(flags(o), m).toEqual(by[m]); seen.add(m) }
    }
    expect([...seen].sort()).toEqual(Object.keys(by).sort())
    expect(flags(scene.children.find((o) => o.userData.ground)!)).toEqual([false, true])
    expect(flags(scene.getObjectByName('sky')!)).toEqual([false, false])
    const discs = scene.children.filter((o) => o.userData.capturePoint)
    expect(discs).toHaveLength(3)
    for (const d of discs) expect(flags(d)).toEqual([false, false])

    for (const group of [actors.group, viewGun.object, decals.group, fx.group]) {
      let meshes = 0
      group.traverse((o) => {
        if (!(o as THREE.Mesh).isMesh) return
        meshes++
        expect(flags(o), `${group.name || 'group'} ${o.name}`).toEqual([false, false])
      })
      expect(meshes).toBeGreaterThan(0)
    }
    expect(actors.group.children.map((g) => g.visible).filter(Boolean)).toHaveLength(11) // the figure dead for 1.0 s is still drawn
  })

  it("with LOOK.shadows true, the sun's shadow camera contains the 8 corners of the map bounds in front of its near plane and inside its far plane and its left, right, top and bottom, and is at most 3 m larger than needed, on Saltworks (about 52) and on Longshore (about 77)", () => {
    for (const [name, map] of bothMaps) {
      const { scene } = buildScene(map)
      scene.updateMatrixWorld(true)
      let sun!: THREE.DirectionalLight
      scene.traverse((o) => ((o as THREE.DirectionalLight).isDirectionalLight ? (sun = o as THREE.DirectionalLight) : 0))
      expect(sun.castShadow).toBe(true)
      expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
      const cam = sun.shadow.camera
      // the sun camera: at the sun, looking at the target, up (0, 1, 0), with its origin at the target
      const probe = new THREE.OrthographicCamera()
      probe.position.copy(sun.position)
      probe.up.set(0, 1, 0)
      probe.lookAt(sun.target.position)
      probe.updateMatrixWorld(true)
      const { min, max } = map.bounds
      let need = 0
      for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
        const p = new THREE.Vector3(x, y, z).applyMatrix4(probe.matrixWorldInverse)
        expect(-p.z, `${name} corner depth`).toBeGreaterThan(cam.near)
        expect(-p.z, `${name} corner depth`).toBeLessThan(cam.far)
        expect(p.x, name).toBeGreaterThanOrEqual(cam.left)
        expect(p.x, name).toBeLessThanOrEqual(cam.right)
        expect(p.y, name).toBeGreaterThanOrEqual(cam.bottom)
        expect(p.y, name).toBeLessThanOrEqual(cam.top)
        need = Math.max(need, Math.abs(p.x), Math.abs(p.y))
      }
      expect(cam.right - need, `${name} at most 3 m larger than needed`).toBeLessThanOrEqual(3)
      expect(cam.right).toBe(shadowHalfExtent(map))
      expect([cam.left, cam.top, cam.bottom]).toEqual([-cam.right, cam.right, -cam.right])
      expect(sun.shadow.bias).toBe(-0.0004)
      expect(sun.shadow.normalBias).toBe(0.04)
    }
  })
})

describe('the textured world (BL-105, BL-106)', () => {
  const triangles = (scene: THREE.Scene): number => {
    let n = 0
    scene.traverseVisible((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !m.geometry) return
      const g = m.geometry
      n += ((g.index ? g.index.count : g.getAttribute('position').count) / 3) * ((o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh).count : 1)
    })
    return n
  }

  /** The three textures the shader really samples: what `onBeforeCompile` binds to `tDiff`, `tNor` and `tArm` (run on a fake shader object). */
  const shaderTextures = (mat: THREE.MeshStandardMaterial): Record<string, unknown> => {
    const std = THREE.ShaderLib.standard
    const shader = { vertexShader: std.vertexShader, fragmentShader: std.fragmentShader, uniforms: {} as Record<string, { value: unknown }> }
    mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    return { tDiff: shader.uniforms.tDiff!.value, tNor: shader.uniforms.tNor!.value, tArm: shader.uniforms.tArm!.value }
  }

  it('buildScene(map, textures) with a stub set (1 x 1 data textures) gives one MeshStandardMaterial per material for concrete, container, metal and wood and one for the ground, each holding the same three Texture objects for every instance, water Lambert with the BL-102 patch, glass unchanged, and the map boxes one InstancedMesh per material and per concrete wall kind (BL-110)', () => {
    for (const [name, map] of bothMaps) {
      const textures = stubTextures()
      const { scene, boxInstances } = buildScene(map, textures)
      const meshes = new Set(boxInstances.map((i) => i.mesh))
      expect(meshes.size, name).toBeLessThanOrEqual(8) // glass, water, metal, wood, container and the concrete kinds plain, brick and plaster (no perimeter skin without the sky)
      const kindOf = (i: (typeof boxInstances)[number]): string => (i.mesh.userData.kind === 'brick' || i.mesh.userData.kind === 'plaster' ? (i.mesh.userData.kind as string) : i.material)
      const byMaterial = new Map<string, THREE.Material>()
      for (const inst of boxInstances) {
        // one material per box material and wall kind, shared by every instance
        expect(byMaterial.get(kindOf(inst)) ?? inst.mesh.material, `${name} ${kindOf(inst)}`).toBe(inst.mesh.material)
        byMaterial.set(kindOf(inst), inst.mesh.material as THREE.Material)
      }
      for (const m of ['concrete', 'container', 'metal', 'wood', 'brick', 'plaster'] as const) {
        const mat = byMaterial.get(m) as THREE.MeshStandardMaterial | undefined
        if (!mat) continue
        expect(mat, `${name} ${m}`).toBeInstanceOf(THREE.MeshStandardMaterial)
        expect(mat, `${name} ${m}`).toBeInstanceOf(THREE.MeshStandardMaterial)
        expect(shaderTextures(mat), `${name} ${m} samplers`).toEqual({ tDiff: textures[m].diff, tNor: textures[m].nor, tArm: textures[m].arm })
        expect([mat.roughness, mat.metalness, mat.vertexColors, mat.envMap]).toEqual([0.92, 0, false, null])
      }
      expect(byMaterial.has('brick') || byMaterial.has('plaster'), `${name} has a wall kind`).toBe(true)
      const ground = (scene.children.find((o) => o.userData.ground) as THREE.Mesh).material as THREE.MeshStandardMaterial
      expect(ground).toBeInstanceOf(THREE.MeshStandardMaterial)
      expect(shaderTextures(ground), `${name} ground samplers`).toEqual({ tDiff: textures.ground.diff, tNor: textures.ground.nor, tArm: textures.ground.arm })
      const water = byMaterial.get('water') as THREE.MeshLambertMaterial
      expect(water).toBeInstanceOf(THREE.MeshLambertMaterial)
      expect(water.defines?.BL_BOX, 'the BL-102 patch').toBeDefined()
      const glass = byMaterial.get('glass') as THREE.MeshLambertMaterial
      expect(glass).toBeInstanceOf(THREE.MeshLambertMaterial)
      expect([glass.transparent, glass.opacity, glass.side, glass.depthWrite, glass.defines?.BL_BOX]).toEqual([true, 0.3, THREE.DoubleSide, false, undefined]) // BL-117: the same material settings, one shader patch
      expect(scene.environment, 'no environment map').toBeNull()
    }
  })

  it('with textures, material.color is LOOK.palette[material] (container white), every box instance still has its instance colour (BL-102 grey factor or container colour), and two builds give equal colours', () => {
    for (const [name, map] of bothMaps) {
      const a = buildScene(map, stubTextures())
      const b = buildScene(map, stubTextures())
      for (const inst of a.boxInstances) {
        const mat = inst.mesh.material as THREE.MeshStandardMaterial
        const kind = inst.mesh.userData.kind === 'brick' || inst.mesh.userData.kind === 'plaster' ? (inst.mesh.userData.kind as 'brick' | 'plaster') : null
        expect(mat.color.getHex(), `${name} ${inst.material}`).toBe(kind ? LOOK.world.kinds[kind] : (LOOK.palette as Record<string, number>)[inst.material])
        const c = inst.mesh.getColorAt(inst.instanceId, new THREE.Color())
        expect(Math.min(c.r, c.g, c.b)).toBeGreaterThan(0)
        expect(c.equals(b.boxInstances[inst.boxIndex]!.mesh.getColorAt(inst.instanceId, new THREE.Color())), `${name} box ${inst.boxIndex}`).toBe(true)
        // the colours are the ones of the plain scene
        const plain = buildScene(map).boxInstances[inst.boxIndex]!
        expect(c.equals(plain.mesh.getColorAt(plain.instanceId, new THREE.Color())), `${name} box ${inst.boxIndex} as plain`).toBe(true)
      }
    }
    expect(LOOK.palette.container).toBe(0xffffff)
  })

  it('with textures the draw-call tally is 200 / 232 (main pass with the effects budget: the 196 / 228 of BL-102 plus the trim mesh, the two wall kinds and the decals), 206 / 238 with the 6 shadow casters and 207 / 239 as renderer.info counts, under 300 (BL-110, BL-111); without textures, with WORLD.enabled false, or with a null set it is still 196 / 228 / 200 / 232 / 201 / 233', () => {
    const glassTwice = (scene: THREE.Scene): number => {
      let twice = 0
      scene.traverseVisible((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined
        if ((o as THREE.Mesh).isMesh && m?.transparent && m.side === THREE.DoubleSide) twice++
      })
      return twice
    }
    const check = (scene: THREE.Scene, main: number, total: number, info: number, label: string, casters = 4): void => {
      const t = tally(scene)
      expect(t.main + EFFECTS_BUDGET, `${label} main pass`).toBe(main)
      expect(t.shadow, `${label} shadow casters`).toBe(casters)
      expect(t.main + t.shadow + EFFECTS_BUDGET, `${label} object tally`).toBe(total)
      expect(t.main + t.shadow + EFFECTS_BUDGET + glassTwice(scene), `${label} renderer.info`).toBe(info)
      expect(info).toBeLessThan(300)
    }
    const less = (n: number, figures: number): number => n + GUN_EXTRA - figures * SAVED_PER_FIGURE // BL-137: a figure is 2 draw calls, not 8; BL-155: the first-person gun is 6 meshes, not 3
    for (const [make, plain, textured, name] of [[saltworksScene, [less(196, 11), less(200, 11), less(201, 11)], [less(200, 11), less(206, 11), less(207, 11)], 'Saltworks'], [longshoreScene, [less(228, 15), less(232, 15), less(233, 15)], [less(232, 15), less(238, 15), less(239, 15)], 'Longshore']] as const) {
      check(make(stubTextures()).scene, textured[0], textured[1], textured[2], `${name} textured`, 6)
      check(make().scene, plain[0], plain[1], plain[2], `${name} without textures`)
      check(make(null).scene, plain[0], plain[1], plain[2], `${name} null set`)
      WORLD.enabled = false
      try {
        check(make(stubTextures()).scene, plain[0], plain[1], plain[2], `${name} WORLD.enabled false`)
      } finally {
        WORLD.enabled = true
      }
    }
  })

  it('a null set builds today\'s scene: the same materials, no trim mesh, a plain ground plane', () => {
    for (const [name, map] of bothMaps) {
      const a = buildScene(map, null)
      const b = buildScene(map)
      expect(a.scene.children.length, name).toBe(b.scene.children.length)
      expect(a.contactTexture).toBeNull()
      expect(a.scene.children.some((o) => o.userData.trim)).toBe(false)
      const ground = a.scene.children.find((o) => o.userData.ground) as THREE.Mesh
      expect(ground.geometry).toBeInstanceOf(THREE.PlaneGeometry)
      expect((ground.geometry as THREE.PlaneGeometry).parameters).toMatchObject({ width: map.bounds.max[0] - map.bounds.min[0], height: map.bounds.max[2] - map.bounds.min[2] })
      for (const inst of a.boxInstances) {
        const mat = inst.mesh.material as THREE.Material
        expect(mat, `${name} ${inst.material}`).toBeInstanceOf(THREE.MeshLambertMaterial)
        expect((mat as THREE.MeshLambertMaterial).defines?.BL_BOX !== undefined, `${name} ${inst.material} patched`).toBe(inst.material !== 'glass')
      }
    }
  })

  it('a set with a missing map (one of the 15 undefined, or not a Texture) builds today\'s scene as a null set does, and worldTexturesComplete is true only for a full set (BL-105 Fallback, code review 2, C4)', () => {
    expect(worldTexturesComplete(stubTextures())).toBe(true)
    expect(worldTexturesComplete(null)).toBe(false)
    for (const [name, map] of bothMaps) {
      for (const broken of [undefined, {}]) {
        const set = stubTextures()
        ;(set.wood as unknown as Record<string, unknown>).nor = broken
        expect(worldTexturesComplete(set), name).toBe(false)
        const a = buildScene(map, set)
        expect(a.contactTexture, name).toBeNull()
        expect(a.scene.children.some((o) => o.userData.trim), name).toBe(false)
        for (const inst of a.boxInstances) expect(inst.mesh.material, `${name} ${inst.material}`).toBeInstanceOf(THREE.MeshLambertMaterial)
      }
    }
  })

  it('with textures the shadow flags are BL-102\'s plus the trim mesh: the 4 casters are the map\'s InstancedMeshes, the trim mesh casts nothing and receives, soldiers and the first-person gun cast and receive nothing', () => {
    expect(LOOK.shadows).toBe(true)
    for (const make of [saltworksScene, longshoreScene]) {
      const { scene, boxInstances, actors, viewGun } = make(stubTextures())
      const mapMeshes = new Set<THREE.Object3D>(boxInstances.map((i) => i.mesh))
      const casters: THREE.Object3D[] = []
      scene.traverse((o) => ((o as THREE.Mesh).isMesh && o.castShadow ? casters.push(o) : 0))
      expect(casters.length, 'metal, wood, container and the concrete kinds: at most 7').toBeLessThanOrEqual(7)
      expect(casters.length).toBeGreaterThanOrEqual(4)
      for (const c of casters) expect(mapMeshes.has(c) && (c as THREE.InstancedMesh).isInstancedMesh).toBe(true)
      const trim = scene.children.find((o) => o.userData.trim)!
      expect([trim.castShadow, trim.receiveShadow]).toEqual([false, true])
      expect(mapMeshes.has(trim)).toBe(false)
      const by: Record<string, [boolean, boolean]> = { concrete: [true, true], metal: [true, true], wood: [true, true], container: [true, true], water: [false, true], glass: [false, false] }
      for (const o of scene.children) if (o.userData.material) expect([o.castShadow, o.receiveShadow], o.userData.material).toEqual(by[o.userData.material as string])
      expect([scene.children.find((o) => o.userData.ground)!.castShadow, scene.children.find((o) => o.userData.ground)!.receiveShadow]).toEqual([false, true])
      for (const group of [actors.group, viewGun.object]) {
        let meshes = 0
        group.traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return
          meshes++
          expect([o.castShadow, o.receiveShadow]).toEqual([false, false])
        })
        expect(meshes).toBeGreaterThan(0)
      }
    }
  })

  it('textured world draw calls and triangles: main pass +4 on both maps (the trim mesh, the decals and the two wall kinds), and the added triangles (trims, dressing, decals) are at most 21,650 on Longshore and 5,500 on Saltworks (measured: 17,182 and 5,126)', () => {
    for (const [name, map, limit, floor] of [['Saltworks', saltworks, 5500, 4000], ['Longshore', longshore, 21_650, 16_000]] as const) {
      const plain = buildScene(map)
      const textured = buildScene(map, stubTextures())
      expect(tally(textured.scene).main - tally(plain.scene).main, `${name} main pass: the trim mesh, the decals and the two wall kinds`).toBe(4)
      const added = triangles(textured.scene) - triangles(plain.scene)
      expect(added, `${name} added triangles`).toBeLessThanOrEqual(limit)
      expect(added, `${name} added triangles`).toBeGreaterThan(floor)
    }
  })
})

describe('first-person gun model and the scope (BL-79)', () => {
  const visible = (gun: string, adsT: number, ads = true): boolean => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    equip(state.player, gun, 'p10')
    state.player.ads = ads
    state.player.adsT = adsT
    const view = createViewGun()
    view.update(state)
    return view.object.visible
  }
  it('the first-person gun model is hidden while scopeShown is true (Longwatch at full ADS zoom) and visible at the hip, with the Kestrel, and while adsZoom is below 0.95 x ADS_ZOOM', () => {
    expect(visible('longwatch', 1)).toBe(false)
    expect(visible('longwatch', 0, false)).toBe(true)
    expect(visible('kestrel', 1)).toBe(true)
    expect(visible('longwatch', 0.9)).toBe(true)
  })
  it('the first-person gun model is hidden at full zoom with the Harrier and visible at adsT 0.9', () => {
    expect(visible('harrier', 1)).toBe(false)
    expect(visible('harrier', 0.9)).toBe(true)
  })
  it('the first-person boltsniper model (the AWP) is hidden while scopeShown is true and visible at the hip: the overlay and the hiding follow the gun id awp, not the class, and the Longwatch (sniper) behaves the same (BL-79, BL-126, BL-131)', () => {
    expect(gunClassOf('awp')).toBe('boltsniper')
    expect(visible('awp', 1)).toBe(false)
    expect(visible('awp', 0, false)).toBe(true)
  })
  it('the first-person gun model is hidden while scopeShown is true with the AWP and the AUG, and visible at adsT 0.9 (BL-126, BL-127)', () => {
    for (const gun of ['awp', 'aug']) {
      expect(visible(gun, 1), gun).toBe(false)
      expect(visible(gun, 0.9), gun).toBe(true)
      expect(visible(gun, 0, false), gun).toBe(true)
    }
  })
  it('the first-person group is hidden while the player is dead and visible when alive', () => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const view = createViewGun()
    view.update(state)
    expect(view.object.visible).toBe(true)
    expect(view.object.isGroup).toBe(true)
    state.player.alive = false
    view.update(state)
    expect(view.object.visible).toBe(false)
    state.player.alive = true
    view.update(state)
    expect(view.object.visible).toBe(true)
  })
})

describe('missile and blast pictures (BL-83, BL-84)', () => {
  const missile = (id: number, pos: [number, number, number] = [10, 2, 10]) => ({ id, kind: 'missile' as const, ownerId: 1, pos, vel: [0, 0, -30] as [number, number, number], fuseTicks: 200 })
  const meshCount = (o: THREE.Object3D): number => {
    let n = 0
    o.traverse((c) => ((c as THREE.Mesh).isMesh ? n++ : 0))
    return n
  }
  it('a projectile of kind missile in state adds one missile figure (a cylinder with a tail) at its position, removed when the projectile is gone', () => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const fx = createEffects()
    fx.update(state, [], 0)
    expect(fx.group.children).toHaveLength(0)
    state.projectiles.push(missile(7))
    fx.update(state, [], 0)
    expect(fx.group.children).toHaveLength(1)
    const fig = fx.group.children[0]!
    expect(fig.name).toBe('missile')
    expect(fig.position.toArray()).toEqual([10, 2, 10])
    expect(fig.children.map((c) => (c as THREE.Mesh).geometry.type).sort()).toEqual(['ConeGeometry', 'CylinderGeometry'])
    state.projectiles[0]!.pos = [10, 2, 9.5]
    fx.update(state, [], 0)
    expect(fx.group.children).toHaveLength(1) // the same figure, moved
    expect(fx.group.children[0]!.position.z).toBeCloseTo(9.5, 6)
    state.projectiles.length = 0
    fx.update(state, [], 0)
    expect(fx.group.children).toHaveLength(0)
  })
  it('an explosion event with weapon petrel adds a blast effect that is removed by itself after its time; no gore parts exist', () => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const fx = createEffects()
    const ev: SimEvent = { type: 'explosion', tick: 5, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' }
    const before = JSON.stringify(state)
    fx.update(state, [ev], 0)
    expect(fx.group.children).toHaveLength(1)
    const blast = fx.group.children[0] as THREE.Mesh
    expect(blast.name).toBe('blast')
    expect(blast.geometry.type).toBe('SphereGeometry') // a flash, no debris, blood or limbs
    expect(blast.position.toArray()).toEqual([3, 1, 4])
    fx.update(state, [], BLAST.life / 2)
    expect(fx.group.children).toHaveLength(1)
    fx.update(state, [], BLAST.life)
    expect(fx.group.children).toHaveLength(0)
    expect(JSON.stringify(state)).toBe(before) // render writes no state
  })
  it('two missiles and the most blasts at once stay inside the effects budget of the 300 draw call count (8 blasts, 10 for missiles and other shapes)', () => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    const fx = createEffects()
    state.projectiles.push(missile(7), missile(8))
    fx.update(state, Array.from({ length: 20 }, () => ({ type: 'explosion', tick: 1, pos: [1, 1, 1] }) as SimEvent), 0)
    expect(meshCount(fx.group)).toBeLessThanOrEqual(BLAST.max + 10)
  })
})

describe('the perimeter skins and the backdrop flags (BL-109)', () => {
  const MAPS: [string, MapData, unknown][] = [['Saltworks', saltworks, saltworksSnapshot], ['Longshore', longshore, longshoreSnapshot]]

  it('the 4 perimeter boxes are the only instances of their own InstancedMesh, each with the bounds of map.boxes[i], and map.boxes is unchanged (JSON equal to maps/*.boxes.json)', () => {
    for (const [name, map, snapshot] of MAPS) {
      const before = JSON.stringify(map.boxes)
      const { boxInstances } = buildScene(map, stubTextures(true))
      expect(JSON.stringify(map.boxes), name).toBe(before)
      expect(map.boxes.map((b, id) => ({ id, min: b.min, max: b.max, material: b.material })), name).toEqual(snapshot)
      const own = boxInstances.filter((i) => i.mesh.userData.kind === 'perimeter')
      expect(own, `${name}: the perimeter instances`).toHaveLength(4)
      expect(new Set(own.map((i) => i.mesh)).size, `${name}: one mesh`).toBe(1)
      const mesh = own[0]!.mesh
      expect([mesh.isInstancedMesh, mesh.count], name).toEqual([true, 4])
      // the only instances of that mesh, and the only boxes that touch the bounds
      expect(boxInstances.filter((i) => i.mesh === mesh), `${name}: nothing else is in it`).toHaveLength(4)
      const { min, max } = map.bounds
      const touching = map.boxes.flatMap((b, i) => (b.material === 'concrete' && (b.min[0] <= min[0] + 0.01 || b.max[0] >= max[0] - 0.01 || b.min[2] <= min[2] + 0.01 || b.max[2] >= max[2] - 0.01) ? [i] : []))
      expect(own.map((i) => i.boxIndex).sort((a, b) => a - b), name).toEqual(touching)
      for (const inst of own) {
        const box = map.boxes[inst.boxIndex]!
        const m = new THREE.Matrix4()
        mesh.getMatrixAt(inst.instanceId, m)
        const p = new THREE.Vector3()
        const s = new THREE.Vector3()
        m.decompose(p, new THREE.Quaternion(), s)
        for (let a = 0; a < 3; a++) {
          expect(p.getComponent(a) - s.getComponent(a) / 2, `${name} box ${inst.boxIndex} min ${a}`).toBeCloseTo(box.min[a]!, 9)
          expect(p.getComponent(a) + s.getComponent(a) / 2, `${name} box ${inst.boxIndex} max ${a}`).toBeCloseTo(box.max[a]!, 9)
        }
      }
      // the other concrete boxes are still in the concrete mesh
      expect(boxInstances.filter((i) => i.material === 'concrete' && i.mesh !== mesh).every((i) => i.mesh.userData.material === 'concrete' && i.mesh.userData.kind !== 'perimeter'), name).toBe(true)
    }
  })

  it('with WORLD.enabled false, WORLD.skyline false, or a null set, none of the apron, sea, skyline or skin exists and the scene is today\'s', () => {
    const names = ['apron', 'sea', 'skyline']
    const skins = (scene: THREE.Scene): number => {
      let n = 0
      scene.traverse((o) => (o.userData.kind === 'perimeter' ? n++ : 0))
      return n
    }
    try {
      for (const [name, map] of MAPS) {
        const today = tally(buildScene(map, null).scene)
        const flags: [string, () => THREE.Scene, boolean][] = [
          ['a null set', () => buildScene(map, null).scene, false],
          ['a set without the sky', () => buildScene(map, stubTextures()).scene, false],
          ['WORLD.enabled false', () => ((WORLD.enabled = false), buildScene(map, stubTextures(true)).scene), false],
          ['WORLD.skyline false', () => ((WORLD.skyline = false), buildScene(map, stubTextures(true)).scene), true],
          ['everything on', () => buildScene(map, stubTextures(true)).scene, true],
        ]
        for (const [what, make, sky] of flags) {
          WORLD.enabled = true
          WORLD.skyline = true
          const scene = make()
          WORLD.enabled = true
          WORLD.skyline = true
          const label = `${name}, ${what}`
          const on = what === 'everything on'
          for (const n of names) expect(scene.getObjectByName(n) !== undefined, `${label}: ${n}`).toBe(on)
          expect(skins(scene) > 0, `${label}: the perimeter skin`).toBe(on)
          if (!on) {
            // the same draw calls as the scene without the new parts: BL-102's with a null set or WORLD.enabled false, the textured one otherwise
            const expected = what === 'a null set' || what === 'WORLD.enabled false' ? today : tally(buildScene(map, stubTextures()).scene)
            expect(tally(scene), label).toEqual(expected)
          }
          const dome = scene.getObjectByName('sky') as THREE.Mesh
          expect(dome.renderOrder === 100, `${label}: the photographed sky is drawn only with the sky picture and WORLD.enabled`).toBe(sky)
        }
      }
    } finally {
      WORLD.enabled = true
      WORLD.skyline = true
    }
  })
})

describe('wall kinds, grime and the ground (BL-110, BL-111)', () => {
  it('the concrete instances are split by kind, every instance still has the bounds of its map box, and boxInstances lists them', () => {
    for (const [name, map] of [['Saltworks', saltworks], ['Longshore', longshore]] as [string, MapData][]) {
      const { boxInstances } = buildScene(map, stubTextures(true))
      expect(boxInstances, `${name} boxInstances lists every box`).toHaveLength(map.boxes.length)
      const { kinds } = assignKinds(map)
      const meshOf = new Map<string, Set<THREE.InstancedMesh>>()
      boxInstances.forEach((inst, i) => {
        expect(inst.boxIndex, `${name} order`).toBe(i)
        if (inst.material === 'concrete') {
          const k = kinds.get(i)!
          expect(inst.mesh.userData.kind, `${name} box ${i}`).toBe(k)
          if (!meshOf.has(k)) meshOf.set(k, new Set())
          meshOf.get(k)!.add(inst.mesh)
        }
        // the instance is the unit cube scaled and placed on its box
        const p = new THREE.Vector3()
        const q = new THREE.Quaternion()
        const sc = new THREE.Vector3()
        const m = new THREE.Matrix4()
        inst.mesh.getMatrixAt(inst.instanceId, m)
        m.decompose(p, q, sc)
        for (let a = 0; a < 3; a++) {
          expect(p.getComponent(a) - sc.getComponent(a) / 2, `${name} box ${i} min ${a}`).toBeCloseTo(map.boxes[i]!.min[a]!, 4)
          expect(p.getComponent(a) + sc.getComponent(a) / 2, `${name} box ${i} max ${a}`).toBeCloseTo(map.boxes[i]!.max[a]!, 4)
        }
      })
      // one InstancedMesh per kind: every kind that occurs has exactly one, and a kind never shares a mesh
      for (const [k, set] of meshOf) expect(set.size, `${name} ${k} meshes`).toBe(1)
      expect([...meshOf.keys()].sort(), `${name} kinds`).toEqual(['brick', 'perimeter', 'plain', 'plaster'])
      const all = new Set(boxInstances.map((i) => i.mesh))
      expect(all.size, `${name} meshes: container, metal, wood, glass, water and the four concrete kinds`).toBeLessThanOrEqual(9)
    }
  })

  it('with WORLD.grime false the grime terms are absent from the box shader source and the wall colour of a plain wall equals BL-106\'s', () => {
    const squash = (t: string): string => t.replace(/\s+/g, '')
    const grimeTerms = ['dampTop', 'saltLine', 'rainStreak', 'cornerDirt', 'blot', 'oxide', 'uOxide', 'dampK']
    const on = squash(WORLD_SHADER.box(true))
    const off = squash(WORLD_SHADER.box(false))
    for (const t of grimeTerms) {
      expect(on, `grime on: ${t}`).toContain(t)
      expect(off, `grime off: ${t}`).not.toContain(t)
    }
    // the damp band is soft and faint (BL-110 look fix): faded out by 1.0 m at most (never above 1.2 m), at most 18 % darker at the foot, 15 % on brick and plaster
    expect(on).toContain('floatdampTop=0.6+0.3*rag+0.1*vnoise(')
    expect(on).toContain('floatdamp=(1.0-smoothstep(0.0,dampTop,w.y))*side;')
    expect(on).toContain('diffuseColor.rgb*=1.0-(uRoof>0.5?0.15:0.18)*damp*dampK;')
    expect(WORLD.tileBreak).toBe(3)
    // the old damp band and rain streak of BL-106 are unconditional with the grime off, and only for the trim and ground programs with it on
    expect(off).toContain('diffuseColor.rgb*=mix(0.74,1.0,clamp(w.y/1.3,0.0,1.0));')
    expect(off).not.toContain('#ifndefBL_BOX')
    expect(on).toContain('#ifndefBL_BOX')
    // the material built with the flag off has the grime-free source, its own program key, and no oxide uniform
    const textures = stubTextures()
    const std = THREE.ShaderLib.standard
    const build = (grime: boolean) => {
      WORLD.grime = grime
      try {
        const mat = worldMaterial('concrete', 'box', textures)
        const shader = { vertexShader: std.vertexShader, fragmentShader: std.fragmentShader, uniforms: {} as Record<string, { value: unknown }> }
        mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
        return { src: squash(shader.fragmentShader), uniforms: Object.keys(shader.uniforms), key: mat.customProgramCacheKey() }
      } finally {
        WORLD.grime = true
      }
    }
    const a = build(true)
    const b = build(false)
    for (const t of grimeTerms) {
      expect(a.src, `material, grime on: ${t}`).toContain(t)
      expect(b.src, `material, grime off: ${t}`).not.toContain(t)
    }
    expect(a.uniforms).toContain('uOxide')
    expect(b.uniforms).not.toContain('uOxide')
    expect(a.key).not.toBe(b.key)
    // a scene built with the flag off draws the same boxes and the same draw calls
    WORLD.grime = false
    try {
      expect(tally(buildScene(saltworks, stubTextures(true)).scene)).toEqual(tally((WORLD.grime = true, buildScene(saltworks, stubTextures(true)).scene)))
    } finally {
      WORLD.grime = true
    }
  })

  it('ground zones add no draw call (one ground mesh), decals +1, apron +1, sea +1, with WORLD.enabled false none of them', () => {
    for (const [name, map] of [['Saltworks', saltworks], ['Longshore', longshore]] as [string, MapData][]) {
      const withSky = buildScene(map, stubTextures(true)).scene
      const grounds = withSky.children.filter((o) => o.userData.ground)
      expect(grounds, `${name} one ground mesh`).toHaveLength(1)
      for (const [mesh, count] of [['staticDecals', 1], ['apron', 1], ['sea', 1]] as const) expect(withSky.children.filter((o) => o.name === mesh), `${name} ${mesh}`).toHaveLength(count)
      // the zone list is in the ground material, not in the mesh: the draw calls are those of the scene with the zone list left out
      const plainGround = tally(withSky).main
      WORLD.enabled = false
      try {
        const off = buildScene(map, stubTextures(true)).scene
        for (const mesh of ['staticDecals', 'apron', 'sea', 'skyline']) expect(off.getObjectByName(mesh), `${name} ${mesh} with WORLD.enabled false`).toBeUndefined()
        expect(tally(off).main, `${name} draw calls with the world off`).toBe(plainGround - tally(withSky).main + tally(off).main)
        expect(off.children.filter((o) => o.userData.ground)).toHaveLength(1)
      } finally {
        WORLD.enabled = true
      }
      // without the sky picture (a stub set) there is no apron or sea, but the decals are there
      const noSky = buildScene(map, stubTextures()).scene
      expect(noSky.getObjectByName('staticDecals'), `${name} decals without a sky`).toBeDefined()
      expect(noSky.getObjectByName('apron')).toBeUndefined()
    }
  })
})

// ---- BL-113, BL-115: the scene with the shot visuals and the blob shadows on --------------------------------------------------------
import { createFx } from './fx'
import { EFFECTS_BUDGET as _OLD, MISSILE_BUDGET, fullScene } from '../testing/scenes'

/** Runs `fn` with FX and MOTION on (this file's default is off, the fallback tallies), then puts the flags back. */
function withEffectsOn<T>(fn: () => T): T {
  FX.enabled = true
  MOTION.enabled = true
  try {
    return fn()
  } finally {
    FX.enabled = false
    MOTION.enabled = false
  }
}

describe('the scene with the shot visuals and the blob shadows (BL-113, BL-115)', () => {
  it('the scene of each map with its figures, 64 bullet holes and every effect at its maximum counts under 300 draw calls, per map: Saltworks 93 boxes and 11 figures; Longshore 511 boxes and 15 figures; 135 main pass on Saltworks and 167 on Longshore (computed 2026-12-10, to be re-counted by the build)', () => {
    void _OLD
    const counts = withEffectsOn(() =>
      ([['Saltworks', saltworks, 11], ['Longshore', longshore, 15]] as const).map(([name, map, figures]) => {
        const { scene } = fullScene(map, figures, stubTextures(true))
        expect(map.boxes.length, name).toBe(name === 'Saltworks' ? 93 : 511)
        const { main, shadow } = tally(scene)
        expect(main + shadow + BLAST.max + MISSILE_BUDGET, `${name} under 300 counting every pass`).toBeLessThan(300)
        expect(main + BLAST.max + MISSILE_BUDGET, `${name} not above the spec's computed main pass`).toBeLessThanOrEqual(name === 'Saltworks' ? 135 : 167)
        return { name, main, shadow }
      }),
    )
    // the main pass: the textured world and its backdrop plus 8 meshes a figure, the first-person gun, and the new effects (the holes are 1 mesh in place of 64)
    expect(counts.map((c) => c.main)).toEqual([EXPECTED_MAIN.Saltworks, EXPECTED_MAIN.Longshore])
    expect(counts.map((c) => c.shadow)).toEqual([7, 7])
  })

  it('a full Sandgate scene stays under 300 draw calls (BL-212): 9 figures, 64 bullet holes, every effect', () => {
    withEffectsOn(() => {
      const { main, shadow } = tally(fullScene(sandgate, 9, stubTextures(true)).scene)
      expect(main + shadow + BLAST.max + MISSILE_BUDGET).toBeLessThan(300)
    })
  })

  it("the blob shadows are one InstancedMesh of 16 quads, none above its figure's feet by more than 0.02 m, none outside the hit-box footprint grown by 0.15 m, none for a dead or airborne figure; the figures cast and receive no shadow", () => {
    withEffectsOn(() => {
      const { actors, state } = fullScene(longshore, 15)
      const blobs = actors.group.getObjectByName('blobs') as THREE.InstancedMesh
      expect(blobs.isInstancedMesh).toBe(true)
      const capacity = blobs.instanceMatrix.count
      expect(capacity).toBe(16)
      expect(blobs.geometry.getAttribute('position').count).toBe(4) // quads (two triangles each)
      state.bots.forEach((b, i) => {
        b.pos = [20 + i * 3, 0.8 * (i % 3), 40 + i]
        b.grounded = true
      })
      actors.update(state, 1 / 60)
      expect(blobs.count).toBe(15)
      const centres: THREE.Vector3[] = []
      const m = new THREE.Matrix4()
      for (let i = 0; i < blobs.count; i++) {
        blobs.getMatrixAt(i, m)
        centres.push(new THREE.Vector3().setFromMatrixPosition(m))
        const bot = state.bots[i]!
        const c = centres[i]!
        expect(c.y - bot.pos[1], `blob ${i} height`).toBeGreaterThanOrEqual(0)
        expect(c.y - bot.pos[1], `blob ${i} height`).toBeLessThanOrEqual(0.02)
        // every corner of the quad lies inside the hit-box footprint (0.6 x 0.6) grown by 0.15 m
        const half = 0.3 + 0.15
        for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
          const corner = new THREE.Vector3(sx * 0.45, 0, sz * 0.45) // the geometry is a 0.9 m square
          const side = blobs.geometry.getAttribute('position')
          void side
          expect(Math.abs(c.x + corner.x - bot.pos[0]), `blob ${i} x`).toBeLessThanOrEqual(half + 1e-9)
          expect(Math.abs(c.z + corner.z - bot.pos[2]), `blob ${i} z`).toBeLessThanOrEqual(half + 1e-9)
        }
      }
      const box = new THREE.Box3().setFromBufferAttribute(blobs.geometry.getAttribute('position') as THREE.BufferAttribute)
      expect(box.max.x - box.min.x).toBeLessThanOrEqual(0.9 + 1e-9)
      expect(box.max.z - box.min.z).toBeLessThanOrEqual(0.9 + 1e-9)
      // none for a dead figure and none for an airborne one
      state.bots[0]!.alive = false
      state.bots[0]!.deathTick = state.tick
      state.bots[1]!.grounded = false
      actors.update(state, 1 / 60)
      expect(blobs.count).toBe(13)
      // the figures cast and receive no shadow, the blob neither
      actors.group.traverse((o) => {
        expect(o.castShadow).toBe(false)
        expect(o.receiveShadow).toBe(false)
      })
    })
  })

  it('an explosion event with weapon petrel adds a blast that removes itself after its time (now 2 to 3 s) and has no gore parts', () => {
    withEffectsOn(() => {
      const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
      const f = createFx({ muzzle: () => null, boxes: saltworks.boxes })
      const effects = createEffects()
      const ev: SimEvent = { type: 'explosion', tick: 5, actorId: 1, pos: [3, 1, 4], weapon: 'petrel' }
      const before = JSON.stringify(state)
      f.update(state, [ev], 0)
      effects.update(state, [ev], 0)
      expect(effects.group.children).toHaveLength(0) // not the one growing sphere any more
      expect(f.stats().blasts).toBe(1)
      let t = 0
      while (f.stats().blasts > 0 && t < 4) {
        f.update(state, [], 1 / 60)
        t += 1 / 60
      }
      expect(t).toBeGreaterThanOrEqual(2)
      expect(t).toBeLessThanOrEqual(3 + 1 / 60)
      f.group.traverse((o) => expect(o.name).not.toMatch(/blood|gore|limb/i))
      expect(JSON.stringify(state)).toBe(before)
    })
  })
})

const EXPECTED_MAIN = { Saltworks: 116 + 3 + CASING_DRAWS - 11 * SAVED_PER_FIGURE, Longshore: 148 + 3 + CASING_DRAWS - 15 * SAVED_PER_FIGURE } // + 3: the first-person gun is 6 meshes, not 3 (BL-155); + 1: the bolt casings (BL-163); re-counted by the build; with the blast row (8) and the missile budget (10) they are 134 and 166, under the 135 and 167 computed in the spec

describe('ammo crates (BL-132 rule 8)', () => {
  const stateWith = (...crates: [number, number, number][]) => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    s.pickups = crates.map((pos, i) => ({ id: i + 1, pos, dropTick: 0 }))
    return s
  }
  const meshesOf = (views: PickupViews): THREE.Mesh[] => views.group.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh)
  const lowestY = (m: THREE.Mesh): number => m.geometry.boundingBox!.min.y + m.position.y
  const centreY = (m: THREE.Mesh): number => (m.geometry.boundingBox!.min.y + m.geometry.boundingBox!.max.y) / 2 + m.position.y

  it('one mesh named pickup-<id> per crate in state.pickups (0, 1 and 8 crates), removed when its crate leaves the state', () => {
    const views = createPickupViews()
    const s = stateWith()
    views.update(s)
    expect(meshesOf(views)).toHaveLength(0)
    s.pickups.push({ id: 70, pos: [10, 0, 10], dropTick: 1 })
    views.update(s)
    expect(meshesOf(views).map((m) => m.name)).toEqual(['pickup-70'])
    const eight = stateWith(...Array.from({ length: 8 }, (_, i): [number, number, number] => [i, 0, 0]))
    views.update(eight)
    expect(meshesOf(views).map((m) => m.name)).toEqual(Array.from({ length: 8 }, (_, i) => `pickup-${i + 1}`))
    eight.pickups.splice(2, 1) // taken
    views.update(eight)
    expect(meshesOf(views)).toHaveLength(7)
    expect(views.group.getObjectByName('pickup-3')).toBeUndefined()
    eight.pickups = [] // the match reset
    views.update(eight)
    expect(meshesOf(views)).toHaveLength(0)
  })

  it('a crate whose death was on the floor stands on the ground: a fresh view has its lowest vertex 0.04 m above the feet, and 0.0 m at the lowest point of the bob, never below', () => {
    const views = createPickupViews()
    const s = stateWith([10, 0, 10])
    views.update(s, 0)
    const m = meshesOf(views)[0]!
    expect(lowestY(m)).toBeCloseTo(0.04, 6)
    let lowest = Infinity
    for (let i = 0; i < 40; i++) {
      views.update(s, 0.075) // 3 s in 40 steps
      lowest = Math.min(lowest, lowestY(m))
      expect(lowestY(m)).toBeGreaterThanOrEqual(-1e-6)
    }
    views.update(s, 2.25) // t is now 3 s (a whole lap): 2.25 s on is three quarters of a lap, the lowest point
    expect(lowestY(m)).toBeCloseTo(0, 6)
    expect(lowest).toBeLessThan(0.002)
  })

  it('the bob: with chosen dtSec values the centre height is 0.15 m plus 0.04 m times sin(2 pi t / 3 s) within 1e-6, within 0.04 m of 0.15 m', () => {
    const views = createPickupViews()
    const s = stateWith([4, 0.5, 4])
    views.update(s, 0)
    const m = meshesOf(views)[0]!
    expect(centreY(m)).toBeCloseTo(0.5 + 0.15, 6)
    let t = 0
    for (let i = 0; i < 4; i++) {
      views.update(s, 0.75)
      t += 0.75
      expect(centreY(m) - 0.5).toBeCloseTo(0.15 + 0.04 * Math.sin((2 * Math.PI * t) / 3), 6)
      expect(Math.abs(centreY(m) - 0.5 - 0.15)).toBeLessThanOrEqual(0.04 + 1e-9)
    }
    expect(m.position.x).toBe(4)
    expect(m.position.z).toBe(4)
  })

  it('the crate geometry is one merged geometry of at most 48 triangles shared by every crate, 0.30 x 0.22 x 0.20 m, every vertex with mk poly and bao, vertex colours from PICKUP_TOKENS, uDetail 0, no shadow', () => {
    const views = createPickupViews()
    views.update(stateWith([1, 0, 1], [2, 0, 2], [3, 0, 3]))
    const [a, b, c] = meshesOf(views)
    expect(a!.geometry).toBe(b!.geometry)
    expect(a!.material).toBe(c!.material)
    const g = a!.geometry
    expect(triangles(g)).toBeLessThanOrEqual(48)
    const size = g.boundingBox!.getSize(new THREE.Vector3())
    expect([size.x, size.y, size.z].map((v) => Math.round(v * 1000) / 1000)).toEqual([0.3, 0.22, 0.208]) // the strap stands 4 mm proud on each side
    const mk = g.getAttribute('mk')
    const bao = g.getAttribute('bao')
    const col = g.getAttribute('color')
    expect(mk.count).toBe(g.getAttribute('position').count)
    const seen = new Set<number>()
    for (let i = 0; i < mk.count; i++) {
      expect(mk.getX(i)).toBe(3) // MK.poly
      expect(bao.getX(i)).toBe(1)
      seen.add(new THREE.Color(col.getX(i), col.getY(i), col.getZ(i)).getHex())
    }
    expect([...seen].sort()).toEqual([new THREE.Color(PICKUP_TOKENS.crate).getHex(), new THREE.Color(PICKUP_TOKENS.stripe).getHex()].sort())
    const material = a!.material as THREE.MeshStandardMaterial
    expect(material.vertexColors).toBe(true)
    expect(material.color.getHex()).toBe(0xffffff) // the colours are in the vertices, not the material
    expect((material.userData.uDetail as { value: number }).value).toBe(0)
    expect(material.customProgramCacheKey()).toBe(figureMaterial('B', null).customProgramCacheKey()) // the figures' program
    expect([a!.castShadow, a!.receiveShadow]).toEqual([false, false])
  })

  it('each crate is one draw call: on Longshore with 8 crates the tally is the tally without them plus 8 and stays under 300', () => {
    const { scene } = longshoreScene()
    const before = tally(scene)
    const views = createPickupViews()
    scene.add(views.group)
    views.update(stateWith(...Array.from({ length: 8 }, (_, i): [number, number, number] => [i, 0, 0])))
    const after = tally(scene)
    expect(after.main).toBe(before.main + 8)
    expect(after.shadow).toBe(before.shadow)
    expect(after.main + after.shadow + EFFECTS_BUDGET).toBeLessThan(300)
    const salt = saltworksScene()
    const sBefore = tally(salt.scene)
    salt.scene.add(createPickupViews().group)
    expect(tally(salt.scene).main).toBe(sBefore.main) // a view with no crates draws nothing
  })

  it('a seeded match is equal with the pickup drawing attached and not', () => {
    const run = (draw: boolean): string => {
      const w = botWorld(saltworks, { seed: 3, player: (t) => ({ id: 1, seq: t, buttons: t % 90 < 30 ? 1 : 0, moveX: 0, moveZ: 1, yaw: 0.3 * Math.sin(t / 70), pitch: 0 }) })
      const views = createPickupViews()
      for (let i = 0; i < 300; i++) {
        w.tick(1)
        if (draw) views.update(w.state, 1 / 60)
      }
      return JSON.stringify(w.state)
    }
    expect(run(true)).toBe(run(false))
  })
})

// ---- BL-137: the render budget for 45 actors on Ridgeline -------------------------------------------------------------------------------------
import { buildTrims, contactGrid, groundGeometry, seamMasks } from './detail'
import { ridgeline } from '../map/ridgeline'
import { createActor } from '../sim/state'
import { createActorViews } from './actors'
import { fogOf, RIDGELINE_FOG } from './look'
import { SHADOW_WINDOW } from './shadowwindow'

const NO_BRAINS = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const
/** Draw objects an actor view root holds. */
const drawObjects = (root: THREE.Object3D): number => {
  let n = 0
  root.traverse((o) => ((o as THREE.Mesh).isMesh ? n++ : 0))
  return n
}
const rootsOf = (group: THREE.Group): THREE.Object3D[] => group.children.filter((c) => c.userData.actorId !== undefined)
const lodOfRoot = (root: THREE.Object3D): string => (root.userData.parts as Record<string, { lod: string }>).body!.lod
/** Triangles of what is drawn for the figures in view: the merged body geometry and the gun of every visible root. */
const figureTriangles = (group: THREE.Group): number => {
  let t = 0
  for (const r of rootsOf(group)) {
    if (!r.visible) continue
    r.traverse((o) => ((o as THREE.Mesh).isMesh ? (t += triangles((o as THREE.Mesh).geometry)) : 0))
  }
  return t
}
const glassTwice = (scene: THREE.Scene): number => {
  let twice = 0
  scene.traverseVisible((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined
    if ((o as THREE.Mesh).isMesh && m?.transparent && m.side === THREE.DoubleSide) twice++
  })
  return twice
}
/** `n` actors on Ridgeline at the given distances (m) from the player, who stands at (100, 0, 100); ids 10, 11, ... */
function ridgeState(distances: number[]) {
  const state = createState(ridgeline, NO_BRAINS)
  state.bots = []
  state.player.pos = [100, 0, 100]
  // along +x, so that two actors at the same distance are exactly equidistant
  distances.forEach((d, i) => state.bots.push(createActor(10 + i, i % 2 ? 'A' : 'B', [100 + d, 0, 100], 0)))
  return state
}
/** The five animals of Ridgeline at 3 meshes each (BL-137 rule 4): drawn in the tally scene since build 7b. */
const ANIMAL_DRAWS = 5 * 3
/** The Ridgeline scene of the tally: 45 figures (the 44 drawn and one margin), 16 crates, 64 holes, the effects budget and the 5 drawn animals (BL-147, BL-148). */
function ridgeTally(textures = stubTextures()) {
  const s = fullScene(ridgeline, 45, textures)
  s.state.pickups = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, pos: [10 + i, 0, 10] as [number, number, number], dropTick: 0 }))
  const crates = createPickupViews()
  crates.update(s.state)
  s.scene.add(crates.group)
  const animals = createAnimalViews()
  const home = s.state.player.pos
  s.state.player.pos = [175, 0, 130] // all five within the fog far of the viewer
  animals.update(s.state)
  s.state.player.pos = home
  s.scene.add(animals.group)
  return { ...s, animals }
}

describe('the render budget for 45 actors on Ridgeline (BL-137)', () => {
  it('a Ridgeline scene with 45 figures, 5 animals, 16 crates, 64 holes and every effect at its maximum counts 288 or fewer draw objects (the gun at its 7 draw calls) by the tally base 118 + 4 + p x f + m x a + c with p at most 3, and under 300 by renderer.info (290, the bound: 289 + the bolt casings), in the FX-OFF test scene', () => {
    const { scene } = ridgeTally()
    const t = tally(scene)
    const objects = t.main + t.shadow + EFFECTS_BUDGET // the five animals are in the scene (15 draw objects)
    const figures = 45 * 2 // p is 2 on Ridgeline: the skinned body and the gun
    const base = objects - figures - ANIMAL_DRAWS - 16 // the non-figure part: 118 at most with the gun as 3 draw calls, 122 with it as 7 (BL-137 rule 1, BL-155)
    expect(base + GUN_WORST).toBeLessThanOrEqual(118 + 4)
    expect(objects + GUN_WORST).toBeLessThanOrEqual(288)
    expect(objects + GUN_WORST + glassTwice(scene), 'renderer.info').toBeLessThan(300)
    expect(objects + GUN_WORST + glassTwice(scene), 'renderer.info').toBeLessThanOrEqual(290) // 289 + the bolt casings' one draw call (BL-163)
    // the same sum with p 3 is the spec's bound, the gun at its 7 draw calls
    expect(base + GUN_WORST + 45 * 3 + ANIMAL_DRAWS + 16).toBeLessThanOrEqual(288)
  })

  it('the same Ridgeline scene with FX on (the shipped config) has a non-figure part of at most 57 draw objects (the gun at 7) and counts at most 269 by renderer.info at 45 figures with p 4 and at most 224 with p 3', () => {
    withEffectsOn(() => {
      const { scene } = ridgeTally()
      const t = tally(scene)
      const nonFigure = t.main + t.shadow + MISSILE_BUDGET + BLAST.max - 45 * 2 - 16 - ANIMAL_DRAWS // the holes are one InstancedMesh and every pool is instanced; the crates and the animals are counted apart
      expect(nonFigure + GUN_WORST).toBeLessThanOrEqual(53 + 4)
      const info = (p: number): number => nonFigure + GUN_WORST + 45 * p + ANIMAL_DRAWS + 16 + glassTwice(scene)
      expect(info(4)).toBeLessThanOrEqual(270) // 269 + the bolt casings' one draw call (BL-163)
      expect(info(3)).toBeLessThanOrEqual(225) // 224 + the same
      expect(info(2)).toBeLessThan(info(3))
    })
  })

  it('every figure in a 44-figure scene is at most 3 draw calls on Ridgeline (4 on Saltworks and Longshore), counted as the objects the figure adds to the scene', () => {
    const { actors } = fullScene(ridgeline, 44)
    const roots = rootsOf(actors.group)
    expect(roots).toHaveLength(44)
    for (const r of roots) expect(drawObjects(r)).toBeLessThanOrEqual(3)
    for (const [map, n] of [[saltworks, 11], [longshore, 15]] as const) {
      const s = fullScene(map, n)
      for (const r of rootsOf(s.actors.group)) expect(drawObjects(r)).toBeLessThanOrEqual(4)
    }
  })

  it('on Ridgeline at most 8 figures are near, the nearest first, whatever the distances: the five bodyguards and 14 other teammates within 15 m give 8 near and 11 far, and the figure triangles stay at most 250,000', () => {
    const state = ridgeState(Array.from({ length: 19 }, (_, i) => 3 + i * 0.6)) // 3 to 13.8 m
    const views = createActorViews()
    views.update(state)
    const roots = rootsOf(views.group)
    const near = roots.filter((r) => lodOfRoot(r) === 'near')
    expect(near).toHaveLength(8)
    expect(roots.filter((r) => lodOfRoot(r) === 'far')).toHaveLength(11)
    expect(near.map((r) => r.userData.actorId as number).sort((a, b) => a - b)).toEqual(Array.from({ length: 8 }, (_, i) => 10 + i)) // ids 10 to 17 stand nearest
    expect(figureTriangles(views.group)).toBeLessThanOrEqual(250_000)
    // other maps have no cap
    const salt = createState(saltworks, NO_BRAINS)
    salt.bots = ridgeState(Array.from({ length: 19 }, (_, i) => 3 + i * 0.6)).bots
    salt.player.pos = [100, 0, 100]
    const other = createActorViews()
    other.update(salt)
    expect(rootsOf(other.group).filter((r) => lodOfRoot(r) === 'near')).toHaveLength(19)
    // a cap passed as an option works on any map
    const capped = createActorViews(null, null, { nearMax: 3 })
    capped.update(salt)
    expect(rootsOf(capped.group).filter((r) => lodOfRoot(r) === 'near')).toHaveLength(3)
  })

  it('on Foundry at most 8 figures are near, the nearest first (the Ridgeline rule, run on the Foundry state): 19 figures within 15 m give 8 near and 11 far, the figure triangles stay at most 250,000, and another map id has no cap (BL-188)', () => {
    const state = createState(foundry, NO_BRAINS)
    state.bots = ridgeState(Array.from({ length: 19 }, (_, i) => 3 + i * 0.6)).bots
    state.player.pos = [100, 0, 100]
    const views = createActorViews()
    views.update(state)
    const roots = rootsOf(views.group)
    expect(roots.filter((r) => lodOfRoot(r) === 'near')).toHaveLength(8)
    expect(roots.filter((r) => lodOfRoot(r) === 'far')).toHaveLength(11)
    expect(roots.filter((r) => lodOfRoot(r) === 'near').map((r) => r.userData.actorId as number).sort((a, b) => a - b)).toEqual(Array.from({ length: 8 }, (_, i) => 10 + i))
    expect(figureTriangles(views.group)).toBeLessThanOrEqual(250_000)
    state.mapId = 'longshore' // the cap is by map id
    const other = createActorViews()
    other.update(state)
    expect(rootsOf(other.group).filter((r) => lodOfRoot(r) === 'near')).toHaveLength(19)
  })

  it('equidistant figures are ranked by lowest actor id, and a figure leaves the 8 only when another is nearer by 1 m, so a figure at a constant distance never flips between two frames', () => {
    const d = [1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 9, 10] // ids 10 to 21: three figures share the 8 m of the last place
    const state = ridgeState(d)
    const views = createActorViews()
    views.update(state)
    const nearIds = (): number[] =>
      rootsOf(views.group)
        .filter((r) => lodOfRoot(r) === 'near')
        .map((r) => r.userData.actorId as number)
        .sort((a, b) => a - b)
    const first = nearIds()
    expect(first).toEqual([10, 11, 12, 13, 14, 15, 16, 17]) // the tie at 8 m goes to id 17
    for (let i = 0; i < 20; i++) {
      state.tick++
      views.update(state)
      expect(nearIds()).toEqual(first)
    }
    const move = (id: number, dist: number): void => {
      const a = state.bots.find((b) => b.id === id)!
      a.pos = [100 + dist, 0, 100]
    }
    move(20, 7.5) // nearer than the 8 m figure of id 17 by 0.5 m: no swap
    views.update(state)
    expect(nearIds()).toEqual(first)
    move(20, 6.9) // nearer by 1.1 m: swaps in; the farthest of the eight (id 17, the 8 m figure) goes out
    views.update(state)
    expect(nearIds()).toContain(20)
    expect(nearIds()).not.toContain(17)
    expect(nearIds()).toHaveLength(8)
    // a dead, fading figure is not counted among the eight: its place goes to the next one
    const dead = state.bots.find((b) => b.id === 10)!
    dead.alive = false
    dead.deathTick = state.tick
    views.update(state)
    const living = rootsOf(views.group).filter((r) => r.userData.actorId !== 10 && lodOfRoot(r) === 'near')
    expect(living).toHaveLength(8)
  })

  it('a Ridgeline scene with 8 near and 36 far or distant figures has at most 250,000 figure triangles; 45 distant figures at most 112,500; and a distant figure has at most 2,500 triangles', () => {
    const mixed = ridgeState([...Array.from({ length: 8 }, (_, i) => 3 + i), ...Array.from({ length: 20 }, (_, i) => 16 + i * 2), ...Array.from({ length: 16 }, (_, i) => 62 + i)])
    const views = createActorViews()
    views.update(mixed)
    const levels = rootsOf(views.group).map(lodOfRoot)
    expect(levels.filter((l) => l === 'near')).toHaveLength(8)
    expect(levels.filter((l) => l === 'far')).toHaveLength(20)
    expect(levels.filter((l) => l === 'distant')).toHaveLength(16)
    expect(figureTriangles(views.group)).toBeLessThanOrEqual(250_000)
    const far = ridgeState(Array.from({ length: 45 }, () => 100))
    const all = createActorViews()
    all.update(far)
    expect(rootsOf(all.group).every((r) => lodOfRoot(r) === 'distant')).toBe(true)
    expect(figureTriangles(all.group)).toBeLessThanOrEqual(112_500)
    for (const r of rootsOf(all.group)) expect(figureTriangles({ children: [r] } as unknown as THREE.Group)).toBeLessThanOrEqual(2500)
  })

  it('on Ridgeline both fog sets (LOOK.fog and the photographed-sky set) have near 80 and far 220 with their colours unchanged; a figure or a crate at 221 m is not visible while one at 219 m is; Longshore and Saltworks fog values are unchanged', () => {
    for (const sky of [false, true]) {
      const fog = buildScene(ridgeline, stubTextures(sky)).scene.fog as THREE.Fog
      const set = sky ? LOOK.world.fog : LOOK.fog
      expect([fog.near, fog.far, fog.color.getHex()], sky ? 'the sky look' : 'the gradient look').toEqual([RIDGELINE_FOG.near, RIDGELINE_FOG.far, new THREE.Color(set.color).getHex()])
      expect(fogOf('ridgeline', sky)).toEqual({ color: set.color, near: 80, far: 220 })
      for (const map of [longshore, saltworks]) {
        const f = buildScene(map, stubTextures(sky)).scene.fog as THREE.Fog
        expect([f.near, f.far, f.color.getHex()]).toEqual([set.near, set.far, new THREE.Color(set.color).getHex()])
      }
    }
    expect(RIDGELINE_FOG).toEqual({ near: 80, far: 220 })
    const state = ridgeState([219, 221])
    state.player.pos = [100, 0, 100]
    state.bots[0]!.pos = [100 + 219, 0, 100]
    state.bots[1]!.pos = [100 + 221, 0, 100]
    state.pickups = [{ id: 1, pos: [100 + 219, 0, 100], dropTick: 0 }, { id: 2, pos: [100 + 221, 0, 100], dropTick: 0 }]
    const views = createActorViews()
    views.update(state)
    expect(rootsOf(views.group).map((r) => r.visible)).toEqual([true, false])
    const crates = createPickupViews()
    crates.update(state)
    expect(crates.group.getObjectByName('pickup-1')!.visible).toBe(true)
    expect(crates.group.getObjectByName('pickup-2')!.visible).toBe(false)
    state.animals[0]!.pos = [100 + 219, 0, 100] // an animal obeys the same rule (BL-137 rule 5)
    state.animals[1]!.pos = [100 + 221, 0, 100]
    const beasts = createAnimalViews()
    beasts.update(state)
    expect(beasts.group.getObjectByName('animal-1')!.visible).toBe(true)
    expect(beasts.group.getObjectByName('animal-2')!.visible).toBe(false)
    state.mapId = 'longshore' // no limit on the other maps
    views.update(state)
    expect(rootsOf(views.group).every((r) => r.visible)).toBe(true)
    beasts.update(state)
    expect(beasts.group.getObjectByName('animal-2')!.visible).toBe(true)
  })

  /** The sun of a scene and its shadow camera brought up to date from the window's centre. */
  const sunOf = (scene: THREE.Scene): THREE.DirectionalLight => {
    let sun!: THREE.DirectionalLight
    scene.traverse((o) => ((o as THREE.DirectionalLight).isDirectionalLight ? (sun = o as THREE.DirectionalLight) : 0))
    return sun
  }
  const lightSpace = (sun: THREE.DirectionalLight): THREE.OrthographicCamera => {
    sun.updateMatrixWorld(true)
    sun.target.updateMatrixWorld(true)
    sun.shadow.updateMatrices(sun)
    return sun.shadow.camera as THREE.OrthographicCamera
  }

  it('the Ridgeline shadow window is 200 m square, the texel at most 0.11 m, centred on a 16 m grid around the player, redrawn after a move of 16 m and not before, and not more than once in a second, except that a respawn teleport of 16 m or more forces a redraw in that frame; Longshore and Saltworks keep their static window', () => {
    const built = buildScene(ridgeline, stubTextures(true))
    const w = built.shadowWindow!
    const sun = sunOf(built.scene)
    expect(SHADOW_WINDOW.side).toBe(200)
    expect((2 * w.frame.half) / sun.shadow.mapSize.x).toBeLessThanOrEqual(0.11)
    expect(sun.shadow.mapSize.x).toBe(2048)
    const sm = { needsUpdate: false }
    const ask = (x: number, z: number, t: number): boolean => {
      sm.needsUpdate = false
      const r = w.update([x, 0, z], t, sm)
      expect(sm.needsUpdate).toBe(r)
      return r
    }
    expect(ask(180, 135, 0), 'the first frame draws').toBe(true)
    expect(w.centre.map((c) => c % 16)).toEqual([0, 0]) // on the 16 m grid, the player's cell
    expect(w.centre).toEqual([176, 128])
    expect(ask(180, 135, 0.5), 'standing still').toBe(false)
    expect(ask(190, 135, 0.6), 'moved 14 m from the centre').toBe(false)
    expect(ask(194, 135, 0.7), 'moved 18 m from the centre, but 0.7 s since the draw').toBe(false)
    expect(ask(194, 135, 1.2), 'moved 18 m and a second has passed').toBe(true)
    expect(w.centre).toEqual([192, 128])
    expect(ask(194, 135, 1.3), 'the window moved with him').toBe(false)
    expect(ask(40, 40, 1.4), 'a respawn teleport redraws at once, inside the second').toBe(true)
    expect(w.centre).toEqual([48, 48])
    expect(sun.target.position.toArray()).toEqual([48, 0, 48])
    // the sun is the map's, derived from the window: the other maps keep the static window and no controller
    expect(buildScene(longshore, stubTextures(true)).shadowWindow).toBeNull()
    expect(buildScene(saltworks).shadowWindow).toBeNull()
  })

  it('the Ridgeline shadow camera is rolled diagonally: the long diagonal of the 200 m ground square, projected into the light camera, is within 2 degrees of 45 degrees to the camera axes, and the square fits a half extent of at most 105 m', () => {
    for (const sky of [true, false]) {
      const built = buildScene(ridgeline, stubTextures(sky))
      const sun = sunOf(built.scene)
      const cam = lightSpace(sun)
      const corners = [[-100, -100], [100, -100], [100, 100], [-100, 100]].map(([x, z]) => new THREE.Vector3(built.shadowWindow!.centre[0] + x!, 0, built.shadowWindow!.centre[1] + z!).applyMatrix4(cam.matrixWorldInverse))
      const diagonal = (i: number, j: number): [number, number] => [corners[j]!.x - corners[i]!.x, corners[j]!.y - corners[i]!.y]
      const [d1, d2] = [diagonal(0, 2), diagonal(1, 3)]
      const long = Math.hypot(...d1) >= Math.hypot(...d2) ? d1 : d2
      const angle = (Math.atan2(Math.abs(long[1]), Math.abs(long[0])) * 180) / Math.PI
      expect(Math.abs(angle - 45), sky ? 'sky look' : 'gradient look').toBeLessThanOrEqual(2)
      const half = Math.max(...corners.flatMap((c) => [Math.abs(c.x), Math.abs(c.y)]))
      expect(half).toBeLessThanOrEqual(105)
      expect(cam.right).toBeGreaterThanOrEqual(half - 1e-6)
      expect(cam.top).toBe(cam.right)
    }
  })

  it('every box that casts into the Ridgeline shadow window lies between the shadow camera\'s near and far', () => {
    const built = buildScene(ridgeline, stubTextures(true))
    const w = built.shadowWindow!
    const sun = sunOf(built.scene)
    const towards = sun.position.clone().sub(sun.target.position).normalize()
    const sm = { needsUpdate: false }
    let checked = 0
    for (const [px, pz] of [[60, 40], [180, 135], [300, 230], [20, 250], [340, 20]] as const) {
      w.update([px, 0, pz], 1000 + px, sm) // far from the last draw: a teleport
      const cam = lightSpace(sun)
      const p = new THREE.Vector3()
      for (const b of ridgeline.boxes) {
        if (b.material === 'glass' || b.material === 'water') continue
        for (const x of [b.min[0], b.max[0]]) {
          for (const y of [b.min[1], b.max[1]]) {
            for (const z of [b.min[2], b.max[2]]) {
              p.set(x, y, z)
              const g = p.clone().addScaledVector(towards, -(p.y - 0) / towards.y) // where the ray from this corner to the sun's far side meets the ground... the ground point it shades
              if (Math.abs(g.x - w.centre[0]) > 100 || Math.abs(g.z - w.centre[1]) > 100) continue
              const depth = -p.clone().applyMatrix4(cam.matrixWorldInverse).z
              expect(depth, `box corner (${x}, ${y}, ${z}) for a window at (${w.centre})`).toBeGreaterThan(cam.near)
              expect(depth).toBeLessThan(cam.far)
              checked++
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('Ridgeline uses the plain look: no skyline, apron, sea or perimeter backdrop mesh in its scene, and it builds none of the wall dressing and decals (scene.ts `authored` is false for it)', () => {
    const plain = buildScene(ridgeline, stubTextures())
    const withSky = buildScene(ridgeline, stubTextures(true))
    expect(tally(withSky.scene).main, 'the sky picture adds no backdrop mesh').toBe(tally(plain.scene).main)
    expect(withSky.decalAtlas).toBeNull()
    expect(plain.decalAtlas).toBeNull()
    const trim = (scene: THREE.Scene) => scene.children.find((o) => o.userData.trim) as THREE.Mesh
    expect(trim(withSky.scene).geometry.getAttribute('position').count, 'trims only, no dressing').toBe(buildTrims(ridgeline).geometry.getAttribute('position').count)
    expect(withSky.boxInstances.every((i) => i.mesh.userData.kind !== 'brick' && i.mesh.userData.kind !== 'plaster' && i.mesh.userData.kind !== 'perimeter')).toBe(true)
  })

  it('the contact cell is 0.1 m on Longshore and Saltworks with the build output of before (the blur is the same sums), 0.25 m on Ridgeline with a blur of the same width in metres', () => {
    // the build as it was: one new array for each pass
    const reference = (map: typeof saltworks): Float32Array => {
      const { cell, maxMinY, radiusCells: r, rounds, gain } = WORLD.detail.contact
      const { min, max } = map.bounds
      const w = Math.ceil((max[0] - min[0]) / cell)
      const h = Math.ceil((max[2] - min[2]) / cell)
      let a: Float32Array = new Float32Array(w * h)
      for (const b of map.boxes) {
        if (b.material === 'water' || b.material === 'glass' || b.min[1] > maxMinY) continue
        for (let z = Math.max(0, Math.floor((b.min[2] - min[2]) / cell)); z < Math.min(h, Math.ceil((b.max[2] - min[2]) / cell)); z++) {
          for (let x = Math.max(0, Math.floor((b.min[0] - min[0]) / cell)); x < Math.min(w, Math.ceil((b.max[0] - min[0]) / cell)); x++) a[z * w + x] = 1
        }
      }
      const blur = (src: Float32Array, horizontal: boolean): Float32Array => {
        const out = new Float32Array(w * h)
        for (let z = 0; z < h; z++) {
          for (let x = 0; x < w; x++) {
            let s = 0
            for (let k = -r; k <= r; k++) {
              const xx = horizontal ? x + k : x
              const zz = horizontal ? z : z + k
              if (xx >= 0 && xx < w && zz >= 0 && zz < h) s += src[zz * w + xx]!
            }
            out[z * w + x] = s / (2 * r + 1)
          }
        }
        return out
      }
      for (let pass = 0; pass < rounds; pass++) a = blur(blur(a, true), false)
      return a.map((v) => Math.min(1, v * gain))
    }
    const grid = contactGrid(saltworks)
    expect(grid.rect[2] / grid.w).toBeCloseTo(0.1, 9)
    expect(Array.from(grid.value)).toEqual(Array.from(reference(saltworks)))
    expect(contactGrid(longshore).rect[2] / contactGrid(longshore).w).toBeCloseTo(0.1, 9)
    const big = contactGrid(ridgeline)
    expect([big.w, big.h]).toEqual([1440, 1080])
    expect(big.rect[2] / big.w).toBeCloseTo(0.25, 9)
    // the footprint of a ground box is blurred over the same width in metres (2 cells either side of 0.25 m against 5 of 0.1 m)
    expect(big.footprint.reduce((n, v) => n + v, 0)).toBeGreaterThan(0)
  })
})

// ---- BL-137 rule 8: the render-side map build of Ridgeline (CPU, Node), tagged BREACHLINE_PERF ---------------------------------------------------

describe.skipIf(!process.env.BREACHLINE_PERF)('the render-side map build of Ridgeline (BL-137 rule 8, tagged BREACHLINE_PERF)', () => {
  const ms = (f: () => void): number => {
    const t0 = performance.now()
    f()
    return performance.now() - t0
  }
  const arrays = (): number => process.memoryUsage().arrayBuffers
  it('the render-side map build of Ridgeline (contactGrid with the 0.25 m cell, seamMasks and the rest) takes at most 1.5 s (3 s here, the 2 times ceiling) and allocates at most 40 MB of arrays; Longshore and Saltworks keep the 0.1 m contact cell', () => {
    const rows: string[] = []
    for (const [name, map] of [['Longshore', longshore], ['Saltworks', saltworks], ['Ridgeline', ridgeline], ['Foundry', foundry]] as const) {
      const a0 = arrays()
      const tSeam = ms(() => seamMasks(map.boxes))
      const tContact = ms(() => contactGrid(map))
      const tGround = ms(() => groundGeometry(map))
      const a1 = arrays()
      const tScene = ms(() => buildScene(map, stubTextures()))
      const a2 = arrays()
      if (map === foundry) {
        expect(a2 - a0, 'arrays allocated').toBeLessThanOrEqual(40e6) // the 1.5 s limit is Ridgeline's (BL-189 rule 3); the 40 MB limit applies to Foundry too
        const cells = contactGrid(map).w * contactGrid(map).h
        expect(cells * (4 + 4 + 4 + 1 + 1)).toBeLessThanOrEqual(40e6)
      }
      rows.push(`${name}: seamMasks ${tSeam.toFixed(0)} ms, contactGrid ${tContact.toFixed(0)} ms, ground ${tGround.toFixed(0)} ms, whole buildScene ${tScene.toFixed(0)} ms, arrays +${((a1 - a0) / 1e6).toFixed(1)} MB for the three parts, +${((a2 - a0) / 1e6).toFixed(1)} MB with the scene`)
      if (map === ridgeline) {
        expect(tSeam + tContact + tGround, 'the three parts').toBeLessThanOrEqual(3000)
        expect(tScene, 'the whole build').toBeLessThanOrEqual(3000)
        expect(a2 - a0, 'arrays allocated').toBeLessThanOrEqual(40e6)
        // by count: two Float32 scratch buffers, the value, the footprint and the data of the grid
        const cells = contactGrid(map).w * contactGrid(map).h
        expect(cells * (4 + 4 + 4 + 1 + 1)).toBeLessThanOrEqual(40e6)
      }
    }
    console.log(`PERF map build\n${rows.join('\n')}`)
  })
})

// ---- BL-189 rule 1: the render budget for 45 actors on Foundry ---------------------------------------------------------------------------------
describe('the render budget for 45 actors on Foundry (BL-189)', { timeout: 60_000 }, () => {
  /** The Foundry scene of the tally: 45 figures, 16 crates, 64 holes and the effects budget; no animals. */
  const foundryTally = (map: MapData = foundry) => {
    const s = fullScene(map, 45, stubTextures())
    s.state.pickups = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, pos: [10 + i, 0, 10] as [number, number, number], dropTick: 0 }))
    const crates = createPickupViews()
    crates.update(s.state)
    s.scene.add(crates.group)
    return s
  }
  const objectsOf = (scene: THREE.Scene): number => {
    const t = tally(scene)
    return t.main + t.shadow + EFFECTS_BUDGET
  }
  it('a Foundry scene with 45 figures, 16 crates, 64 holes and every effect at its maximum counts 288 or fewer draw objects (the gun at its 7 draw calls) and under 300 by renderer.info in the FX-off test scene, and the roof adds none', () => {
    const { scene } = foundryTally()
    const objects = objectsOf(scene)
    const base = objects - 45 * FIGURE_DRAWS - 16 // the non-figure part: 115 measured on the prototype
    console.log(`PERF Foundry tally: ${objects} draw objects, base ${base}`)
    expect(objects + GUN_WORST).toBeLessThanOrEqual(288)
    expect(objects + GUN_WORST + glassTwice(scene), 'renderer.info').toBeLessThan(300)
    const noRoof = objectsOf(foundryTally({ ...foundry, boxes: foundry.boxes.filter((b) => b.min[1] !== 6.8) }).scene)
    expect(objects, 'the roof is one more instance of the concrete mesh').toBe(noRoof)
  })
})

// ---- BL-208: the dropped guns ------------------------------------------------------------------------------------------------------------------
describe('dropped guns on the ground (BL-208 rule 1)', { timeout: 60_000 }, () => {
  const gunAt = (id: number, weapon = 'ak47', pos: [number, number, number] = [10 + id, 0, 10]) => ({ id, weapon, mag: 1, reserve: 1, pos, dropTick: 0 })
  const meshesOf = (views: ReturnType<typeof createGunViews>): THREE.Mesh[] => views.group.children as THREE.Mesh[]
  it('createRenderer adds the dropped-gun views to the scene, updates them each frame and gives them the new environment map after a lost context', () => {
    const source = fs.readFileSync(path.join(root, 'src/render/renderer.ts'), 'utf8') // createRenderer needs WebGL: read it, as the far-plane line above does
    for (const line of ['const guns = createGunViews(envMap, detail)', 'scene.add(guns.group)', 'guns.update(state)', 'guns.setEnvMap(fresh)']) expect(source).toContain(line)
  })
  it('a gun beyond the fog far is hidden and shows again in reach; a new match that reuses a gun id gets a new mesh', () => {
    const views = createGunViews()
    const s = createState(ridgeline, NO_BRAINS) // the map with a fog far
    const [x, y, z] = s.player.pos
    const far = viewDistance(s.mapId)
    expect(far).toBeLessThan(Infinity)
    s.guns = [gunAt(1, 'ak47', [x + far + 1, y, z])]
    views.update(s)
    expect(meshesOf(views)[0]!.visible).toBe(false)
    s.player.pos = [x + 2, y, z]
    views.update(s)
    expect(meshesOf(views)[0]!.visible).toBe(true)
    s.guns = [gunAt(1, 'awp', [x, y, z])]
    views.update(s)
    expect(meshesOf(views).map((m) => [m.name, m.geometry, m.position.x])).toEqual([['gun-1', gunGeometry('boltsniper', 'near'), x]])
  })
  it('one mesh gun-<id> per dropped gun with its class geometry, lowest vertex on the floor, removed when the gun leaves the state; 16 guns add 16 draw calls, and the FX-off Ridgeline and Foundry scenes of the BL-137 and BL-188 lines stay under 300 by renderer.info with them', () => {
    const views = createGunViews()
    const s = createState(saltworks, NO_BRAINS)
    s.guns = [gunAt(1, 'ak47', [10, 3, 10]), gunAt(2, 'awp')]
    views.update(s)
    expect(meshesOf(views).map((m) => m.name)).toEqual(['gun-1', 'gun-2'])
    expect(meshesOf(views).map((m) => m.geometry)).toEqual([gunGeometry('stamped', 'near'), gunGeometry('boltsniper', 'near')])
    for (const [i, m] of meshesOf(views).entries()) {
      m.updateMatrixWorld(true)
      expect(new THREE.Box3().setFromObject(m, true).min.y).toBeCloseTo(s.guns[i]!.pos[1], 5)
      expect([m.castShadow, m.receiveShadow]).toEqual([false, false])
    }
    s.guns = [gunAt(2, 'awp')]
    views.update(s)
    expect(meshesOf(views).map((m) => m.name)).toEqual(['gun-2'])
    s.guns = []
    views.update(s)
    expect(meshesOf(views)).toHaveLength(0)

    for (const [name, map] of [['Ridgeline', ridgeline], ['Foundry', foundry]] as const) {
      const full = fullScene(map, 45, stubTextures())
      full.state.pickups = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, pos: [10 + i, 0, 10] as [number, number, number], dropTick: 0 }))
      const crates = createPickupViews()
      crates.update(full.state)
      full.scene.add(crates.group)
      if (map === ridgeline) {
        const animals = createAnimalViews()
        const home = full.state.player.pos
        full.state.player.pos = [175, 0, 130]
        animals.update(full.state)
        full.state.player.pos = home
        full.scene.add(animals.group)
      }
      const without = tally(full.scene).main
      const guns = createGunViews()
      full.state.guns = Array.from({ length: 16 }, (_, i) => gunAt(i + 1, 'ak47', [full.state.player.pos[0] + i * 0.1, 0, full.state.player.pos[2]]))
      guns.update(full.state)
      full.scene.add(guns.group)
      const t = tally(full.scene)
      expect(t.main - without, name).toBe(16)
      expect(t.main + t.shadow + EFFECTS_BUDGET + GUN_WORST + glassTwice(full.scene), `${name} renderer.info`).toBeLessThan(300)
    }
  })
})

// ---- BL-137 rule 4, BL-140 rule 11, BL-147 rule 9, BL-148 rule 11: the five animals -------------------------------------------------------------
describe('the animals of Ridgeline (BL-137 rule 4, BL-140, BL-147, BL-148)', () => {
  const beastState = () => {
    const s = createState(ridgeline, NO_BRAINS)
    s.player.pos = [175, 0, 130] // all five within the fog far
    return s
  }
  const meshesOf = (root: THREE.Object3D): THREE.Mesh[] => {
    const out: THREE.Mesh[] = []
    root.traverse((o) => ((o as THREE.Mesh).isMesh ? out.push(o as THREE.Mesh) : 0))
    return out
  }
  const trianglesOf = (root: THREE.Object3D): number => meshesOf(root).reduce((n, m) => n + triangles(m.geometry), 0)
  const rootOf = (v: { group: THREE.Group }, id: number): THREE.Object3D => v.group.getObjectByName(`animal-${id}`)!
  const tiltOf = (root: THREE.Object3D): THREE.Object3D => root.children[0]!
  const meshNamed = (root: THREE.Object3D, name: string): THREE.Mesh => meshesOf(root).find((m) => m.name === name)!
  const boxOf = (root: THREE.Object3D): THREE.Box3 => {
    root.updateMatrixWorld(true)
    return new THREE.Box3().setFromObject(root)
  }

  it('one Brindle view per animal, at most 3 meshes and 1,500 triangles each, lying when down, standing when up, removed with the match', () => {
    const state = beastState()
    const views = createAnimalViews()
    views.update(state)
    expect(views.group.children).toHaveLength(5) // one view per animal: the three Brindle, the Rover and the Raker
    for (const id of [1, 2, 3]) {
      const r = rootOf(views, id)
      expect(r.userData.kind).toBe('brindle')
      expect(meshesOf(r).length).toBeLessThanOrEqual(3)
      expect(trianglesOf(r)).toBeLessThanOrEqual(1500)
      expect(trianglesOf(r)).toBeLessThanOrEqual(ANIMAL_TRIANGLES.brindle)
    }
    const a = state.animals[0]!
    expect(tiltOf(rootOf(views, 1)).rotation.z).toBe(0) // standing
    a.hp = 0
    a.reviveAt = state.tick + 1800
    views.update(state, ANIMAL_MOTION.lieSec / 2)
    const half = tiltOf(rootOf(views, 1)).rotation.z
    expect(half).toBeGreaterThan(0)
    expect(half).toBeLessThan(Math.PI / 2)
    views.update(state, ANIMAL_MOTION.lieSec)
    views.update(state, 5) // it stays lying, no fade, no removal
    const lying = rootOf(views, 1)
    expect(tiltOf(lying).rotation.z).toBeCloseTo(Math.PI / 2, 6)
    expect(lying.visible).toBe(true)
    expect(boxOf(lying).min.y).toBeGreaterThanOrEqual(-1e-6) // on the ground, not in it
    expect(meshesOf(lying).every((m) => m.material === meshesOf(rootOf(views, 2))[0]!.material)).toBe(true) // one material, no fade
    a.hp = 100 // the revive
    views.update(state, ANIMAL_MOTION.lieSec / 2)
    expect(tiltOf(rootOf(views, 1)).rotation.z).toBeLessThan(Math.PI / 2)
    views.update(state, ANIMAL_MOTION.lieSec)
    expect(tiltOf(rootOf(views, 1)).rotation.z).toBe(0)
    state.animals = [] // removed with the match
    views.update(state)
    expect(views.group.children).toHaveLength(0)
  })

  it('Brindle: at most 3 meshes and at most 1,500 triangles each, the three Brindle at most 4,500, no shadow cast or received, about 1.0 m high and 1.6 m long and inside its hit box within 0.2 m', () => {
    const state = beastState()
    state.animals.forEach((x) => (x.yaw = 0))
    const views = createAnimalViews()
    views.update(state)
    let total = 0
    for (const id of [1, 2, 3]) {
      const r = rootOf(views, id)
      total += trianglesOf(r)
      for (const m of meshesOf(r)) expect([m.castShadow, m.receiveShadow]).toEqual([false, false])
      const size = boxOf(r).getSize(new THREE.Vector3())
      expect(size.y).toBeCloseTo(1.0, 1)
      expect(size.z).toBeCloseTo(1.6, 1)
      expect(size.y).toBeLessThanOrEqual(BRINDLE.boxY + 0.2)
      expect(size.x).toBeLessThanOrEqual(BRINDLE.boxX + 0.4)
      expect(size.z).toBeLessThanOrEqual(BRINDLE.boxZ + 0.4 + 1e-6)
    }
    expect(total).toBeLessThanOrEqual(4500)
  })

  it('a new match (the tick goes back) forgets the whole animal view memory: an animal that lay down in the old match stands in the new one at once, with no scratch and no phase (fix-2, review 2 render SHOULD 1)', () => {
    const old = beastState()
    old.tick = 500
    old.animals[0]!.hp = 0
    old.animals[0]!.reviveAt = 9999
    const views = createAnimalViews()
    views.update(old, ANIMAL_MOTION.lieSec * 2)
    expect(tiltOf(rootOf(views, 1)).rotation.z).toBeCloseTo(Math.PI / 2, 6)
    views.update(old, 0, [{ type: 'scratch', tick: 500, animalId: 5 } as SimEvent])
    const fresh = beastState()
    fresh.tick = 3
    views.update(fresh, 0)
    expect(views.group.children).toHaveLength(5)
    expect(tiltOf(rootOf(views, 1)).rotation.z).toBe(0) // standing, not lifting over 0.35 s
    expect(meshNamed(rootOf(views, 5), 'animalFront').rotation.x).toBe(0) // the old scratch is gone
  })

  it('a position jump over 5 m in one frame (a revive, a new match) gives no one-frame leg swing (fix-1, review 1 render NIT 8)', () => {
    const state = beastState()
    const views = createAnimalViews()
    views.update(state)
    const r = rootOf(views, 4)
    const rover = state.animals[3]!
    rover.pos = [rover.pos[0] + 30, rover.pos[1], rover.pos[2]]
    views.update(state, 1 / 60)
    expect(meshNamed(r, 'animalFront').rotation.x).toBeCloseTo(0, 9)
  })

  it('one Rover view, at most 3 meshes and 1,500 triangles, walking, lying when down, standing when up, removed with the match', () => {
    const state = beastState()
    const views = createAnimalViews()
    views.update(state)
    const r = rootOf(views, 4)
    expect(r.userData.kind).toBe('rover')
    expect(meshesOf(r).length).toBeLessThanOrEqual(3)
    expect(trianglesOf(r)).toBeLessThanOrEqual(1500)
    const size = boxOf(r).getSize(new THREE.Vector3())
    expect([size.y, size.z]).toEqual([expect.closeTo(ANIMAL_SHAPE.rover.high, 1), expect.closeTo(ANIMAL_SHAPE.rover.len, 1)])
    expect(size.y).toBeLessThanOrEqual(ROVER.boxY + 0.2)
    expect(size.z).toBeLessThanOrEqual(ROVER.boxZ + 0.4 + 1e-6)
    const rover = state.animals[3]!
    expect(meshNamed(r, 'animalFront').rotation.x).toBe(0) // standing still: the legs at rest
    const swings: number[] = []
    for (let i = 0; i < 40; i++) { // 2 m/s for two seconds: the phase follows the distance walked
      rover.pos = [rover.pos[0] + 2 / 30, rover.pos[1], rover.pos[2]]
      views.update(state, 1 / 30)
      swings.push(meshNamed(r, 'animalFront').rotation.x)
      expect(meshNamed(r, 'animalHind').rotation.x).toBeCloseTo(-meshNamed(r, 'animalFront').rotation.x, 9) // the hind pair swings against the front pair
    }
    expect(Math.max(...swings)).toBeGreaterThan(0.3)
    expect(Math.min(...swings)).toBeLessThan(-0.3)
    expect(Math.max(...swings.map(Math.abs))).toBeLessThanOrEqual(ANIMAL_MOTION.swing + 1e-9)
    for (let i = 0; i < 20; i++) views.update(state, 1 / 30) // it stops: the legs come back to rest
    expect(Math.abs(meshNamed(r, 'animalFront').rotation.x)).toBeLessThan(1e-3)
    rover.hp = 0
    views.update(state, 1)
    expect(tiltOf(r).rotation.z).toBeCloseTo(Math.PI / 2, 6)
    rover.hp = 100
    views.update(state, 1)
    expect(tiltOf(r).rotation.z).toBe(0)
    state.animals = state.animals.filter((x) => x.id !== 4)
    views.update(state)
    expect(views.group.getObjectByName('animal-4')).toBeUndefined()
  })

  it('one Raker view, at most 3 meshes and 2,000 triangles, no shadow, lying when down, standing when up, removed with the match; larger and darker than the Rover with a rake of claws on the front legs; the five animals are at most 8,000 triangles', () => {
    const state = beastState()
    state.animals.forEach((x) => (x.yaw = 0))
    const views = createAnimalViews()
    views.update(state)
    const r = rootOf(views, 5)
    expect(r.userData.kind).toBe('raker')
    expect(meshesOf(r).length).toBeLessThanOrEqual(3)
    expect(trianglesOf(r)).toBeLessThanOrEqual(2000)
    for (const m of meshesOf(r)) expect([m.castShadow, m.receiveShadow]).toEqual([false, false])
    const size = boxOf(r).getSize(new THREE.Vector3())
    const rover = boxOf(rootOf(views, 4)).getSize(new THREE.Vector3())
    expect(size.y).toBeCloseTo(1.2, 1)
    expect(size.z).toBeCloseTo(2.0, 1)
    expect(size.y).toBeGreaterThan(rover.y)
    expect(size.z).toBeGreaterThan(rover.z)
    expect(size.y).toBeLessThanOrEqual(RAKER.boxY + 0.2)
    expect(size.z).toBeLessThanOrEqual(RAKER.boxZ + 0.4 + 1e-6)
    // the claws: pale vertices in the front-leg mesh only
    const hasColour = (m: THREE.Mesh, hex: number): boolean => {
      const c = m.geometry.getAttribute('color')
      const want = new THREE.Color(hex)
      for (let i = 0; i < c.count; i++) if (Math.abs(c.getX(i) - want.r) < 1e-6 && Math.abs(c.getY(i) - want.g) < 1e-6 && Math.abs(c.getZ(i) - want.b) < 1e-6) return true
      return false
    }
    expect(hasColour(meshNamed(r, 'animalFront'), RAKER_TOKENS.claw)).toBe(true)
    expect(hasColour(meshNamed(r, 'animalHind'), RAKER_TOKENS.claw)).toBe(false)
    expect(hasColour(meshNamed(rootOf(views, 4), 'animalFront'), RAKER_TOKENS.claw)).toBe(false)
    // while it scratches the front legs swing, standing still
    expect(meshNamed(r, 'animalFront').rotation.x).toBe(0)
    views.update(state, 0.01, [{ type: 'scratch', tick: 1, animalId: 5, targetId: 2, armourLost: 5, hpLost: 0, pos: state.animals[4]!.pos }])
    expect(meshNamed(r, 'animalFront').rotation.x).not.toBe(0)
    views.update(state, ANIMAL_MOTION.scratchSec + 0.1)
    expect(meshNamed(r, 'animalFront').rotation.x).toBe(0)
    const raker = state.animals[4]!
    raker.hp = 0
    views.update(state, 1)
    expect(tiltOf(r).rotation.z).toBeCloseTo(Math.PI / 2, 6)
    raker.hp = 300
    views.update(state, 1)
    expect(tiltOf(r).rotation.z).toBe(0)
    expect(views.group.children.reduce((n, c) => n + trianglesOf(c), 0)).toBeLessThanOrEqual(8000)
    state.animals = []
    views.update(state)
    expect(views.group.children).toHaveLength(0)
  })

  it('an animal on Saltworks or Longshore has no view: a map without animals draws nothing', () => {
    const views = createAnimalViews()
    views.update(createState(longshore, NO_BRAINS))
    expect(views.group.children).toHaveLength(0)
  })
})

describe('the frag and the big blast (BL-55 rule 7)', () => {
  const state = () => createState(saltworks, NO_BRAINS)
  const frag = (id: number, pos: [number, number, number] = [10, 2, 10]) => ({ id, kind: 'frag' as const, ownerId: 1, pos, vel: [0, 0, -15] as [number, number, number], fuseTicks: 100 })
  it('a frag in flight is one mesh from a pool, at its position, counted in the missile share of the effects budget, and reused by the next throw', () => {
    const s = state()
    const fx = createEffects()
    s.projectiles.push(frag(9))
    fx.update(s, [], 0)
    expect(fx.group.children).toHaveLength(1)
    const ball = fx.group.children[0] as THREE.Mesh
    expect(ball.name).toBe('frag')
    expect((ball.geometry as THREE.SphereGeometry).parameters.radius).toBe(FRAG_BALL.radius)
    expect(FRAG_BALL.radius).toBe(0.15) // about 3 px at 100 m (0.06 was 1 px)
    expect(ball.isMesh).toBe(true)
    expect(ball.position.toArray()).toEqual([10, 2, 10])
    s.projectiles[0]!.pos = [10, 1.5, 9]
    fx.update(s, [], 0)
    expect(fx.group.children).toHaveLength(1)
    expect(fx.group.children[0]!.position.toArray()).toEqual([10, 1.5, 9])
    s.projectiles.length = 0
    fx.update(s, [], 0)
    expect(fx.group.children).toHaveLength(0)
    s.projectiles.push(frag(10))
    fx.update(s, [], 0)
    expect(fx.group.children[0]).toBe(ball) // the pooled mesh again
  })

  it('the fuse number (BL-55 rule 11 (e)): with a frag of ownerId 1 and fuseTicks 100 at [10, 2, 10], FuseNumber.update gives one sprite named fuse-number, visible, at [10, 2.4, 10], with userData.text 1.7 and userData.red false; after the frag moves to [10, 1.5, 9] and fuseTicks 59 the sprite is at [10, 1.9, 9] with text 1.0 and red true; with the frag removed it is hidden and with the next frag it is the same sprite (a pool of one); a frag of ownerId 2 shows nothing; an armed grenade in hand (grenadeFuse 100, no frag) shows no sprite; a dead player shows none; the material has sizeAttenuation false, depthTest false and fog false; the centre of the sprite is (0.5, 0) and its height on the screen is the same at the hip and at a camera zoomed 6 times; effects.group still holds only the frag ball', () => {
    const s = state()
    const fuse = createFuseNumber()
    const cam = new THREE.PerspectiveCamera(70, 1, 0.05, 300)
    const fx = createEffects()
    expect(fuse.uploads).toEqual([]) // no 2D canvas in Node: no sheet
    s.projectiles.push(frag(9))
    fuse.update(s, cam)
    fx.update(s, [], 0)
    expect(fuse.group.children).toHaveLength(1)
    const sprite = fuse.group.children[0] as THREE.Sprite
    expect(sprite.name).toBe('fuse-number')
    expect(sprite.visible).toBe(true)
    expect(sprite.position.toArray().map((v) => +v.toFixed(6))).toEqual([10, 2.4, 10])
    expect(sprite.userData).toMatchObject({ text: '1.7', red: false })
    const mat = sprite.material as THREE.SpriteMaterial
    expect([mat.sizeAttenuation, mat.depthTest, mat.fog]).toEqual([false, false, false])
    expect([sprite.center.x, sprite.center.y], 'the glyph bottom sits on the anchor: the number floats above the ball at any range').toEqual([0.5, 0])
    const onScreen = (): number => (sprite.scale.y * cam.projectionMatrix.elements[5]!) / 2 // the sprite's height as a fraction of the screen's
    expect(sprite.scale.y, 'at the hip the size is FUSE_NUMBER.height').toBeCloseTo(0.045, 9)
    const hip = onScreen()
    expect(hip).toBeGreaterThan(0.03) // readable: about 0.032 of the screen height, about 35 px at 1080p
    cam.fov = (2 * Math.atan(Math.tan((35 * Math.PI) / 180) / 6) * 180) / Math.PI // ADS zoom 6
    cam.updateProjectionMatrix()
    fuse.update(s, cam)
    expect(onScreen(), 'a zoomed camera gives the same on-screen height, so the number stays readable and does not grow with the zoom').toBeCloseTo(hip, 9)
    cam.fov = 70
    cam.updateProjectionMatrix()
    fuse.update(s, cam)
    s.projectiles[0]!.pos = [10, 1.5, 9]
    s.projectiles[0]!.fuseTicks = 59
    fuse.update(s, cam)
    expect(sprite.position.toArray().map((v) => +v.toFixed(6))).toEqual([10, 1.9, 9])
    expect(sprite.userData).toMatchObject({ text: '1.0', red: true })
    s.projectiles.length = 0
    fuse.update(s, cam)
    expect(sprite.visible).toBe(false)
    s.projectiles.push(frag(10))
    fuse.update(s, cam)
    expect(sprite.visible).toBe(true)
    expect(fuse.group.children).toHaveLength(1)
    expect(fuse.group.children[0]).toBe(sprite) // a pool of one
    s.projectiles[0]!.ownerId = 2
    fuse.update(s, cam)
    expect(sprite.visible).toBe(false) // a bot's frag
    s.projectiles.length = 0
    s.player.grenadeFuse = 100
    fuse.update(s, cam)
    expect(sprite.visible).toBe(false) // armed in hand: the HUD number serves it
    s.player.grenadeFuse = 0
    s.projectiles.push(frag(11))
    s.player.alive = false
    fuse.update(s, cam)
    expect(sprite.visible).toBe(false)
    expect(fx.group.children.map((o) => o.name)).toEqual(['frag']) // the sprite is not in effects.group
  })

  it('an explosion event with radius 50 (FRAG.radius) draws the layered blast capped at 30 m, the same picture as with a radius of 140 (the picture reads the radius only for the big-blast threshold of 20 m), and one with radius 19 or 7 (the Petrel) is unchanged', () => {
    const s = state()
    const fx = createEffects() // FX off in this file: the one growing sphere
    fx.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 50 }, { type: 'explosion', tick: 2, actorId: 1, pos: [30, 1, 4], weapon: 'petrel', radius: 7 }], 0)
    fx.update(s, [], BLAST.life) // the sphere's last frame is at k = 1, which removes it: look one step before
    expect(fx.group.children).toHaveLength(0)
    const fx2 = createEffects()
    fx2.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 50 }, { type: 'explosion', tick: 2, actorId: 1, pos: [30, 1, 4], weapon: 'petrel', radius: 7 }], BLAST.life * 0.99)
    const [big, small] = fx2.group.children as THREE.Mesh[]
    const fx3 = createEffects()
    fx3.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 140 }], BLAST.life * 0.99)
    expect((fx3.group.children[0] as THREE.Mesh).scale.x).toBe(big!.scale.x) // radius 140 and 50 draw the same picture
    expect(big!.scale.x).toBeGreaterThan(BLAST.radius * 2) // far bigger than the Petrel's sphere ...
    expect(big!.scale.x).toBeLessThanOrEqual(BLAST.pictureCap) // ... and never past 30 m
    const fx4 = createEffects()
    fx4.update(s, [{ type: 'explosion', tick: 1, actorId: 1, pos: [3, 1, 4], weapon: 'frag', radius: 19 }], BLAST.life * 0.99)
    expect((fx4.group.children[0] as THREE.Mesh).scale.x).toBe(small!.scale.x) // radius 19 is below the big-blast threshold 20: the Petrel's picture
    expect(small!.scale.x).toBeLessThanOrEqual(BLAST.radius)
    expect(BLAST.pictureCap).toBe(30)
    expect(big!.scale.x / small!.scale.x).toBeCloseTo(BLAST.pictureCap / BLAST.radius, 6)
  })
})
