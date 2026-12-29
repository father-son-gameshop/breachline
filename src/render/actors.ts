// Soldiers as real-looking figures in plain sand gear with the team colour on two armbands, a chest patch and a back panel (BL-98, BL-103,
// BL-104, BL-88, BL-31, BL-40, BL-137). Reads state only; the swing phase of each figure lives here, not in the sim. Two draw calls per figure: the
// seven body parts (body, armL, armR, thighL, thighR, shinL, shinR) are ONE SkinnedMesh on a skeleton of seven bones (the pivots: upper, shoulders, hips,
// knees; each vertex follows exactly one bone, so the pose is the old rig's), and the gun is a mesh of its own (its geometry is swapped per class and level).
// ONE patched standard material per figure (surface.ts) so the death fade (BL-40) works. Each part has a near geometry (soldier.ts, the round-3 soldier) and a
// far one (farfigure.ts, today's, BL-103), merged once per team and level; a figure swaps between them by its distance from the player (near, far, distant).
// A dead soldier falls over and fades out; no blood, no pieces. Drawing only: the hit box and zones are the sim's.
import * as THREE from 'three'
import type { Vec3 } from '../map/map'
import { bodyAlpha, fallProgress } from '../sim/selectors'
import type { Actor, SimEvent, SimState, Team } from '../sim/state'
import { TICK_RATE } from '../sim/tuning'
import { farArm, farBody, farShin, farThigh } from './farfigure'
import { makeBlobTexture } from './gentex'
import { merge } from './geo'
import { GUN_LENGTH, type GunLod, gunClassOf, gunGeometry } from './guns'
import { viewDistance } from './look'
import { approach, MOTION, smooth, stride } from './motion'
import { nearArm, nearBody, nearShin, nearThigh } from './soldier'
import { detailUniform, figureMaterial } from './surface'
import { GUN_MOUNT, NEUTRAL_TOKENS, TEAM_TOKENS } from './tokens'
import type { FigureDetail } from './world'

export { GUN_MOUNT, NEUTRAL_TOKENS, TEAM_TOKENS }

export type Pose = 'idle' | 'walk' | 'sprint' | 'crouch' | 'dead'
/** Level of detail (BL-103, BL-137): near below 14.5 m, far up to 60 m, distant beyond (the distant figure is the far geometry: 2,100 triangles, under its 2,500). */
export type Lod = 'near' | 'far' | 'distant'
const gunLodOf = (l: Lod): GunLod => (l === 'near' ? 'near' : 'far')

const WALK_SPEED = 0.5 // m/s from which a figure walks
const HIP = 0.9 // hip height standing; the upper body pivots here
const THIGH = 0.44 // hip to knee
const SHOULDER_X = 0.165
const SHOULDER_Y = 1.47
const HIP_X = 0.09

/** Switch distances of the far version (BL-103): near below 14.5 m, far above 15.5 m, a new figure near at 15 m or less. */
const LOD_NEAR_BELOW = 14.5
const LOD_FAR_ABOVE = 15.5
const LOD_START = 15
/** Distant level (BL-137 rule 3): beyond 61 m, back to far below 60 m. */
const LOD_DISTANT_ABOVE = 61
const LOD_DISTANT_BELOW = 60
/** The near cap (BL-137 rule 3): at most this many figures are near at a time on Ridgeline; a figure leaves the set only when another is nearer by this much (m). */
const NEAR_MAX = 8
/** The maps that cap the near figures: the two 45-actor maps (BL-137 rule 3, BL-188). */
const NEAR_CAP_MAPS: readonly string[] = ['ridgeline', 'foundry']
const NEAR_SWAP = 1

const CROUCH_DROP = 0.45 // rig lowered, hip at y 0.45
const CROUCH_BACK = 0.2 // the crouched figure sits back
const CROUCH_LEAN = 0.58 // upper body leans forward, towards -z (rad); a positive x rotation would tip it backwards
const CROUCH_HUNCH = 0.07 // the leaning upper body sits this much further back
const CROUCH_THIGH = (62 * Math.PI) / 180 // each thigh turns forward from the vertical
const CROUCH_KNEE = (120 * Math.PI) / 180 // knee bend: the shin is 58 degrees back from the vertical
const WALK = { thigh: 0.61, back: 0.7 } // thigh swing and the back-swinging knee bend (rad)
const SPRINT = { thigh: 0.87, back: 1.22, lean: 0.17 }
const KNEE_FRONT = { base: 0.09, gain: 0.17 } // forward knee bend 0.09 + 0.17 s

