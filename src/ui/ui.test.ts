// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { actInput, createGame, leaveMatch, parseStartParams, runFrame, startMatch, stepTicks, takeEvents, type Game } from '../game'
import { createEconomy, memoryStorage } from '../economy'
import { createHud } from './hud'
import { MAPS, parseMapParam } from '../map'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import { GUNS } from '../sim/tuning'
import { magSize } from '../sim/weapons'
import { createUi, type Ui } from './overlays'

let game: Game
let requestLock: Mock<() => void>
const make = (search = ''): Ui => createUi(game, document, requestLock, search, () => 4242)
const shown = (el: HTMLElement) => el.style.display !== 'none'
const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`)!

beforeEach(() => {
  document.body.innerHTML = ''
  game = createGame(saltworks)
  requestLock = vi.fn<() => void>()
})

describe('overlays before the M5 menus (BL-11, BL-71)', () => {
  it('without URL parameters the start overlay starts a TDM Regular match on click; after a pointer-lock loss the resume overlay resumes it', () => {
    const ui = make()
    expect(document.querySelector('[data-test="start-overlay"]')).toBe(ui.startOverlay)
    expect(game.state.phase).toBe('menu')
    expect(shown(ui.startOverlay)).toBe(true)
    ui.startOverlay.click()
    expect(game.state.phase).toBe('loadout') // the loadout screen sits between the start overlay and the match (BL-57)
    expect(shown(ui.loadoutScreen)).toBe(true)
    expect(requestLock).not.toHaveBeenCalled()
    q('loadout-start').click()
    expect(requestLock).toHaveBeenCalledTimes(1)
    expect(game.state.phase).toBe('live')
    expect(game.state).toMatchObject({ mode: 'tdm', difficulty: 'regular', seed: 4242 })
    expect(shown(ui.startOverlay)).toBe(false)
    expect(shown(ui.loadoutScreen)).toBe(false)

    ui.onLockChange(false)
    expect(game.state.phase).toBe('paused')
    expect(document.querySelector('[data-test="resume-overlay"]')).toBe(ui.resumeOverlay)
    expect(shown(ui.resumeOverlay)).toBe(true)
    ui.resumeOverlay.click()
    expect(requestLock).toHaveBeenCalledTimes(2)
    expect(game.state.phase).toBe('live')
    expect(shown(ui.resumeOverlay)).toBe(false)
  })
  it('a pointerlockchange to unlocked while live sets phase to paused', () => {
    const ui = make('?seed=1')
    ui.onLockChange(false)
    expect(game.state.phase).toBe('paused')
  })
  it('an unlocked event before any match (the lock was never taken) does not pause or start anything', () => {
    const ui = make()
    ui.onLockChange(false)
    expect(game.state.phase).toBe('menu')
  })
  it('a match started by the URL parameters is live with no pointer lock and does not pause', () => {
    make('?mode=tdm&difficulty=recruit&seed=3')
    expect(game.state.phase).toBe('live')
    expect(requestLock).not.toHaveBeenCalled()
    expect(stepTicks(game, 60)).toBe(60)
    expect(game.state.tick).toBe(60)
  })
  it('the URL parameters ?mode=control&difficulty=veteran&seed=7 start a Control match at Veteran', () => {
    make('?mode=control&difficulty=veteran&seed=7')
    expect(game.state).toMatchObject({ phase: 'live', mode: 'control', difficulty: 'veteran', seed: 7 })
  })
  it('a paused game does not advance, in realtime or by step', () => {
    const ui = make('?seed=1')
    ui.onLockChange(false)
    expect(stepTicks(game, 60)).toBe(0)
    expect(runFrame(game, 1_000_000)).toBe(0)
    expect(game.state.tick).toBe(0)
  })
})

describe('loadout screen (BL-57, BL-82, C14)', () => {
  const selected = (slot: 'primary' | 'primary2' | 'secondary' | 'guard-primary' | 'guard-secondary') =>
    [...document.querySelectorAll<HTMLElement>(`[data-test^="loadout-${slot}-"]`)].filter((b) => b.dataset.selected === 'true').map((b) => b.dataset.test)
  const pick = (test: string) => q(test).click()
  const open = () => {
    const ui = make()
    ui.startOverlay.click()
    return ui
  }

  it('the default selection is the Kestrel, the Hornet and the P-10', () => {
    open()
    expect(selected('primary')).toEqual(['loadout-primary-kestrel'])
    expect(selected('primary2')).toEqual(['loadout-primary2-hornet'])
    expect(selected('secondary')).toEqual(['loadout-secondary-p10'])
  })
  it('the secondary row of the loadout screen has loadout-secondary-p10, -glock18 and -deagle, labelled with the display names (BL-129)', () => {
    open()
    const row = [...document.querySelectorAll<HTMLElement>('[data-test^="loadout-secondary-"]')]
    expect(row.map((b) => b.dataset.test)).toEqual(['loadout-secondary-p10', 'loadout-secondary-glock18', 'loadout-secondary-deagle'])
    expect(row.map((b) => b.textContent)).toEqual(['P-10', 'Glock-18', 'Desert Eagle'])
  })
  it.each(['p10', 'glock18', 'deagle'] as const)('a match started with the secondary %s picked gives the player that gun in slot 3 with a full magazine and reserve, and the bodyguard row offers it (BL-129)', (gun) => {
    open()
    pick(`loadout-secondary-${gun}`)
    expect(selected('secondary')).toEqual([`loadout-secondary-${gun}`])
    expect(q(`loadout-guard-secondary-${gun}`)).toBeTruthy()
    q('loadout-start').click()
    const p = game.state.player
    expect(p.loadout).toMatchObject({ secondary: gun })
    expect([p.mags[2], p.reserve[2]]).toEqual([GUNS[gun]!.mag, GUNS[gun]!.reserve])
    actInput(game, { buttons: { weapon3: true } })
    stepTicks(game, 1)
    expect(p.weapon).toBe(gun)
  })
  it.each(['glock18', 'deagle'] as const)('the bodyguard picked with the secondary %s carries it (BL-91, BL-129)', (gun) => {
    open()
    pick(`loadout-guard-secondary-${gun}`)
    q('loadout-start').click()
    expect(game.state.bodyguard).toEqual({ primary: 'kestrel', secondary: gun })
    expect(game.state.bots.find((b) => b.id === 2)!.loadout).toMatchObject({ secondary: gun })
  })
  it('the loadout screen has loadout-primary2-<gunId> for every primary, between the primary and secondary rows (BL-90)', () => {
    open()
    const ids = [...document.querySelectorAll<HTMLElement>('[data-test^="loadout-primary-"]')].map((b) => b.dataset.test!.slice('loadout-primary-'.length))
    expect(ids).toHaveLength(15) // 18 guns minus the three secondaries (BL-129)
    expect(ids).toEqual(expect.arrayContaining(['ak47', 'awp', 'aug', 'p90', 'xm1014', 'm249']))
    expect(ids).not.toEqual(expect.arrayContaining(['glock18']))
    for (const id of ids) expect(q(`loadout-primary2-${id}`), id).toBeTruthy()
    const order = [...document.querySelectorAll<HTMLElement>('[data-test^="loadout-"]')].map((b) => b.dataset.test!)
    expect(order.indexOf('loadout-primary-kestrel')).toBeLessThan(order.indexOf('loadout-primary2-kestrel'))
    expect(order.indexOf('loadout-primary2-petrel')).toBeLessThan(order.indexOf('loadout-secondary-p10'))
  })
  it('picking in slot 2 the gun of slot 1 swaps them, and the same the other way round (BL-90)', () => {
    open()
    pick('loadout-primary2-kestrel')
    expect([selected('primary'), selected('primary2')]).toEqual([['loadout-primary-hornet'], ['loadout-primary2-kestrel']])
    pick('loadout-primary-kestrel')
    expect([selected('primary'), selected('primary2')]).toEqual([['loadout-primary-kestrel'], ['loadout-primary2-hornet']])
    pick('loadout-primary2-longwatch')
    expect([selected('primary'), selected('primary2')]).toEqual([['loadout-primary-kestrel'], ['loadout-primary2-longwatch']])
  })
  it('loadout-start starts a match with the three picks, slot 1 in hand and the other magazines full (BL-90)', () => {
    open()
    pick('loadout-primary-gannet')
    pick('loadout-primary2-wren')
    q('loadout-start').click()
    const p = game.state.player
    expect(p.loadout).toEqual({ primary: 'gannet', primary2: 'wren', secondary: 'p10' })
    expect([p.slot, p.weapon, p.mag, p.mags[1], p.mags[2]]).toEqual([0, 'gannet', 60, 20, 12])
    actInput(game, { buttons: { weapon2: true } })
    stepTicks(game, 1)
    expect(p.weapon).toBe('wren')
  })
  it('the loadout screen has loadout-guard-primary-<gunId> for every hitscan primary and not the Petrel, defaults Kestrel and P-10, and loadout-start passes them', () => {
    open()
    const ids = [...document.querySelectorAll<HTMLElement>('[data-test^="loadout-guard-primary-"]')].map((b) => b.dataset.test!.slice('loadout-guard-primary-'.length))
    expect(ids).toEqual(['kestrel', 'hornet', 'breaker12', 'longwatch', 'harrier', 'gannet', 'wren', 'hailstone', 'ak47', 'awp', 'aug', 'p90', 'xm1014', 'm249'])
    expect(document.querySelector('[data-test="loadout-guard-primary-petrel"]')).toBeNull()
    const guardSecondaries = [...document.querySelectorAll<HTMLElement>('[data-test^="loadout-guard-secondary-"]')].map((b) => b.dataset.test!.slice('loadout-guard-secondary-'.length))
    expect(guardSecondaries).toEqual(['p10', 'glock18', 'deagle'])
    expect(selected('guard-primary')).toEqual(['loadout-guard-primary-kestrel'])
    expect(selected('guard-secondary')).toEqual(['loadout-guard-secondary-p10'])
    pick('loadout-guard-primary-hailstone')
    expect(selected('guard-primary')).toEqual(['loadout-guard-primary-hailstone'])
    expect(selected('primary')).toEqual(['loadout-primary-kestrel']) // the player's rows are not touched
    q('loadout-start').click()
    expect(game.state.bodyguard).toEqual({ primary: 'hailstone', secondary: 'p10' })
    const guard = game.state.bots.find((b) => b.guardOf !== null)!
    expect([guard.id, guard.weapon, guard.loadout]).toEqual([2, 'hailstone', { primary: 'hailstone', primary2: null, secondary: 'p10' }])
  })
  it('startMatch gives the picked bodyguard unless the options say null (__game.start and the robot, BL-91)', () => {
    startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    expect(game.state.bodyguard).toEqual({ primary: 'kestrel', secondary: 'p10' })
    startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 1, bodyguard: null })
    expect(game.state.bodyguard).toBeNull()
    expect(game.state.bots.every((b) => b.guardOf === null)).toBe(true)
  })
  it('the picked gun looks different from the others, not only in a data attribute', () => {
    open()
    const look = (id: string) => q(`loadout-primary-${id}`).style.background
    expect(look('kestrel')).not.toBe(look('hornet'))
    pick('loadout-primary-hornet')
    expect(look('hornet')).not.toBe(look('kestrel'))
    expect(look('kestrel')).toBe(look('longwatch'))
  })
  it('the new guns, the Petrel and the Hailstone included, are selectable at level 1 without any unlock', () => {
    open()
    for (const id of ['kestrel', 'hornet', 'breaker12', 'longwatch', 'harrier', 'gannet', 'wren', 'petrel', 'hailstone', 'ak47', 'awp', 'aug', 'p90', 'xm1014', 'm249']) {
      expect(q(`loadout-primary-${id}`).hasAttribute('disabled'), id).toBe(false)
    }
    for (const id of ['p10', 'glock18', 'deagle']) expect(q(`loadout-secondary-${id}`).hasAttribute('disabled'), id).toBe(false)
  })
  it('a match started from the screen with the Petrel picked: one missile shot kills two enemy bots standing together (BL-83, BL-84)', () => {
    open()
    pick('loadout-primary-petrel')
    q('loadout-start').click()
    const p = game.state.player
    expect(p).toMatchObject({ weapon: 'petrel', mag: 2, loadout: { primary: 'petrel', secondary: 'p10' } })
    const [a, b, ...rest] = game.state.bots.filter((x) => x.team !== p.team)
    // Two Ashfall bots standing together in front of the player, 5 m away; the rest of the match is moved far off and out of the fight.
    const fwd = [-Math.sin(p.yaw), -Math.cos(p.yaw)] as const
    const place = (bot: typeof a, ahead: number, side: number) => {
      bot!.pos = [p.pos[0] + fwd[0] * ahead - fwd[1] * side, p.pos[1], p.pos[2] + fwd[1] * ahead + fwd[0] * side]
    }
    place(a, 5, 0)
    place(b, 5.7, 0.4)
    for (const x of [...rest, ...game.state.bots.filter((x) => x.team === p.team)]) {
      x.alive = false
      x.deathTick = 1e9
    }
    actInput(game, { buttons: { fire: true } })
    stepTicks(game, 1)
    actInput(game, { buttons: { fire: false } })
    stepTicks(game, 60)
    const ev = takeEvents(game)
    expect(ev.filter((e) => e.type === 'explosion' && e.weapon === 'petrel')).toHaveLength(1)
    expect([a!.alive, b!.alive]).toEqual([false, false])
    expect(ev.filter((e) => e.type === 'kill' && e.weapon === 'petrel' && e.actorId === p.id)).toHaveLength(2)
  })
  it.each([['harrier', 15], ['gannet', 60], ['wren', 20], ['hailstone', 100], ['ak47', 50], ['awp', 5], ['aug', 30], ['p90', 50], ['xm1014', 7], ['m249', 100]] as const)('a match started from the screen with %s picked gives the player that gun, full magazine and reserve, and shots with it', (gun, mag) => {
    open()
    pick(`loadout-primary-${gun}`)
    expect(selected('primary')).toEqual([`loadout-primary-${gun}`])
    q('loadout-start').click()
    const p = game.state.player
    expect(game.state.phase).toBe('live')
    expect(p).toMatchObject({ weapon: gun, mag, loadout: { primary: gun, secondary: 'p10' } })
    expect(magSize(p)).toBe(mag)
    expect(p.reserve).toEqual([GUNS[gun]!.reserve, GUNS.hornet!.reserve, GUNS.p10!.reserve]) // a full reserve for each slot (BL-122)
    actInput(game, { buttons: { fire: true } })
    stepTicks(game, 30)
    const shots = takeEvents(game).filter((e) => e.type === 'shot' && e.actorId === p.id)
    expect(shots.length).toBeGreaterThan(0)
    expect(shots.every((e) => e.weapon === gun)).toBe(true)
    actInput(game, { buttons: { fire: false, weapon3: true } })
    stepTicks(game, 1)
    expect(p.weapon).toBe('p10') // the secondary is still reachable
  })
  it('the pick is stored in the player loadout, which a respawn re-equips (match.ts)', () => {
    open()
    pick('loadout-primary-wren')
    q('loadout-start').click()
    expect(game.state.player.loadout).toEqual({ primary: 'wren', primary2: 'hornet', secondary: 'p10' })
  })
  it('a match started without the screen (URL parameters or __game.start) has the default loadout and no instantRefill field', () => {
    make('?seed=5')
    expect(game.state.player).toMatchObject({ weapon: 'kestrel', mag: 30, loadout: { primary: 'kestrel', secondary: 'p10' } })
    startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 6 })
    expect(game.state.player).toMatchObject({ weapon: 'kestrel' })
  })
})

describe('end of match (BL-48, C14)', () => {
  it('end-continue returns to the start overlay, and the next click starts a new match', () => {
    const ui = make('?seed=1')
    game.state.phase = 'ended'
    const hud = createHud(document, saltworks, document.body, () => leaveMatch(game))
    hud.update(game.state, [], 16)
    expect(document.querySelector<HTMLElement>('[data-test="screen-end"]')!.style.display).toBe('flex')
    document.querySelector<HTMLElement>('[data-test="end-continue"]')!.click()
    expect(game.state.phase).toBe('menu')
    expect(shown(ui.startOverlay)).toBe(true)
    ui.startOverlay.click()
    q('loadout-start').click()
    expect(game.state.phase).toBe('live')
    expect(game.state.tick).toBe(0)
    expect(game.state.score).toEqual({ A: 0, B: 0 })
  })
  it('leaveMatch does nothing unless the match has ended', () => {
    make('?seed=1')
    leaveMatch(game)
    expect(game.state.phase).toBe('live')
  })
  it('__game.step stops after the tick that ends the match and then returns 0 (BL-12)', () => {
    make('?seed=1')
    game.state.timeLeft = 5
    expect(stepTicks(game, 60)).toBe(5)
    expect(game.state.phase).toBe('ended')
    expect(game.state.tick).toBe(5)
    expect(stepTicks(game, 60)).toBe(0)
  })
  it('the match_end event reaches the pending events of the HUD', () => {
    make('?seed=1')
    game.state.timeLeft = 1
    stepTicks(game, 1)
    expect(takeEvents(game).filter((e) => e.type === 'match_end')).toHaveLength(1)
  })
})

describe('parseStartParams', () => {
  it('is null with no game parameter, fills defaults, and ignores bad values', () => {
    expect(parseStartParams('')).toBeNull()
    expect(parseStartParams('?x=1')).toBeNull()
    expect(parseStartParams('?mode=control', () => 9)).toEqual({ mode: 'control', difficulty: 'regular', seed: 9 })
    expect(parseStartParams('?mode=zzz&difficulty=hard&seed=abc', () => 5)).toEqual({ mode: 'tdm', difficulty: 'regular', seed: 5 })
  })
  it('parseStartParams is unchanged: ?map= alone does not auto-start a match', () => {
    expect(parseStartParams('?map=saltworks')).toBeNull()
    expect(parseStartParams('?map=')).toBeNull()
    make('?map=longshore')
    expect(game.state.phase).toBe('menu')
    expect(shown(q('start-overlay'))).toBe(true)
  })
  it('parseStartParams is unchanged: ?perSide=8 in the URL does not start a match and is not read (BL-141, BL-146: perSide has no URL carrier)', () => {
    expect(parseStartParams('?perSide=8')).toBeNull()
    expect(parseStartParams('?map=ridgeline&perSide=8')).toBeNull()
    expect(parseStartParams('?perSide=8&seed=3', () => 1)).toEqual({ mode: 'tdm', difficulty: 'regular', seed: 3 }) // the start options carry no perSide
    make('?map=ridgeline&perSide=8')
    expect(game.state.phase).toBe('menu')
  })
  it('?map=saltworks&seed=1 starts a match on Saltworks', () => {
    const search = '?map=saltworks&seed=1'
    game = createGame(MAPS[parseMapParam(search)])
    make(search)
    expect(game.state.phase).toBe('live')
    expect(game.state.mapId).toBe('saltworks')
  })
  it('with no map parameter the production start path starts a Sandgate match: mapId sandgate, no bodyguard, no animals and 10 actors (BL-212)', () => {
    const search = '?seed=1'
    game = createGame(MAPS[parseMapParam(search)])
    make(search)
    expect(game.state.phase).toBe('live')
    expect(game.state.mapId).toBe('sandgate')
    expect(game.state.bodyguards).toBeNull()
    expect(game.state.animals).toHaveLength(0)
    expect(1 + game.state.bots.length).toBe(10)
  })
  it('?map=ridgeline starts a Ridgeline match: 5 bodyguards (guardSlot 1 to 5), 5 animals and 45 actors (BL-97)', () => {
    const search = '?map=ridgeline&seed=1'
    game = createGame(MAPS[parseMapParam(search)])
    make(search)
    expect(game.state.phase).toBe('live')
    expect(game.state.mapId).toBe('ridgeline')
    expect(game.state.bodyguards).toHaveLength(5)
    expect(game.state.bots.filter((b) => b.guardSlot !== null).map((b) => b.guardSlot)).toEqual([1, 2, 3, 4, 5])
    expect(game.map.animals).toHaveLength(3)
    expect(game.state.animals).toHaveLength(5)
    expect(1 + game.state.bots.length).toBe(45)
  })
  it('?map=foundry&seed=1 starts a Foundry match: mapId foundry, 5 bodyguards (guardSlot 1 to 5), no animals and 45 actors (BL-188)', () => {
    const search = '?map=foundry&seed=1'
    game = createGame(MAPS[parseMapParam(search)])
    make(search)
    expect(game.state.phase).toBe('live')
    expect(game.state.mapId).toBe('foundry')
    expect(game.state.bodyguards).toHaveLength(5)
    expect(game.state.bots.filter((b) => b.guardSlot !== null).map((b) => b.guardSlot)).toEqual([1, 2, 3, 4, 5])
    expect(game.state.animals).toHaveLength(0)
    expect(1 + game.state.bots.length).toBe(45)
  })
  it('?map=longshore&seed=1 still starts a Longshore match with one bodyguard, no animals and 16 actors (BL-97)', () => {
    const search = '?map=longshore&seed=1'
    game = createGame(MAPS[parseMapParam(search)])
    make(search)
    expect(game.state.phase).toBe('live')
    expect(game.state.mapId).toBe('longshore')
    expect(game.state.bodyguards).toHaveLength(1)
    expect(game.state.animals).toHaveLength(0)
    expect(1 + game.state.bots.length).toBe(16)
  })
  it('with no map parameter the loadout screen shows no bodyguard row, with ?map=ridgeline the five blocks (BL-145, BL-212)', () => {
    for (const [search, five] of [['', false], ['?map=ridgeline', true]] as const) {
      document.body.innerHTML = ''
      game = createGame(MAPS[parseMapParam(search)])
      createUi(game, document, requestLock, search, () => 4242)
      q('start-overlay').click()
      const has = (prefix: string) => document.querySelector(`[data-test^="${prefix}"]`) !== null
      const rows = [1, 2, 3, 4, 5].flatMap((n) => [`loadout-guard-${n}-primary-`, `loadout-guard-${n}-secondary-`])
      expect(rows.filter(has), search).toHaveLength(five ? 10 : 0)
      expect(has('loadout-guard-primary-'), search).toBe(false)
      expect(has('loadout-guard-secondary-'), search).toBe(false)
    }
  })
})

describe('the Start click with sound (BL-112)', () => {
  it('the loadout Start handler reaches requestLock and startMatch with audio enabled, and also when the audio throws (one console.warn, never a blocked match)', () => {
    const ok = { startAudio: vi.fn(() => Promise.resolve()), uiTick: vi.fn() }
    createUi(game, document, requestLock, '', () => 4242, ok)
    document.querySelector<HTMLElement>('[data-test="start-overlay"]')!.click()
    q('loadout-start').click()
    expect(ok.startAudio).toHaveBeenCalled()
    expect(ok.uiTick).toHaveBeenCalled()
    expect(requestLock).toHaveBeenCalledTimes(1)
    expect(game.state.phase).toBe('live')
    // a sound that throws
    document.body.innerHTML = ''
    game = createGame(saltworks)
    requestLock = vi.fn<() => void>()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bad = { startAudio: vi.fn(() => Promise.resolve()), uiTick: vi.fn(() => { throw new Error('InvalidStateError') }) }
    createUi(game, document, requestLock, '', () => 4242, bad)
    document.querySelector<HTMLElement>('[data-test="start-overlay"]')!.click()
    q('loadout-start').click()
    expect(requestLock).toHaveBeenCalledTimes(1)
    expect(game.state.phase).toBe('live')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('the loadout Start handler reaches requestLock and startMatch when startAudio throws at once and when it rejects: one console.warn per audio call, no unhandled rejection (code review 1 F4, BL-112)', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cases = [
      () => { throw new Error('sync throw') },
      () => Promise.reject(new Error('rejected')),
    ]
    for (const startAudio of cases) {
      document.body.innerHTML = ''
      game = createGame(saltworks)
      requestLock = vi.fn<() => void>()
      warn.mockClear()
      createUi(game, document, requestLock, '', () => 4242, { startAudio, uiTick: vi.fn() })
      document.querySelector<HTMLElement>('[data-test="start-overlay"]')!.click()
      q('loadout-start').click()
      await new Promise((r) => setTimeout(r, 0))
      expect(requestLock).toHaveBeenCalledTimes(1)
      expect(game.state.phase).toBe('live')
      expect(warn).toHaveBeenCalledTimes(2) // one per click that starts the audio: the start overlay and the loadout Start
    }
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
    warn.mockRestore()
  })
})

describe('the loadout screen and the start options of five bodyguards (BL-145)', () => {
  const ids = (prefix: string): string[] => [...document.querySelectorAll<HTMLElement>(`[data-test^="${prefix}"]`)].map((b) => b.dataset.test!.slice(prefix.length))
  const selected = (prefix: string): string[] =>
    [...document.querySelectorAll<HTMLElement>(`[data-test^="${prefix}"]`)].filter((b) => b.dataset.selected === 'true').map((b) => b.dataset.test!)
  const openOn = (map: typeof saltworks) => {
    game = createGame(map)
    const ui = make()
    ui.startOverlay.click()
    return ui
  }

  it('on Ridgeline the loadout screen has loadout-guard-<n>-primary-<gunId> for n = 1 to 5 and every hitscan primary and not the Petrel, loadout-guard-<n>-secondary-<gunId> for the three secondaries, defaults Kestrel and P-10, and the old single-row ids are absent', () => {
    openOn(ridgeline)
    for (let n = 1; n <= 5; n++) {
      expect(ids(`loadout-guard-${n}-primary-`)).toEqual(['kestrel', 'hornet', 'breaker12', 'longwatch', 'harrier', 'gannet', 'wren', 'hailstone', 'ak47', 'awp', 'aug', 'p90', 'xm1014', 'm249'])
      expect(ids(`loadout-guard-${n}-secondary-`)).toEqual(['p10', 'glock18', 'deagle'])
      expect(selected(`loadout-guard-${n}-primary-`)).toEqual([`loadout-guard-${n}-primary-kestrel`])
      expect(selected(`loadout-guard-${n}-secondary-`)).toEqual([`loadout-guard-${n}-secondary-p10`])
    }
    expect(document.querySelector('[data-test^="loadout-guard-primary-"]')).toBeNull()
    expect(document.querySelector('[data-test^="loadout-guard-secondary-"]')).toBeNull()
  })

  it('on Longshore and Saltworks the loadout screen has the old loadout-guard-primary-<gunId> and loadout-guard-secondary-<gunId> and no loadout-guard-<n>-... id', () => {
    for (const map of [saltworks, longshore]) {
      document.body.innerHTML = ''
      openOn(map)
      expect(ids('loadout-guard-primary-')).toHaveLength(14)
      expect(ids('loadout-guard-secondary-')).toHaveLength(3)
      expect(document.querySelector('[data-test^="loadout-guard-1-"]')).toBeNull()
    }
  })

  it('picking a different gun for bodyguard 3 and another for bodyguard 5 and pressing loadout-start gives actors 4 and 6 those guns and the other three the defaults', () => {
    openOn(ridgeline)
    q('loadout-guard-3-primary-harrier').click()
    q('loadout-guard-5-secondary-deagle').click()
    expect(selected('loadout-guard-3-primary-')).toEqual(['loadout-guard-3-primary-harrier'])
    expect(selected('loadout-guard-2-primary-')).toEqual(['loadout-guard-2-primary-kestrel'])
    q('loadout-start').click()
    const gun = (id: number) => game.state.bots.find((b) => b.id === id)!.loadout
    expect(gun(4)).toMatchObject({ primary: 'harrier', secondary: 'p10' })
    expect(gun(6)).toMatchObject({ primary: 'kestrel', secondary: 'deagle' })
    for (const id of [2, 3, 5]) expect(gun(id)).toMatchObject({ primary: 'kestrel', secondary: 'p10' })
  })

  it('startMatch gives the picked bodyguards unless the options say null: undefined uses the loadout, null gives none, an old bodyguard option on Ridgeline gives all five that pick, bodyguards wins over bodyguard, and `bodyguards` null also wins', () => {
    game = createGame(ridgeline)
    const base = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const
    game.loadout.guards[1] = { primary: 'wren', secondary: 'glock18' }
    startMatch(game, base)
    expect(game.state.bodyguards![1]).toEqual({ primary: 'wren', secondary: 'glock18' })
    expect(game.state.bodyguards).toHaveLength(5)
    startMatch(game, { ...base, bodyguards: null })
    expect([game.state.bodyguards, game.state.bodyguard]).toEqual([null, null])
    startMatch(game, { ...base, bodyguard: null })
    expect(game.state.bodyguards).toBeNull()
    startMatch(game, { ...base, bodyguard: { primary: 'aug', secondary: 'p10' } })
    expect(game.state.bodyguards).toEqual(Array(5).fill({ primary: 'aug', secondary: 'p10' }))
    startMatch(game, { ...base, bodyguard: { primary: 'aug', secondary: 'p10' }, bodyguards: [{ primary: 'wren', secondary: 'p10' }] })
    expect(game.state.bodyguards![0]).toEqual({ primary: 'wren', secondary: 'p10' })
    expect(game.state.bodyguards![1]).toEqual({ primary: 'kestrel', secondary: 'p10' })
    startMatch(game, { ...base, bodyguard: { primary: 'aug', secondary: 'p10' }, bodyguards: null })
    expect(game.state.bodyguards).toBeNull()
  })
})

describe('the buy screen in createUi (BL-193 rules 6 and 10)', () => {
  const withEconomy = (money = 0): void => {
    document.body.innerHTML = ''
    game = createGame(saltworks)
    game.economy = createEconomy(memoryStorage())
    game.economy.money = money
  }

  it('the first focus: after openLoadout Start is the active element; a row focused by the test stays focused through a second onChange in the same phase; leaving the phase and opening the loadout again focuses Start again', () => {
    withEconomy(5000)
    const ui = make()
    ui.startOverlay.click()
    expect(document.activeElement).toBe(q('loadout-start'))
    q('buy-glock18').focus()
    game.onChange!() // a bodyguard pick or a buy click refreshes the screen too
    q('loadout-guard-primary-ak47').click()
    expect(document.activeElement).toBe(q('buy-glock18'))
    q('buy-glock18').click()
    expect(document.activeElement).toBe(q('buy-glock18'))
    game.state.phase = 'menu'
    game.onChange!()
    ui.startOverlay.click()
    expect(document.activeElement).toBe(q('loadout-start'))
    expect(q('buy-message').textContent).toBe('') // the Glock-18 is owned: no first-time line
  })

  it('the first-time line is written on the edge into the loadout screen and not by a click', () => {
    withEconomy()
    const ui = make()
    ui.startOverlay.click()
    expect(q('buy-message').textContent).toBe('You have the P-10. Earn $300 for each enemy you kill, then buy a gun here.')
    q('buy-kestrel').click()
    expect(q('buy-message').textContent).toBe('Not enough money: Kestrel costs $4,100, you have $0')
    game.onChange!()
    expect(q('buy-message').textContent).toBe('Not enough money: Kestrel costs $4,100, you have $0')
  })

  it('the address ?mode=tdm&seed=1 starts at once with the pistol (no free Kestrel) and the pistol-only respawn loadout', () => {
    withEconomy()
    make('?mode=tdm&seed=1')
    expect(game.state.phase).toBe('live')
    expect(game.state.player.loadout).toEqual({ primary: 'p10', primary2: null, secondary: null })
    expect(game.state.respawnLoadout).toEqual({ primary: 'p10', primary2: null, secondary: null })
  })

  it('createUi reads game.economy once, at build time: an economy set afterwards does not make a buy screen', () => {
    document.body.innerHTML = ''
    game = createGame(saltworks)
    const ui = make()
    game.economy = createEconomy(memoryStorage())
    ui.startOverlay.click()
    expect(document.querySelector('[data-test="buy-money"]')).toBeNull()
    expect(q('loadout-primary-kestrel')).not.toBeNull()
  })
})
