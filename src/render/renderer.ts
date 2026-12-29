// WebGL glue: draws the scene from the camera pose. Thin on purpose; the logic is in scene.ts, camera.ts and decals.ts.
import * as THREE from 'three'
import type { MapData } from '../map/map'
import type { Settings } from '../settings'
import { adsZoom } from '../sim/selectors'
import type { SimEvent, SimState } from '../sim/state'
import { createActorViews } from './actors'
import { createAnimalViews } from './animals'
import { createCasings, ejectCasing, type Bounce } from './casing'
import { applyCamera, cameraPose, decayKick, fovOf, makeFeel, onKickEvents, type Kick } from './camera'
import { createDecals } from './decals'
import { createEffects } from './effects'
import { applyRendererLook } from './look'
import { createFuseNumber } from './fusenumber'
import { createFx, fitPlayerFlash, FX } from './fx'
import { gunClassOf } from './guns'
import { createFootfall } from './motion'
import { createGunViews, createPickupViews } from './pickups'
import { buildScene, followCamera, precompileScene } from './scene'
import { createSmoke } from './smoke'
import { figureEnvironment } from './surface'
import { createViewGun } from './viewgun'
import { FIGURE_DETAIL, type FigureDetail, figureDetailList, WORLD, type WorldTextures, worldSky, worldTextureList, worldTexturesComplete } from './world'

export interface Renderer {
  canvas: HTMLCanvasElement
  /** Draws one frame. `events` are those since the last frame (bullet holes, camera kick); `dtSeconds` is the frame time. */
  render(state: SimState, events: SimEvent[], dtSeconds: number, watch?: number | null): void
  resize(): void
  /** The first floor contacts of the bolt casings since the last call (BL-163); `main.ts` hands each to the sound. */
  casingBounces(): Bounce[]
  /** The WebGL renderer and the scene, for the browser test (`info.programs`, the shadow map); the game does not use them. */
  three: THREE.WebGLRenderer
  scene: THREE.Scene
}

/**
 * `textures` is the set of BL-105 (`loadWorldTextures`); null or absent, or `WORLD.enabled` false, gives BL-102's look. Its 27 files, the sky, the contact
 * grid and the decal atlas are uploaded once here, before the precompile, and again after a lost context, so no upload and no compile happens during play.
 * `detail` is the set of BL-107's five figure normal maps (`loadFigureDetail`); null or absent, or `FIGURE_DETAIL.enabled` false, draws the figures without bumps.
 */