/**
 * BL-115 (all proposed numbers): the weapon pivot at the chest, the gait extras, the hit flinch and the blob shadow. `lowReady`: the pivot pitched down from
 * the shoulder pose; `shoulderSec`: how long after a shot the gun stays at the shoulder; `ease`: each change takes this long; `reload`: lowered (m) and
 * pitched down (rad); `sprint`: yawed across the chest and pitched down; `bounce` (m) at walking and sprint speed; `lean` (rad) at sprint speed;
 * `flinch`: rad and seconds; `blob`: side (m), alpha, count and lift.
 */
export const AIM = {
  lowReady: 0.35,
  shoulderSec: 1.0,
  ease: 0.15,
  reload: { drop: 0.1, pitch: 0.5 },
  sprint: { yaw: 0.6, pitch: 0.5 },
  bounce: { walk: 0.005, sprint: 0.01 },
  lean: 0.17,
  flinch: { rad: 0.1, sec: 0.1 },
  kick: { back: 0.04, rate: 25 },
  blob: { side: 0.9, alpha: 0.45, count: 16, lift: 0.01 },
} as const
const PIVOT_Y = SHOULDER_Y - HIP // the chest, in the upper group
const _m = new THREE.Matrix4()
const _e = new THREE.Euler()
const _p = new THREE.Vector3()
const _axis = new THREE.Vector3()

/** The pose name is a pure function of the actor (BL-88, BL-98): first match wins. */
export function actorPose(a: Actor): Pose {
  if (!a.alive) return 'dead'
  if (a.stance === 'crouch' || a.stance === 'slide') return 'crouch'
  const fast = Math.hypot(a.vel[0], a.vel[2]) >= WALK_SPEED
  if (fast && a.sprinting) return 'sprint'
  return fast ? 'walk' : 'idle'
}

// ---- geometry, built once per team (or side) and level of detail and shared by every figure ---------------------------------------

const cached = <K, V>(m: Map<K, V>, k: K, make: () => V): V => m.get(k) ?? (m.set(k, make()), m.get(k)!)
const bodies = new Map<string, THREE.BufferGeometry>()
const arms = new Map<string, THREE.BufferGeometry>()
const thighs = new Map<string, THREE.BufferGeometry>()
const shins = new Map<string, THREE.BufferGeometry>()
type Level = 'near' | 'far'
const geo = {
  body: (t: Team, l: Level) => cached(bodies, `${t}${l}`, () => (l === 'near' ? nearBody(t) : farBody(t))),
  arm: (t: Team, sx: 1 | -1, l: Level) => cached(arms, `${t}${sx}${l}`, () => (l === 'near' ? nearArm(t, sx) : farArm(t, sx))),
  thigh: (sx: 1 | -1, l: Level) => cached(thighs, `${sx}${l}`, () => (l === 'near' ? nearThigh(sx) : farThigh(sx))),
  // left and right shins are separate cached copies (BL-98 asks for them): the near ones are built mirrored by their vertices, the far ones are one shape
  shin: (sx: 1 | -1, l: Level) => cached(shins, `${sx}${l}`, () => (l === 'near' ? nearShin(sx) : farShin())),
}

type BodyPartName = 'body' | 'armL' | 'armR' | 'thighL' | 'thighR' | 'shinL' | 'shinR'
const BODY_PARTS: BodyPartName[] = ['body', 'armL', 'armR', 'thighL', 'thighR', 'shinL', 'shinR']
/**
 * The rig at rest (BL-137 rule 2): the skeleton bone that carries each part, the rest position of that bone's pivot in figure coordinates (feet at the
 * origin, `pivot`), and the offset that moves the part's own geometry (built about its pivot, except the body, which is built in figure coordinates)
 * into figure coordinates inside the merged geometry (`offset`).
 */
