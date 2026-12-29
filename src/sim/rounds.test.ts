import { describe, expect, it } from 'vitest'
import { longshore } from '../map/longshore'
import { type MapData, validateMap } from '../map/map'
import { MAPS } from '../map'
import { sandgate } from '../map/sandgate'
import { addBot, botWorld, mask } from '../testing/helpers'
import { putGun } from './drops'
import { buyGun } from './match'
import { buyCheck, buyOpen, roundWallet, watchTarget } from './selectors'
import { type Actor, type InputFrame, type SimState, allActors, createState, equip } from './state'
import { step } from './step'
import { GRENADES, GUNS, HEALTH, SMOKE, ticks } from './tuning'

const FREEZE = ticks(10)
const PAUSE = ticks(3)
const P10 = { primary: 'p10', primary2: null, secondary: null }

/** A Sandgate round match without bot brains: the bots stand still, so only what the test does happens. */
function world(input?: Partial<InputFrame> & { from?: number }) {
  let w: ReturnType<typeof botWorld>
  const player = (tick: number): InputFrame => {
    const held = input && tick >= (input.from ?? 0) ? input : {}
    return { id: 1, seq: tick, buttons: 0, moveX: 0, moveZ: 0, yaw: w.state.player.yaw, pitch: 0, ...held }
  }
  w = botWorld(sandgate, { bots: false, player })
  addBot(w, 'A', [20, 1.2, 70], 0, 2)
  addBot(w, 'B', [50, 0, 5], 0, 100)
  return w
}
type World = ReturnType<typeof world>
const bot = (w: World, id: number): Actor => w.state.bots.find((b) => b.id === id)!
const kill = (w: World, a: Actor): void => {
  a.alive = false
  a.hp = 0
  a.deathTick = w.state.tick + 1
}
/** Kills a side (or both), ends the round in one tick, and returns the winner it was given. */
function decide(w: World, ...dead: ('A' | 'B')[]): void {
  w.state.round!.freeze = 0
  for (const a of allActors(w.state)) if (dead.includes(a.team)) kill(w, a)
  w.tick(1)
}
const nextRound = (w: World): void => w.tick(PAUSE)

