// Pure read-only helpers for render, ui and audio (C2).
import { eyeHeight } from './movement'
import { smokeBlocks } from './smoke'
import type { MapData } from '../map/map'
import type { Actor, SimState, Team } from './state'
import { allActors } from './state'
export { magFor } from './state' // the effective magazine size is a pure read; render and audio may read it only through here (architecture.test.ts)
import { ADS_ZOOM, BOT, DEATH, FEEDBACK, GUN_DROPS, PISTOLS, PRICES, RADAR, ROUNDS, SCOPE_GUNS, TICK_RATE, WORLD, guardReach, ticks } from './tuning'
import { spreadRad, zoomOf } from './weapons'

/** Floor number (1 = ground) of a height y; the slab offset is a tolerance so a body just under a floor's top counts as that floor (BL-95). */
export const floorOf = (y: number): number => Math.floor((y + WORLD.slab) / WORLD.floorHeight) + 1

const actorById = (state: SimState, id: number) => allActors(state).find((a) => a.id === id)

/** Half-angle in radians of the cone an actor's next shot falls in (BL-23). 0 for an unknown or unarmed actor. */
export const spread = (state: SimState, actorId: number): number => {
  const a = actorById(state, actorId)
  return a ? spreadRad(a) : 0
}

/** Field-of-view divisor of an actor: 1 at the hip, the gun's zoom when aimed (BL-76). */
export const adsZoom = (state: SimState, actorId: number): number => {
  const a = actorById(state, actorId)
  return a?.alive ? zoomOf(a) : 1 // a dead actor's frozen ADS must not zoom the camera
}

/** True while the actor is aimed with a scoped gun at (nearly) full zoom: the HUD draws the scope and render hides the gun model (BL-79). */
export const scopeShown = (state: SimState, actorId: number): boolean => {
  const a = actorById(state, actorId)
  return !!a && a.alive && a.ads && a.weapon !== null && SCOPE_GUNS.includes(a.weapon) && zoomOf(a) >= 0.95 * ADS_ZOOM[a.weapon]!
}

/** The player's own grenade fuse for the HUD, the world number and the tick sound (BL-55 rule 11): ticks left on the armed grenade in hand, else on his frag in the air; null when nothing counts. */
export const fuseCountdown = (state: SimState): { left: number; text: string; red: boolean } | null => {
  if (!state.player.alive || (state.phase !== 'live' && state.phase !== 'paused')) return null
  const left = state.player.grenadeFuse > 0 ? state.player.grenadeFuse : (state.projectiles.find((p) => p.kind === 'frag' && p.ownerId === state.player.id)?.fuseTicks ?? 0)
  return left > 0 ? { left, text: (left / TICK_RATE).toFixed(1), red: left < TICK_RATE } : null
}

/** Gap in pixels between the crosshair centre and its ticks; it opens up with the player's spread (BL-29). */
export const crosshairGap = (state: SimState): number => FEEDBACK.crosshairBasePx + spread(state, state.player.id) * FEEDBACK.crosshairPxPerRad

/** 1 while a body lies there, then 0 to 1 over the last `fade` seconds of `body`; 0 once removed. Alive actors are 1 (BL-40). */
export function bodyAlpha(state: SimState, actorId: number): number {
  const a = actorById(state, actorId)
  if (!a) return 0
  if (a.alive) return 1
  const left = ticks(DEATH.body) - (state.tick - a.deathTick)
  return left <= 0 ? 0 : Math.min(1, left / ticks(DEATH.fade))
}

/** 0 upright .. 1 fallen over, for the fall animation (BL-40). */
export function fallProgress(state: SimState, actorId: number): number {
  const a = actorById(state, actorId)
  return !a || a.alive ? 0 : Math.min(1, (state.tick - a.deathTick) / ticks(DEATH.fall))
}

const MINIMAP_SHOT_TICKS = 120