const RIG: Record<BodyPartName, { bone: number; pivot: [number, number, number]; offset: [number, number, number] }> = {
  body: { bone: 0, pivot: [0, HIP, 0], offset: [0, 0, 0] },
  armL: { bone: 1, pivot: [-SHOULDER_X, SHOULDER_Y, 0], offset: [-SHOULDER_X, SHOULDER_Y, 0] },
  armR: { bone: 2, pivot: [SHOULDER_X, SHOULDER_Y, 0], offset: [SHOULDER_X, SHOULDER_Y, 0] },
  thighL: { bone: 3, pivot: [-HIP_X, HIP, 0], offset: [-HIP_X, HIP, 0] },
  thighR: { bone: 4, pivot: [HIP_X, HIP, 0], offset: [HIP_X, HIP, 0] },
  shinL: { bone: 5, pivot: [-HIP_X, HIP - THIGH, 0], offset: [-HIP_X, HIP - THIGH, 0] },
  shinR: { bone: 6, pivot: [HIP_X, HIP - THIGH, 0], offset: [HIP_X, HIP - THIGH, 0] },
}

/** The seven body parts of a team at a level as ONE geometry in figure coordinates, skinned rigidly to the bones of `RIG`, with the vertex range of each part. */
interface Merged {
  geometry: THREE.BufferGeometry
  ranges: Record<BodyPartName, { first: number; count: number }>
}
const merged = new Map<string, Merged>()
function figureGeometry(team: Team, l: Level): Merged {
  return cached(merged, `${team}${l}`, () => {
    const source: Record<BodyPartName, THREE.BufferGeometry> = {
      body: geo.body(team, l),
      armL: geo.arm(team, -1, l),
      armR: geo.arm(team, 1, l),
      thighL: geo.thigh(-1, l),
      thighR: geo.thigh(1, l),
      shinL: geo.shin(-1, l),
      shinR: geo.shin(1, l),
    }
    const ranges = {} as Merged['ranges']
    let first = 0
    const list = BODY_PARTS.map((name) => {
      const g = source[name].clone().translate(...RIG[name].offset)
      const count = g.getAttribute('position').count
      const index = new Uint16Array(count * 4)
      const weight = new Float32Array(count * 4)
      for (let i = 0; i < count; i++) {
        index[i * 4] = RIG[name].bone
        weight[i * 4] = 1
      }
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
      const shift = new Float32Array(count * 3) // the part's own local coordinates for the surface patterns: position - offset (surface.ts `blShift`)
      for (let i = 0; i < count; i++) shift.set([-RIG[name].offset[0], -RIG[name].offset[1], -RIG[name].offset[2]], i * 3)
      g.setAttribute('blShift', new THREE.Float32BufferAttribute(shift, 3))
      ranges[name] = { first, count }
      first += count
      return g
    })
    return { geometry: merge(list), ranges }
  })
}

// ---- views ---------------------------------------------------------------------------------------------------------------

export type PartName = BodyPartName | 'gun'

/**
 * `userData.parts` of a figure root (BL-137 rule 2): for each of the eight part names the vertex range in the geometry that holds it (the merged body
 * geometry for the seven body parts, the gun geometry for `gun`), the rest position of its pivot in figure coordinates, the offset its vertices carry in the merged
 * geometry (a part's own coordinates are the merged ones minus `offset`) and its level of detail.
 */
export interface PartInfo {
  first: number
  count: number
  pivot: THREE.Vector3
  offset: THREE.Vector3
  lod: Lod
}

interface View {
  root: THREE.Group // position and yaw; `userData.parts` is the table above
  tilt: THREE.Group // falls over around the feet
  rig: THREE.Group // crouch: lowered and set back
  upper: THREE.Bone // everything above the hip: leans
  hip: [THREE.Bone, THREE.Bone] // left, right
  knee: [THREE.Bone, THREE.Bone]
  shoulder: [THREE.Bone, THREE.Bone]
  body: THREE.SkinnedMesh // the seven body parts, one draw call
  gun: THREE.Mesh // the gun, one draw call
  parts: Record<PartName, PartInfo>
  pivot: THREE.Group // BL-115 S1: the arms and the gun move rigidly under it (a matrix about the chest; the identity is today's pose)
  mem: { low: number; reload: number; sprint: number; flinch: number; flinchSign: number; fall: number | null }
  material: THREE.MeshStandardMaterial
  detail: FigureDetail | null
  team: Team
  lod: Lod
  wasAlive: boolean
}