describe('rounds, first to 8 (BL-214)', () => {
  it('only sandgate.json has `rounds`; `rounds` needs `elimination` and is a boolean', () => {
    expect(Object.values(MAPS).filter((m) => m.rounds).map((m) => m.id)).toEqual(['sandgate'])
    expect(() => validateMap({ ...sandgate, elimination: false })).toThrow(/rounds needs elimination/)
    expect(() => validateMap({ ...sandgate, rounds: 1 })).toThrow(/rounds must be true or false/)
  })
  it('a map without `rounds` gets no `round` key in its state', () => {
    expect(Object.keys(createState(longshore, { mode: 'tdm', difficulty: 'regular', seed: 1 }))).not.toContain('round')
  })
  it('the side with a living actor wins the round; both wiped in one tick is a draw and nobody scores', () => {
    const w = world()
    decide(w, 'B')
    expect(w.state.round!.wins).toEqual({ A: 1, B: 0 })
    nextRound(w)
    decide(w, 'A')
    expect(w.state.round!.wins).toEqual({ A: 1, B: 1 })
    nextRound(w)
    decide(w, 'A', 'B')
    expect(w.state.round!.wins).toEqual({ A: 1, B: 1 })
    expect(w.state.phase).toBe('live')
  })
  it('a round is 105 s; at time out the side with more living actors wins, equal numbers are a draw', () => {
    const w = world()
    w.state.round!.freeze = 0
    expect(w.state.timeLeft).toBe(ticks(105))
    addBot(w, 'B', [54, 0, 5], 0, 101)
    kill(w, w.state.player)
    kill(w, bot(w, 2))
    addBot(w, 'A', [20, 1.2, 67], 0, 3)
    w.state.timeLeft = 1
    w.tick(1)
    expect(w.state.round!.wins).toEqual({ A: 0, B: 1 })
    nextRound(w)
    w.state.round!.freeze = 0
    kill(w, bot(w, 2)) // 2 against 2
    w.state.timeLeft = 1
    w.tick(1)
    expect(w.state.round!.wins).toEqual({ A: 0, B: 1 })
    expect(w.state.round!.over).toBe(PAUSE)
  })
  it('the match ends when a side has 8 round wins, with the round wins as its scores', () => {
    const w = world()
    w.state.round!.wins = { A: 7, B: 7 }
    decide(w, 'B')
    expect(w.state.phase).toBe('ended')
    expect(w.events.at(-1)).toMatchObject({ type: 'match_end', winner: 'A', scores: { A: 8, B: 7 } })
  })
  it('the next round starts 3 s after the decision, and nothing in those seconds changes the result', () => {
    const w = world()
    decide(w, 'B')
    w.tick(PAUSE - 2)
    kill(w, w.state.player)
    kill(w, bot(w, 2))
    w.tick(1)
    expect(w.state.round).toMatchObject({ n: 1, wins: { A: 1, B: 0 } })
    w.tick(1)
    expect(w.state.round!.n).toBe(2)
  })
  it('a new round puts everyone on a pad of his team with full health and armour, start grenades and smokes, and removes dropped guns, grenades and smoke', () => {
    const w = world()
    w.state.player.pos = [45, 0, 30]
    Object.assign(w.state.player, { hp: 12, armour: 0, grenades: 0, smokes: 0 })
    putGun(w.state, { weapon: 'awp', mag: 5, reserve: 10, pos: [45, 0, 30], dropTick: 0 })
    w.state.projectiles.push({ id: 900, kind: 'frag', ownerId: 1, pos: [45, 5, 30], vel: [0, 0, 0], fuseTicks: 999 })
    w.state.clouds.push({ id: 901, pos: [45, 1, 30], ticksLeft: 999 })
    decide(w, 'B')
    nextRound(w)
    expect(w.state.guns).toEqual([])
    expect(w.state.projectiles).toEqual([])
    expect(w.state.clouds).toEqual([])
    for (const a of allActors(w.state)) {
      expect([a.alive, a.hp, a.armour]).toEqual([true, HEALTH.max, 100])
      expect(sandgate.spawns.filter((s) => s.team === a.team).map((s) => s.pos)).toContainEqual(a.pos)
    }
    expect([w.state.player.grenades, w.state.player.smokes]).toEqual([GRENADES.start, SMOKE.start])
    expect(w.state.timeLeft).toBe(ticks(105))
  })
  it('a new round removes the ammo crates of the old one', () => {
    const w = world()
    w.state.pickups.push({ id: 902, pos: [45, 0, 30], dropTick: w.state.tick })
    decide(w, 'B')
    nextRound(w)
    expect(w.state.pickups).toEqual([])
  })
  it('a survivor keeps the guns held, full; the dead come back with the start loadout (the player the P-10 only, a bot its own)', () => {
    const w = world()
    equip(w.state.player, 'awp', 'p10')
    w.state.player.mag = 1
    w.state.player.reserve = [0, 0, 0]
    equip(bot(w, 100), 'ak47', 'p10')
    decide(w, 'B')
    nextRound(w)
    expect(w.state.player.loadout).toEqual({ primary: 'awp', primary2: null, secondary: 'p10' })
    expect([w.state.player.mag, w.state.player.reserve[0]]).toEqual([GUNS.awp!.mag, GUNS.awp!.reserve])
    expect(bot(w, 100).loadout!.primary).toBe('ak47')
    decide(w, 'A')
    nextRound(w)
    expect(w.state.player.loadout).toEqual(P10)
    expect(w.state.player.weapon).toBe('p10')
  })
  it('the match starts with the P-10 only, whatever the picks', () => {
    const s = createState(sandgate, { mode: 'tdm', difficulty: 'regular', seed: 1, loadout: { primary: 'awp', secondary: 'deagle' }, respawnLoadout: { primary: 'awp', primary2: null, secondary: null } })
    expect(s.player.loadout).toEqual(P10)
    expect(s.respawnLoadout).toBeNull()
  })
  it('a whole 5 a side match with bot brains reaches 8 round wins, and its state survives a JSON round trip', () => {
    const w = botWorld(sandgate, { seed: 1 })
    for (let i = 0; i < 200 && w.state.phase === 'live'; i++) w.tick(600)
    expect(w.state.phase).toBe('ended')
    expect(Math.max(w.state.round!.wins.A, w.state.round!.wins.B)).toBe(8)
    expect(JSON.parse(JSON.stringify(w.state))).toEqual(w.state)
  }, 120_000)
})

