// Hitscan resolution, hit zones, damage falloff, kills and health regeneration (BL-15, BL-19 to BL-21, C3).
import type { MapData, Vec3 } from '../map/map'
import { actorBox, bodyHeight } from './movement'
import { boxGridOf } from './grid'
import { type RayMode, rayBoxFace, raycastBoxes, segmentClear } from './raycast'
import { animalBox, hurtAnimal, rayTargets } from './animals'
import { type Actor, type Animal, type SimEvent, type SimState, allActors } from './state'
import { ARMOUR, BODY, GUNS, HEALTH, MATCH, ZONE_MULTIPLIER, ticks } from './tuning'

export type Zone = 'head' | 'body' | 'limb'

/** Damage of one bullet at a distance, before the zone multiplier: linear between the two falloff ranges (BL-19). */
export function falloffDamage(gunId: string, distance: number): number {
  const g = GUNS[gunId]!
  if (distance <= g.rangeNear) return g.damageNear
  if (distance >= g.rangeFar) return g.damageFar
  return g.damageNear + ((g.damageFar - g.damageNear) * (distance - g.rangeNear)) / (g.rangeFar - g.rangeNear)
}

/** Zone multiplier (BL-20): head x4, body x1, limb x0.75 for every gun. */
export const zoneMultiplier = (zone: Zone): number => ZONE_MULTIPLIER[zone]

export const gunDamage = (gunId: string, distance: number, zone: Zone): number => falloffDamage(gunId, distance) * zoneMultiplier(zone)

/** Hit zone of a height above the actor's feet: head = top 0.25 m, limbs = bottom half of a crouching box or 0.9 m standing (C3). */
export function zoneAtHeight(a: Pick<Actor, 'stance'>, heightAboveFeet: number): Zone {
  const top = bodyHeight(a.stance)
  if (heightAboveFeet >= top - BODY.headZone) return 'head'
  const limbTop = top === BODY.standHeight ? BODY.limbZoneStand : top / 2
  return heightAboveFeet < limbTop ? 'limb' : 'body'
}

export interface ShotHit {
  t: number
  pos: Vec3
  normal: Vec3
  target: Actor | null // null: a map box or an animal
  zone: Zone | null
  animal?: Animal | null // the animal the ray ended at (BL-140 rule 6); absent or null otherwise
}

/**
 * One ray against the map boxes and the living enemy boxes; the nearest wins. Dead actors, teammates and the shooter
 * do not block the bullet (BL-8, BL-15); in `sight` mode glass does not either (BL-86). `dir` must be a unit vector.
 */
export function traceShot(shooter: Actor, origin: Vec3, dir: Vec3, actors: Actor[], map: MapData, mode: RayMode = 'solid', animals?: readonly Animal[]): ShotHit | null {
  const nearest: { hit: ShotHit | null } = { hit: null }
  const consider = (t: number, normal: Vec3, target: Actor | null, animal: Animal | null = null): void => {
    if (nearest.hit && t >= nearest.hit.t) return
    const pos: Vec3 = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t]
    nearest.hit = { t, pos, normal, target, zone: target ? zoneAtHeight(target, pos[1] - target.pos[1]) : null, animal }
  }
  boxGridOf(map)
  const hitBox = raycastBoxes(origin, dir, map.boxes, Infinity, mode) // the nearest box, the lowest index among equal distances (BL-135)
  if (hitBox) {
    const h = rayBoxFace(origin, dir, map.boxes[hitBox.index]!, Infinity, mode)
    if (h) consider(h.t, h.normal, null)
  }
  for (const a of actors) {
    if (!a.alive || a.id === shooter.id || a.team === shooter.team) continue
    const h = rayBoxFace(origin, dir, actorBox(a), nearest.hit ? nearest.hit.t : Infinity)
    if (h) consider(h.t, h.normal, a)
  }
  if (animals) {
    for (const { animal, box } of rayTargets(animals, origin)) {
      const h = rayBoxFace(origin, dir, box, nearest.hit ? nearest.hit.t : Infinity)
      if (h) consider(h.t, h.normal, null, animal)
    }
  }
  return nearest.hit
}