export interface ActorViews {
  group: THREE.Group
  /** Advances each figure's swing phase by `dtSec` (default 0) and poses every figure from `state`. */
  update(state: SimState, dtSec?: number, events?: SimEvent[], hide?: number | null): void
  /** Swing phase of an actor in cycles (0 for an actor never seen walking). */
  swingPhase(id: number): number
  /** The weapon pivot of an actor's figure (BL-115 S1), or undefined for an actor never seen. */
  weaponPivot(id: number): THREE.Group | undefined
  /** The generated textures the figures need uploaded before the precompile (the blob shadow's, BL-115 S7); none with MOTION off. */
  uploads: THREE.Texture[]
  /** The muzzle of an actor's gun in the world (BL-113): the gun's `localToWorld((0, 0, -GUN_LENGTH[class]))`; null for an actor never seen. */
  muzzleWorld(id: number, out: THREE.Vector3): THREE.Vector3 | null
  /** Puts a new environment map on every figure material (after a lost WebGL context, BL-104). */
  setEnvMap(envMap: THREE.Texture | null): void
}

/** The merged geometry of the seven body parts at a level of detail, and the parts table; the gun is set every update. */
function setLod(v: View, lod: Lod): void {
  v.lod = lod
  const m = figureGeometry(v.team, lod === 'near' ? 'near' : 'far') // the distant figure is the far geometry
  v.body.geometry = m.geometry
  for (const name of BODY_PARTS) Object.assign(v.parts[name], m.ranges[name], { lod })
  v.parts.gun.lod = lod
  v.gun.userData.lod = lod
  detailUniform(v.material).value = lod === 'near' && v.detail !== null ? 1 : 0 // the detail normals are drawn on near figures only (BL-107)
}

function create(id: number, team: Team, lod: Lod, envMap: THREE.Texture | null, detail: FigureDetail | null): View {
  const material = figureMaterial(team, envMap, detail)
  const bone =(name: string, x: number, y: number, z = 0): THREE.Bone => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(x, y, z)
    return b
  }
  const gun = new THREE.Mesh(new THREE.BufferGeometry(), material)
  gun.name = 'gun'
  gun.rotation.order = 'YXZ'
  const shoulder: View['shoulder'] = [bone('shoulderL', -SHOULDER_X, SHOULDER_Y - HIP), bone('shoulderR', SHOULDER_X, SHOULDER_Y - HIP)]
  // the weapon pivot (BL-115 S1): the shoulders and the gun are its children with their old local positions; its matrix is set about the chest each update
  const weapon = new THREE.Group()
  weapon.name = 'weaponPivot'
  weapon.matrixAutoUpdate = false
  weapon.add(...shoulder, gun)
  // the upper group's origin is the hip; the body geometry is in figure coordinates, so it is skinned to this bone at its rest position
  const upper = bone('upper', 0, HIP)
  upper.add(weapon)
  const hip: View['hip'] = [bone('hipL', -HIP_X, HIP), bone('hipR', HIP_X, HIP)]
  for (const h of hip) h.rotation.order = 'YXZ' // the strafe turn (S2) is outside the swing
  const knee: View['knee'] = [bone('kneeL', 0, -THIGH), bone('kneeR', 0, -THIGH)]
  hip[0].add(knee[0])
  hip[1].add(knee[1])
  const rig = new THREE.Group()
  rig.name = 'rig'
  rig.add(upper, ...hip)
  const tilt = new THREE.Group()
  tilt.name = 'tilt'
  tilt.add(rig)
  const root = new THREE.Group()
  root.add(tilt)
  root.userData.actorId = id
  tilt.rotation.order = 'YXZ'
  // the one skinned mesh of the seven body parts; bound at the rest pose with the root at the origin, so the bone inverses are the rest matrices
  const body = new THREE.SkinnedMesh(new THREE.BufferGeometry(), material)
  body.name = 'figureBody'
  // a fixed sphere (centre at the hip, 2.1 m) holds the figure standing, crouched, falling and with the gun out; the skinned bounds would be taken from the first pose
  body.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HIP, 0), 2.1)
  root.add(body)
  root.updateMatrixWorld(true)
  body.bind(new THREE.Skeleton([upper, shoulder[0], shoulder[1], hip[0], hip[1], knee[0], knee[1]]), body.matrixWorld)
  const parts = {} as Record<PartName, PartInfo>
  for (const name of BODY_PARTS) parts[name] = { first: 0, count: 0, pivot: new THREE.Vector3(...RIG[name].pivot), offset: new THREE.Vector3(...RIG[name].offset), lod }
  parts.gun = { first: 0, count: 0, pivot: new THREE.Vector3(), offset: new THREE.Vector3(), lod }
  root.userData.parts = parts
  const v: View = { root, tilt, rig, upper, hip, knee, shoulder, body, gun, parts, pivot: weapon, mem: { low: 0, reload: 0, sprint: 0, flinch: 0, flinchSign: 1, fall: null }, material, detail, team, lod, wasAlive: true }
  setLod(v, lod)
  return v
}

