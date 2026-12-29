import { describe, expect, it } from 'vitest'
import { foundry } from '../map/foundry'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import { sandgate } from '../map/sandgate'
import { arena, botWorld } from '../testing/helpers'
import { createBotBrains } from './bots'
import { actorName } from './selectors'
import { GUNS } from './tuning'
import { type SimState, addedGuards, allActors, bodyguardsOf, createState, emptyFrame, equip, random, slotGun, teamCount, teamSize } from './state'
import { step } from './step'
import { buttonMask } from './state'

function play(ticks: number, seed = 5): SimState {
  const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed })
  for (let t = 0; t < ticks; t++) {
    const buttons = t === 3 ? buttonMask('sprintToggle') : t % 97 === 0 ? buttonMask('jump') : 0
    step(s, { 1: { id: 1, seq: t, buttons, moveX: Math.sin(t / 40), moveZ: 1, yaw: t / 100, pitch: 0 } }, saltworks)
  }
  return s
}

const plainProblems = (v: unknown, path = 'state'): string[] => {
  if (typeof v === 'function') return [`${path} is a function`]
  if (v === null || typeof v !== 'object') return []
  const proto = Object.getPrototypeOf(v)
  const bad = proto === Object.prototype || proto === Array.prototype ? [] : [`${path} is a class instance`]
  return [...bad, ...Object.entries(v).flatMap(([k, c]) => plainProblems(c, `${path}.${k}`))]
}