/** Applies one bullet hit: emits `hit` (and `kill` when HP reaches 0). Returns nothing; the state and events are updated. */
export function applyShotHit(state: SimState, shooter: Actor, gunId: string, hit: ShotHit, events: SimEvent[]): void {
  const target = hit.target
  if (hit.animal) {
    // BL-140 rule 6: the gun's damage with its falloff, one zone x1, no armour; no `hit`, no score, no feed line
    hurtAnimal(state, hit.animal, shooter.id, gunId, falloffDamage(gunId, hit.t), hit.pos, events)
    return
  }
  if (!target || !hit.zone) {
    events.push({ type: 'hit', tick: state.tick, actorId: shooter.id, pos: hit.pos, normal: hit.normal, weapon: gunId })
    return
  }
  dealDamage(state, shooter, target, gunId, gunDamage(gunId, hit.t, hit.zone), hit.zone, hit.pos, hit.normal, events)
}

/**
 * The armour rule of BL-119, for one bullet or pellet of damage `d`: a body hit, or a head hit on an actor with a helmet, meets
 * armour while it is above 0 and the gun has a `pen`; limb hits, blasts and drone hits (no zone) never do. Returns the damage the
 * armour absorbed, `min(d x (1 - pen), absorbCap x armour)`, and wears the armour by `wear` of it.
 */
function absorbByArmour(target: Actor, gunId: string, d: number, zone: Zone | null): number {
  const pen = GUNS[gunId]?.pen
  const covered = zone === 'body' || (zone === 'head' && target.helmet)
  if (pen === undefined || !covered || target.armour <= 0) return 0
  const absorbed = Math.min(d * (1 - pen), ARMOUR.absorbCap * target.armour)
  target.armour -= ARMOUR.wear * absorbed
  return absorbed
}

/** Subtracts damage, logs it for assists and emits `hit` (zone absent for explosions) and, at 0 HP, `kill` with the credit (BL-20, BL-45). */
function dealDamage(state: SimState, shooter: Actor, target: Actor, gunId: string, damage: number, zone: Zone | null, pos: Vec3, normal: Vec3 | undefined, events: SimEvent[]): void {
  if (state.tick < target.protectedUntil) return // spawn shield (BL-44): no damage, no log entry, no hit, no kill
  const absorbed = absorbByArmour(target, gunId, damage, zone)
  const hpLoss = damage - absorbed
  target.hp -= hpLoss
  target.lastDamageTick = state.tick
  const span = ticks(MATCH.assistWindow)
  target.damageLog = target.damageLog.filter((d) => state.tick - d.tick <= span)
  target.damageLog.push({ from: shooter.id, tick: state.tick, amount: hpLoss }) // assists count HP lost after armour (BL-45, BL-119)
  const hit: SimEvent = { type: 'hit', tick: state.tick, actorId: shooter.id, targetId: target.id, pos, weapon: gunId, damage: hpLoss, armourAbsorbed: absorbed }
  if (normal) hit.normal = normal
  if (zone) hit.zone = zone
  events.push(hit)
  if (target.hp > 0) return
  target.hp = 0
  target.alive = false
  target.deathTick = state.tick
  target.vel = [0, 0, 0]
  target.deaths += 1
  if (shooter.id !== target.id) {
    // A self-kill is a death only: no kill, no score, no assists (BL-45).
    shooter.kills += 1
    state.score[shooter.team] += 1
    creditAssists(state, shooter, target)
  }
  target.damageLog = []
  const kill: SimEvent = { type: 'kill', tick: state.tick, actorId: shooter.id, targetId: target.id, weapon: gunId }
  if (zone) kill.zone = zone
  events.push(kill)
}

/**
 * BL-91: the tick the player dies, a living bodyguard dies with him: no credit, no assist, no score, no damage log, no `hit`;
 * one `kill` with no `actorId` and weapon `link`. The shield does not stop it (it is not damage). Called once per tick after the actors acted.
 */
