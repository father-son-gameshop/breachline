// Guns: fire rate, magazine, reload, weapon switch, ADS, spread and recoil (BL-16 to BL-18, BL-22 to BL-24, BL-76, C4).
// Per actor and tick the order is: timers, weaponControls (reload, switch), movement, weaponFire.
import type { MapData, Vec3 } from '../map/map'
import { applyShotHit, traceShot } from './damage'
import { endSprint, eyeHeight } from './movement'
import { BOLT, boltWindow, ownBoltShot } from './bolt'
import { type Actor, type InputFrame, PLAYER_ID, type SimEvent, type SimState, attachmentAt, buttonMask, fullReserve, magFor, random, slotGun } from './state'
import { putGun } from './drops'
import { gunInReach } from './selectors'
import { launchMissile } from './missiles'
import { ADS_ZOOM, BOT, DT, GUNS, type GunSpec, MOVE, RECOIL, SPREAD, SWITCH_TIME, fireInterval, ticks } from './tuning'

const rad = (deg: number): number => (deg * Math.PI) / 180
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const towardZero = (v: number, step: number): number => (v > 0 ? Math.max(0, v - step) : Math.min(0, v + step))

/** The longest fire interval of any non-missile gun: the cap of the recoil recovery gate (BL-83, round-4 caveat 11). */
const LONGEST_INTERVAL = Math.max(...Object.values(GUNS).filter((g) => !g.missile).map(fireInterval))
/** Ticks after a shot before recoil recovers: the gun's interval, capped so the Petrel's 200 ticks do not keep its kick for 3 s. */
export const recoilGate = (gun: GunSpec): number => Math.min(fireInterval(gun), LONGEST_INTERVAL)

/** Fire lock, slide cooldown and switch lock count down once per tick, before any input is read. */
export function tickTimers(a: Actor): void {
  if (a.fireLock > 0) a.fireLock--
  if (a.slideCooldown > 0) a.slideCooldown--
  if (a.switchLock > 0) a.switchLock--
}

/** Effective magazine size: the gun's, +50% rounded down with the Extended mag (C11). */
export const magSize = (a: Actor): number => magFor(a, a.weapon!)

export const canReload = (a: Actor): boolean => a.weapon !== null && !a.reloading && a.switchLock === 0 && a.mag < magSize(a) && a.reserve[a.slot] > 0

/**
 * An AI actor with no round in either gun is resupplied: both reserves are refilled `BOT.resupplyTicks` after its last shot (BL-122 item 8b, C9).
 * Magazines stay as they are. The player has his own rule, `stepRefill` in pickups.ts (BL-133).
 * Known limits (review 2 S-n1, S-n2): `other` assumes an AI loadout of slots 0 and 2 (an AI actor with a `primary2` in hand, slot 1, would ignore its
 * slot-2 gun; `spawnBots` equips none); an AI actor with no loadout counts as dry and gets a fresh `fullReserve` array every tick (tests only).
 */
export function resupplyDryAi(state: SimState, a: Actor): void {
  const other = a.slot === 0 ? 2 : 0
  const dry = a.mag === 0 && a.reserve[a.slot] === 0 && a.mags[other] === 0 && a.reserve[other] === 0
  if (dry && state.tick - a.lastShotTick >= BOT.resupplyTicks) a.reserve = fullReserve(a)
}

/** Half-angle of the shot cone in radians: hip value, shrunk by ADS, three times wider in the air (BL-23). */
export function spreadRad(a: Actor): number {
  if (!a.weapon) return 0
  const hip = rad(SPREAD.hipDeg[a.weapon]!)
  const s = hip * (1 + (SPREAD.adsFactor - 1) * a.adsT)
  return a.grounded ? s : s * SPREAD.airFactor
}

/** Zoom divisor of the field of view: 1 at the hip, the gun's value when fully aimed (BL-76). */
export const zoomOf = (a: Actor): number => (a.weapon ? 1 + (ADS_ZOOM[a.weapon]! - 1) * a.adsT : 1)

