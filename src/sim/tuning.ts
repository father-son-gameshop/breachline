// Every tunable number of the game (BL-4, C2). Pinned as literals by tuning.test.ts.
// Durations are in seconds; the sim converts with ticks() (C1).

export const TICK_RATE = 60
/** Cost of one sim step in the loop accumulator, which holds microseconds x 60 (C1). */
export const STEP_COST = 1_000_000
export const MAX_STEPS_PER_FRAME = 5
export const DT = 1 / TICK_RATE

/** Seconds to ticks (C1). */
export const ticks = (seconds: number): number => Math.round(seconds * TICK_RATE)

// DESIGN.md section 6, C3, C4
export const MOVE = {
  walk: 4.5,
  sprint: 6.5,
  crouch: 2.2,
  adsWalk: 2.7,
  groundAccel: 40,
  groundDecel: 50,
  airAccelFactor: 0.3,
  slideMinSpeed: 6,
  slideStartSpeed: 8.0,
  slideEndSpeed: 2.2,
  slideDuration: 0.6,
  slideCooldown: 1,
  sprintFireDelay: 0.15,
  jumpSpeed: 7.1, // apex 1.26 m: onto 1.1 m cover and over low walls (BL-7, DEFAULT)
  gravity: 20,
  stepUp: 0.35,
  maxPitch: 1.5,
} as const

export const BODY = {
  width: 0.6,
  standHeight: 1.8,
  crouchHeight: 1.2,
  eyeStand: 1.65,
  eyeCrouch: 1.05,
  headZone: 0.25,
  limbZoneStand: 0.9,
} as const

// DESIGN.md section 7 (used from M1)
export const HEALTH = { max: 100, regenDelay: 4, regenFull: 2 } as const
/** Health bar cues (BL-77): below `lowHp` the bar is marked low; damage and regeneration classes last `cueSec`. */
export const HEALTH_BAR = {
  lowHp: 35,
  cueSec: 0.3,
  /** Fill colours of the bar by state (BL-120; they were string literals in hud.ts). */
  fill: { normal: '#4fb86a', low: '#e0a030', regen: '#9af0aa', damage: '#ff5a4a' },
} as const
/** Armour (BL-119): points at every spawn, armour lost per absorbed damage point, and the most one armour point can absorb. */
export const ARMOUR = { start: 100, wear: 0.5, absorbCap: 2 } as const
/** HUD colour tokens (BL-120): the armour bar fill, at least 20 CIE76 from both team colours and the health fills. */
export const HUD = { armourBar: '#5E8C87' } as const
/** Hit-zone multipliers, the same for every gun (BL-20, C3). */
export const ZONE_MULTIPLIER = { head: 4, body: 1, limb: 0.75 } as const

