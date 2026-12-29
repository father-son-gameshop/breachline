// The player's gun in first-person view (BL-100, BL-155): a group fixed to the camera with five to seven vertex-coloured meshes, `gun`, `hands`
// and `spare`, `support`, `mag` and, where the class has them, `part` and `part2` (the movers of the reload), drawn per gun class. Reads state only; hidden while the scope is shown (BL-79) and while the player is dead.
// BL-114 adds a render-local motion layer on top of BL-100's rest pose (ADS alignment, sway and bob, recoil kick, sprint, reload and switch poses,
// wall lowering): CPU only, 0 draw calls, 0 triangles, 0 texture, no state written. The reload is `reload.ts` (BL-149 to BL-154): a pure pose read from the sim's timer. `MOTION.enabled` false is the static gun of today.
import * as THREE from 'three'
import type { Vec3 } from '../map/map'
import { BOLT, boltWindow, isBoltGun } from '../sim/bolt'
import { raycastBoxes, type RayBox } from '../sim/raycast'
import { adsZoom, scopeShown } from '../sim/selectors'
import type { SimEvent, SimState } from '../sim/state'
import { BODY, FEEDBACK, GUNS, MOVE, SWITCH_TIME, TICK_RATE, ticks } from '../sim/tuning'
import { boltFxActive, EJECT_PORT } from './boltcycle'
import { GUN_LENGTH, GUN_TOKENS, type GunClass, gunClassOf, sightBoxOf, viewGunGeometry, VIEW_TOKENS } from './guns'
import { approach, createFootfall, type Footfall, MOTION, smooth } from './motion'
import { boltPose, type Mover, reloadPose, type ReloadPose, restPose, shellPose, smootherstep, supportMeshPosition } from './reload'
import { detailUniform, figureMaterial, GUN_LOOK, gunUniform } from './surface'
import type { FigureDetail } from './world'

export { VIEW_TOKENS }

/** Group origin (the gun's rear end) in camera space: the lower right, a little further from the camera than the old block. */
const BASE: [number, number, number] = [0.18, -0.2, -0.2]
/** Per-class shift in camera space (at most 0.10 m per axis): up and forward so the grip, the magazine and the hands are in the picture, not under its edge. */
const OFFSET: Record<GunClass, [number, number, number]> = {
  pistol: [-0.06, 0.1, -0.1],
  // the six rifle-like classes sit 0.08 m further right than before (BL-100, owner 2026-12-08): the near stock then leaves the line of sight to the right glove
  smg: [0.05, 0.1, -0.1],
  rifle: [0.06, 0.1, -0.1],
  shotgun: [0.06, 0.1, -0.1],
  marksman: [0.06, 0.1, -0.1],
  sniper: [0.06, 0.1, -0.1],
  boltsniper: [0.06, 0.1, -0.1], // BL-131: the sniper's
  lmg: [0.05, 0.1, -0.1],
  stamped: [0.06, 0.1, -0.1], // the rifle's place (BL-118)
  heavypistol: [-0.06, 0.1, -0.1], // BL-130: the pistol's
  launcher: [-0.04, 0.1, -0.1], // up as far as the others, so the flared rear end is in the picture as a ring
}
const REST_ROT: [number, number] = [0.04, 0.08] // turned 0.08 rad to the left and 0.04 rad up, towards the centre

/** Launcher only (owner 2026-12-06, "smaller ring"): drawn at 0.42 scale, so the rear flare is 0.069 m across and the tube 0.049 m; its z offset is already at the 0.10 m limit. */
const LAUNCHER_SCALE = 0.42

/** The sight point of a class in the model frame (G1): on the centre line, the top of the sights, the middle of the sight furniture. Built from the model, so it follows it. */
export function sightOf(cls: GunClass): Vec3 {
  let s = sights.get(cls) // C1: the geometry is cached per class, so is its sight point (it was rebuilt every frame)
  if (!s) {
    // the lmg's rail strip and comb moved from `spare` into `part` (BL-155): the sight point is still that of the old spare box
    const g = viewGunGeometry(cls)
    // the pistols' sights moved into `part` (BL-155, RR3): their point is the box of the triangles that were in `spare` before the split
    const box = cls === 'pistol' || cls === 'heavypistol' ? sightBoxOf(cls) : new THREE.Box3().setFromBufferAttribute(g.spare!.getAttribute('position') as THREE.BufferAttribute)
    if (cls === 'lmg') box.union(new THREE.Box3().setFromBufferAttribute(g.part!.getAttribute('position') as THREE.BufferAttribute))
    s = [0, box.max.y, (box.min.z + box.max.z) / 2]
    sights.set(cls, s)
  }
  return s
}
const sights = new Map<GunClass, Vec3>()