/** A new gun comes up (a switch or a take, BL-24): the reload is cancelled, the aim starts from the hip, switch and fire are locked. */
function drawGun(a: Actor): void {
  a.reloading = false
  a.reloadTicks = 0
  a.adsT = 0 // the new gun's zoom starts from the hip (BL-76), not from the old gun's aim
  a.triggerArmed = false
  a.burst = 0
  a.switchLock = ticks(SWITCH_TIME)
  a.fireLock = Math.max(a.fireLock, a.switchLock)
}

const SLOT_KEYS = ['primary', 'primary2', 'secondary'] as const

/** BL-207 rules 4, 5, 10: the gun in reach goes into the slot in hand; the gun that was in hand is put down where it lay. */
function takeGun(state: SimState, a: Actor, events: SimEvent[]): void {
  const g = gunInReach(state, a, state.tick)
  if (!g) return
  const loadout = a.loadout!
  a.ownLoadout ??= { ...loadout }
  state.guns = state.guns.filter((o) => o.id !== g.id)
  putGun(state, { weapon: a.weapon!, mag: a.mag, reserve: a.reserve[a.slot]!, pos: [...g.pos], dropTick: state.tick })
  a.loadout = { ...loadout, [SLOT_KEYS[a.slot]]: g.weapon }
  a.weapon = g.weapon
  a.mag = g.mag
  a.reserve[a.slot] = g.reserve
  a.refill[a.slot] = 0
  a.lastShotWeapon = null // a bolt gun carries no cycle of the old one onto the new
  drawGun(a)
  events.push({ type: 'gun_pickup', tick: state.tick, actorId: a.id, weapon: g.weapon, pos: [...g.pos] })
}

/** Reload finish, weapon switch, gun take and reload start, from this tick's frame. `prev` is the previous frame's buttons. */
export function weaponControls(state: SimState, a: Actor, frame: InputFrame, prev: number, events: SimEvent[]): void {
  if (!a.weapon || !a.loadout) return
  const pressed = frame.buttons & ~prev
  const edge = (name: 'weapon1' | 'weapon2' | 'weapon3' | 'reload'): boolean => (pressed & buttonMask(name)) !== 0

  // A gun with `pellets` reloads one shell per `reload` time; held fire with a shell loaded ends the reload and shoots this tick (BL-53 b, c, BL-122 item 4).
  const byShell = GUNS[a.weapon]!.pellets !== undefined
  const fireHeld = (frame.buttons & buttonMask('fire')) !== 0
  const canShoot = (): boolean => a.fireLock === 0 && !a.sprinting && a.switchLock === 0
  if (byShell && a.reloading && a.mag >= 1 && fireHeld && canShoot()) {
    a.reloading = false
    a.reloadTicks = 0
  }

  if (a.reloading && --a.reloadTicks <= 0) {
    // Rounds left in the magazine are kept; the top-up comes out of the reserve of the slot in hand (BL-122 items 1, 4)
    const take = byShell ? Math.min(1, a.reserve[a.slot]) : Math.min(magSize(a) - a.mag, a.reserve[a.slot])
    a.mag += take
    a.reserve[a.slot] -= take
    if (byShell && a.mag < magSize(a) && a.reserve[a.slot] > 0) a.reloadTicks = ticks(GUNS[a.weapon]!.reload)
    else {
      a.reloading = false
      a.reloadTicks = 0
      events.push({ type: 'reload', tick: state.tick, actorId: a.id, weapon: a.weapon, done: true })
    }
  }

  const want = edge('weapon1') ? 0 : edge('weapon2') ? 1 : edge('weapon3') ? 2 : -1
  const gun = want < 0 ? null : slotGun(a, want)
  if (gun && want !== a.slot) {
    a.mags[a.slot] = a.mag
    a.mag = a.mags[want as 0 | 1 | 2]
    a.slot = want as 0 | 1 | 2
    a.weapon = gun
    drawGun(a)
  }

  if ((pressed & buttonMask('interact')) !== 0) takeGun(state, a, events) // BL-207: after the number keys, before R (the lock stops both)

  // R, or fire on an empty magazine when the shot would be allowed (BL-122 items 2, 3); the player's last bolt-gun round reloads by itself once the bolt window is over (BL-161)
  const boltS = a.id === PLAYER_ID ? ownBoltShot(state.tick, a) : null
  const lastRound = boltS !== null && boltS >= boltWindow(a.weapon) && a.mag === 0
  if ((edge('reload') || (fireHeld && a.mag === 0 && canShoot()) || lastRound) && canReload(a)) {
    a.reloading = true
    a.triggerArmed = false // a semi-auto gun needs a new press after the reload (a press held on an empty magazine does not carry over)
    a.reloadTicks = ticks(GUNS[a.weapon]!.reload)
    endSprint(a) // a reload start ends sprint; the movement step then sees ADS blocked by `reloading`
    events.push({ type: 'reload', tick: state.tick, actorId: a.id, weapon: a.weapon, done: false })
  }
}