describe('plain-data state (BL-R5, BL-R6)', () => {
  it('JSON.parse(JSON.stringify(state)) deep-equals state after 600 ticks', () => {
    const s = play(600)
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
  })
  it('state has no functions or class instances', () => {
    expect(plainProblems(play(30))).toEqual([])
  })
  it('every entity in state has a unique number id', () => {
    const s = play(1)
    const ids = [...allActors(s), ...s.projectiles, ...s.drones].map((e) => e.id)
    expect(ids.every((id) => typeof id === 'number')).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('start loadout in the options (BL-57, BL-R2)', () => {
  const opts = { mode: 'tdm', difficulty: 'regular', seed: 4, loadout: { primary: 'hailstone', secondary: 'p10' } } as const
  it('createState equips the picked loadout, and the same options give an equal state', () => {
    const s = createState(saltworks, opts)
    expect(s.player.weapon).toBe('hailstone')
    expect(s.player.mag).toBe(100)
    expect(createState(saltworks, opts)).toEqual(s)
  })
  it('reserve is three numbers on every actor and survives a JSON round trip; instantRefill is not in the state (BL-122)', () => {
    const w = botWorld(saltworks, { seed: 4 })
    for (const a of allActors(w.state)) {
      expect(a.reserve, `actor ${a.id}`).toHaveLength(3)
      expect(a.reserve.every((n) => Number.isInteger(n) && n >= 0)).toBe(true)
      expect(a).not.toHaveProperty('instantRefill')
    }
    expect(w.state.player.reserve).toEqual([GUNS.kestrel!.reserve, GUNS.hornet!.reserve, GUNS.p10!.reserve])
    const bot = w.state.bots[0]!
    expect([bot.reserve[0], bot.reserve[1]]).toEqual([GUNS[bot.loadout!.primary]!.reserve, 0]) // a bot has no slot-2 gun
    expect(bot.reserve[2]).toBe(GUNS.p10!.reserve)
    expect(JSON.parse(JSON.stringify(w.state))).toEqual(w.state)
  })
  it('the player with mag 0 and reserve 0 in all three slots cannot fire for 20 s with no crate, then every gun is full and he fires (BL-133 closes the gap of BL-122 item 8d)', () => {
    const fire = { ...emptyFrame(1), buttons: buttonMask('fire') }
    const w = botWorld(arena(), { bots: false, player: () => fire })
    const p = w.state.player
    p.mag = 0
    p.mags = [0, 0, 0]
    p.reserve = [0, 0, 0]
    w.tick(1200) // the timers start in the first tick, so the guns are still empty after tick 1,200
    expect(w.events.filter((e) => e.type === 'shot' || e.type === 'reload' || e.type === 'refill')).toHaveLength(0)
    expect([p.mag, ...p.mags, ...p.reserve]).toEqual([0, 0, 0, 0, 0, 0, 0])
    w.tick(3)
    expect(w.events.filter((e) => e.type === 'refill').map((e) => e.weapon)).toEqual(['kestrel', 'hornet', 'p10'])
    expect(w.events.some((e) => e.type === 'shot')).toBe(true)
    expect(p.reserve).toEqual([GUNS.kestrel!.reserve, GUNS.hornet!.reserve, GUNS.p10!.reserve])
  })
  it('without a loadout the player starts with the Kestrel, the Hornet and the P-10 (BL-90)', () => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 4 })
    expect(s.player.loadout).toEqual({ primary: 'kestrel', primary2: 'hornet', secondary: 'p10' })
  })
})

describe('three guns (BL-90)', () => {
  const base = { mode: 'tdm', difficulty: 'regular', seed: 4 } as const
  it('createState with a three-gun loadout equips the three guns, slot 1 in hand, every magazine full', () => {
    const p = createState(saltworks, { ...base, loadout: { primary: 'longwatch', primary2: 'wren', secondary: 'p10' } }).player
    expect(p.loadout).toEqual({ primary: 'longwatch', primary2: 'wren', secondary: 'p10' })
    expect([p.slot, p.weapon, p.mag, p.mags[1], p.mags[2]]).toEqual([0, 'longwatch', GUNS.longwatch!.mag, GUNS.wren!.mag, GUNS.p10!.mag])
  })
  it('a loadout without primary2 gets the Hornet, or the Kestrel when slot 1 is the Hornet; null means no slot-2 gun', () => {
    const l = (primary: string, primary2?: string | null) => createState(saltworks, { ...base, loadout: { primary, secondary: 'p10', primary2 } }).player.loadout
    expect(l('petrel')?.primary2).toBe('hornet')
    expect(l('hornet')?.primary2).toBe('kestrel')
    expect(l('petrel', null)?.primary2).toBeNull()
  })
  it('a bot has no slot-2 gun and key 2 does nothing for it', () => {
    const s = botWorld(saltworks, { seed: 4 }).state
    const bot = s.bots[0]!
    expect(bot.loadout?.primary2).toBeNull()
    const before = [bot.slot, bot.weapon, bot.mag]
    for (let t = 0; t < 40; t++) step(s, { 1: { id: 1, seq: t, buttons: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0 }, [bot.id]: { id: bot.id, seq: t, buttons: t % 2 ? buttonMask('weapon2') : 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0 } }, saltworks)
    expect([bot.slot, bot.weapon, bot.mag]).toEqual(before)
  })
})

describe('seeded RNG (BL-R2)', () => {
  it('the gun RNG state is a number in state and the bot RNG state is a number in BotBrains', () => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 9 })
    expect(typeof s.rng).toBe('number')
    expect(typeof createBotBrains(9).rng).toBe('number')
    expect(createBotBrains(9).rng).not.toBe(s.rng)
  })
  it('random() is deterministic from the state number and stays in [0, 1)', () => {
    const a = { rng: 42 }
    const b = { rng: 42 }
    const xs = Array.from({ length: 50 }, () => random(a))
    expect(xs).toEqual(Array.from({ length: 50 }, () => random(b)))
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true)
    expect(new Set(xs).size).toBeGreaterThan(40)
    expect(Number.isInteger(a.rng)).toBe(true)
  })
})

describe('pickups in state (BL-132, C7)', () => {
  it('pickups is [] and nextPickupId 1 at createState and at match start, and a state with crates survives a JSON round trip', () => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 5 })
    expect(s.pickups).toEqual([])
    expect(s.nextPickupId).toBe(1)
    const w = botWorld(saltworks, { seed: 5 })
    expect(w.state.pickups).toEqual([])
    s.pickups.push({ id: 1, pos: [1.5, 0, -2], dropTick: 3 }, { id: 2, pos: [4, 3, 5.25], dropTick: 9 })
    s.nextPickupId = 3
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
    expect(plainProblems(s)).toEqual([])
  })
})

describe('dropped guns in state (BL-207, C7)', () => {
  it('guns is [] and nextGunId 1 at createState, and a state with dropped guns survives a JSON round trip', () => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 5 })
    expect([s.guns, s.nextGunId, s.player.ownLoadout]).toEqual([[], 1, null])
    s.guns.push({ id: 1, weapon: 'ak47', mag: 3, reserve: 40, pos: [1.5, 0, -2], dropTick: 3 })
    s.nextGunId = 2
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
    expect(plainProblems(s)).toEqual([])
  })
})