/** BL-113: the emissive pulse of the gun at a shot: the gun body's own colour times 0.3 plus a tiny warm tint, on the gun body only. */
export const PULSE = { base: GUN_TOKENS.body, factor: 0.3, tint: 0.01, warm: 0xffb060 }
/** The emissive colour (linear) of the gun body at pulse strength `k` (0 to 1). */
export const pulseColor = (k: number): THREE.Color => new THREE.Color(PULSE.base).multiplyScalar(PULSE.factor * k).add(new THREE.Color(PULSE.warm).multiplyScalar(PULSE.tint * k))

export interface ViewGunOptions {
  /** The map's boxes, for the wall lowering (G7); none: the gun never lowers. */
  boxes?: RayBox[]
  /** `reducedShake` scales G2 and G3 by 0.25 like the camera kick, and the shakes of the reload (BL-123). */
  settings?: { reducedShake: boolean }
  /** The player's footfall phase (shared with the camera bob); one of its own when none is given. */
  footfall?: Footfall
}

export interface ViewGun {
  /** Add this to the camera. */
  object: THREE.Group
  /** `dt` (seconds, default 0) steps the motion layer; `events` are this frame's, for the player's shots. */
  update(state: SimState, dt?: number, events?: SimEvent[]): void
  /** Puts a new environment map on the gun and hands materials (after a lost WebGL context, BL-104). */
  setEnvMap(envMap: THREE.Texture | null): void
  /** The muzzle of the shown gun in camera space, with the motion layer applied (BL-113: the player's flash sits there). */
  muzzleCamera(out: THREE.Vector3): THREE.Vector3
  /** True once in the frame that crossed the casing instant of the player's bolt cycle (BL-162), then false: the casing is thrown by `Renderer.render` (BL-163). */
  takeEject(): boolean
  /** The ejection port of the shown bolt gun in camera space, with the motion layer applied (a fresh matrix, as `muzzleCamera`); the origin for another class. */
  portCamera(out: THREE.Vector3): THREE.Vector3
  /** A short emissive glow of the gun body (and its sights): the hands and sleeves get none, `k` from 0 to 1 (BL-113's 50 ms pulse); an uniform change only, no recompile. */
  pulse(k: number): void
}

export const restScale = (cls: GunClass): number => (cls === 'launcher' ? LAUNCHER_SCALE : 1)
export const restPos = (cls: GunClass): Vec3 => [BASE[0] + OFFSET[cls][0], BASE[1] + OFFSET[cls][1], BASE[2] + OFFSET[cls][2]]
/** Distance from the eye of the rest-pose muzzle along the view axis (G7): the group offset 0.30 plus the class's length at its scale. */
export const muzzleDistance = (cls: GunClass): number => -restPos(cls)[2] + GUN_LENGTH[cls] * restScale(cls)

const _q = new THREE.Euler()

const RAD = Math.PI / 180
const MOVER_KEYS = ['mag', 'part', 'part2'] as const

/** The head share (0 to 1) of a per-shell reload (U5): `smootherstep` over the first 0.15 s, the time being `(k + c) x reload` s, `k` the shells loaded so far, `c` the cycle phase and `reload` the gun's seconds a shell. */
export const shellHead = (k: number, c: number, reload: number): number => smootherstep(((k + c) * reload) / MOTION.reload.shell.drop)

/** A reload pose as one list of numbers (the channels of BL-151), so a blend is one loop: gun 3, support 4, grip 3, then position and rotation of each mover. */
const flat = (p: ReloadPose): number[] => {
  const mv = (m: Mover | null): number[] => (m ? [...m.pos, ...m.rot] : [0, 0, 0, 0, 0, 0])
  return [p.gun.dip, p.gun.pitch, p.gun.roll, ...p.support.pos, p.support.roll, ...p.grip.pos, ...mv(p.mag), ...mv(p.part), ...mv(p.part2)]
}
/** Where each mover starts in `flat()`: the gun 3, the support 4 and the grip 3 channels, then 6 a mover (position and rotation). */
const MOVER_AT = { mag: 3 + 4 + 3, part: 3 + 4 + 3 + 6, part2: 3 + 4 + 3 + 12 }
const visibleOf = (p: ReloadPose): boolean[] => [p.mag.visible, p.part?.visible ?? false, p.part2?.visible ?? false]
/** The rest pose of a class, its flat list and its visibility, built once (they are constants and nothing mutates them). */
const restCache = new Map<GunClass, { pose: ReloadPose; flat: number[]; vis: boolean[] }>()
const restOf = (cls: GunClass): { pose: ReloadPose; flat: number[]; vis: boolean[] } => {
  let r = restCache.get(cls)
  if (!r) restCache.set(cls, (r = { pose: restPose(cls), flat: flat(restPose(cls)), vis: visibleOf(restPose(cls)) }))
  return r
}