/** Recoil recovery, aim, one shot if the trigger and the locks allow it, and the ADS interpolation. */
export function weaponFire(state: SimState, a: Actor, frame: InputFrame, prev: number, actors: Actor[], map: MapData, events: SimEvent[]): void {
  const gun = a.weapon ? GUNS[a.weapon]! : null
  const fireMask = buttonMask('fire')
  const held = (frame.buttons & fireMask) !== 0
  const pressedFire = held && (prev & fireMask) === 0
  const sinceShot = state.tick - a.lastShotTick

  // Recoil recovers toward 0 when not firing; the pattern restarts after a pause.
  if (!gun || sinceShot > recoilGate(gun)) {
    const step = rad(RECOIL.recoverDegPerSec) * DT
    a.recoil.yaw = towardZero(a.recoil.yaw, step)
    a.recoil.pitch = towardZero(a.recoil.pitch, step)
  }
  if (sinceShot > ticks(RECOIL.resetDelay)) a.burst = 0
  setAim(a)

  if (gun && a.weapon) {
    if (gun.rpm === 0) {
      if (!held) a.triggerArmed = false
      else if (pressedFire && !a.reloading) a.triggerArmed = true
    }
    const wants = gun.rpm > 0 ? held : a.triggerArmed
    if (wants && a.fireLock === 0 && !a.sprinting && !a.reloading && a.switchLock === 0 && a.mag > 0) {
      shoot(state, a, a.weapon, actors, map, events)
      if (gun.rpm === 0) a.triggerArmed = false // one shot per press
      setAim(a)
    }
    const adsTicks = Math.max(1, ticks(gun.ads))
    // The player's bolt gun drops its aim for the whole bolt window; the shot above has already read the aim it had (BL-160)
    const boltS = a.id === PLAYER_ID ? ownBoltShot(state.tick, a) : null
    if (boltS !== null && boltS < boltWindow(a.weapon)) a.adsT = Math.max(0, a.adsT - 1 / BOLT.dropTicks)
    else a.adsT = clamp(a.adsT + (a.ads ? 1 : -1) / adsTicks, 0, 1)
  } else a.adsT = 0
}

/** The aim is the input angle plus the recoil offset (C4). */
function setAim(a: Actor): void {
  a.aimYaw = a.yaw + a.recoil.yaw
  a.aimPitch = clamp(a.pitch + a.recoil.pitch, -MOVE.maxPitch, MOVE.maxPitch)
}

/** The shot's yaw and pitch: the aim plus a once-per-shot offset inside the spread cone, from 2 draws (BL-80, BL-53). */
export function aimLineAngles(a: Actor, draws: readonly [number, number]): { yaw: number; pitch: number } {
  const radius = spreadRad(a) * Math.sqrt(draws[0])
  const angle = 2 * Math.PI * draws[1]
  return { yaw: a.aimYaw + radius * Math.cos(angle), pitch: a.aimPitch + radius * Math.sin(angle) }
}

export const dirOf = (yaw: number, pitch: number): Vec3 => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]

