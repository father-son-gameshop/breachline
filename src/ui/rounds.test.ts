// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { actInput, createGame, startMatch, stepTicks, takeEvents, type Game } from '../game'
import { createEconomy, memoryStorage } from '../economy'
import { sandgate } from '../map/sandgate'
import { createActorViews } from '../render/actors'
import { ticks } from '../sim/tuning'
import { createHud } from './hud'
import { createUi, type Ui } from './overlays'

let game: Game
let ui: Ui
const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`)!
const open = () => q('round-buy').style.display === 'flex'
const key = (code: string) => document.dispatchEvent(new KeyboardEvent('keydown', { code }))
const start = () => startMatch(game, { mode: 'tdm', difficulty: 'regular', seed: 1 })

beforeEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  game = createGame(sandgate)
})
const make = () => (ui = createUi(game, document, () => {}, '', () => 7))

describe('a round match and the screens before and in it (BL-215, BL-216)', () => {
  it('the start click starts the match with no screen before it, and the saved wallet is not read, changed or written', () => {
    const storage = memoryStorage()
    storage.setItem('breachline.economy.v1', '{"v":1,"money":5000,"main":"awp","side":null}')
    game.economy = createEconomy(storage)
    const read = vi.spyOn(storage, 'getItem')
    const write = vi.spyOn(storage, 'setItem')
    make()
    ui.startOverlay.click()
    expect(game.state.phase).toBe('live')
    expect(q('buy-panel')).toBeNull()
    expect(game.state.player.weapon).toBe('p10')
    game.state.round!.freeze = 0
    for (const b of game.state.bots.filter((x) => x.team === 'B')) Object.assign(b, { alive: false, deathTick: game.state.tick + 1 })
    stepTicks(game, 1)
    expect(game.state.round!.wins.A).toBe(1)
    expect([read.mock.calls.length, write.mock.calls.length, game.economy.money]).toEqual([0, 0, 5000])
  })
  it('B opens the buy menu, a click buys with the match money and equips, B closes it', () => {
    make()
    start()
    game.state.round!.money = 4000
    key('KeyB')
    expect(open()).toBe(true)
    expect(q('roundbuy-money').textContent).toBe('$4,000')
    ui.onLockChange(false) // the menu let the lock go: no pause
    expect(game.state.phase).toBe('live')
    q('roundbuy-deagle').click()
    expect(q('roundbuy-message').textContent).toMatch(/^Bought/)
    stepTicks(game, 1)
    expect(game.state.player.weapon).toBe('deagle')
    expect(q('roundbuy-money').textContent).toBe('$150')
    q('roundbuy-awp').click()
    expect(q('roundbuy-message').textContent).toMatch(/^Not enough money/)
    key('KeyB')
    expect(open()).toBe(false)
  })
  it('opening the menu with a grenade in hand gives it back instead of throwing it', () => {
    make()
    start()
    game.state.round!.freeze = 0
    game.keyboard.setKey('KeyG', true)
    stepTicks(game, 1)
    expect(game.state.player.grenadeFuse).toBeGreaterThan(0)
    const had = game.state.player.grenades
    key('KeyB')
    stepTicks(game, 2)
    expect([game.state.player.grenadeFuse, game.state.projectiles.length, game.state.player.grenades]).toEqual([0, 0, had + 1])
  })
  it('an open menu shows the new money when a round pays', () => {
    make()
    start()
    key('KeyB')
    game.state.round!.freeze = 0
    for (const b of game.state.bots.filter((x) => x.team === 'B')) Object.assign(b, { alive: false, deathTick: game.state.tick + 1 })
    stepTicks(game, 1)
    expect(q('roundbuy-money').textContent).toBe('$4,050')
  })
  it('Escape closes the menu (the match pauses until a click takes the lock back), and B does nothing outside the window', () => {
    make()
    start()
    key('KeyB')
    key('Escape')
    expect([open(), game.state.phase]).toEqual([false, 'paused'])
    ui.resumeOverlay.click()
    game.state.round!.freeze = 0
    game.state.timeLeft = ticks(105) - ticks(15)
    key('KeyB')
    expect(open()).toBe(false)
  })
})

describe('the HUD and the camera of a round match (BL-214, BL-215, BL-217)', () => {
  const hudNow = () => {
    const hud = createHud(document, sandgate, document.body)
    return () => hud.update(game.state, takeEvents(game), 16, game.watch)
  }
  it('shows the round wins, the round clock, the freeze, the match money and when buying is open', () => {
    start()
    const update = hudNow()
    game.state.round!.wins = { A: 3, B: 5 }
    update()
    expect(q('score').textContent).toBe('3 – 5')
    expect(q('timer').textContent).toBe('1:45')
    expect(q('round-info').textContent).toBe('Freeze 10 · Buy open (B)')
    expect(q('money').textContent).toBe('$800')
    game.state.round!.freeze = 0
    game.state.timeLeft = ticks(60)
    update()
    expect(q('round-info').textContent).toBe('Round 1, first to 8')
  })
  it('a dead player watches a teammate named on the HUD; a new click takes the next one; the next round puts the camera back', () => {
    start()
    const update = hudNow()
    game.state.round!.freeze = 0
    Object.assign(game.state.player, { alive: false, deathTick: game.state.tick })
    stepTicks(game, 1)
    update()
    expect(game.watch).toBe(2)
    expect(q('watching').textContent).toBe('Watching Meridian-2')
    expect(q('crosshair').style.display).toBe('none')
    actInput(game, { buttons: { fire: true } })
    stepTicks(game, 3) // held fire is one click
    expect(game.watch).toBe(3)
    for (const b of game.state.bots.filter((x) => x.team === 'B')) Object.assign(b, { alive: false, deathTick: game.state.tick + 1 })
    stepTicks(game, 1 + ticks(3))
    update()
    expect([game.watch, game.state.player.alive, q('watching').style.display]).toEqual([null, true, 'none'])
    expect(game.keyboard.yaw).toBe(game.state.player.yaw)
  })
  it('the watched teammate\'s own figure is not drawn', () => {
    start()
    const views = createActorViews()
    views.update(game.state, 0, [], null)
    const shown = () => views.group.children.filter((c) => c.visible).length
    const all = shown()
    views.update(game.state, 0, [], 2)
    expect(shown()).toBe(all - 1)
  })
})
