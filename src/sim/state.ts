// World state as plain data (BL-R5, BL-R6): numeric ids, JSON-serialisable, no classes or functions.
import type { MapData, Vec3 } from '../map/map'
import { boxGridOf, waypointGridOf } from './grid'
import { ARMOUR, ATTACHMENTS, BRINDLE, GRENADES, GUNS, HEALTH, MATCH, RAKER, ROUNDS, ROVER, SMOKE, ticks } from './tuning'

export type Team = 'A' | 'B'
export type Stance = 'stand' | 'crouch' | 'slide' | 'air'
export type Phase = 'menu' | 'loadout' | 'live' | 'paused' | 'ended'
export type Mode = 'tdm' | 'control'
export type Difficulty = 'recruit' | 'regular' | 'veteran'

/** Bit positions of the held-keys mask (C5). Tab and Esc are UI-only and have no bit. */
export const BUTTONS = {
  fire: 0,
  ads: 1,
  sprintToggle: 2,
  crouch: 3,
  jump: 4,
  reload: 5,
  grenade: 6,
  weapon1: 7,
  weapon2: 8,
  reward3: 9,
  reward4: 10,
  reward5: 11,
  weapon3: 12,
  smoke: 13,
  interact: 14, // BL-207: take a dropped gun
} as const
export type ButtonName = keyof typeof BUTTONS
export const BUTTON_NAMES = Object.keys(BUTTONS) as ButtonName[]
export const buttonMask = (name: ButtonName): number => 1 << BUTTONS[name]

export interface InputFrame {
  id: number
  seq: number
  buttons: number
  moveX: number
  moveZ: number
  yaw: number
  pitch: number
  buy?: string // the player's buy order of this tick on a `rounds` map (BL-215)
}

/** Events the sim emits (C6). Only the fields of the event's row are present. */
export interface SimEvent {
  type: 'shot' | 'hit' | 'kill' | 'spawn' | 'streak' | 'explosion' | 'shell' | 'reload' | 'match_end' | 'capture' | 'pickup' | 'refill' | 'animal_hit' | 'animal_down' | 'animal_up' | 'scratch' | 'gun_pickup'
  tick: number
  actorId?: number
  ownerId?: number
  targetId?: number
  pos?: Vec3
  normal?: Vec3
  weapon?: string
  zone?: 'head' | 'body' | 'limb'
  damage?: number // `hit`: the HP loss after armour (BL-119)
  armourAbsorbed?: number // `hit` on an actor: the damage the armour took, 0 when armour did not apply (BL-119)
  suppressed?: boolean
  used?: boolean
  done?: boolean
  winner?: 'A' | 'B' | 'draw'
  scores?: { A: number; B: number }
  point?: 'A' | 'B' | 'C'
  team?: Team
  gained?: number[] // `pickup`: the rounds added to each slot's reserve (BL-132)
  animalId?: number // `scratch`: the Raker's animal id (BL-148)
  radius?: number // `explosion`: the blast radius in metres, 7 for a Petrel, 50 for a frag (BL-84, BL-55)
  armourLost?: number // `scratch`: the armour points taken (BL-148)
  hpLost?: number // `scratch`: the HP taken, 0 while the soldier had armour (BL-148)
}

export type AnimalKind = 'brindle' | 'rover' | 'raker'

/** One animal (BL-140, BL-147, BL-148): the same 16 fields for the Brindle, the Rover and the Raker; the fields a kind does not use stay at their start value. Plain data. */
export interface Animal {
  id: number // its own id space (`nextAnimalId`), never an actor id
  kind: AnimalKind
  pos: Vec3 // feet
  yaw: number
  hp: number // 0 = down
  goal: [number, number] | null // Brindle: the wander goal x, z; roamer: the x, z of its goal waypoint; a Raker in straight mode keeps it null (see `straight`)
  goalUntil: number // Brindle: the tick its goal is replaced
  standUntil: number // stands still while tick < this (after a revive)
  reviveAt: number // the tick it revives, 0 while alive
  targetId: number | null // Raker: the locked actor id
  nextScratchTick: number
  path: number[] // waypoint indices still to walk (roamers)
  planAt: number // a Raker plans an A* path only with tick >= planAt
  lockCheck: [number, number] | null // Raker: [tick, flat distance] of the lock timeout (BL-148 rule 2 d)
  ignoreUntil: [number, number] | null // Raker: [actor id, tick]: that soldier is no candidate while tick < the second number
  straight: boolean // Raker: in straight mode (BL-148 rule 3): closing in on the target without a path (amended fix-1: a flag, no longer a goal marker)
}