/** One unit direction per pellet: the aim line plus the pellet's own point in a cone of half angle `coneRad`, 2 draws each (BL-53). */
export function pelletDirections(yaw: number, pitch: number, coneRad: number, draws: readonly number[]): Vec3[] {
  const dirs: Vec3[] = []
  for (let p = 0; p + 1 < draws.length; p += 2) {
    const r = coneRad * Math.sqrt(draws[p]!)
    const theta = 2 * Math.PI * draws[p + 1]!
    dirs.push(dirOf(yaw + r * Math.cos(theta), pitch + r * Math.sin(theta)))
  }
  return dirs
}

/** Traces and applies the pellets one at a time, in order: a pellet skips an actor an earlier pellet killed (BL-53). `actors` is already shield-filtered. */
export function firePellets(state: SimState, shooter: Actor, origin: Vec3, dirs: readonly Vec3[], actors: Actor[], map: MapData, events: SimEvent[]): void {
  for (const dir of dirs) {
    const hit = traceShot(shooter, origin, dir, actors, map, 'sight', state.animals)
    if (hit) applyShotHit(state, shooter, shooter.weapon!, hit, events)
  }
}

function shoot(state: SimState, a: Actor, gunId: string, actors: Actor[], map: MapData, events: SimEvent[]): void {
  const gun = GUNS[gunId]!
  // Two draws for the aim-line offset, two per pellet, two for the recoil wobble: the gun RNG stream is the same for every shot.
  const { yaw, pitch } = aimLineAngles(a, [random(state), random(state)])
  const pelletDraws = Array.from({ length: 2 * (gun.pellets ?? 0) }, () => random(state))
  const dir = dirOf(yaw, pitch)
  const origin: Vec3 = [a.pos[0], a.pos[1] + eyeHeight(a.stance), a.pos[2]]
  const suppressed = attachmentAt(a, a.slot) === 'suppressor'

  a.mag -= 1 // the last round leaves the gun empty; the reload starts on the next fire press (BL-122 item 3)
  a.fireLock = fireInterval(gun)
  a.lastShotTick = state.tick
  a.lastShotWeapon = gunId
  a.lastShotSuppressed = suppressed
  events.push({ type: 'shot', tick: state.tick, actorId: a.id, pos: origin, weapon: gunId, suppressed })
  if (gun.missile) launchMissile(state, a, origin, dir)
  else {
    // A protected actor does not stop the bullet: it is left out of the targets (BL-44).
    const targets = actors.filter((x) => state.tick >= x.protectedUntil)
    if (gun.pellets) firePellets(state, a, origin, pelletDirections(yaw, pitch, rad(gun.coneDeg! / 2), pelletDraws), targets, map, events)
    else {
      const hit = traceShot(a, origin, dir, targets, map, 'sight', state.animals)
      if (hit) applyShotHit(state, a, gunId, hit, events)
    }
  }

  const recoil = RECOIL.guns[gunId]!
  const [kickYaw, kickPitch] = recoilKick(patternKick(recoil.pattern, a.burst), recoil.wobbleDeg, [random(state), random(state)])
  a.burst += 1
  a.recoil.yaw += kickYaw
  a.recoil.pitch += kickPitch
}

/** The pattern's kick for shot number `burst`: the table entry, then `[0, 0.05 x s]` with `s` = first kick / 0.28 once a spray table has ended (BL-121); a one-entry pattern repeats. */
export function patternKick(pattern: readonly [number, number][], burst: number): [number, number] {
  if (burst < pattern.length) return pattern[burst]!
  return pattern.length === 1 ? pattern[0]! : [0, (0.05 * pattern[0]![1]) / 0.28]
}

/**
 * One shot's recoil in radians, `[yaw, pitch]`: the pattern kick in degrees plus `wobbleScale x wobbleDeg x (2 x draw - 1)` on each axis
 * from the two draws `[0, 1)` (yaw first, then pitch). `wobbleScale` 0 reads the bare pattern (BL-121, C4).
 */
export function recoilKick(kick: readonly [number, number], wobbleDeg: number, draws: readonly [number, number], wobbleScale = 1): [number, number] {
  return [rad(kick[0] + wobbleScale * wobbleDeg * (2 * draws[0] - 1)), rad(kick[1] + wobbleScale * wobbleDeg * (2 * draws[1] - 1))]
}
