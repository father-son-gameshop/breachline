// Game controller: owns the sim state, the held input and the loop accumulator. main.ts, debug.ts and ui only call this.
import { type Economy, loadoutOf, settle } from './economy'
import { InputState } from './input'
import { advance, createLoop, type LoopState } from './loop'
import type { MapData } from './map/map'
import { DEFAULT_SETTINGS, type Settings } from './settings'
import { type BotBrains, createBotBrains, spawnBots, thinkAll } from './sim/bots'
import {
  BUTTON_NAMES,
  type ButtonName,
  type Difficulty,
  type InputFrame,
  type Mode,
  type SimEvent,
  type SimState,
  type StartOptions,
  bodyguardsOf,
  buttonMask,
  createState,
} from './sim/state'
import { cancelArmedGrenade } from './sim/grenades'
import { adsZoom, buyCheck, type RoundBuy, watchTarget } from './sim/selectors'
import { step } from './sim/step'
import { MOVE } from './sim/tuning'

/** The input `__game.act` sets (C7): every field optional, `buttons` merges. */
export interface ActInput {
  moveX?: number
  moveZ?: number
  yaw?: number
  pitch?: number
  buttons?: Partial<Record<ButtonName, boolean>>
}

export interface Game {
  map: MapData
  settings: Settings
  state: SimState
  brains: BotBrains
  loop: LoopState
  keyboard: InputState
  /** Held input from `act`; when set it replaces the keyboard (the robot has none). */
  held: InputFrame | null
  realtime: boolean
  /** Events of the ticks since the HUD and renderer last took them (one-shot effects, BL-R4). */
  pending: SimEvent[]
  /** Events of the last tick, which the bots hear on the next one (BL-35). */
  heard: SimEvent[]
  onChange: (() => void) | null
  /** The player's pick on the loadout screen; `startMatch` equips it (BL-57, BL-82). */
  loadout: Loadout
  /** The player's money and bought guns (BL-190); null: no economy, the picks of `loadout` are free. */
  economy: Economy | null
  /** The player's buy order on a `rounds` map, sent to the sim with the next frame (BL-215). */
  order: string | null
  /** The teammate the camera follows while the player is dead (BL-217); null: the player's own view. Not sim state. */
  watch: number | null
  /** Fire was held on the last tick, so only a new click switches the watched teammate. */
  fired: boolean
}

export interface Loadout {
  primary: string
  primary2: string
  secondary: string
  /** The guns of the player's bodyguard (BL-91). */
  guardPrimary: string
  guardSecondary: string
  /** The guns of the five bodyguards of a five-guard map, in slot order (BL-145). */
  guards: { primary: string; secondary: string }[]
}