/** Ids of the actors a viewer's minimap may draw (C7): teammates, enemies while Echo runs or just after an unsuppressed shot. */
export function visibleOnMinimap(state: SimState, viewerId: number): number[] {
  const actors = allActors(state)
  const viewer = actors.find((a) => a.id === viewerId)
  if (!viewer) return []
  return actors
    .filter((a) => {
      if (a.id === viewerId || !a.alive) return false
      if (a.team === viewer.team) return true
      if (state.tick < state.echoUntilTick[viewer.team]) return true
      return a.lastShotTick > 0 && !a.lastShotSuppressed && state.tick - a.lastShotTick <= MINIMAP_SHOT_TICKS
    })
    .map((a) => a.id)
}

/** Display name (C9): the player is "You"; team A bots are Meridian-2..N and team B bots Ashfall-1..N (N up to 8 on Longshore, 25 and 20 on Ridgeline), in spawn order. */
export function actorName(state: SimState, actorId: number): string {
  if (actorId === state.player.id) return 'You'
  const bot = state.bots.find((b) => b.id === actorId)
  if (!bot) return `#${actorId}`
  const five = (state.bodyguards?.length ?? 0) > 1 // BL-142 rule 3: five bodyguards are "Bodyguard N", and the ordinary bots of team A are numbered without them
  if (bot.guardOf !== null) return five ? `Bodyguard ${bot.guardSlot}` : 'Bodyguard'
  const slot = state.bots.filter((b) => b.team === bot.team && !(five && b.guardOf !== null)).indexOf(bot)
  return bot.team === 'A' ? `${BOT.nameA}-${slot + 2}` : `${BOT.nameB}-${slot + 1}`
}