/** Knee bend (rad, never below 0) of a leg whose swing sine is `s`: a small bend while it is forward, a big one while it is back. */
function kneeBend(s: number, back: number): number {
  return s >= 0 ? KNEE_FRONT.base + KNEE_FRONT.gain * s : back * -s
}

/** The blob shadow (S7): one InstancedMesh of 16 flat quads, a 32 x 32 radial R8 texture as alpha, no depth write, a polygon offset; compact, never stretched. */
function createBlobs(): THREE.InstancedMesh {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: { tBlob: { value: makeBlobTexture() }, uAlpha: { value: AIM.blob.alpha } },
    vertexShader: 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler2D tBlob;\nuniform float uAlpha;\nvarying vec2 vUv;\nvoid main() { gl_FragColor = vec4(0.0, 0.0, 0.0, texture2D(tBlob, vUv).r * uAlpha); }',
  })
  const geometry = new THREE.PlaneGeometry(AIM.blob.side, AIM.blob.side)
  geometry.rotateX(-Math.PI / 2) // flat, facing up
  const mesh = new THREE.InstancedMesh(geometry, material, AIM.blob.count)
  mesh.name = 'blobs'
  mesh.count = 0
  mesh.frustumCulled = false
  mesh.renderOrder = 2
  return mesh
}

/** True when the direction to a point is within 90 degrees of the figure's facing: a frontal hit (BL-115 S5, S6). */
const isFrontal = (a: Actor, from: Vec3): boolean => (from[0] - a.pos[0]) * -Math.sin(a.yaw) + (from[2] - a.pos[2]) * -Math.cos(a.yaw) > 0

/** The swing legs' yaw and sign for a move direction (S2): the legs turn toward the velocity, up to 90 degrees; backing up reverses the swing. */
function legTurn(a: Actor): { yaw: number; sign: 1 | -1 } {
  let rel = Math.atan2(-a.vel[0], -a.vel[2]) - a.yaw
  rel = Math.atan2(Math.sin(rel), Math.cos(rel))
  return Math.abs(rel) > Math.PI / 2 ? { yaw: rel - Math.sign(rel) * Math.PI, sign: -1 } : { yaw: rel, sign: 1 }
}

/**
 * The level of detail of every actor and the figures that get a blob shadow, for this frame (BL-103, BL-137 rule 3, BL-134 rule 7). All distances are 3D, from
 * `state.player.pos` (the feet point). A living figure that was dead picks its level fresh (near within 15 m); a living one keeps its level between 14.5 and 15.5 m;
 * beyond 61 m it is distant and returns to far below 60 m; a dead figure keeps the level it died with. At most `nearMax` figures are near, nearest first (ties by
 * lowest actor id); a figure inside the set leaves it only when another is nearer than it by 1 m, and a figure outside enters a free place at once or
 * swaps with the farthest member when it is nearer by 1 m. Dead figures are not counted. The blob shadows go to the `AIM.blob.count` nearest living grounded figures.
 */