export function linkDeath(state: SimState, events: SimEvent[]): void {
  if (state.player.alive || state.player.deathTick !== state.tick) return
  for (const b of state.bots) {
    if (b.guardOf !== state.player.id || !b.alive) continue
    b.hp = 0
    b.alive = false
    b.deathTick = state.tick
    b.vel = [0, 0, 0]
    b.deaths += 1
    b.damageLog = []
    events.push({ type: 'kill', tick: state.tick, targetId: b.id, weapon: 'link' })
  }
}

export interface BlastSpec {
  weapon: string // id carried by the explosion, hit and kill events
  damage: number // at the centre; falls linearly to 0 at `radius`
  radius: number
  selfScale?: number // share of the damage the owner takes (default 1)
  selfRadius?: number // the owner is hurt only closer than this (default: `radius`)
}

/**
 * One explosion (BL-84; built generic so the frag grenade and Barrage can reuse it): every living actor whose box centre
 * is inside `radius` (3D, from `centre`) and seen from the centre with a `sight` ray (glass passes) takes
 * `damage * (1 - d / radius)`. Teammates of the owner take none; the owner takes `selfScale` of it, and only closer than `selfRadius`.
 * Emits one `explosion`, then a `hit` (and `kill`) per actor.
 */
export function blast(state: SimState, owner: Actor, centre: Vec3, spec: BlastSpec, actors: Actor[], map: MapData, events: SimEvent[]): void {
  events.push({ type: 'explosion', tick: state.tick, actorId: owner.id, pos: centre, weapon: spec.weapon, radius: spec.radius })
  boxGridOf(map)
  for (const a of actors) {
    if (!a.alive || state.tick < a.protectedUntil || (a.team === owner.team && a.id !== owner.id)) continue
    if (a.id === owner.id && spec.selfScale === 0) continue // BL-55 rule 5: immune like a protected actor: no hit, no log entry, no lastDamageTick
    const box = actorBox(a)
    const mid: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
    const d = Math.hypot(mid[0] - centre[0], mid[1] - centre[1], mid[2] - centre[2])
    if (d >= (a.id === owner.id ? (spec.selfRadius ?? spec.radius) : spec.radius) || !segmentClear(map.boxes, centre, mid, 'sight')) continue
    const scale = a.id === owner.id ? (spec.selfScale ?? 1) : 1
    dealDamage(state, owner, a, spec.weapon, spec.damage * (1 - d / spec.radius) * scale, null, centre, undefined, events)
  }
  for (const an of state.animals ?? []) {
    // BL-140 rule 7: a living animal whose box centre is inside the radius with a clear sight line; one animal event per animal
    if (an.hp <= 0) continue
    const mid = boxCentre(animalBox(an))
    const d = Math.hypot(mid[0] - centre[0], mid[1] - centre[1], mid[2] - centre[2])
    if (d >= spec.radius || !segmentClear(map.boxes, centre, mid, 'sight')) continue
    hurtAnimal(state, an, owner.id, spec.weapon, spec.damage * (1 - d / spec.radius), centre, events)
  }
}

const boxCentre = (box: { min: Vec3; max: Vec3 }): Vec3 => [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]

/** Everyone but the killer and the victim (self-damage from a blast) who dealt 20 or more damage to the victim in the 5 s up to the kill gets one assist (BL-45). */
function creditAssists(state: SimState, killer: Actor, victim: Actor): void {
  const dealt = new Map<number, number>()
  for (const d of victim.damageLog) {
    if (d.from === killer.id || d.from === victim.id || state.tick - d.tick > ticks(MATCH.assistWindow)) continue
    dealt.set(d.from, (dealt.get(d.from) ?? 0) + d.amount)
  }
  for (const [id, amount] of dealt) {
    if (amount < MATCH.assistDamage) continue
    const helper = allActors(state).find((a) => a.id === id)
    if (helper) helper.assists += 1
  }
}

/** Health comes back 4 s after the last hit and is full again 2 s later (BL-21). */
export function regenerate(state: SimState, a: Actor): void {
  if (!a.alive || a.hp >= HEALTH.max) return
  if (state.tick - a.lastDamageTick < ticks(HEALTH.regenDelay)) return
  a.hp = Math.min(HEALTH.max, a.hp + HEALTH.max / ticks(HEALTH.regenFull))
}