/** Game clock for the HUD: `m:ss` of the time left, rounded up to whole seconds (10:00 at tick 0, 9:59 at tick 60). */
export function clockText(timeLeft: number): string {
  const s = Math.ceil(timeLeft / ticks(1))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Result for the player's team (A) from the score: win, loss or draw (the same rule as `match_end`). */
export function resultOf(score: { A: number; B: number }): 'win' | 'loss' | 'draw' {
  return score.A > score.B ? 'win' : score.B > score.A ? 'loss' : 'draw'
}

export interface MapBoxDot {
  id: number
  team: Team
  x: number
  z: number
  floor: number
  label: string | null
  kind: 'self' | 'mate' | 'enemy' | 'guard'
  yaw: number
}
/** A living animal on the map box (BL-140 rule 13): no id, team or floor; the 45 fighter dots are in `dots` and never include one. */
export interface MapBoxAnimal {
  kind: 'brindle' | 'rover' | 'raker'
  x: number
  z: number
}
export interface MapBoxModel {
  boxes: { x0: number; z0: number; x1: number; z1: number; top: number; material: string }[]
  dots: MapBoxDot[]
  animals: MapBoxAnimal[]
  playerFloor: number
  floorLabel: string
}

/** Top view of the whole battlefield (BL-95): footprints ascending by top, one dot per living fighter at its exact position. */
const boxListCache = new WeakMap<MapData, MapBoxModel['boxes']>() // the map is static data, so the sorted list is built once per map
function sortedBoxes(map: MapData): MapBoxModel['boxes'] {
  let list = boxListCache.get(map)
  if (!list) boxListCache.set(map, (list = map.boxes.map((b) => ({ x0: b.min[0], z0: b.min[2], x1: b.max[0], z1: b.max[2], top: b.max[1], material: b.material })).sort((a, b) => a.top - b.top)))
  return list
}

export function mapBoxModel(state: SimState, map: MapData): MapBoxModel {
  const player = state.player
  const boxes = sortedBoxes(map)
  const dots = allActors(state)
    .filter((a) => a.alive)
    .map((a): MapBoxDot => {
      const floor = floorOf(a.pos[1])
      return {
        id: a.id,
        team: a.team,
        x: a.pos[0],
        z: a.pos[2],
        floor,
        label: floor >= 2 ? String(floor) : null,
        kind: a.id === player.id ? 'self' : a.team !== player.team ? 'enemy' : a.guardOf !== null ? 'guard' : 'mate',
        yaw: a.yaw,
      }
    })
  const animals = (state.animals ?? []).filter((a) => a.hp > 0).map((a): MapBoxAnimal => ({ kind: a.kind, x: a.pos[0], z: a.pos[2] }))
  const playerFloor = floorOf(player.pos[1])
  return { boxes, dots, animals, playerFloor, floorLabel: `Floor ${playerFloor}` }
}

export interface RadarBlip {
  id: number
  team: Team
  bearing: number
  dist: number
  floor: number
  exact: boolean
  sameFloor: boolean
  /** the viewer's own living bodyguard (BL-96 guard ring) */
  guard: boolean
}
export interface RadarModel {
  radius: number
  blips: RadarBlip[]
  walls: { corners: [number, number][] }[]
}

const wallCache = new WeakMap<MapData, [number, number, number, number][]>()
/** The footprints [x0, z0, x1, z1] of the boxes the radar draws as walls (BL-96): tall, thick, not glass, not part of a stair flight. Once per map. */
function wallBoxes(map: MapData): [number, number, number, number][] {
  let list = wallCache.get(map)
  if (!list) {
    const flights = (map.buildings ?? []).flatMap((b) => b.flights)
    list = []
    for (const b of map.boxes) {
      const [x0, y0, z0] = b.min
      const [x1, y1, z1] = b.max
      if (y1 < (map.floorTop ?? 0) + RADAR.wallTop || y1 - y0 < RADAR.wallThick || b.material === 'glass') continue
      if (map.floorTop !== undefined && y0 > map.floorTop) continue // a roof or a header over a way through (BL-209 rule 9)
      if (flights.some((f) => x0 >= f.x0 && x1 <= f.x1 && z0 >= f.z0 && z1 <= f.z1)) continue
      list.push([x0, z0, x1, z1])
    }
    wallCache.set(map, list)
  }
  return list
}

/** Radar of the held gun's range (BL-96), turning with `yaw`; null for a dead viewer. Enemy blips snap to 3 m cell centres unless Echo Ping runs (BL-59). */
export function radarModel(state: SimState, map: MapData, viewerId: number): RadarModel | null {
  const viewer = actorById(state, viewerId)
  if (!viewer || !viewer.alive) return null
  const radius = guardReach(viewer.weapon)
  const [vx, vy, vz] = viewer.pos
  const sin = Math.sin(viewer.yaw)
  const cos = Math.cos(viewer.yaw)
  const echo = state.tick < state.echoUntilTick[viewer.team]
  const snap = (v: number): number => (Math.floor(v / RADAR.cell) + 0.5) * RADAR.cell
  const blips: RadarBlip[] = []
  for (const a of allActors(state)) {
    if (a.id === viewerId || !a.alive || Math.hypot(a.pos[0] - vx, a.pos[1] - vy, a.pos[2] - vz) > radius) continue
    const mate = a.team === viewer.team
    const exact = mate || echo
    const dx = (exact ? a.pos[0] : snap(a.pos[0])) - vx
    const dz = (exact ? a.pos[2] : snap(a.pos[2])) - vz
    const bearing = ((Math.atan2(dx * cos - dz * sin, -dx * sin - dz * cos) * 180) / Math.PI + 360) % 360
    const floor = floorOf(a.pos[1])
    blips.push({ id: a.id, team: a.team, bearing, dist: Math.hypot(dx, dz), floor, exact, sameFloor: floor === floorOf(vy), guard: a.guardOf === viewerId })
  }
  const walls: RadarModel['walls'] = []
  for (const [x0, z0, x1, z1] of wallBoxes(map)) {
    if (x1 < vx - radius || x0 > vx + radius || z1 < vz - radius || z0 > vz + radius) continue
    // offsets from the viewer: x to the right, z = -forward, so +forward is drawn up
    walls.push({
      corners: ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as [number, number][]).map(([x, z]): [number, number] => {
        const dx = x - vx
        const dz = z - vz
        return [dx * cos - dz * sin, dx * sin + dz * cos]
      }),
    })
  }
  return { radius, blips, walls }
}

