// The economy on the real session path: startMatch and tickOnce (BL-190 rule 5, BL-192 rules 4 to 6).
import { describe, expect, it } from 'vitest'
import { type Economy, createEconomy, memoryStorage, rewardOf } from './economy'
import { actInput, createGame, leaveMatch, startMatch, stepTicks, takeEvents, tickOnce, type Game } from './game'
import { ridgeline } from './map/ridgeline'
import { saltworks } from './map/saltworks'
import type { MapData } from './map/map'
import { addBot, arena, pitchAt } from './testing/helpers'

const START = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const
const PISTOL = { primary: 'p10', primary2: null, secondary: null }

function session(map: MapData, money = 0, main: string | null = null, side: string | null = null): Game {
  const game = createGame(map)
  const e: Economy = createEconomy(memoryStorage())
  Object.assign(e, { money, main, side })
  game.economy = e
  return game
}

/** A fresh team B bot with `hp` six metres ahead of the player along his yaw, on the same floor, with its own brain. */
function placeEnemy(game: Game, id: number, hp: number, facing: 'away' | 'player' = 'away') {
  const p = game.state.player
  const bot = addBot(game, 'B', [p.pos[0] - 6 * Math.sin(p.yaw), p.pos[1], p.pos[2] - 6 * Math.cos(p.yaw)], facing === 'away' ? p.yaw : p.yaw + Math.PI, id)
  bot.hp = hp
  bot.armour = 0
  bot.helmet = false
  return bot
}

describe('the economy on the real tick path (BL-190 rule 5)', () => {
  it('with game.economy set, a real shot pays: an enemy 6 m ahead with hp 1, fire held 30 ticks by stepTicks: money 300 and takeEvents never called', () => {
    const game = session(arena(), 0, 'kestrel')
    startMatch(game, START)
    game.state.bots = []
    placeEnemy(game, 100, 1)
    actInput(game, { pitch: pitchAt(6, 1.2), buttons: { fire: true } })
    stepTicks(game, 30)
    expect(game.economy!.money).toBe(300)
  })

  it('nobody calling takeEvents loses no reward: 36 placements on Ridgeline over 3,600 ticks, the pending cap drops events and the session still pays every kill', { timeout: 120_000 }, () => {
    const game = session(ridgeline, 0, 'kestrel')
    startMatch(game, { ...START, perSide: 1, bodyguards: null }) // no bodyguard to take a placed enemy before the player does
    let count = 0
    let seen = 0
    for (let t = 0; t < 3600; t++) {
      const p = game.state.player
      p.protectedUntil = game.state.tick + 5 // the other fighters of the map must not kill the player and clear the gun
      if (t % 100 === 0) {
        // fresh ammo; fire is held throughout
        p.mag = 30
        p.recoil = { yaw: 0, pitch: 0 } // the climb of the last burst would carry the aim over the next enemy
        p.burst = 0
        p.reserve[0] = 90
        placeEnemy(game, 100 + t / 100, 1)
        actInput(game, { pitch: pitchAt(6, 1.2), buttons: { fire: true } })
      }
      tickOnce(game)
      for (const ev of game.heard) {
        if (rewardOf(ev, game.state) > 0) count++
        seen++
      }
    }
    expect(game.economy!.money).toBe(300 * count)
    expect(count).toBe(36) // measured: every placement pays once (the spec floor is 30)
    expect(game.economy!.main).toBe('kestrel')
    expect(seen).toBeGreaterThan(1024)
    expect(game.pending.length).toBe(1024)
  })
})

describe('startMatch with an economy (BL-192 rules 4 to 6)', () => {
  it('equips the session guns and the pistol-only respawnLoadout; with no economy the Kestrel, Hornet and P-10 and respawnLoadout null', () => {
    const none = session(saltworks)
    startMatch(none, START)
    expect(none.state.player.loadout).toEqual(PISTOL)
    expect(none.state.respawnLoadout).toEqual(PISTOL)
    const both = session(saltworks, 0, 'ak47', 'glock18')
    startMatch(both, START)
    expect(both.state.player.loadout).toEqual({ primary: 'ak47', primary2: null, secondary: 'glock18' })
    expect(both.state.respawnLoadout).toEqual(PISTOL)
    const off = createGame(saltworks)
    startMatch(off, START)
    expect(off.state.player.loadout).toEqual({ primary: 'kestrel', primary2: 'hornet', secondary: 'p10' })
    expect(off.state.respawnLoadout).toBeNull()
  })

  it('a full cycle: own the AK-47, die to a real shot, lose it and keep the money, respawn after exactly 180 ticks with the P-10; the next match starts with the pistol', () => {
    const game = session(arena(), 700, 'ak47')
    startMatch(game, START)
    game.state.bots = []
    const p = game.state.player
    p.hp = 1
    p.armour = 0
    p.helmet = false
    placeEnemy(game, 100, 100, 'player')
    let n = 0
    while (p.alive && n++ < 120) tickOnce(game)
    expect(p.alive).toBe(false)
    expect(game.economy).toMatchObject({ money: 700, main: null, side: null })
    const deathTick = p.deathTick
    game.state.bots = [] // nobody left to shoot him on the way back
    while (game.state.tick < deathTick + 179) tickOnce(game)
    expect(p.alive).toBe(false)
    tickOnce(game)
    expect(game.state.tick).toBe(deathTick + 180)
    expect(p.alive).toBe(true)
    expect(p.loadout).toEqual(PISTOL)
    expect(p.weapon).toBe('p10')
    startMatch(game, START)
    expect(game.state.player.loadout).toEqual(PISTOL)
  })

  it('a gun that survives the match end is kept: end by timeLeft 1, leaveMatch, startMatch again: the AK-47 and the money are still there', () => {
    const game = session(arena(), 700, 'ak47')
    startMatch(game, START)
    game.state.timeLeft = 1
    stepTicks(game, 5)
    expect(game.state.phase).toBe('ended')
    leaveMatch(game)
    expect(game.economy).toMatchObject({ money: 700, main: 'ak47' })
    startMatch(game, START)
    expect(game.state.player.loadout!.primary).toBe('ak47')
    expect(game.economy!.money).toBe(700)
    takeEvents(game)
  })

  it('the bodyguards keep their picks: Ridgeline uses loadout.guards, Saltworks uses guardPrimary', () => {
    const r = session(ridgeline, 0, null)
    r.loadout.guards[0]!.primary = 'ak47'
    startMatch(r, { ...START, perSide: 1 })
    expect(r.state.bots.find((b) => b.guardSlot === 1)!.loadout!.primary).toBe('ak47')
    const s = session(saltworks)
    s.loadout.guardPrimary = 'ak47'
    startMatch(s, START)
    expect(s.state.bots.find((b) => b.guardOf === 1)!.loadout!.primary).toBe('ak47')
  })
})