export interface GunSpec {
  damageNear: number
  damageFar: number
  rangeNear: number
  rangeFar: number
  rpm: number // 0 = semi-auto
  mag: number
  reserve: number // rounds carried beyond the magazine: a new life starts with this many (BL-122)
  reload: number
  ads: number // seconds
  pellets?: number
  coneDeg?: number // pellet cone, FULL angle in degrees (BL-53)
  pen?: number // share of the damage that still reaches HP when armour applies; absent for the missile launcher (BL-119)
  missile?: boolean // fires a missile, not a ray (BL-83); loops over the hitscan guns skip it
  semiInterval?: number // seconds between two shots of a semi-auto gun (rpm 0); default SEMI_MIN_INTERVAL (BL-125)
}
export const GUNS: Record<string, GunSpec> = {
  kestrel: { damageNear: 30, damageFar: 22, rangeNear: 25, rangeFar: 45, rpm: 750, mag: 30, reload: 2.2, ads: 0.25, pen: 0.7, reserve: 90 },
  hornet: { damageNear: 25, damageFar: 13, rangeNear: 12, rangeFar: 25, rpm: 900, mag: 32, reload: 1.9, ads: 0.18, pen: 0.6, reserve: 96 },
  breaker12: { damageNear: 21, damageFar: 8, rangeNear: 8, rangeFar: 14, rpm: 70, mag: 6, reload: 0.5, ads: 0.22, pen: 0.8, reserve: 24, pellets: 8, coneDeg: 5 },
  longwatch: { damageNear: 103, damageFar: 103, rangeNear: 0, rangeFar: 0, rpm: 45, mag: 5, reload: 3.0, ads: 0.45, pen: 0.975, reserve: 15 },
  p10: { damageNear: 34, damageFar: 25, rangeNear: 10, rangeFar: 20, rpm: 0, mag: 12, reload: 1.4, ads: 0.15, pen: 0.5, reserve: 36 },
  harrier: { damageNear: 48, damageFar: 40, rangeNear: 30, rangeFar: 60, rpm: 300, mag: 15, reload: 2.4, ads: 0.3, pen: 0.85, reserve: 45 },
  gannet: { damageNear: 34, damageFar: 26, rangeNear: 20, rangeFar: 40, rpm: 500, mag: 60, reload: 4.2, ads: 0.35, pen: 0.8, reserve: 120 },
  wren: { damageNear: 30, damageFar: 18, rangeNear: 15, rangeFar: 30, rpm: 620, mag: 20, reload: 1.6, ads: 0.12, pen: 0.6, reserve: 60 },
  // Machine gun, not in the bots' random pool (BL-89, BL-31); the bodyguard may carry it (BL-91). 83 flat (BL-176): two body hits kill, one head hit kills; about 2.5 times the AK-47's damage a second.
  hailstone: { damageNear: 83, damageFar: 83, rangeNear: 40, rangeFar: 80, rpm: 900, mag: 100, reload: 3.0, ads: 0.25, pen: 0.8, reserve: 200 },
  // A stamped rifle with wooden furniture (BL-118): hits much harder, fires slower and kicks more than the Kestrel; bots never carry it.
  ak47: { damageNear: 50, damageFar: 38, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 50, reload: 2.5, ads: 0.28, pen: 0.775, reserve: 150 }, // owner 2026-12-16: 2 body hits kill up close; 2026-12-22 (BL-176): mag 50, full damage to 25 m
  // The seven guns of BL-125 to BL-128 (real names, BL-129); numbers from the spec tables.
  glock18: { damageNear: 30, damageFar: 22, rangeNear: 10, rangeFar: 20, rpm: 0, mag: 20, reload: 2.3, ads: 0.15, pen: 0.47, reserve: 60 },
  deagle: { damageNear: 75, damageFar: 55, rangeNear: 12, rangeFar: 28, rpm: 0, mag: 7, reload: 2.2, ads: 0.2, pen: 0.93, reserve: 21, semiInterval: 0.23 },
  awp: { damageNear: 115, damageFar: 115, rangeNear: 0, rangeFar: 0, rpm: 41, mag: 5, reload: 3.7, ads: 0.5, pen: 0.975, reserve: 10 },
  aug: { damageNear: 27, damageFar: 20, rangeNear: 25, rangeFar: 50, rpm: 600, mag: 30, reload: 3.0, ads: 0.3, pen: 0.9, reserve: 90 },
  p90: { damageNear: 24, damageFar: 12, rangeNear: 10, rangeFar: 22, rpm: 855, mag: 50, reload: 3.3, ads: 0.15, pen: 0.69, reserve: 100 },
  xm1014: { damageNear: 19, damageFar: 9, rangeNear: 6, rangeFar: 13, rpm: 170, mag: 7, reload: 0.5, ads: 0.22, pen: 0.8, reserve: 32, pellets: 6, coneDeg: 6 },
  m249: { damageNear: 29, damageFar: 22, rangeNear: 20, rangeFar: 42, rpm: 750, mag: 100, reload: 5.7, ads: 0.4, pen: 0.8, reserve: 200 },
  // The launcher: its missile and blast rules are in missiles.ts and damage.ts (BL-83, BL-84).
  petrel: { damageNear: 200, damageFar: 0, rangeNear: 0, rangeFar: 7, rpm: 18, mag: 2, reload: 3.0, ads: 0.35, reserve: 4, missile: true },
}