function rank(state: SimState, views: Map<number, View>, nearMax: number, wantBlobs: boolean, far: number, eye: Vec3): { levels: Map<number, Lod>; blobIds: Set<number>; dist: Map<number, number> } {
  const dist = new Map<number, number>()
  const levels = new Map<number, Lod>()
  const near: Actor[] = []
  for (const a of state.bots) {
    const d = Math.hypot(a.pos[0] - eye[0], a.pos[1] - eye[1], a.pos[2] - eye[2])
    dist.set(a.id, d)
    const v = views.get(a.id)
    const prev: Lod | null = v && v.wasAlive ? v.lod : null // null: pick fresh by the start rule
    if (v && !a.alive) {
      levels.set(a.id, v.lod)
      continue
    }
    let level: Lod
    if (d > LOD_DISTANT_ABOVE || (prev === 'distant' && d >= LOD_DISTANT_BELOW)) level = 'distant'
    else if (prev === null) level = d <= LOD_START ? 'near' : 'far'
    else level = d > LOD_FAR_ABOVE ? 'far' : d < LOD_NEAR_BELOW ? 'near' : prev === 'near' ? 'near' : 'far'
    levels.set(a.id, level)
    if (level === 'near') near.push(a)
  }
  const order = (x: Actor, y: Actor): number => dist.get(x.id)! - dist.get(y.id)! || x.id - y.id
  if (near.length > nearMax) {
    const was = (a: Actor): boolean => views.get(a.id)?.wasAlive === true && views.get(a.id)?.lod === 'near'
    const inside = near.filter(was).sort(order)
    const outside = near.filter((a) => !was(a)).sort(order)
    while (inside.length > nearMax) outside.push(inside.pop()!)
    outside.sort(order)
    while (inside.length < nearMax && outside.length > 0) inside.push(outside.shift()!)
    inside.sort(order)
    while (outside.length > 0 && dist.get(inside[inside.length - 1]!.id)! - dist.get(outside[0]!.id)! >= NEAR_SWAP) {
      outside.push(inside.pop()!)
      inside.push(outside.shift()!)
      inside.sort(order)
      outside.sort(order)
    }
    for (const a of outside) levels.set(a.id, 'far') // within 14.5 m, but not among the nearest
  }
  const blobIds = new Set<number>()
  if (wantBlobs) for (const a of state.bots.filter((x) => x.alive && x.grounded && dist.get(x.id)! <= far).sort(order).slice(0, AIM.blob.count)) blobIds.add(a.id)
  return { levels, blobIds, dist }
}

/**
 * `options.nearMax` is the cap on near figures (BL-137 rule 3); without it the cap is on exactly when `state.mapId` is one of the 45-actor maps, 'ridgeline' or 'foundry' (8), and off on every other map.
 * `options.nearMax: Infinity` switches it off whatever the map.
 */