describe('missile in state (BL-83, BL-R5, BL-R6)', () => {
  it('a missile in state survives a JSON round trip and has no function or class instance', () => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 5 })
    equip(s.player, 'petrel', 'p10')
    step(s, { 1: { id: 1, seq: 1, buttons: buttonMask('fire'), moveX: 0, moveZ: 0, yaw: 0, pitch: 0.3 } }, saltworks)
    step(s, { 1: { id: 1, seq: 2, buttons: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0.3 } }, saltworks)
    expect(s.projectiles).toHaveLength(1)
    expect(s.projectiles[0]).toMatchObject({ kind: 'missile', ownerId: 1, fuseTicks: 299 })
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
    expect(plainProblems(s)).toEqual([])
    const ids = [...allActors(s), ...s.projectiles].map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length) // every entity has a unique numeric id (BL-R5)
    expect(typeof s.projectiles[0]!.id).toBe('number')
  })
})

describe('bodyguard in the options (BL-91, BL-R2)', () => {
  it('createState with bodyguard null has no guard; with a bodyguard records the picks, and spawnBots tags actor 2, sets guardOf and equips his picks', () => {
    for (const none of [null, undefined]) {
      const w = botWorld(saltworks, { bodyguard: none })
      expect(w.state.bodyguard).toBeNull()
      expect(allActors(w.state).every((a) => a.guardOf === null)).toBe(true)
    }
    const w = botWorld(saltworks, { bodyguard: { primary: 'wren', secondary: 'p10' } })
    expect(w.state.bodyguard).toEqual({ primary: 'wren', secondary: 'p10' })
    const guards = allActors(w.state).filter((a) => a.guardOf !== null)
    expect(guards.map((a) => [a.id, a.team, a.guardOf])).toEqual([[2, 'A', 1]])
    expect(guards[0]).toMatchObject({ weapon: 'wren', loadout: { primary: 'wren', primary2: null, secondary: 'p10' } })
    expect(w.brains.bots[2]!.state).toBe('GUARD')
    expect(w.brains.bots[3]!.state).toBe('ROAM')
    expect(actorName(w.state, 2)).toBe('Bodyguard')
    expect(actorName(w.state, 3)).toBe('Meridian-3')
    expect(JSON.parse(JSON.stringify(w.state))).toEqual(w.state)
    expect(plainProblems(w.state)).toEqual([])
  })
  it('a pick that is not a hitscan gun (unknown id, the Petrel) falls back to the Kestrel or the P-10 without throwing, and a Hailstone is kept', () => {
    const w = botWorld(saltworks, { bodyguard: { primary: 'nope', secondary: 'petrel' } })
    expect(w.state.bodyguard).toEqual({ primary: 'kestrel', secondary: 'p10' })
    expect(allActors(w.state).find((a) => a.guardOf !== null)).toMatchObject({ weapon: 'kestrel', loadout: { primary: 'kestrel', secondary: 'p10' } })
    expect(botWorld(saltworks, { bodyguard: { primary: 'petrel', secondary: 'p10' } }).state.bodyguard!.primary).toBe('kestrel')
    expect(botWorld(saltworks, { bodyguard: { primary: 'hailstone', secondary: 'p10' } }).state.bodyguard!.primary).toBe('hailstone')
  })
  it('inherited object keys are not guns: constructor, toString and __proto__ fall back too (BL-91)', () => {
    for (const id of ['constructor', 'toString', '__proto__']) {
      expect(botWorld(saltworks, { bodyguard: { primary: id, secondary: id } }).state.bodyguard).toEqual({ primary: 'kestrel', secondary: 'p10' })
    }
  })
})

