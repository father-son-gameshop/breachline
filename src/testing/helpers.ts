// Shared helpers for tests only (never imported by game code).
import type { MapData, Vec3 } from '../map/map'
import { type BotBrains, createBotBrains, newBrain, spawnBots, thinkAll } from '../sim/bots'
import { type Actor, type ButtonName, type Difficulty, type InputFrame, type SimEvent, type SimState, type StartOptions, type Team, buttonMask, createActor, createState, emptyFrame, equip } from '../sim/state'
import { step } from '../sim/step'
import { BODY, BOT } from '../sim/tuning'

/** An empty 100 x 20 x 100 m arena with the given boxes; the A spawn is at (50, 0, 50). */
export function arena(boxes: { min: Vec3; max: Vec3; material?: string }[] = []): MapData {
  return {
    id: 'test',
    bounds: { min: [0, 0, 0], max: [100, 20, 100] },
    materials: ['concrete', 'water'],
    boxes: boxes.map((b) => ({ material: 'concrete', ...b })),
    spawns: [
      { team: 'A', pos: [50, 0, 50], yaw: 0 },
      { team: 'B', pos: [50, 0, 10], yaw: Math.PI },
    ],
    waypoints: [],
    edges: [],
    coverPoints: [],
    capturePoints: [],
  }
}

/**
 * A standing enemy `distance` metres north of the player's spawn (the player faces north), added to the bots list.
 * It has armour 0 and no helmet, as the kill-count lines of the specs assume (BL-119); a test of the armour rule sets `armour` and `helmet` itself.
 */
export function addEnemy(s: { state: SimState }, distance: number, id = 2, team: Team = 'B'): Actor {
  const enemy = createActor(id, team, [50, 0, 50 - distance], 0)
  enemy.armour = 0
  enemy.helmet = false
  s.state.bots.push(enemy)
  return enemy
}

/** Pitch that points a standing shooter's eye at a point `height` metres above the feet of a target `distance` metres away. */
export const pitchAt = (distance: number, height: number): number => Math.atan2(height - BODY.eyeStand, distance)

export const mask =(...names: ButtonName[]): number => names.reduce((m, n) => m | buttonMask(n), 0)

export interface Held {
  moveX?: number
  moveZ?: number
  yaw?: number
  pitch?: number
  buttons?: ButtonName[]
}

/**
 * A match with bots, stepped the way game.tickOnce does it: bot frames from `thinkAll`, the player's frame from `player(tick)`
 * (default: standing still, facing where it spawned). Records every frame set so a run can be replayed (BL-R7).
 */
export function botWorld(map: MapData, opts: { seed?: number; difficulty?: Difficulty; bots?: boolean; player?: (tick: number) => InputFrame; bodyguard?: { primary: string; secondary: string } | null; bodyguards?: { primary: string; secondary: string }[] | null; loadout?: StartOptions['loadout']; respawnLoadout?: StartOptions['respawnLoadout'] } = {}) {
  const seed = opts.seed ?? 1
  const state = createState(map, { mode: 'tdm', difficulty: opts.difficulty ?? 'regular', seed, bodyguard: opts.bodyguard, bodyguards: opts.bodyguards, loadout: opts.loadout, respawnLoadout: opts.respawnLoadout })
  const brains = createBotBrains(seed)
  if (opts.bots !== false) spawnBots(state, brains, map)
  const idle = emptyFrame(state.player.id, state.player.yaw)
  let heard: SimEvent[] = []
  const events: SimEvent[] = []
  const recorded: Record<number, InputFrame>[] = []
  return {
    state,
    brains,
    map,
    events,
    recorded,
    /** Steps n ticks. */
    tick(n = 1): void {
      for (let i = 0; i < n; i++) {
        const frames = thinkAll(state, brains, map, heard)
        frames[state.player.id] = opts.player ? opts.player(state.tick) : { ...idle, seq: state.tick }
        recorded.push(frames)
        heard = step(state, frames, map)
        events.push(...heard)
      }
    },
  }
}

/** Takes an actor out of the fight for good: dead, and never due for a respawn. */
export function bury(a: Actor): void {
  a.alive = false
  a.deathTick = 1e9
}

/** Adds one hand-placed bot (Kestrel and P-10) with a fresh brain to a world from `botWorld`. */
export function addBot(w: { state: SimState; brains: BotBrains }, team: Team, pos: Vec3, yaw: number, id = 100): Actor {
  const bot = createActor(id, team, pos, yaw)
  equip(bot, 'kestrel', 'p10')
  w.state.bots.push(bot)
  w.brains.bots[id] = newBrain(`test-${id}`, pos)
  return bot
}

/** Adds a hand-placed bodyguard (team A, guards the player, GUARD brain, ORBIT for slot 5; BL-91, BL-142) to a world from `botWorld`. */
export function addGuard(w: { state: SimState; brains: BotBrains }, pos: Vec3, yaw = 0, id = 100, slot = 1): Actor {
  const bot = addBot(w, 'A', pos, yaw, id)
  bot.guardOf = w.state.player.id
  bot.guardSlot = slot
  w.brains.bots[id] = newBrain(`guard-${id}`, pos, slot === 5 ? 'ORBIT' : 'GUARD')
  return bot
}

/** A tiny driver: one player in a map, stepped with explicit input. */
export function sim(map: MapData, seed = 1) {
  const state: SimState = createState(map, { mode: 'tdm', difficulty: 'regular', seed })
  let seq = 0
  let lastYaw = state.player.yaw
  const frameOf = (h: Held): InputFrame => {
    lastYaw = h.yaw ?? lastYaw
    return { id: state.player.id, seq: ++seq, buttons: mask(...(h.buttons ?? [])), moveX: h.moveX ?? 0, moveZ: h.moveZ ?? 0, yaw: lastYaw, pitch: h.pitch ?? 0 }
  }
  const events: SimEvent[] = []
  return {
    state,
    map,
    /** Every event returned by `step` so far, oldest first. */
    events,
    /** Steps n ticks holding the same input; returns the player's horizontal speed after each tick. */
    tick(n: number, h: Held = {}): number[] {
      const speeds: number[] = []
      for (let i = 0; i < n; i++) {
        events.push(...step(state, { [state.player.id]: frameOf(h) }, map))
        speeds.push(Math.hypot(state.player.vel[0], state.player.vel[2]))
      }
      return speeds
    },
    speed: () => Math.hypot(state.player.vel[0], state.player.vel[2]),
  }
}

/** The `BOT` lever constants of BL-178 to BL-181 at their off values: with them every lever is off and the bots play as at 78f5781 (BL-177 revert paragraph). */
export const LEVERS_OFF = { fireRange: 1e9, nearView: -1, nearReactRange: 0, nearPrefer: 0, cornerRange: -1, swapRange: 0, holdCap: 1e9, seekArrive: 1e9, seekDeaf: 0 }

/** Runs `fn` with `BOT` constants replaced by cast (BOT is a readonly `as const` object) and puts the old values back in `finally`, also when `fn` throws. */
export function withBot<T>(over: Record<string, number>, fn: () => T): T {
  const bot = BOT as unknown as Record<string, number>
  for (const k of Object.keys(over)) if (!(k in bot)) throw new Error(`withBot: BOT has no lever '${k}'`)
  const old = Object.fromEntries(Object.keys(over).map((k) => [k, bot[k]!]))
  Object.assign(bot, over)
  try {
    return fn()
  } finally {
    Object.assign(bot, old)
  }
}