/** The first-person materials are the patched standard material of BL-104; the player is always team A, so the sleeves take the Meridian camo and no team colour. */
export function createViewGun(envMap: THREE.Texture | null = null, detail: FigureDetail | null = null, opts: ViewGunOptions = {}): ViewGun {
  const object = new THREE.Group()
  object.rotation.set(REST_ROT[0], REST_ROT[1], 0, 'YXZ')
  const shared = figureMaterial('A', envMap, detail) // white by default: a later skin tint sets this colour only
  const handsMat = figureMaterial('A', envMap, detail)
  for (const m of [shared, handsMat]) detailUniform(m).value = detail !== null ? 1 : 0 // the first-person view always draws the bumps when it has them (BL-107)
  gunUniform(shared).value = 1 // the gun's own look (BL-196, BL-197): never the hands
  shared.envMapIntensity = GUN_LOOK.envMapIntensity
  const mesh = (name: string, m: THREE.Material): THREE.Mesh => {
    const o = new THREE.Mesh(new THREE.BufferGeometry(), m)
    o.name = name
    object.add(o)
    return o
  }
  const gun = mesh('gun', shared)
  const hands = mesh('hands', handsMat)
  const spare = mesh('spare', shared)
  const support = mesh('support', handsMat)
  const movers = { mag: mesh('mag', shared), part: mesh('part', shared), part2: mesh('part2', shared) }
  let shown: GunClass
  let restPlaced: GunClass | null = null // the class whose rest pose the hands and movers sit at now: an idle gun then places nothing
  /** BL-123 and BL-151: `was` the last frame drew a reload or a shot cycle (`kind` says which), `last` its drawn pose, `resid` (last minus rest) and `t` (seconds since it ended) the blend that follows, `empty` and `mag0` read at its start. */
  const reload = { was: false, kind: 'reload' as 'reload' | 'cycle', empty: false, mag0: 0, last: [] as number[], resid: [] as number[], t: 1 }
  /** BL-162: the shot cycle in progress, `{ gun, tick0 }` (the tick of the shot event) and the last frame's `s`; render-local, nothing of it is in the sim. */
  const cycle = { gun: null as string | null, tick0: 0, prevS: -1 }
  let ejectFlag = false
  let lastTick = -Infinity
  const show = (cls: GunClass): void => {
    if (shown !== undefined && cls !== shown) {
      // a switch: only the gun channel's residual blends out on the new gun, the old gun's movers and hands are dropped (BL-151)
      if (reload.was) [reload.resid, reload.t] = [reload.last.map((x, i) => (i < 3 ? x : 0)), 0]
      else reload.resid = reload.resid.map((x, i) => (i < 3 ? x : 0))
      reload.was = false
    }
    shown = cls
    restPlaced = null
    const g = viewGunGeometry(cls) // built once per class, then reused
    gun.geometry = g.gun
    hands.geometry = g.hands
    support.geometry = g.support
    movers.mag.geometry = g.mag
    for (const k of ['spare', 'part', 'part2'] as const) {
      const m = k === 'spare' ? spare : movers[k]
      m.geometry = g[k] ?? m.geometry
      if (g[k]) object.add(m)
      else object.remove(m)
    }
    object.scale.setScalar(restScale(cls))
    object.position.set(...restPos(cls))
  }
  show('rifle')
  /** Puts the support hand, the grip hand and the movers where the flat pose says (BL-151, BL-155): the support glove turns about its rest point, so its position is `supportMeshPosition`. */
  const place = (f: number[], vis: boolean[]): void => {
    support.position.set(...supportMeshPosition(shown, { pos: [f[3]!, f[4]!, f[5]!], roll: f[6]! }))
    support.rotation.set(0, 0, -f[6]! * RAD, 'YXZ')
    hands.position.set(f[7]!, f[8]!, f[9]!)
    MOVER_KEYS.forEach((k, i) => {
      const o = movers[k]
      const at = MOVER_AT[k]
      o.position.set(f[at]!, f[at + 1]!, f[at + 2]!)
      o.rotation.set(f[at + 3]! * RAD, f[at + 4]! * RAD, f[at + 5]! * RAD, 'YXZ')
      o.visible = vis[i]!
    })
    restPlaced = null
  }
  const placeRest = (): void => {
    if (restPlaced === shown) return
    const r = restOf(shown)
    place(r.flat, r.vis)
    restPlaced = shown
  }
  placeRest() // the first frame already has the movers at the rest pose, not at the group origin

  // ---- render-local motion state (nothing of it is in the sim) ----
  const footfall = opts.footfall ?? createFootfall()
  const own = !opts.footfall
  let time = 0
  let prevYaw: number | null = null
  let prevPitch = 0
  const lag = { yaw: 0, pitch: 0 }
  const kick = { x: 0, v: 0, p: 0, pv: 0 } // back (m) and pitch (rad) springs
  let sprint = 0

  /** Exact step of a critically damped spring (x, v) with rate `w` over `dt`. */
  const spring = (x: number, v: number, w: number, dt: number): [number, number] => {
    const e = Math.exp(-w * dt)
    return [e * (x * (1 + w * dt) + v * dt), e * (v * (1 - w * dt) - w * w * x * dt)]
  }

  return {
    object,
    setEnvMap(map) {
      shared.envMap = map
      handsMat.envMap = map
    },
    muzzleCamera(out) {
      object.updateMatrix()
      return out.set(0, 0, -GUN_LENGTH[shown]).applyMatrix4(object.matrix)
    },
    takeEject() {
      const e = ejectFlag
      ejectFlag = false
      return e
    },
    portCamera(out) {
      object.updateMatrix()
      const port = shown === 'sniper' || shown === 'boltsniper' ? EJECT_PORT[shown] : ([0, 0, 0] as Vec3)
      return out.set(port[0], port[1], port[2]).applyMatrix4(object.matrix)
    },
    pulse(k) {
      // the gun body brightens in its own hue: its base colour times PULSE.factor, plus a tiny warm tint; the hands and sleeves get none; off outside the flash
      shared.emissive.copy(pulseColor(k))
      shared.emissiveIntensity = 1
      handsMat.emissiveIntensity = 0
    },
    update(state, dt = 0, events = []) {
      const p = state.player
      if (state.tick < lastTick) cycle.gun = null // a new match: the cycle record is gone (BL-162)
      lastTick = state.tick
      if (!boltFxActive()) cycle.gun = null // no cycle pose, no ejection (BL-165)
      const cls = gunClassOf(p.weapon)
      const m = MOTION.enabled
      const switching = m && p.switchLock > 0
      const total = Math.round(SWITCH_TIME * TICK_RATE)
      const swProg = switching ? Math.min(1, Math.max(0, 1 - p.switchLock / total)) : 0
      if (cls !== shown && !(switching && swProg < 0.5)) show(cls) // the old gun drops first, the new one rises (G6)
      object.visible = p.alive && !scopeShown(state, p.id)
      if (!m) {
        // today's static gun (H6): the rest pose, nothing else
        object.position.set(...restPos(shown))
        object.rotation.set(REST_ROT[0], REST_ROT[1], 0, 'YXZ')
        object.scale.setScalar(restScale(shown))
        placeRest()
        return
      }
      const rs = opts.settings?.reducedShake ? FEEDBACK.reducedShakeScale : 1
      time += dt
      if (own) footfall.step(p.vel, p.grounded, dt)
      const speed = Math.hypot(p.vel[0], p.vel[2])
      const row = MOTION.kick[shown]
      // G3: the player's shot kicks the gun back and up; a critically damped spring returns it within the class's time
      const w = 4.5 / row.settle
      // F1: the springs step first, then this frame's shots add their impulse, so the frame of the shot draws the full row whatever dt is
      if (dt > 0) {
        ;[kick.x, kick.v] = spring(kick.x, kick.v, w, dt)
        ;[kick.p, kick.pv] = spring(kick.p, kick.pv, w, dt)
      }
      for (const ev of events) {
        if (ev.type === 'gun_pickup' && ev.actorId === p.id) cycle.gun = null // BL-208: a taken gun ends the old bolt cycle, also one of the same id
        if (ev.type === 'shot' && ev.actorId === p.id) {
          if (boltFxActive() && isBoltGun(ev.weapon ?? null)) [cycle.gun, cycle.tick0, cycle.prevS] = [ev.weapon!, ev.tick, -1] // a second shot replaces the record
          kick.x = Math.min(kick.x + row.back * rs, 2 * row.back * rs)
          kick.p = Math.min(kick.p + row.pitch * rs, 2 * row.pitch * rs)
        }
      }
      // G2: the turn lag (a low-pass of the view's yaw and pitch change), the figure-8 bob and a slow breathing drift
      if (!p.alive) {
        prevYaw = null // B4 (review 2): no memory across a death, so a respawn at a new yaw does not swing the gun
        lag.yaw = lag.pitch = 0
      }
      if (prevYaw !== null && dt > 0) {
        const dy = Math.atan2(Math.sin(p.aimYaw - prevYaw), Math.cos(p.aimYaw - prevYaw))
        const heavy = MOTION.sway.heavy[shown] ?? 1
        const a = 1 - Math.exp(-MOTION.sway.follow * dt)
        lag.yaw += (-(dy / dt) * MOTION.sway.lagSec * heavy * rs - lag.yaw) * a
        lag.pitch += (-((p.aimPitch - prevPitch) / dt) * MOTION.sway.lagSec * heavy * rs - lag.pitch) * a
      }
      if (p.alive) {
        prevYaw = p.aimYaw
        prevPitch = p.aimPitch
      }
      const ads = Math.min(1, Math.max(0, p.adsT))
      const bobK = (p.grounded ? Math.min(1, speed / MOVE.walk) : 0) * (1 - (1 - MOTION.bob.ads) * ads) * rs
      const ph = 2 * Math.PI * footfall.phase
      const bobX = MOTION.bob.x * Math.sin(ph) * bobK
      const bobY = MOTION.bob.y * Math.sin(2 * ph) * bobK
      const breath = MOTION.sway.breath * Math.sin(2 * Math.PI * MOTION.sway.breathHz * time) * rs
      // G4: sprint pose; G5: reload; G6: switch
      sprint = approach(sprint, p.sprinting, dt, MOTION.sprint.ease)
      const sp = smooth(sprint)
      // BL-149 to BL-154: the reload is a pure pose of `reload.ts`, read from the sim's timer (`u` = 1 - reloadTicks / N; a per-shell gun reads the cycle phase and the shells loaded).
      // Whenever `reloading` ends (a finish, a cancel, a death) the drawn pose blends from the last drawn one to rest over 0.15 s (BL-151); a reload that starts in the blend continues it.
      const R = MOTION.reload
      const spec = p.weapon ? GUNS[p.weapon] : undefined
      const active = p.alive && p.reloading && spec !== undefined
      const rest = restOf(shown)
      // BL-162: the shot cycle ends by itself at s >= W (a natural end: no residual, also when the auto reload is already active on that very frame), and early on a negative s, a switch, a death or a reload
      let natural = false
      let switched = false
      let v = -1
      if (cycle.gun !== null) {
        const W = boltWindow(cycle.gun)
        const s = state.tick - cycle.tick0
        const live = s >= 0 && p.weapon === cycle.gun && p.alive
        switched = s >= 0 && p.alive && p.weapon !== cycle.gun
        natural = live && s >= W
        if (!live || (active && !natural)) cycle.gun = null
        else {
          const at = BOLT.eject[cycle.gun]!
          const sc = Math.min(s, W - 1) // a frame that jumps over the casing instant to the end of the window still throws the casing
          if (cycle.prevS < at && at <= sc) ejectFlag = true
          cycle.prevS = sc
          if (natural) cycle.gun = null
          else v = s / W
        }
      }
      const cycleLive = v >= 0 && shown === cls && (cls === 'sniper' || cls === 'boltsniper')
      let drawn: ReloadPose = rest.pose
      const residual = (): void => {
        reload.resid = reload.last.map((x, i) => x - rest.flat[i]!)
        for (const k of MOVER_KEYS) if (!rest.pose[k]?.visible) reload.resid.fill(0, MOVER_AT[k], MOVER_AT[k] + 6) // a mover that is hidden at rest is hidden for the blend, with nothing to blend
        reload.t = 0
      }
      if (active) {
        if (!reload.was || reload.kind === 'cycle') [reload.empty, reload.mag0] = [p.mag === 0, p.mag] // the magazine is topped up only at the end, so `mag` is still the start value
        if (reload.was && reload.kind === 'cycle' && !natural) residual() // a reload that starts inside the cycle continues from its pose (BL-162); the auto reload at s = W has none
        const N = Math.max(1, ticks(spec.reload))
        const u = Math.min(1, Math.max(0, 1 - p.reloadTicks / N))
        if (spec.pellets !== undefined) {
          const k = Math.max(0, p.mag - reload.mag0)
          drawn = shellPose(u, k, shellHead(k, u, spec.reload), rs)
        } else drawn = reloadPose(shown, u, spec.reload, reload.empty, rs)
      } else if (cycleLive) drawn = boltPose(cls as 'sniper' | 'boltsniper', v)
      else if (natural || (reload.was && reload.kind === 'cycle' && !switched)) reload.t = R.shell.back // the cycle ended by itself, or was cut (a new match, a death): the rest pose at once
      else if (reload.was && reload.kind === 'cycle') residual() // a switch inside the cycle: the old gun eases to rest over 0.15 s while it drops and the gun channel's residual goes on to the new gun (BL-162 interruption 2)
      else if (reload.was) residual()
      reload.was = active || cycleLive
      reload.kind = active ? 'reload' : 'cycle'
      reload.t += dt
      const left = reload.t >= R.shell.back ? 0 : 1 - smootherstep(reload.t / R.shell.back) // the share of the blend still to go
      let f = rest.flat
      if (active || cycleLive || left > 0) {
        f = flat(drawn).map((x, i) => x + (reload.resid[i] ?? 0) * left)
        if (active || cycleLive) reload.last = f
        place(f, active || cycleLive ? visibleOf(drawn) : rest.vis)
      } else placeRest()
      const sw = switching ? Math.sin(Math.PI * swProg) : 0
      // G7: within the trigger distance of a wall the gun tilts up and pulls back so the muzzle never pokes into it
      let wall = 0
      if (opts.boxes) {
        const trigger = muzzleDistance(shown) + MOTION.wall.margin
        const eyeY = p.pos[1] + (p.stance === 'crouch' || p.stance === 'slide' ? BODY.eyeCrouch : BODY.eyeStand)
        const cp = Math.cos(p.aimPitch)
        const hit = raycastBoxes([p.pos[0], eyeY, p.pos[2]], [-Math.sin(p.aimYaw) * cp, Math.sin(p.aimPitch), -Math.cos(p.aimYaw) * cp], opts.boxes, trigger, 'sight') // glass is not a wall: the player aims through windows (owner 2026-12-11)
        if (hit) wall = Math.min(1, Math.max(0, (trigger - hit.t) / MOTION.wall.span))
      }
      // G1: ADS. The gun's size is multiplied by 1 / zoom about its sight point (the zoom of the field of view now), which goes onto the view axis at its rest depth:
      // the narrower field of view then gives it back its hip size at every moment of the aim. The sight point and the angles are blended by the sim's own ADS value.
      const sc = restScale(shown)
      const S = sightOf(shown)
      const r0 = restPos(shown)
      const sightRest = new THREE.Vector3(S[0] * sc, S[1] * sc, S[2] * sc).applyEuler(_q.set(REST_ROT[0], REST_ROT[1], 0, 'YXZ')).add(new THREE.Vector3(...r0))
      const scale = sc / adsZoom(state, p.id)
      const rotX = REST_ROT[0] * (1 - ads)
      const rotY = REST_ROT[1] * (1 - ads)
      const target = new THREE.Vector3(sightRest.x * (1 - ads), sightRest.y * (1 - ads), sightRest.z)
      const pos: Vec3 = ads === 0 ? r0 : (target.sub(new THREE.Vector3(S[0] * scale, S[1] * scale, S[2] * scale).applyEuler(_q.set(rotX, rotY, 0, 'YXZ'))).toArray() as Vec3) // at the hip exactly BL-100's rest pose
      const walls = MOTION.wall
      const sprintDown = MOTION.sprint.down * sp
      object.position.set(
        pos[0] + bobX,
        pos[1] + bobY - sprintDown - f[0]! - MOTION.switch.drop * sw - walls.drop * wall,
        pos[2] + kick.x + walls.back * wall,
      )
      object.rotation.set(
        rotX + kick.p + lag.pitch + breath + f[1]! * RAD - MOTION.sprint.pitch * sp + walls.tilt * wall,
        rotY + lag.yaw,
        -MOTION.sprint.roll * sp - f[2]! * RAD,
        'YXZ',
      )
      object.scale.setScalar(scale)
    },
  }
}