/** BL-201 rule 7: the living player's eye is inside a smoke cloud. */
export function inSmoke(state: SimState): boolean {
  const p = state.player
  const eye: [number, number, number] = [p.pos[0], p.pos[1] + eyeHeight(p.stance), p.pos[2]]
  return p.alive && smokeBlocks(state.clouds, eye, eye)
}

/**
 * BL-207 rule 4: the dropped gun E would take in the step of `tick` (default: the next one), or null: a living actor, phase live, switch lock 0,
 * the nearest gun at most `GUN_DROPS.radius` away (3D), a tie to the lowest id (`guns` is in id order). A gun is not taken in its drop tick.
 */
export function gunInReach(state: SimState, a: Actor, tick: number = state.tick + 1): SimState['guns'][number] | null {
  if (!a.alive || state.phase !== 'live' || a.switchLock > 0) return null
  let best: SimState['guns'][number] | null = null
  let bestD: number = GUN_DROPS.radius + 1e-9
  for (const g of state.guns) {
    const d = Math.hypot(a.pos[0] - g.pos[0], a.pos[1] - g.pos[1], a.pos[2] - g.pos[2])
    if (g.dropTick < tick && tick - g.dropTick < GUN_DROPS.lifeTicks && (best ? d < bestD : d <= bestD)) [best, bestD] = [g, d]
  }
  return best
}

/** BL-215 rule 2: buying is open in the freeze and the first 15 s of the round, to a living player within 8 m (flat) of a pad of his team. */
export function buyOpen(state: SimState, map: MapData): boolean {
  const r = state.round
  const p = state.player
  if (!r || state.phase !== 'live' || !p.alive || r.over > 0) return false
  if (r.freeze === 0 && ticks(ROUNDS.time) - state.timeLeft >= ticks(ROUNDS.buy)) return false
  return map.spawns.some((s) => s.team === p.team && Math.hypot(s.pos[0] - p.pos[0], s.pos[2] - p.pos[2]) <= ROUNDS.buyRange)
}

/** The match money and the bought guns the player holds, in the shape of the economy session (BL-216); `side` is null with only the P-10. */
export function roundWallet(state: SimState): { money: number; main: string | null; side: string | null } {
  const l = state.player.loadout
  const guns = l ? [l.primary, l.primary2, l.secondary].filter((g): g is string => g !== null) : []
  return { money: state.round?.money ?? 0, main: guns.find((g) => !PISTOLS.includes(g)) ?? null, side: guns.find((g) => g !== 'p10' && PISTOLS.includes(g)) ?? null }
}

export type RoundBuy = { ok: true } | { ok: false; reason: 'not_for_sale' | 'not_in_window' | 'owned' | 'not_enough_money' }

export function buyCheck(state: SimState, map: MapData, id: string): RoundBuy {
  if (id === 'p10' || !Object.hasOwn(PRICES, id)) return { ok: false, reason: 'not_for_sale' }
  if (!buyOpen(state, map)) return { ok: false, reason: 'not_in_window' }
  const l = state.player.loadout
  if (l && [l.primary, l.primary2, l.secondary].includes(id)) return { ok: false, reason: 'owned' }
  return state.round!.money < PRICES[id]! ? { ok: false, reason: 'not_enough_money' } : { ok: true }
}

/**
 * BL-217: the teammate the camera of a dead player follows on an `elimination` map: `current` while he lives, the next living one (by id, wrapping)
 * on a click or when he dies. With none alive it stays `current`. null: the camera is the player's.
 */
export function watchTarget(state: SimState, map: MapData, current: number | null, next: boolean): number | null {
  if (!map.elimination || state.player.alive) return null
  const ids = state.bots.filter((b) => b.alive && b.team === state.player.team).map((b) => b.id)
  if (ids.length === 0) return current
  if (current !== null && ids.includes(current) && !next) return current
  return ids.find((id) => id > (current ?? 0)) ?? ids[0]!
}