/** Radar constants (BL-96); `guardReach` below is the radar's range, shared with the bodyguard's reach (BL-101). */
export const RADAR = { cell: 3, defaultRange: 20, minRange: 20, maxRange: 80, wallTop: 1.5, wallThick: 0.5 }

/** Radar range of a held gun (BL-96) and the bodyguard's reach (BL-101): `rangeFar` clamped to 20..80 m, 80 for 0, 20 for no gun or an unknown id. */
export function guardReach(weapon: string | null): number {
  const far = weapon === null ? undefined : GUNS[weapon]?.rangeFar
  return far === undefined ? RADAR.defaultRange : far === 0 ? RADAR.maxRange : Math.min(RADAR.maxRange, Math.max(RADAR.minRange, far))
}

/** Display names for the kill feed (BL-46, BL-81). */
export const GUN_NAMES: Record<string, string> = {
  kestrel: 'Kestrel', hornet: 'Hornet', breaker12: 'Breaker-12', longwatch: 'Longwatch', p10: 'P-10',
  harrier: 'Harrier', gannet: 'Gannet', wren: 'Wren', petrel: 'Petrel', hailstone: 'Hailstone', ak47: 'AK-47',
  glock18: 'Glock-18', deagle: 'Desert Eagle', awp: 'AWP', aug: 'AUG', p90: 'P90', xm1014: 'XM1014', m249: 'M249', // real names, the owner's written exception (BL-129)
}
/** A semi-auto gun (rpm 0) may fire again after this many seconds (BL-18, default). */
export const SEMI_MIN_INTERVAL = 0.15
/** Weapon switch: `player.weapon` changes at the press and fire is locked for this long (C4). */
export const SWITCH_TIME = 0.4
/** Ticks between two shots of a gun. */
export const fireInterval = (g: GunSpec): number => (g.rpm > 0 ? Math.round(3600 / g.rpm) : ticks(g.semiInterval ?? SEMI_MIN_INTERVAL))

/** ADS zoom divisor of the field of view (BL-76). */
export const ADS_ZOOM: Record<string, number> = { kestrel: 2, hornet: 1.8, breaker12: 1.5, longwatch: 6, p10: 1.5, harrier: 3, gannet: 2, wren: 1.6, petrel: 1.5, hailstone: 1.8, ak47: 2, glock18: 1.5, deagle: 1.5, awp: 6, aug: 3, p90: 1.7, xm1014: 1.5, m249: 2 }

/** Guns that show the scope overlay when fully aimed (BL-79). */
export const SCOPE_GUNS: readonly string[] = ['longwatch', 'harrier', 'awp', 'aug']

// Spread: half-angle of the hip cone in degrees (BL-23). Builder-proposed defaults; the owner judges the feel at PLAYTEST.
export const SPREAD = {
  hipDeg: { kestrel: 1.5, hornet: 1.8, breaker12: 2.4, longwatch: 3.0, p10: 1.1, harrier: 2.2, gannet: 2.4, wren: 1.6, petrel: 1.0, hailstone: 2.0, ak47: 1.6, glock18: 1.2, deagle: 1.4, awp: 3.0, aug: 1.4, p90: 1.7, xm1014: 2.4, m249: 2.6 } as Record<string, number>,
  adsFactor: 0.03, // ADS spread is this share of the hip spread (under 10%)
  airFactor: 3, // shots fired in the air spread 3x wider (DESIGN.md section 6)
} as const