describe('team size by map (BL-94)', () => {
  it('teamSize(map) is the smaller of 20 and the spawns per team: 6 on Saltworks, 8 on Longshore, 20 on Ridgeline (BL-134)', () => {
    expect(teamSize(saltworks)).toBe(6)
    expect(teamSize(longshore)).toBe(8)
    expect(teamSize(ridgeline)).toBe(20)
    const spawns = (a: number, b: number) => ({ ...saltworks, spawns: [...Array(a).fill({ team: 'A', pos: [0, 0, 0], yaw: 0 }), ...Array(b).fill({ team: 'B', pos: [0, 0, 0], yaw: 0 })] })
    expect(teamSize(spawns(30, 30))).toBe(20) // capped
    expect(teamSize(spawns(10, 5))).toBe(5) // the smaller team's spawns
  })
  it('teamCount(map, team): Ridgeline A 25 and B 20, Longshore 8 and 8, Saltworks 6 and 6; teamSize(map) is still 20, 8 and 6 (BL-146)', () => {
    expect([teamCount(ridgeline, 'A'), teamCount(ridgeline, 'B')]).toEqual([25, 20])
    expect([teamCount(longshore, 'A'), teamCount(longshore, 'B')]).toEqual([8, 8])
    expect([teamCount(saltworks, 'A'), teamCount(saltworks, 'B')]).toEqual([6, 6])
    expect([teamSize(ridgeline), teamSize(longshore), teamSize(saltworks)]).toEqual([20, 8, 6])
  })
  it('teamSize is 20 and teamCount is 25 and 20 on Foundry, bodyguardsOf is 5, addedGuards is 5 (BL-185 rule 10)', () => {
    expect(teamSize(foundry)).toBe(20)
    expect([teamCount(foundry, 'A'), teamCount(foundry, 'B')]).toEqual([25, 20])
    expect([bodyguardsOf(foundry), addedGuards(foundry)]).toEqual([5, 5])
  })
  it('teamSize and teamCount are 5 on Sandgate (BL-210), and a match on it starts with 10 actors and no bodyguard', () => {
    expect([teamSize(sandgate), teamCount(sandgate, 'A'), teamCount(sandgate, 'B'), bodyguardsOf(sandgate)]).toEqual([5, 5, 5, 0])
    const { state } = botWorld(sandgate, { bodyguard: { primary: 'kestrel', secondary: 'p10' } })
    expect(1 + state.bots.length).toBe(10)
    expect(state.bodyguards).toBeNull()
    expect(state.bots.filter((b) => b.guardSlot !== null)).toHaveLength(0)
  })
  it('bodyguardsOf(map) is 5 on Ridgeline and 1 on Saltworks and Longshore, and addedGuards(map) is 5, 0 and 0 (BL-142)', () => {
    expect([bodyguardsOf(ridgeline), bodyguardsOf(saltworks), bodyguardsOf(longshore)]).toEqual([5, 1, 1])
    expect([addedGuards(ridgeline), addedGuards(saltworks), addedGuards(longshore)]).toEqual([5, 0, 0])
  })
  it('every map has at least teamCount(map, "A") spawns of team A and teamCount(map, "B") of team B (BL-146)', () => {
    for (const map of [saltworks, longshore, ridgeline, foundry, sandgate]) {
      expect(map.spawns.filter((s) => s.team === 'A').length, map.id).toBeGreaterThanOrEqual(teamCount(map, 'A'))
      expect(map.spawns.filter((s) => s.team === 'B').length, map.id).toBeGreaterThanOrEqual(teamCount(map, 'B'))
    }
  })
})

describe('the pistol-only start and respawnLoadout (BL-192 rule 6)', () => {
  const opts = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const
  it('createState with loadout { p10, null, null }: weapon p10, slots 2 and 3 empty, mags [0, 0, 0], reserve [36, 0, 0]; an absent secondary still gives p10 and the default loadout is unchanged', () => {
    const p = createState(arena(), { ...opts, loadout: { primary: 'p10', primary2: null, secondary: null } }).player
    expect(p.weapon).toBe('p10')
    expect(p.loadout).toEqual({ primary: 'p10', primary2: null, secondary: null })
    expect([slotGun(p, 1), slotGun(p, 2)]).toEqual([null, null])
    expect(p.mag).toBe(GUNS.p10!.mag)
    expect(p.mags).toEqual([0, 0, 0])
    expect(p.reserve).toEqual([36, 0, 0])
    expect(createState(arena(), { ...opts, loadout: { primary: 'ak47' } as never }).player.loadout).toEqual({ primary: 'ak47', primary2: 'hornet', secondary: 'p10' })
    expect(createState(arena(), opts).player.loadout).toEqual({ primary: 'kestrel', primary2: 'hornet', secondary: 'p10' })
  })
  it('respawnLoadout survives a JSON round trip, and a state made without it has respawnLoadout null', () => {
    const s = createState(arena(), { ...opts, respawnLoadout: { primary: 'p10', primary2: null, secondary: null } })
    expect(s.respawnLoadout).toEqual({ primary: 'p10', primary2: null, secondary: null })
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
    expect(createState(arena(), opts).respawnLoadout).toBeNull()
  })
})