/** One soldier: the player or a bot. Fields below the line are movement bookkeeping. */
export interface Actor {
  id: number
  team: Team
  pos: Vec3 // feet
  vel: Vec3
  yaw: number // input values
  pitch: number
  aimYaw: number // include recoil
  aimPitch: number
  hp: number
  armour: number // 0..100; 100 at every spawn, never regenerates (BL-119)
  helmet: boolean // true at every spawn; a head hit meets armour only while it is true and armour > 0 (BL-119)
  alive: boolean
  weapon: string | null // null before M1
  attachment: string | null
  mag: number
  stance: Stance
  sprinting: boolean
  ads: boolean
  recoil: { yaw: number; pitch: number }
  streak: number
  rewards: string[]
  grenades: number
  grenadeFuse: number // ticks left on the armed grenade in hand, 0 when none (BL-55 rule 3)
  grenadeHeld: boolean // the grenade bit was set the last tick the sim read it; kept over a respawn (BL-55 rule 3)
  smokes: number // smoke grenades left (BL-201), the player only
  smokeHeld: boolean // as `grenadeHeld`, for H
  kills: number
  deaths: number
  assists: number
  lastShotTick: number
  lastShotWeapon: string | null // the gun of the last shot; read by ownBoltShot (BL-160), not hashed, not in the log line
  lastShotSuppressed: boolean
  // ---- movement bookkeeping
  grounded: boolean
  slideTicks: number
  slideCooldown: number // ticks left
  slideDir: [number, number]
  fireLock: number // ticks until a shot is allowed
  switchLock: number // ticks of weapon switch left (M1)
  reloading: boolean
  reloadTicks: number // ticks left of the reload
  loadout: { primary: string; primary2: string | null; secondary: string | null } | null // slots 0, 1, 2 (BL-90); an empty slot 3 is null (BL-192)
  ownLoadout: Actor['loadout'] // the guns before the first take of this life, null without a take (BL-207)
  slot: 0 | 1 | 2 // the slot in hand
  mags: [number, number, number] // magazine of each stowed gun by slot; `mag` is the one in hand, so mags[slot] is not used
  reserve: [number, number, number] // rounds in reserve of each slot's gun; unlike `mags`, the entry of the slot in hand is used (BL-122)
  refill: [number, number, number] // the player's free-refill timer of each slot: ticks left, 0 = none running (BL-133); never used for bots
  adsT: number // 0 hip .. 1 fully aimed: the ADS interpolation (C4)
  triggerArmed: boolean // a semi-auto press waiting for the lock to end
  burst: number // consecutive shots, the index into the recoil pattern
  lastDamageTick: number // for health regeneration (BL-21)
  deathTick: number // tick of the last death (respawn timer, body fade; BL-31, BL-40)
  damageLog: { from: number; tick: number; amount: number }[] // damage taken in the last assist window, for assists (BL-45)
  protectedUntil: number // no bullet or blast damage while state.tick < this; set by `respawn` (BL-43, BL-44); 0 = none
  guardOf: number | null // the player's id for the bodyguard, null for everyone else (BL-91)
  guardSlot: number | null // 1 to 5: the bodyguard's slot (1 for the single bodyguard of a one-guard map), null for everyone else (BL-142)
  input: InputFrame // the last frame used; missing frames repeat it (C5)
}