type Kick = [number, number]
// Spray patterns (BL-121): 30 [yaw, pitch] kicks in degrees, first the climb nearly straight up, then a swing to the right (negative yaw) and back left.
// Tables are ours (research.md a3 gives the shape and the totals only): AK-47 climb 11.06, sideways 7.15 (x 0.9 since BL-176: 9.95 and 6.44); Kestrel 9.06 and 6.28.
const AK_47_SPRAY_BL121: Kick[] = [
  [0, 0.30], [0.03, 0.39], [0.04, 0.40], [0.07, 0.42], [0.07, 0.44], [0.08, 0.46], [0.08, 0.48], [0.07, 0.49], [0.05, 0.51], [0.05, 0.53],
  [-0.14, 0.48], [-0.34, 0.46], [-0.55, 0.45], [-0.69, 0.43], [-0.76, 0.41], [-0.82, 0.40], [-0.82, 0.38], [-0.76, 0.36], [-0.69, 0.34], [-0.62, 0.33],
  [-0.48, 0.31], [-0.34, 0.30], [-0.14, 0.29], [0.14, 0.28], [0.41, 0.27], [0.62, 0.25], [0.76, 0.24], [0.82, 0.23], [0.76, 0.22], [0.69, 0.21],
]
/** The BL-121 table scaled on both axes by 0.9, rounded to 0.001 (BL-176; first kick 0.27, climb 9.95, sideways 6.44). FIXED, not tunable: `balance.test.ts` bounds it (R7). */
const AK_47_SPRAY: Kick[] = AK_47_SPRAY_BL121.map(([yaw, pitch]) => [Math.round(yaw * 900) / 1000, Math.round(pitch * 900) / 1000])
const KESTREL_SPRAY: Kick[] = [
  [0, 0.28], [0.02, 0.31], [0.04, 0.33], [0.06, 0.34], [0.06, 0.36], [0.07, 0.37], [0.07, 0.39], [0.06, 0.40], [0.05, 0.42], [0.05, 0.43],
  [-0.12, 0.39], [-0.30, 0.38], [-0.48, 0.36], [-0.60, 0.35], [-0.67, 0.34], [-0.73, 0.32], [-0.73, 0.31], [-0.67, 0.30], [-0.60, 0.28], [-0.54, 0.27],
  [-0.42, 0.25], [-0.30, 0.24], [-0.12, 0.23], [0.12, 0.23], [0.36, 0.22], [0.54, 0.21], [0.67, 0.20], [0.73, 0.19], [0.67, 0.18], [0.60, 0.18],
]
/** The Kestrel's table cut to `length` and scaled on both axes by `firstKick` over the Kestrel's 0.28, rounded to 0.001 (BL-121). */
const sprayOf = (firstKick: number, length: number): Kick[] =>
  KESTREL_SPRAY.slice(0, length).map(([yaw, pitch]) => [Math.round((yaw * firstKick * 1000) / 0.28) / 1000, Math.round((pitch * firstKick * 1000) / 0.28) / 1000])

// Recoil (BL-22): a fixed pattern of [yaw, pitch] kicks in degrees per consecutive shot (yaw positive = left, pitch positive = up)
// plus a seeded wobble of at most +-wobbleDeg on each axis. Builder-proposed defaults; the owner judges the feel at PLAYTEST.
export const RECOIL = {
  guns: {
    kestrel: {
      wobbleDeg: 0.04,
      pattern: KESTREL_SPRAY,
    },
    hornet: { wobbleDeg: 0.05, pattern: sprayOf(0.2, 30) }, // mag 32, table of min(mag, 30)
    breaker12: { wobbleDeg: 0.07, pattern: [[0, 2]] },
    longwatch: { wobbleDeg: 0.06, pattern: [[0, 1.7]] },
    p10: { wobbleDeg: 0.06, pattern: [[0, 0.8]] },
    harrier: { wobbleDeg: 0.05, pattern: sprayOf(0.5, 15) },
    gannet: { wobbleDeg: 0.05, pattern: sprayOf(0.2, 30) },
    wren: { wobbleDeg: 0.04, pattern: sprayOf(0.18, 20) },
    petrel: { wobbleDeg: 0.06, pattern: [[0, 2.0]] },
    hailstone: { wobbleDeg: 0.05, pattern: sprayOf(0.25, 30) },
    ak47: { wobbleDeg: 0.06, pattern: AK_47_SPRAY }, // the AK-47 (BL-118, BL-121); wobble 0.07 since owner 2026-12-16, 0.06 since BL-176
    glock18: { wobbleDeg: 0.06, pattern: [[0, 0.6]] },
    deagle: { wobbleDeg: 0.07, pattern: [[0, 2.2]] },
    awp: { wobbleDeg: 0.06, pattern: [[0, 2.0]] },
    aug: { wobbleDeg: 0.04, pattern: sprayOf(0.26, 30) },
    p90: { wobbleDeg: 0.04, pattern: sprayOf(0.16, 30) }, // mag 50, table of 30
    xm1014: { wobbleDeg: 0.07, pattern: [[0, 1.8]] },
    m249: { wobbleDeg: 0.05, pattern: sprayOf(0.22, 30) }, // mag 100, table of 30
  } as Record<string, { wobbleDeg: number; pattern: [number, number][] }>,
  recoverDegPerSec: 10, // recovery toward 0 when not firing
  resetDelay: 0.3, // seconds without a shot before the pattern starts again
} as const