export const DEFAULT_START: StartOptions = { mode: 'tdm', difficulty: 'regular', seed: 1 }
/** The start loadout: Kestrel, Hornet and P-10 (BL-57, BL-90). Equal to what `createState` gives the player. */
export const DEFAULT_LOADOUT: Loadout = { primary: 'kestrel', primary2: 'hornet', secondary: 'p10', guardPrimary: 'kestrel', guardSecondary: 'p10', guards: Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' })) }

export function createGame(map: MapData, settings: Settings = { ...DEFAULT_SETTINGS }): Game {
  const keyboard = new InputState()
  keyboard.sensitivity = settings.sensitivity
  const state = createState(map, DEFAULT_START, 'menu')
  keyboard.yaw = state.player.yaw
  return { map, settings, state, brains: createBotBrains(DEFAULT_START.seed), loop: createLoop(), keyboard, held: null, realtime: true, pending: [], heard: [], onChange: null, economy: null, order: null, watch: null, fired: false, loadout: { ...DEFAULT_LOADOUT, guards: DEFAULT_LOADOUT.guards.map((g) => ({ ...g })) } }
}

/** Shows the loadout screen (phase `loadout`) between the start overlay and the match (BL-57). */
export function openLoadout(game: Game): void {
  if (game.state.phase !== 'menu') return
  game.state.phase = 'loadout'
  game.onChange?.()
}

/**
 * Starts a match: phase `live`, no pointer lock needed. The player gets the picked loadout (the default without a pick).
 * The bodyguards (BL-91, BL-145) get the picked guns (`loadout.guards` on a five-guard map, `guardPrimary` and `guardSecondary` on a one-guard map) unless `opts.bodyguards` or
 * `opts.bodyguard` is given: `null` for either starts a match without bodyguards. `createState` applies an old-style `bodyguard` to every slot.
 */
export function startMatch(game: Game, opts: StartOptions): void {
  const picked = bodyguardsOf(game.map) > 1 ? game.loadout.guards : [{ primary: game.loadout.guardPrimary, secondary: game.loadout.guardSecondary }]
  const bodyguards = opts.bodyguards === undefined && opts.bodyguard === undefined ? picked : opts.bodyguards
  // With the economy on the player gets the session's guns and the pistol at every respawn (BL-192 rules 4 and 6); `opts.loadout` is ignored either way.
  const own = game.economy && !game.map.rounds ? { loadout: loadoutOf(game.economy), respawnLoadout: { primary: 'p10', primary2: null, secondary: null } } : { loadout: game.loadout }
  game.state = createState(game.map, { ...opts, ...own, bodyguards }, 'live')
  game.brains = createBotBrains(opts.seed)
  spawnBots(game.state, game.brains, game.map, opts.perSide) // `perSide` is ignored unless a whole number from 1 to teamSize(map) (BL-141)
  game.heard = []
  game.keyboard.yaw = game.state.player.yaw
  game.keyboard.pitch = 0
  game.keyboard.releaseAll()
  game.held = null
  game.order = null
  game.watch = null
  game.fired = false
  game.pending = []
  game.loop.acc = 0
  game.onChange?.()
}

export function pauseGame(game: Game): void {
  if (game.state.phase !== 'live') return
  game.state.phase = 'paused'
  cancelArmedGrenade(game.state) // an armed grenade is refunded, not thrown on the resume (BL-55 rule 3)
  game.onChange?.()
}

/** A menu takes the mouse during a live match (BL-215): held keys are dropped and an armed grenade is refunded, not thrown, as on a pause. */
export function releaseForMenu(game: Game): void {
  game.keyboard.releaseAll() // no key up arrives without the lock
  cancelArmedGrenade(game.state)
}

export function resumeGame(game: Game): void {
  if (game.state.phase !== 'paused') return
  game.state.phase = 'live'
  game.loop.acc = 0
  game.onChange?.()
}

/** `end-continue` (BL-48): leaves the finished match for the start overlay. From M4 it will lead to the loadout screen. */
export function leaveMatch(game: Game): void {
  if (game.state.phase !== 'ended') return
  game.state.phase = 'menu'
  game.onChange?.()
}

/** Sets the held input as `__game.act` does: omitted fields keep their value, buttons merge. */
export function actInput(game: Game, input: ActInput): void {
  const p = game.state.player
  const h = (game.held ??= { id: p.id, seq: 0, buttons: 0, moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch })
  if (input.moveX !== undefined) h.moveX = input.moveX
  if (input.moveZ !== undefined) h.moveZ = input.moveZ
  if (input.yaw !== undefined) h.yaw = input.yaw
  if (input.pitch !== undefined) h.pitch = Math.min(MOVE.maxPitch, Math.max(-MOVE.maxPitch, input.pitch))
  for (const name of BUTTON_NAMES) {
    const down = input.buttons?.[name]
    if (down === undefined) continue
    h.buttons = down ? h.buttons | buttonMask(name) : h.buttons & ~buttonMask(name)
  }
}

export function playerFrame(game: Game): InputFrame {
  const id = game.state.player.id
  if (!game.held) return game.keyboard.sample(id)
  game.held.seq += 1
  return { ...game.held }
}

const PENDING_CAP = 1024

export function tickOnce(game: Game): void {
  const frames = thinkAll(game.state, game.brains, game.map, game.heard)
  const me = game.state.player.id
  const frame = (frames[me] = playerFrame(game))
  const ordered = game.order !== null
  if (ordered) [frame.buy, game.order] = [game.order!, null]
  const money = game.state.round?.money
  const events = step(game.state, frames, game.map)
  if (game.economy && !game.map.rounds) settle(game.economy, game.state, events) // every event once, whether or not the HUD takes it (BL-190 rule 5); a round match leaves the wallet alone (BL-216 rule 3)
  if (game.state.round) {
    // a new round: the look turns the way of the pad, not the way of the old round
    if (events.some((e) => e.type === 'spawn' && e.actorId === me)) [game.keyboard.yaw, game.keyboard.pitch] = [game.state.player.yaw, 0]
    if (ordered || game.state.round.money !== money || events.some((e) => e.type === 'match_end' || e.type === 'spawn')) game.onChange?.()
  }
  const fire = (frame.buttons & buttonMask('fire')) !== 0
  game.watch = watchTarget(game.state, game.map, game.watch, fire && !game.fired)
  game.fired = fire
  game.heard = events
  game.pending.push(...events)
  if (game.pending.length > PENDING_CAP) game.pending.splice(0, game.pending.length - PENDING_CAP) // nobody is taking them (e.g. a test driving step)
}

/** A click in the in-match buy menu: the order goes to the sim with the next frame; the answer is known now. */
export function orderBuy(game: Game, id: string): RoundBuy {
  const r = buyCheck(game.state, game.map, id)
  if (r.ok) game.order = id
  return r
}

/** Hands the pending events to the HUD and renderer and clears them. */
export function takeEvents(game: Game): SimEvent[] {
  const events = game.pending
  game.pending = []
  return events
}

/** `__game.step(n)`: advances up to n ticks while live; returns the ticks actually advanced. */
export function stepTicks(game: Game, n: number): number {
  let done = 0
  while (done < n && game.state.phase === 'live') {
    tickOnce(game)
    done++
  }
  return done
}

/** One rendered frame of `frameUs` microseconds. Runs nothing unless live and realtime. Returns the steps run. */
export function runFrame(game: Game, frameUs: number): number {
  game.keyboard.zoom = adsZoom(game.state, game.state.player.id) // the mouse turns less while aimed (BL-78)
  if (!game.realtime || game.state.phase !== 'live') {
    game.loop.acc = 0
    return 0
  }
  return advance(game.loop, frameUs, () => tickOnce(game))
}

/** `__game.state()`: the world state plus BotBrains and the capped event log, as plain JSON. */
export function debugState(game: Game): unknown {
  const bots = game.state.bots.map((b) => ({ ...b, state: game.brains.bots[b.id]?.state ?? 'ROAM' }))
  return JSON.parse(JSON.stringify({ ...game.state, bots, brains: game.brains }))
}

const MODES: Mode[] = ['tdm', 'control']
const DIFFICULTIES: Difficulty[] = ['recruit', 'regular', 'veteran']

/** `?mode=&difficulty=&seed=`: null when none is present (then the click-to-start overlay is used). */
export function parseStartParams(search: string, randomSeed: () => number = () => 1): StartOptions | null {
  const q = new URLSearchParams(search)
  if (!q.has('mode') && !q.has('difficulty') && !q.has('seed')) return null
  const mode = MODES.find((m) => m === q.get('mode')) ?? DEFAULT_START.mode
  const difficulty = DIFFICULTIES.find((d) => d === q.get('difficulty')) ?? DEFAULT_START.difficulty
  const seed = Number(q.get('seed'))
  return { mode, difficulty, seed: q.has('seed') && Number.isInteger(seed) ? seed : randomSeed() }
}