export interface SimState {
  tick: number
  phase: Phase
  mode: Mode
  difficulty: Difficulty
  seed: number
  mapId: string // `map.id` at `createState` (BL-97, C7), so a replay and a log say which map it ran on
  rng: number // gun RNG state, a plain number (BL-R2)
  score: { A: number; B: number }
  timeLeft: number // ticks
  player: Actor
  bots: Actor[]
  projectiles: { id: number; kind: 'frag' | 'smoke' | 'shell' | 'missile'; ownerId: number; pos: Vec3; vel: Vec3; fuseTicks: number }[]
  clouds: { id: number; pos: Vec3; ticksLeft: number }[] // open smoke clouds (BL-201)
  drones: { id: number; ownerId: number; pos: Vec3; endTick: number }[]
  echoUntilTick: { A: number; B: number }
  points: { id: 'A' | 'B' | 'C'; owner: Team | null; capturingTeam: Team | null; progress: number; contested: boolean }[]
  events: SimEvent[] // debug log: the last 256 events
  nextId: number
  pickups: { id: number; pos: Vec3; dropTick: number }[] // ammo crates in drop order (BL-132)
  nextPickupId: number // its own counter, so a drop moves no projectile or drone id
  guns: { id: number; weapon: string; mag: number; reserve: number; pos: Vec3; dropTick: number }[] // dropped guns in drop order (BL-207)
  nextGunId: number // its own counter, as `nextPickupId`
  bodyguard: { primary: string; secondary: string } | null // the picks for actor 2, whom `spawnBots` tags; null: no bodyguard (BL-91); always `bodyguards[0] ?? null`
  bodyguards: { primary: string; secondary: string }[] | null // the picks of the slot bots in slot order (actors 2 to 1 + n); null: no bodyguards (BL-145)
  respawnLoadout: { primary: string; primary2: string | null; secondary: string | null } | null // the player's loadout at every respawn; null: his own (BL-192, C7)
  animals: Animal[] // the map's `animals` then its `roamers`, in that order; [] on a map without (BL-140, BL-147)
  nextAnimalId: number // its own counter: 1 at `createState`, 1 + the animals after it (BL-140)
  animalRng: number // the animals' own random stream, `(seed ^ BRINDLE.rngSalt) >>> 0`; 0 on a map without animals
  /** Only on a `rounds` map (BL-214 to BL-216); `timeLeft` is then the time of the round. `freeze` and `over` are ticks left, 0 = not running. */
  round?: { n: number; freeze: number; over: number; wins: { A: number; B: number }; money: number; losses: number }
}

export const PLAYER_ID = 1

/** BL-94: players per team on a map: the smaller of `MATCH.maxTeamSize` and the spawns of either team (Saltworks 6, Longshore 8). */
export const teamSize = (map: MapData): number =>
  Math.min(MATCH.maxTeamSize, map.spawns.filter((s) => s.team === 'A').length, map.spawns.filter((s) => s.team === 'B').length)
/** BL-142: the bodyguards of a match on this map, 0, 1 or 5; absent in the map data means 1. */
export const bodyguardsOf = (map: MapData): number => map.bodyguards ?? 1
/** BL-142, BL-146: the bodyguards that are ADDED to team A, 5 on Ridgeline; a one-guard map adds none (its one bodyguard is one of the `teamSize - 1` bots). */
export const addedGuards = (map: MapData): number => (bodyguardsOf(map) > 1 ? bodyguardsOf(map) : 0)
/** BL-146: actors on a team: team B is `teamSize(map)`, team A is `teamSize(map)` plus the added bodyguards (the player counts in it). Ridgeline 25 and 20, Longshore 8 and 8, Saltworks 6 and 6. */
export const teamCount = (map: MapData, team: Team): number => teamSize(map) + (team === 'A' ? addedGuards(map) : 0)
export const EVENT_LOG_CAP = 256

export function emptyFrame(id: number, yaw = 0): InputFrame {
  return { id, seq: 0, buttons: 0, moveX: 0, moveZ: 0, yaw, pitch: 0 }
}

export function createActor(id: number, team: Team, pos: Vec3, yaw: number): Actor {
  return {
    id,
    team,
    pos: [...pos],
    vel: [0, 0, 0],
    yaw,
    pitch: 0,
    aimYaw: yaw,
    aimPitch: 0,
    hp: HEALTH.max,
    armour: ARMOUR.start,
    helmet: true,
    alive: true,
    weapon: null,
    attachment: null,
    mag: 0,
    stance: 'stand',
    sprinting: false,
    ads: false,
    recoil: { yaw: 0, pitch: 0 },
    streak: 0,
    rewards: [],
    grenades: 0,
    grenadeFuse: 0,
    grenadeHeld: false,
    smokes: 0,
    smokeHeld: false,
    kills: 0,
    deaths: 0,
    assists: 0,
    lastShotTick: 0,
    lastShotWeapon: null,
    lastShotSuppressed: false,
    grounded: true,
    slideTicks: 0,
    slideCooldown: 0,
    slideDir: [0, 0],
    fireLock: 0,
    switchLock: 0,
    reloading: false,
    reloadTicks: 0,
    loadout: null,
    ownLoadout: null,
    slot: 0,
    mags: [0, 0, 0],
    reserve: [0, 0, 0],
    refill: [0, 0, 0],
    adsT: 0,
    triggerArmed: false,
    burst: 0,
    lastDamageTick: 0,
    deathTick: 0,
    damageLog: [],
    protectedUntil: 0,
    guardOf: null,
    guardSlot: null,
    input: emptyFrame(id, yaw),
  }
}