// Feedback (BL-25 to BL-29): durations in seconds, camera kick and crosshair numbers. Render and HUD read these only.
export const FEEDBACK = {
  hitmarker: 0.15,
  killmarker: 0.35,
  arc: 1.0, // damage arcs last 1.0 s and fade out (BL-26)
  muzzleFlash: 0.05,
  maxHoles: 64, // bullet holes (BL-28)
  kickPitchDeg: 0.6, // render-only camera kick per shot
  kickRecoverPerSec: 14,
  reducedShakeScale: 0.25, // the reduced-shake setting scales only the kick (BL-73)
  crosshairBasePx: 4,
  crosshairPxPerRad: 400,
} as const

/** Frag grenade (BL-55 rule 10, DEFAULTS of 2026-12-29): 150 at the centre falling to 0 at 12 m, so it kills a full-health soldier within 4 m and the thrower alike (`selfRadius` = `radius`); `fuse` in seconds, `throwSpeed` and `restSpeed` in m/s, `gravity` in m/s2, `bounce` the share of speed kept. The 0.5 m throw start and the 0.1 m back-off from a face are the Petrel's `MISSILE.muzzle` and `MISSILE.backOff`. */
export const FRAG = { damageNear: 150, damageFar: 0, radius: 12, fuse: 2.5, selfRadius: 12, throwSpeed: 60, gravity: 20, bounce: 0.4, restSpeed: 0.5 } as const
/** Smoke grenade (BL-201): `start` a game, `fuse` and `duration` in seconds, `radius` of the cloud and `lift` of its centre above the grenade in metres. Flight and bounce are the frag's. */
export const SMOKE = { start: 30, fuse: 1.5, throwSpeed: 25, radius: 4, lift: 1.5, duration: 18 } as const
/** Grenades a player gets in a game (BL-55 rule 2); nothing gives more. */
export const GRENADES = { start: 20 } as const
/** Petrel missile (BL-83, BL-84): speed in m/s, fuse in ticks, muzzle distance in front of the eye, blast back-off along the path, owner's share of blast damage. */
export const MISSILE = { speed: 30, fuseTicks: 300, muzzle: 0.5, backOff: 0.1, selfScale: 0.5 } as const
export const ATTACHMENTS = { extmagMag: 1.5, extmagAds: 1.15, suppressorRange: 0.85, foregripRecoil: 0.8, foregripAds: 1.1 } as const

/** BL-142 rule 4 (2026-12-19): the raw spots of slots 1 to 4 (back, right, left, front) in metres from the player's facing. Kept so BL-175's formation can be reverted by `guardSlots: GUARD_SLOTS_BL142`. */
export const GUARD_SLOTS_BL142: readonly { forward: number; right: number }[] = [{ forward: -3, right: 0 }, { forward: 0, right: 3 }, { forward: 0, right: -3 }, { forward: 4, right: 0 }]
/** BL-175 (2026-12-21): the forward formation, slot 1 back 3 m, slots 2 and 3 4 m ahead and 3.5 m out, slot 4 7 m ahead. Declared before `BOT`, which reads it. */
export const GUARD_SLOTS_FORWARD: readonly { forward: number; right: number }[] = [{ forward: -3, right: 0 }, { forward: 4, right: 3.5 }, { forward: 4, right: -3.5 }, { forward: 7, right: 0 }]