describe('freeze and buying (BL-215)', () => {
  const press = { buttons: mask('fire', 'grenade', 'jump'), moveZ: 1, yaw: 0.7 }
  it('for 10 s nobody moves, shoots or throws, the player can look, and the round clock starts after it', () => {
    const w = world(press)
    const start = [...w.state.player.pos]
    w.tick(FREEZE)
    expect(w.state.player.pos).toEqual(start)
    expect(w.state.player.yaw).toBe(0.7)
    expect([w.state.player.mag, w.state.player.grenades, w.state.projectiles.length]).toEqual([GUNS.p10!.mag, GRENADES.start, 0])
    expect(w.state.timeLeft).toBe(ticks(105))
    w.tick(10)
    expect(w.state.player.pos).not.toEqual(start)
    expect(w.state.timeLeft).toBe(ticks(105) - 10)
  })
  it('bots stand still in the freeze and walk after it', () => {
    const w = botWorld(sandgate, { seed: 1 })
    const at = (s: SimState) => s.bots.map((b) => b.pos.join())
    const start = at(w.state)
    w.tick(FREEZE)
    expect(at(w.state)).toEqual(start)
    w.tick(120)
    expect(at(w.state).filter((p, i) => p !== start[i]).length).toBeGreaterThan(5)
  })
  it('buying is open in the freeze and the first 15 s, within 8 m of an own pad, to a living player', () => {
    const w = world()
    w.tick(1)
    expect(buyOpen(w.state, sandgate)).toBe(true)
    w.state.round!.freeze = 0
    w.state.timeLeft = ticks(105) - ticks(15) + 1
    expect(buyOpen(w.state, sandgate)).toBe(true)
    w.state.timeLeft -= 1
    expect(buyOpen(w.state, sandgate)).toBe(false)
    w.state.timeLeft = ticks(105)
    w.state.player.pos = [45, 0, 30]
    expect(buyOpen(w.state, sandgate)).toBe(false)
    w.state.player.pos = [52, 0, 7] // by the enemy's pads
    expect(buyOpen(w.state, sandgate)).toBe(false)
    w.state.player.pos = [46, 2.4, 69.5] // on an own pad, but dead
    w.state.player.alive = false
    expect(buyOpen(w.state, sandgate)).toBe(false)
  })
  it('a buy order in the frame pays the BL-190 price and puts the gun in hand; outside the window nothing is bought', () => {
    const w = world({ buy: 'deagle' })
    w.state.round!.money = 4000
    w.tick(1)
    expect(w.state.round!.money).toBe(150)
    expect([w.state.player.weapon, w.state.player.mag]).toEqual(['deagle', GUNS.deagle!.mag])
    w.state.round!.money = 16000
    w.tick(1) // the same order again: already held
    expect(w.state.round!.money).toBe(16000)
    w.state.player.mag = 2
    buyGun(w.state, sandgate, 'ak47')
    expect(w.state.player.loadout).toEqual({ primary: 'ak47', primary2: null, secondary: 'deagle' })
    expect([w.state.player.weapon, w.state.player.slot, w.state.player.mags[2]]).toEqual(['ak47', 0, 2]) // the pistol keeps its ammo
    w.state.player.pos = [45, 0, 30]
    buyGun(w.state, sandgate, 'awp')
    expect(w.state.player.weapon).toBe('ak47')
    expect(roundWallet(w.state)).toMatchObject({ main: 'ak47', side: 'deagle' })
  })
  it('a gun held in any slot, a taken one too, is owned and not bought again', () => {
    const w = world()
    w.tick(1)
    w.state.round!.money = 16000
    w.state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'awp' } // the awp was taken from the ground with the pistol slot in hand
    expect(buyCheck(w.state, sandgate, 'awp')).toEqual({ ok: false, reason: 'owned' })
  })
  it('a bot that took a gun keeps it while it lives and gets its own back after it dies', () => {
    const w = botWorld(sandgate, { seed: 1 })
    const b = w.state.bots[0]!
    const own = b.loadout!
    ;[b.ownLoadout, b.loadout] = [{ ...own }, { ...own, primary: 'awp' }]
    const next = () => {
      w.state.round!.over = 1
      w.tick(1)
    }
    next()
    expect([b.loadout!.primary, b.ownLoadout]).toEqual(['awp', own])
    b.alive = false
    next()
    expect([b.loadout, b.ownLoadout]).toEqual([own, null])
  })
  it('bots do not buy', () => {
    const w = botWorld(sandgate, { seed: 1 })
    const guns = w.state.bots.map((b) => b.loadout)
    w.tick(FREEZE + 60)
    expect(w.state.bots.map((b) => b.ownLoadout ?? b.loadout)).toEqual(guns)
  })
})