/** The actor's attachment as it applies to a slot: none on a taken gun whose id is not that slot's own (BL-207 rule 6). */
export const attachmentAt = (a: Actor, slot: number): string | null => {
  const own = a.ownLoadout
  return !own || slotGun(a, slot) === [own.primary, own.primary2, own.secondary][slot] ? a.attachment : null
}

/** Magazine size of `gun` in `slot` for this actor: Extended mag (+50%, rounded down, C11) applies to the primary only. */
export const magFor = (a: Actor, gun: string, slot: number = a.slot): number => {
  const mag = GUNS[gun]!.mag
  return attachmentAt(a, slot) === 'extmag' && (a.ownLoadout ?? a.loadout)?.primary === gun ? Math.floor(mag * ATTACHMENTS.extmagMag) : mag
}

/** The gun of a slot, or null when the slot is empty. */
export const slotGun = (a: Actor, slot: number): string | null =>
  a.loadout ? [a.loadout.primary, a.loadout.primary2, a.loadout.secondary][slot] ?? null : null

/** A full reserve for each slot of the actor's loadout: the gun's `reserve`, never changed by an attachment; an empty slot holds 0 (BL-122). */
export const fullReserve = (a: Actor): [number, number, number] =>
  [0, 1, 2].map((s) => (slotGun(a, s) ? GUNS[slotGun(a, s)!]!.reserve : 0)) as [number, number, number]

/** Gives an actor its guns (BL-90), slot 1 in hand, every magazine and every reserve full. `primary2` is null for a bot. */
export function equip(a: Actor, primary: string, secondary: string | null, primary2: string | null = null): void {
  a.loadout = { primary, primary2, secondary }
  a.slot = 0
  a.weapon = primary
  a.mag = magFor(a, primary)
  a.mags = [0, primary2 ? magFor(a, primary2) : 0, secondary ? magFor(a, secondary) : 0]
  a.reserve = fullReserve(a)
}

export interface StartOptions {
  mode: Mode
  difficulty: Difficulty
  seed: number
  /** The player's guns (BL-57, BL-90); Kestrel, Hornet and P-10 when absent, so a match is a function of (map, options, frames). */
  loadout?: { primary: string; secondary: string | null; primary2?: string | null }
  /** The loadout the player (id 1) gets at every respawn (BL-192); null or absent: his own loadout, as always. */
  respawnLoadout?: { primary: string; primary2: string | null; secondary: string | null } | null
  /** The guns of the player's bodyguard (BL-91); null or absent: no bodyguard, so every existing call is unaffected. */
  bodyguard?: { primary: string; secondary: string } | null
  /** The picks of every bodyguard in slot order (BL-145); wins over `bodyguard`, which applies to all slots; null: none; a short array is filled with Kestrel and P-10. */
  bodyguards?: { primary: string; secondary: string }[] | null
  /** Ordinary fighters a side, 1 to `teamSize(map)` (BL-141, BL-146): the only carrier is `__game.start`; anything else is ignored and the map's own size is used. The added bodyguards are not counted. */
  perSide?: number
}