// DESIGN.md section 8
export const BOT = {
  viewCone: 110,
  hearRange: 40,
  retreatHp: 35,
  seekTime: 5,
  loseSightTicks: 180, // BL-32: ENGAGE goes on this long (3 s) with no enemy in sight before it goes to SEEK (owner 2026-12-07)
  // M2 builder defaults (BL-31 to BL-39, C9); the owner judges the feel at PLAYTEST.
  primaries: ['kestrel', 'hornet', 'breaker12', 'longwatch', 'harrier', 'gannet', 'wren', 'aug', 'p90', 'xm1014', 'm249'] as readonly string[], // hitscan primaries, never the Petrel, the Hailstone, the AK-47 or the AWP (BL-31, BL-82, BL-89, BL-118, BL-129)
  secondary: 'p10',
  nameA: 'Meridian',
  nameB: 'Ashfall',
  adsDistance: 10, // a bot aims down sights beyond this many metres
  coverRange: 8, // ENGAGE moves to a cover point within this many metres
  coverRadius: 1, // "in cover" = within this many metres of a cover point
  retargetTicks: 30, // ENGAGE re-picks the nearest visible enemy this often
  // BL-177 to BL-181, smarter ordinary bots (every map): off values are fireRange 1e9, nearView -1, nearReactRange 0, nearPrefer 0, cornerRange -1, swapRange 0, holdCap 1e9, seekArrive 1e9 and seekDeaf 0
  fireRange: 30, // BL-178: an ordinary bot fires only at a target within this many metres (3D) ...
  closeMargin: 2, // ... and walks in while the target is farther than fireRange - closeMargin
  engageStop: 22, // BL-178: the stop distance handed to `steer` by the walk-in (the walk itself ends at fireRange - closeMargin)
  nearView: 8, // BL-179: an enemy this close (3D, inclusive) is seen whatever the bot's yaw
  nearReact: 0.15, // BL-179: reaction delay (s) at every difficulty ...
  nearReactRange: 10, // ... with the target strictly closer than this; the turn limit is scaled by nearTurn there too
  nearTurn: 2.5,
  nearPrefer: 8, // BL-179: a visible enemy strictly closer than this is picked first, at once
  cornerRange: 8, // BL-179: a bot with an enemy in sight this close (inclusive) does not retreat and a RETREAT bot fights
  swapRange: 8, // BL-179: an empty gun is swapped for the other loaded one, not reloaded, with the target strictly closer than this
  holdCap: 10, // BL-180: seconds standing still in ENGAGE before the advance ...
  advanceTime: 6, // ... which lasts this many seconds ...
  advanceStop: 15, // ... or until the target is this close (3D)
  standRadius: 1.5, // BL-180: moving farther than this (flat) restarts the count
  seekArrive: 2, // BL-181: seconds from arrival at the last known spot to the end of SEEK
  seekDeaf: 3, // BL-181: seconds after SEEK a bot ignores shots
  strafeMin: 1, // seconds before the strafe direction may switch
  strafeMax: 2,
  aimShrinkTo: 0.3, // aim error shrinks linearly to this share of its start...
  aimShrinkTime: 1.5, // ...over this many seconds of continuous tracking
  guard: { aimShrinkTo: 0.1, errStep: 2.39996 }, // BL-173: the five Ridgeline bodyguards shrink their aim error to 0.1 and turn its direction by the golden angle (rad) at every burst start
  fireAlignDeg: 2, // a bot fires only when its aim is this close to the (error-shifted) target direction
  burstMin: 4, // shots per burst
  burstMax: 8,
  burstPauseMin: 0.25, // seconds between bursts
  burstPauseMax: 0.6,
  arriveDist: 0.7, // a waypoint counts as reached within this many metres
  holdDist: 1.5, // SEEK and ROAM goals count as reached within this many metres
  snapHeight: 0.9, // height of the sight line used by the waypoint snap rule (C8): an actor's or a waypoint's mid-body
  stuckTicks: 20, // ticks without moving before a bot jumps, re-plans and flips its strafe
  sidestepTicks: 30, // ticks after that a bot turns its walk direction a quarter turn to the right (BL-33)
  giveWayDist: 1.2, // on a map with rounds a stuck bot gives way to a teammate this close with a lower id (BL-211)
  guardLeash: 12, // the bodyguard fights only within this many metres of the player and heads back when farther (BL-91)
  guardThreatTime: 4, // seconds a hit on the player makes his shooter the bodyguard's threat (BL-101)
  guardWatchDeg: 135, // while the player stands still he looks this many degrees off the player's yaw, to the back (BL-101)
  guardBack: 3, // his guard spot: this many metres behind the player's facing...
  guardSide: 2, // ...and this many to the right
  guardReplan: 30, // ticks between re-plans of the guard spot
  guardSlots: GUARD_SLOTS_FORWARD, // BL-142 rule 4, BL-175: the raw spots of slots 1 to 4 in metres from the player's facing; `GUARD_SLOTS_BL142` is the old formation
  guardSlot5Respawn: { forward: -3.2, right: -3.2 }, // BL-142 rule 7: where slot 5 comes back, 3.2 m behind and 3.2 m to the left
  orbitRadius: 6, // BL-143: bodyguard 5 circles the player at this many metres...
  orbitSpeed: 4.5, // ...at this speed (m/s): 0.0125 rad a tick, clockwise
  orbitReplan: 30, // ticks between orbit plans
  orbitSprintStop: 9, // beyond the leash he sprints to the player until within this many metres (flat)
  guardSprintDist: 8, // he starts a catch-up sprint when this far from his guard spot (BL-91)
  guardSprintStop: 3, // ...and stops within this many metres of it
  guardSprintHurt: 1, // ...but not for this many seconds after taking damage
  resupplyTicks: 300, // an AI actor with no round in either gun gets both reserves back this long (5 s) after its last shot (BL-122 item 8, C9)
  upstairsHold: 20, // an upstairs bot holds an upper-floor cover point this many seconds (BL-94)
  difficulty: {
    recruit: { reaction: 0.6, aimErrorDeg: 6, turnRateDeg: 90 },
    regular: { reaction: 0.35, aimErrorDeg: 3.5, turnRateDeg: 180 },
    veteran: { reaction: 0.2, aimErrorDeg: 1.5, turnRateDeg: 300 },
  },
} as const