export function createRenderer(container: HTMLElement, map: MapData, settings: Settings, textures: WorldTextures | null = null, detailSet: FigureDetail | null = null): Renderer {
  const detail = FIGURE_DETAIL.enabled ? detailSet : null
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  applyRendererLook(renderer)
  const sky = worldSky(textures) // BL-108: the sky picture, or null for BL-102's gradient
  const envMap = figureEnvironment(renderer, false, sky) // the sky sheen of the figure and gun materials (BL-104), baked from the same sky shader; scene.environment stays null
  container.appendChild(renderer.domElement)
  const { scene, contactTexture, decalAtlas, shadowWindow } = buildScene(map, textures)
  // 27 world files and the sky, the contact grid, the decal atlas and the 6 figure files (four bump maps and the two wood files; the metal plate, the seventh, is one of the 27 world files, so it is uploaded once)
  const decals = createDecals({ boxes: map.boxes })
  scene.add(decals.group)
  const actors = createActorViews(envMap, detail)
  scene.add(actors.group)
  const pickups = createPickupViews(envMap, detail) // BL-132: the ammo crates, drawn with the figures' material program
  scene.add(pickups.group)
  const guns = createGunViews(envMap, detail) // BL-208: the dropped guns, the figures' material program
  scene.add(guns.group)
  const animals = createAnimalViews(envMap, detail) // BL-137 rule 4: the five animals of Ridgeline, the figures' material program, no new compile
  scene.add(animals.group)
  const fx = createFx({ muzzle: (id, out) => actors.muzzleWorld(id, out), boxes: map.boxes })
  scene.add(fx.group)
  const fuse = createFuseNumber() // BL-55 rule 11 (e): the countdown over the player's own flying grenade, its own group; its one sheet texture is in the upload set
  scene.add(fuse.group)
  const smoke = createSmoke() // BL-201: its one mesh is compiled with the rest, then hidden
  scene.add(smoke.group)
  const casings = createCasings({ boxes: map.boxes, groundY: map.bounds.min[1] }) // BL-163: the brass of the bolt snipers, its own pool; invisible (0 draw calls) until one is thrown
  scene.add(casings.group)
  const uploads = new Set<THREE.Texture>([...(worldTexturesComplete(textures) && WORLD.enabled ? [...worldTextureList(textures), ...(contactTexture ? [contactTexture] : []), ...(decalAtlas ? [decalAtlas] : [])] : []), ...(detail ? figureDetailList(detail) : []), ...actors.uploads, ...decals.uploads, ...fx.uploads, ...fuse.uploads])
  const uploadTextures = (): void => uploads.forEach((t) => renderer.initTexture(t))
  const effects = createEffects()
  scene.add(effects.group)
  const kick: Kick = { pitch: 0 }
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 300)
  const footfall = createFootfall() // the player's own footfall phase, shared by the camera bob and the gun's bob (BL-114, BL-116)
  const feel = makeFeel(settings, footfall)
  const viewGun = createViewGun(envMap, detail, { boxes: map.boxes, settings, footfall })
  // After a restore three.js builds a new shadow map and copies the old flags, but needsUpdate was already false: ask for the one draw again.
  // The environment map lived in a render target of the lost context: build a new one for the figure and gun materials, the first-person gun's too (BL-104).
  let standIns: THREE.Material[] = [] // the precompile's stand-in materials; a restore replaces them
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    applyRendererLook(renderer)
    const fresh = figureEnvironment(renderer, true, sky)
    actors.setEnvMap(fresh)
    pickups.setEnvMap(fresh)
    guns.setEnvMap(fresh)
    animals.setEnvMap(fresh)
    viewGun.setEnvMap(fresh)
    uploadTextures() // the textures lived in the lost context too: upload them before the precompile, so the first live frame uploads nothing
    fuse.group.children.forEach((o) => (o.visible = true)) // the number's program is built here too, as at the first build
    const hidden = smoke.group.children.filter((o) => !o.visible)
    hidden.forEach((o) => (o.visible = true))
    standIns = precompileScene(renderer, scene, camera, fresh, standIns, detail) // new stand-ins with the new map, so no program compiles during play after a restore (BL-104)
    fuse.group.children.forEach((o) => (o.visible = false))
    hidden.forEach((o) => (o.visible = false))
  })
  camera.add(viewGun.object)
  camera.add(fx.playerFlash) // the player's muzzle flash: two crossed additive quads at the gun's muzzle in camera space (BL-113)
  scene.add(camera) // the gun is a child of the camera, so the camera has to be in the scene
  let zoom = 1
  let clock = 0 // seconds of frame time: the shadow window's once-a-second limit
  let rise = 0
  const applyFov = (): void => {
    camera.fov = fovOf(settings.fov, camera.aspect, zoom, feel)
    camera.updateProjectionMatrix()
  }
  const resize = (): void => {
    const w = window.innerWidth
    const h = window.innerHeight
    renderer.setSize(w, h)
    camera.aspect = w / h
    fx.resize(h, renderer.getPixelRatio()) // the blood path counts device pixels (BL-184)
    applyFov()
  }
  resize()
  uploadTextures()
  fx.playerFlash.visible = true // compiled with the rest, then hidden until the first player shot
  standIns = precompileScene(renderer, scene, camera, envMap, [], detail)
  fx.playerFlash.visible = false
  fuse.group.children.forEach((o) => (o.visible = false)) // visible for the precompile only
  smoke.group.children.forEach((o) => (o.visible = false))
  return {
    canvas: renderer.domElement,
    render(state, events, dtSeconds, watch = null) {
      // BL-217: a dead player sees through the watched teammate's eyes, with his gun; nothing of it is written back
      const watched = watch === null ? undefined : state.bots.find((b) => b.id === watch)
      const seen = watched ? { ...state, player: watched } : state
      decals.onEvents(events)
      decals.update(dtSeconds)
      actors.update(state, dtSeconds, events, watched?.id)
      pickups.update(seen, dtSeconds)
      guns.update(state)
      animals.update(state, dtSeconds, events)
      effects.update(state, events, dtSeconds)
      smoke.update(state)
      feel?.update(seen, events, dtSeconds)
      viewGun.update(seen, dtSeconds, events)
      fx.update(state, events, dtSeconds)
      if (FX.enabled) {
        fitPlayerFlash(fx.playerFlash, viewGun.object.visible, adsZoom(seen, seen.player.id))
        viewGun.muzzleCamera(fx.playerFlash.position)
        viewGun.pulse(fx.playerFlash.visible ? 1 : 0)
      }
      onKickEvents(kick, events, seen.player.id, settings.reducedShake)
      decayKick(kick, dtSeconds)
      const z = adsZoom(seen, seen.player.id)
      const r = feel?.fovRiseDeg ?? 0
      if (z !== zoom || r !== rise) {
        zoom = z
        rise = r
        applyFov()
      }
      fuse.update(state, camera) // after applyFov: it rescales with the camera's zoom
      applyCamera(camera, cameraPose(seen.player, kick.pitch, feel ?? undefined))
      followCamera(scene, camera)
      camera.updateMatrixWorld() // applyCamera and followCamera do not; the port of the casing is taken to the world through it (BL-163)
      ejectCasing({ viewGun, camera, casings, state: seen, cls: gunClassOf(seen.player.weapon) })
      casings.update(state, dtSeconds)
      clock += dtSeconds
      shadowWindow?.update(seen.player.pos, clock, renderer.shadowMap) // Ridgeline: the sun's shadow follows the player (BL-137 rule 6)
      renderer.render(scene, camera)
    },
    resize,
    casingBounces: () => casings.drainBounces(),
    three: renderer,
    scene,
  }
}