export function createActorViews(envMap: THREE.Texture | null = null, detail: FigureDetail | null = null, options: { nearMax?: number } = {}): ActorViews {
  const group = new THREE.Group()
  const views = new Map<number, View>()
  const phases = new Map<number, number>()
  const blobs = MOTION.enabled ? createBlobs() : null
  if (blobs) group.add(blobs)
  let env = envMap

  return {
    group,
    swingPhase: (id) => phases.get(id) ?? 0,
    weaponPivot: (id) => views.get(id)?.pivot,
    uploads: blobs ? [(blobs.material as THREE.ShaderMaterial).uniforms.tBlob!.value as THREE.Texture] : [],
    muzzleWorld(id, out) {
      const v = views.get(id)
      if (!v) return null
      const gun = v.gun
      gun.updateWorldMatrix(true, false)
      return gun.localToWorld(out.set(0, 0, -GUN_LENGTH[gunClassOf(gun.userData.gunClass as string)]))
    },
    setEnvMap(map) {
      env = map
      for (const v of views.values()) v.material.envMap = map
    },
    update(state, dtSec = 0, events = [], hide = null) {
      // BL-115 S5, S6: the hit flinch and the fall away from the shooter or the blast, from this frame's events and the state at its end
      const blasts = new Map<number, Vec3>()
      if (MOTION.enabled) for (const ev of events) if (ev.type === 'explosion' && ev.pos) blasts.set(ev.tick, ev.pos)
      const posOf = (id: number | undefined): Vec3 | null => (id === state.player.id ? state.player.pos : state.bots.find((b) => b.id === id)?.pos) ?? null
      if (MOTION.enabled) {
        for (const ev of events) {
          const target = ev.targetId === undefined ? undefined : state.bots.find((b) => b.id === ev.targetId)
          const view = target ? views.get(target.id) : undefined
          if (!target || !view) continue
          const from = (ev.type === 'kill' && ev.weapon === 'petrel' ? blasts.get(ev.tick) : undefined) ?? (ev.zone || ev.type === 'kill' ? posOf(ev.actorId) : ev.pos) ?? null
          if (ev.type === 'hit') {
            view.mem.flinch = AIM.flinch.sec
            view.mem.flinchSign = !from || isFrontal(target, from) ? 1 : -1
          } else if (ev.type === 'kill') {
            const dx = from ? target.pos[0] - from[0] : 0
            const dz = from ? target.pos[2] - from[2] : 0
            view.mem.fall = Math.hypot(dx, dz) < 0.1 ? null : Math.atan2(dx, dz) // the horizontal direction away; a blast right on the figure, backwards
          }
        }
      }
      const far = viewDistance(state.mapId)
      const { levels, blobIds, dist } = rank(state, views, options.nearMax ?? (NEAR_CAP_MAPS.includes(state.mapId) ? NEAR_MAX : Infinity), MOTION.enabled && blobs !== null, far, state.bots.find((b) => b.id === hide)?.pos ?? state.player.pos) // a spectator looks from the watched teammate
      let blobCount = 0
      for (const a of state.bots) {
        let v = views.get(a.id)
        const level = levels.get(a.id)!
        if (!v) {
          v = create(a.id, a.team, level, env, detail)
          views.set(a.id, v)
          group.add(v.root)
        } else if (level !== v.lod) setLod(v, level) // a dead figure keeps the level it died with (rank gives it its own)
        v.wasAlive = a.alive
        const alpha = bodyAlpha(state, a.id)
        v.root.visible = alpha > 0 && dist.get(a.id)! <= far // beyond the fog far nothing is drawn (BL-137 rule 5)
        if (alpha <= 0 || !v.root.visible) continue // a figure beyond the fog far is not posed either (fix-1, review 1 render NIT 5)
        v.material.opacity = alpha
        if (v.material.transparent !== alpha < 1) {
          v.material.transparent = alpha < 1
          v.material.needsUpdate = true // three keeps the OPAQUE program (alpha forced to 1) until the material version changes
        }
        const pose = actorPose(a)
        const speed = Math.hypot(a.vel[0], a.vel[2])
        if (pose === 'walk' || pose === 'sprint') phases.set(a.id, (phases.get(a.id) ?? 0) + (speed / stride(speed)) * dtSec)
        const s = Math.sin(2 * Math.PI * (phases.get(a.id) ?? 0)) // the left leg's swing sine; the right leg is -s
        const sway = Math.sin((state.tick / TICK_RATE) * 1.6) // breathing and shoulder sway read the tick, not the phase

        v.root.position.set(a.pos[0], a.pos[1], a.pos[2])
        v.root.rotation.y = a.yaw // yaw 0 faces -z and positive turns left, as in three.js
        const fall = fallProgress(state, a.id)
        const m = MOTION.enabled
        if (m) {
          // S6: the fall goes away from the shooter, eased in: the figure keeps its facing and tips about the horizontal axis at right angles to the fall direction
          // (in the figure's frame, with `rel` the fall direction relative to the facing), so a back hit lands face down and nothing turns in the frame of the kill
          if (a.alive) v.mem.fall = null
          const rel = v.mem.fall === null ? 0 : v.mem.fall - a.yaw
          v.tilt.quaternion.setFromAxisAngle(_axis.set(Math.cos(rel), 0, -Math.sin(rel)), fall * fall * (Math.PI / 2))
        } else v.tilt.rotation.z = fall * (Math.PI / 2)

        const crouch = pose === 'crouch'
        const moving = pose === 'walk' || pose === 'sprint'
        const ratio = Math.min(1, Math.max(0, (speed - MOTION.stride.walk) / (MOTION.stride.sprint - MOTION.stride.walk))) // 0 at walking speed, 1 at sprint speed (S3)
        v.rig.position.set(0, crouch ? -CROUCH_DROP : m && moving ? (AIM.bounce.walk + (AIM.bounce.sprint - AIM.bounce.walk) * ratio) * Math.abs(Math.sin(2 * Math.PI * (phases.get(a.id) ?? 0))) : 0, crouch ? CROUCH_BACK : 0)
        v.upper.position.z = crouch ? CROUCH_HUNCH : 0
        const lean = m ? (moving ? AIM.lean * ratio : 0) : pose === 'sprint' ? SPRINT.lean : 0
        const flinch = m ? v.mem.flinchSign * AIM.flinch.rad * Math.min(1, v.mem.flinch / AIM.flinch.sec) : 0 // the frame of the hit shows the full jolt
        v.mem.flinch = Math.max(0, v.mem.flinch - dtSec)
        v.upper.rotation.x = crouch ? -CROUCH_LEAN : pose === 'idle' ? 0.012 * sway + flinch : -lean + flinch
        const swing = pose === 'sprint' ? SPRINT : WALK
        const turn = m && moving ? legTurn(a) : { yaw: 0, sign: 1 as const } // S2
        for (const [i, sign] of [[0, 1], [1, -1]] as const) {
          const si = s * sign * turn.sign
          v.hip[i].rotation.y = turn.yaw
          v.hip[i].rotation.x = crouch ? CROUCH_THIGH : moving ? swing.thigh * si : 0
          v.knee[i].rotation.x = crouch ? -CROUCH_KNEE : moving ? -kneeBend(si, swing.back) : 0
          v.shoulder[i].rotation.x = 0.02 * sway // the baked arms hold the gun and only sway
        }

        // S1, S4: the weapon pivot: the shoulder pose, low-ready, reload and sprint, each reached in 0.15 s; the precedence is reload, sprint, shoulder, low-ready
        if (m) {
          const recent = a.lastShotTick > 0 && state.tick - a.lastShotTick <= AIM.shoulderSec * TICK_RATE
          const reloadOn = a.reloading
          const sprintOn = !reloadOn && pose === 'sprint'
          const mem = v.mem
          mem.reload = approach(mem.reload, reloadOn, dtSec, AIM.ease)
          mem.sprint = approach(mem.sprint, sprintOn, dtSec, AIM.ease)
          mem.low = approach(mem.low, !reloadOn && !sprintOn && !recent && !a.ads, dtSec, AIM.ease)
          const [lo, rl, sp] = [smooth(mem.low), smooth(mem.reload), smooth(mem.sprint)]
          const alive = a.alive
          const age = (state.tick - a.lastShotTick) / TICK_RATE
          const back = alive && a.lastShotTick > 0 && age >= 0 ? AIM.kick.back * Math.exp(-age * AIM.kick.rate) : 0 // a kick back on each shot
          _e.set(alive ? Math.max(-1.5, Math.min(1.5, a.aimPitch)) - AIM.lowReady * lo - AIM.reload.pitch * rl - AIM.sprint.pitch * sp : -(Math.PI / 2) * fall * fall, AIM.sprint.yaw * sp, 0, 'YXZ') // dead: the arms and the gun drop to the figure's side as it falls
          _p.set(0, alive ? -AIM.reload.drop * rl : 0, back)
          v.pivot.matrix.makeRotationFromEuler(_e)
          v.pivot.matrix.setPosition(_p.x, _p.y + PIVOT_Y, _p.z)
          _m.makeTranslation(0, -PIVOT_Y, 0)
          v.pivot.matrix.multiply(_m)
          v.pivot.matrixWorldNeedsUpdate = true
        } else v.pivot.matrix.identity()
        if (m && blobs && blobIds.has(a.id)) {
          _m.makeTranslation(a.pos[0], a.pos[1] + AIM.blob.lift, a.pos[2])
          blobs.setMatrixAt(blobCount++, _m)
        }

        const gunClass = gunClassOf(a.weapon)
        const gun = v.gun
        const gunLod = gunLodOf(v.lod)
        gun.visible = a.alive // BL-208: a dead soldier's gun lies on the ground
        if (gun.userData.gunClass !== gunClass || gun.userData.gunLod !== gunLod) { // only when the class or the level changed
          const mount = GUN_MOUNT[gunClass]
          gun.userData.gunClass = gunClass
          gun.userData.gunLod = gunLod
          gun.geometry = gunGeometry(gunClass, gunLod)
          gun.position.set(...mount.pos)
          gun.rotation.set(mount.pitch, mount.yaw, 0, 'YXZ')
          Object.assign(v.parts.gun, { first: 0, count: gun.geometry.getAttribute('position').count })
          v.parts.gun.pivot.set(...mount.pos)
        }
        if (a.id === hide) v.root.visible = false // BL-217: the camera is in his head; posed all the same, so his muzzle stays where it is
      }
      if (blobs) {
        blobs.count = blobCount
        blobs.instanceMatrix.needsUpdate = true
      }
    },
  }
}