/** The three Brindle in the middle of Ridgeline (BL-140): hit points, speed in m/s, hit box in metres, wander goal time and revive time in ticks, the seed salt of `animalRng`. */
export const BRINDLE = { hp: 100, speed: 1.2, boxX: 1.2, boxY: 1.0, boxZ: 1.2, goalMinTicks: 240, goalMaxTicks: 480, reviveTicks: 1800, standTicks: 90, rngSalt: 0x0b71d1e } as const
/** The Rover (BL-147): the roamer that only blocks; `minGoalDist` and `maxDraws` rule its goal draw. */
export const ROVER = { hp: 100, speed: 2.0, boxX: 1.3, boxY: 1.0, boxZ: 1.3, reviveTicks: 1800, standTicks: 90, minGoalDist: 10, maxDraws: 8 } as const
/** The Raker (BL-148): the roamer that hunts and scratches. Ranges in metres, times in ticks. */
export const RAKER = {
  hp: 300, speed: 5.0, boxX: 1.8, boxY: 1.2, boxZ: 1.8, reviveTicks: 2700, standTicks: 90, lockRange: 25, relockMargin: 2, evalTicks: 30, replanTicks: 30, straightRange: 8,
  reach: 1.5, scratchTicks: 180, scratchArmour: 5, scratchHp: 5, lockStallTicks: 600, lockStallGain: 1, ignoreTicks: 1200,
} as const