/** A fresh match state: the player on the first team A spawn (C9: the player is Meridian slot 1). */
export function createState(map: MapData, opts: StartOptions, phase: Phase = 'live'): SimState {
  const spawn = map.spawns.find((s) => s.team === 'A')
  if (!spawn) throw new Error('map has no team A spawn')
  boxGridOf(map) // the index of BL-135, built once per map: every ray of the match goes through it
  waypointGridOf(map)
  const bodyguards = guardPicks(map, opts)
  const player = createActor(PLAYER_ID, 'A', spawn.pos, spawn.yaw)
  const primary = opts.loadout?.primary ?? 'kestrel'
  const primary2 = opts.loadout?.primary2 !== undefined ? opts.loadout.primary2 : primary === 'hornet' ? 'kestrel' : 'hornet'
  player.grenades = GRENADES.start // BL-55 rule 2: the player only, once a game (a round on a `rounds` map)
  player.smokes = SMOKE.start // BL-201 rule 1
  if (map.rounds) equip(player, 'p10', null) // BL-214 rule 5: a round match starts with the pistol only, whatever the picks
  else equip(player, primary, opts.loadout?.secondary !== undefined ? opts.loadout.secondary : 'p10', primary2) // null stays an empty slot 3 (BL-192)
  return {
    tick: 0,
    phase,
    mode: opts.mode,
    difficulty: opts.difficulty,
    seed: opts.seed,
    mapId: map.id,
    rng: opts.seed >>> 0,
    score: { A: 0, B: 0 },
    timeLeft: ticks(map.rounds ? ROUNDS.time : MATCH.duration),
    player,
    bots: [],
    projectiles: [],
    clouds: [],
    drones: [],
    echoUntilTick: { A: 0, B: 0 },
    points: [],
    events: [],
    nextId: PLAYER_ID + 1,
    pickups: [],
    nextPickupId: 1,
    guns: [],
    nextGunId: 1,
    bodyguard: bodyguards?.[0] ?? null,
    bodyguards,
    respawnLoadout: opts.respawnLoadout && !map.rounds ? { ...opts.respawnLoadout } : null,
    ...(map.rounds ? { round: { n: 1, freeze: ticks(ROUNDS.freeze), over: 0, wins: { A: 0, B: 0 }, money: ROUNDS.start, losses: 0 } } : {}),
    ...createAnimals(map, opts.seed),
  }
}

const ANIMAL_HP = { brindle: BRINDLE.hp, rover: ROVER.hp, raker: RAKER.hp } as const

/** BL-140 rule 2, BL-147 rule 2: the animals of a map, the Brindle first and then the roamers, ids 1 up from their own counter; a map with none gets [] and no stream. */
function createAnimals(map: MapData, seed: number): Pick<SimState, 'animals' | 'nextAnimalId' | 'animalRng'> {
  const starts = [...(map.animals ?? []).map((a) => ({ ...a, kind: 'brindle' as AnimalKind })), ...(map.roamers ?? [])]
  const animals: Animal[] = starts.map((s, i) => ({
    id: i + 1,
    kind: s.kind,
    pos: [s.x, map.bounds.min[1], s.z],
    yaw: 0,
    hp: ANIMAL_HP[s.kind],
    goal: null,
    goalUntil: 0,
    standUntil: 0,
    reviveAt: 0,
    targetId: null,
    nextScratchTick: 0,
    path: [],
    planAt: 0,
    lockCheck: null,
    ignoreUntil: null,
    straight: false,
  }))
  return { animals, nextAnimalId: animals.length + 1, animalRng: animals.length > 0 ? (seed ^ BRINDLE.rngSalt) >>> 0 : 0 }
}

/** BL-145 rule 4: the picks of the slots of this map; a pick the bot brain cannot use falls back (BL-91), a short array is filled with Kestrel and P-10, extra entries are ignored. */
function guardPicks(map: MapData, opts: StartOptions): { primary: string; secondary: string }[] | null {
  const given = opts.bodyguards !== undefined ? opts.bodyguards : opts.bodyguard ? Array<{ primary: string; secondary: string }>(bodyguardsOf(map)).fill(opts.bodyguard) : null
  if (!given || !bodyguardsOf(map)) return null // BL-210: a map with `bodyguards` 0 has none, whatever the picks
  return Array.from({ length: bodyguardsOf(map) }, (_, i) => {
    const pick = given[i]
    return { primary: pick && hitscan(pick.primary) ? pick.primary : 'kestrel', secondary: pick && hitscan(pick.secondary) ? pick.secondary : 'p10' }
  })
}

/** A gun that exists and is not the missile launcher: the bot brain cannot aim a missile. */
const hitscan = (id: string): boolean => Object.hasOwn(GUNS, id) && !GUNS[id]!.missile

/** Seeded RNG (mulberry32) whose whole state is the number `rng` in the state object. Returns [0, 1). */
export function random(holder: { rng: number }): number {
  holder.rng = (holder.rng + 0x6d2b79f5) >>> 0
  let t = holder.rng
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export const allActors = (s: SimState): Actor[] => [s.player, ...s.bots]