describe('round money (BL-216)', () => {
  it('starts at $800; a kill pays $300', () => {
    const w = world()
    expect(w.state.round!.money).toBe(800)
    w.state.round!.freeze = 0
    const victim = bot(w, 100)
    addBot(w, 'B', [54, 0, 5], 0, 101)
    Object.assign(victim, { hp: 1, armour: 0, helmet: false, pos: [w.state.player.pos[0] + 3, w.state.player.pos[1], w.state.player.pos[2]] })
    const shoot = { id: 1, seq: 1, buttons: mask('fire'), moveX: 0, moveZ: 0, yaw: -Math.PI / 2, pitch: -0.15 }
    for (let i = 0; i < 60 && victim.alive; i++) buttons(w, shoot, i)
    expect(victim.alive).toBe(false)
    expect(w.state.round!.money).toBe(1100)
  })
  it('a lost or drawn round pays $1400 and $500 more for each loss in a row before it, at most $2900; a win pays $3250 and resets; never above $16000', () => {
    const w = world()
    const paid = (...dead: ('A' | 'B')[]): number => {
      w.state.round!.money = 0
      decide(w, ...dead)
      const got = w.state.round!.money
      nextRound(w)
      return got
    }
    expect([paid('A'), paid('A', 'B'), paid('A'), paid('A'), paid('A')]).toEqual([1400, 1900, 2400, 2900, 2900])
    expect(paid('B')).toBe(3250)
    expect(paid('A')).toBe(1400)
    w.state.round!.money = 15000
    decide(w, 'B')
    expect(w.state.round!.money).toBe(16000)
  })
})

/** One stepped tick with a hand-made player frame. */
function buttons(w: World, frame: InputFrame, i: number): void {
  step(w.state, { 1: { ...frame, seq: i, buttons: i % 2 ? 0 : frame.buttons } }, sandgate)
}

describe('watch a living teammate after death (BL-217)', () => {
  const dead = () => {
    const w = world()
    addBot(w, 'A', [20, 1.2, 67], 0, 3)
    addBot(w, 'A', [23, 1.2, 71], 0, 4)
    w.state.player.alive = false
    return w
  }
  const at = (w: World, current: number | null, next = false, map: MapData = sandgate) => watchTarget(w.state, map, current, next)
  it('the camera is the player\'s own while he lives, and on a map without elimination', () => {
    expect(at(world(), 2)).toBeNull()
    expect(at(dead(), null, false, longshore)).toBeNull()
  })
  it('follows a living teammate, a click goes to the next, and a death moves on; with none alive it stays', () => {
    const w = dead()
    expect(at(w, null)).toBe(2)
    expect(at(w, 2)).toBe(2)
    expect(at(w, 2, true)).toBe(3)
    expect(at(w, 4, true)).toBe(2)
    bot(w, 3).alive = false
    expect(at(w, 3)).toBe(4)
    for (const id of [2, 4]) bot(w, id).alive = false
    expect(at(w, 4)).toBe(4)
  })
  it('choosing the watched teammate writes nothing into the state', () => {
    const w = dead()
    const before = JSON.stringify(w.state)
    at(w, null, true)
    expect(JSON.stringify(w.state)).toBe(before)
  })
})