/** The spatial index of rays, `snap` and movement (BL-135): the side of a cell of the uniform xz grid, in metres. */
export const GRID = { cell: 10 } as const

/** Ammo crates dropped by enemy bots (BL-132): pickup reach in metres (3D), life in ticks (30 s), most crates at once. */
export const PICKUPS = { radius: 1.2, lifeTicks: 1800, max: 8 } as const

/** Guns dropped by dead soldiers (BL-207): reach of E in metres (3D), life in ticks (30 s), most guns at once. */
export const GUN_DROPS = { radius: 1.2, lifeTicks: 1800, max: 16 } as const

/** Player ammo rules of 2026-12-18 (BL-133, BL-132): a gun with no round at all is refilled after `refillSeconds`; a crate adds `crateRounds` to the reserve of every gun, up to `reserveCeiling` rounds. */
export const AMMO = { refillSeconds: 20, reserveCeiling: 1000, crateRounds: 500 } as const

/** Storey geometry (BL-92, BL-93, BL-95): a floor is 3.4 m high and its slab is 0.2 m thick. */
export const WORLD = { floorHeight: 3.4, slab: 0.2 } as const

// DESIGN.md section 4
export const MATCH = {
  duration: 600,
  controlScore: 200,
  respawn: 3,
  captureRadius: 4,
  captureTime: 5,
  maxTeamSize: 20, // BL-94, BL-134: the cap; a map's team size is min(this, spawns per team), `teamSize(map)` in state.ts
  spawnSafeRange: 15, // BL-44: no spawn within this many metres of a visible enemy
  assistDamage: 20, // BL-45: damage that earns an assist ...
  assistWindow: 5, // ... when dealt in the seconds before the kill
  spawnProtect: 3, // BL-43, BL-44: seconds a respawned actor takes no bullet or blast damage
} as const

// BL-46: the kill feed keeps the last 5 kills and each line fades out after 5 s.
export const KILL_FEED = { lines: 5, life: 5 } as const

/** A dead soldier falls, stays visible for `body` seconds in all and fades during the last `fade` seconds (BL-40). */
export const DEATH = { body: 2, fade: 0.5, fall: 0.35 } as const

// DESIGN.md section 10
export const STREAKS = {
  echo: { kills: 3, duration: 20 },
  barrage: { kills: 5, shells: 4, duration: 3, damage: 120, radius: 5 },
  wasp: { kills: 7, duration: 30, damage: 15, shotsPerSecond: 4, range: 20 },
} as const

// DESIGN.md section 11
export const XP = { kill: 100, headshot: 25, assist: 50, win: 500, loss: 200, streak: 50, perLevel: 1000, maxLevel: 20 } as const

/** Approved by the owner 2026-12-25 (BL-191): one literal, every number needs his word to change; a test recomputes it from GUNS. */
export const PRICES: Record<string, number> = {
  p10: 0,
  glock18: 1650,
  breaker12: 1850,
  xm1014: 2050,
  p90: 2400,
  hornet: 2650,
  wren: 2850,
  awp: 3600,
  longwatch: 3650,
  deagle: 3850,
  aug: 3950,
  kestrel: 4100,
  harrier: 4250,
  gannet: 4300,
  m249: 4600,
  ak47: 6650,
  hailstone: 14500,
  petrel: 14500,
}

/** Rounds on a `rounds` map (BL-214 to BL-216). Times in seconds, money in dollars, `buyRange` in metres from an own spawn pad. */
export const ROUNDS = {
  wins: 8, time: 105, pause: 3, freeze: 10, buy: 15, buyRange: 8,
  start: 800, kill: 300, win: 3250, loss: 1400, lossStep: 500, lossMax: 2900, max: 16000,
} as const

/** The pistols: they go in the pistol slot of the buy menu (BL-191). */
export const PISTOLS: readonly string[] = ['p10', 'glock18', 'deagle']
