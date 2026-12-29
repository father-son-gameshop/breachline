// @vitest-environment happy-dom
// The buy screen and the buy section of the end screen (BL-193, BL-195 rule 3).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEconomy, forSale, memoryStorage } from '../economy'
import { createGame, openLoadout, startMatch, type Game } from '../game'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { saltworks } from '../map/saltworks'
import type { MapData } from '../map/map'
import { createBuyPanel, type BuyPanel } from './buy'
import { createHud } from './hud'
import { createUi } from './overlays'

const ORDER = ['glock18', 'breaker12', 'xm1014', 'p90', 'hornet', 'wren', 'awp', 'longwatch', 'deagle', 'aug', 'kestrel', 'harrier', 'gannet', 'm249', 'ak47', 'hailstone', 'petrel']
const START = { mode: 'tdm', difficulty: 'regular', seed: 1 } as const

let game: Game
let panel: BuyPanel
const q = (test: string): HTMLElement => document.querySelector<HTMLElement>(`[data-test="${test}"]`)!
const text = (test: string): string => q(test).textContent!

/** A game with an economy of `money` (and the bought guns) and a buy panel with the prefix in a window of phase `phase`. */
function setup(money: number, opts: { main?: string | null; side?: string | null; map?: MapData; phase?: 'loadout' | 'ended' | 'live'; prefix?: 'buy' | 'endbuy' } = {}): void {
  document.body.innerHTML = ''
  game = createGame(opts.map ?? saltworks)
  game.economy = createEconomy(memoryStorage())
  Object.assign(game.economy, { money, main: opts.main ?? null, side: opts.side ?? null })
  game.state.phase = opts.phase ?? 'loadout'
  panel = createBuyPanel(document, game, opts.prefix ?? 'buy')
  document.body.appendChild(panel.root)
}

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the rows (BL-193 rule 3)', () => {
  it('17 buy-<gunId> buttons exist, none for p10, in price order; each shows its price and kills text and its note; the Kestrel, AWP and Petrel rows read as the spec says', () => {
    setup(4300)
    const rows = [...document.querySelectorAll<HTMLElement>('button[data-test^="buy-"]')].filter((b) => b.dataset.slot).map((b) => b.dataset.test!.slice(4))
    expect(rows).toEqual(ORDER)
    expect(rows).toEqual(forSale().map((g) => g.id))
    expect(q('buy-p10')).toBeNull()
    const line = (id: string, n: 0 | 1, i: number): string => q(`buy-${id}`).children[n]!.children[i]!.textContent!
    expect([line('glock18', 0, 1), line('glock18', 0, 2)]).toEqual(['$1,650', '6 kills'])
    expect([line('petrel', 0, 1), line('petrel', 0, 2)]).toEqual(['$14,500', '49 kills'])
    expect(line('kestrel', 1, 0)).toBe('5 shots to kill · mag 30 · reach 45 m')
    expect(line('awp', 1, 0)).toBe('1 shot to kill · mag 5 · reach 80 m')
    expect(line('petrel', 1, 0)).toBe('2 rockets · 7 m blast')
    expect(q('buy-kestrel').dataset.price).toBe('4100')
    expect([q('buy-kestrel').dataset.slot, q('buy-deagle').dataset.slot]).toEqual(['main', 'pistol'])
    expect(q('buy-kestrel').tagName).toBe('BUTTON')
  })

  it('with money 4300 the thirteen guns at or under it are ok and the four others poor (aria-disabled, opacity 0.45); a click on a poor row changes nothing and says why', () => {
    setup(4300)
    const ok = ORDER.slice(0, 13)
    for (const id of ok) expect(q(`buy-${id}`).dataset.state, id).toBe('ok')
    for (const id of ORDER.slice(13)) {
      const row = q(`buy-${id}`)
      expect([row.dataset.state, row.getAttribute('aria-disabled'), row.style.opacity], id).toEqual(['poor', 'true', '0.45'])
    }
    expect(q('buy-gannet').hasAttribute('aria-disabled')).toBe(false)
    q('buy-ak47').click()
    expect(game.economy).toMatchObject({ money: 4300, main: null, side: null })
    expect(text('buy-message')).toBe('Not enough money: AK-47 costs $6,650, you have $4,300')
  })

  it('a row is ok at exactly its price and poor one dollar under it ($1,650 and $1,649 for the Glock-18)', () => {
    setup(1650)
    expect(q('buy-glock18').dataset.state).toBe('ok')
    setup(1649)
    expect(q('buy-glock18').dataset.state).toBe('poor')
  })

  it('clicking buy-kestrel with money 4300 buys it: $200, `Your guns: Kestrel and P-10`, the row owned (gold border, `Owned`), `Bought Kestrel for $4,100`; again it changes nothing and says so', () => {
    setup(4300)
    expect(text('buy-current')).toBe('Your gun: P-10')
    q('buy-kestrel').click()
    expect(text('buy-money')).toBe('$200')
    expect(text('buy-current')).toBe('Your guns: Kestrel and P-10')
    const row = q('buy-kestrel')
    expect([row.dataset.state, row.style.borderColor, row.children[0]!.children[2]!.textContent]).toEqual(['owned', '#ffd24a', 'Owned'])
    expect(text('buy-message')).toBe('Bought Kestrel for $4,100')
    expect(game.economy).toMatchObject({ money: 200, main: 'kestrel' })
    q('buy-kestrel').click()
    expect(text('buy-message')).toBe('You already own the Kestrel')
    expect(game.economy!.money).toBe(200)
  })

  it('the row of another main gun carries `replaces Kestrel, no refund`, the Desert Eagle row does not; with the Eagle bought too buy-current reads `Your guns: Kestrel and Desert Eagle`', () => {
    setup(20000, { main: 'kestrel' })
    expect(text('buy-ak47-warn')).toBe('replaces Kestrel, no refund')
    expect(q('buy-deagle-warn')).toBeNull()
    expect(q('buy-kestrel-warn')).toBeNull()
    q('buy-deagle').click()
    expect(text('buy-current')).toBe('Your guns: Kestrel and Desert Eagle')
    expect(text('buy-glock18-warn')).toBe('replaces Desert Eagle, no refund')
    expect(q('buy-deagle-warn')).toBeNull()
  })

  it('only a pistol owned reads `Your gun: Desert Eagle`', () => {
    setup(0, { side: 'deagle' })
    expect(text('buy-current')).toBe('Your gun: Desert Eagle')
  })
})

describe('the messages and the reset (BL-193 rules 5 and 8)', () => {
  it('sync({ enter: true }) with nothing owned writes the first-time line; with the Kestrel owned the line is empty; a click writes its answer and a later sync() leaves it; the end panel says the same', () => {
    setup(0)
    expect(text('buy-message')).toBe('')
    panel.sync({ enter: true })
    expect(text('buy-message')).toBe('You have the P-10. Earn $300 for each enemy you kill, then buy a gun here.')
    setup(0, { prefix: 'endbuy' })
    panel.sync({ enter: true })
    expect(text('endbuy-message')).toBe('You have the P-10. Earn $300 for each enemy you kill, then buy a gun here.')
    setup(0, { main: 'kestrel' })
    panel.sync({ enter: true })
    expect(text('buy-message')).toBe('')
    q('buy-glock18').click()
    expect(text('buy-message')).toBe('Not enough money: Glock-18 costs $1,650, you have $0')
    panel.sync()
    expect(text('buy-message')).toBe('Not enough money: Glock-18 costs $1,650, you have $0')
  })

  it('the lost guns: sync({ enter: true, lost }) writes `You died: your AK-47 was lost` and, for two, `were lost`', () => {
    setup(0, { prefix: 'endbuy' })
    panel.sync({ enter: true, lost: ['AK-47'] })
    expect(text('endbuy-message')).toBe('You died: your AK-47 was lost')
    panel.sync({ enter: true, lost: ['AK-47', 'Desert Eagle'] })
    expect(text('endbuy-message')).toBe('You died: your AK-47 and Desert Eagle were lost')
  })

  it('a buy outside the two windows is refused with its own line (forced in phase live)', () => {
    setup(5000, { phase: 'live', prefix: 'endbuy' })
    q('endbuy-kestrel').click()
    expect(text('endbuy-message')).toBe('Buying is only possible before a match or after it')
    expect(game.economy).toMatchObject({ money: 5000, main: null })
  })

  it('reset: the first click on buy-reset changes its text; a second click within 3 s gives money 0 and no guns and the message; no second click leaves everything and restores the text after 3 s', () => {
    vi.useFakeTimers()
    setup(7000, { main: 'kestrel', side: 'deagle' })
    const reset = q('buy-reset')
    expect(reset.textContent).toBe('Reset money and guns')
    reset.click()
    expect(reset.textContent).toBe('Click again to reset')
    expect(game.economy).toMatchObject({ money: 7000, main: 'kestrel' })
    vi.advanceTimersByTime(2900)
    expect(reset.textContent).toBe('Click again to reset')
    reset.click()
    expect(game.economy).toEqual({ money: 0, main: null, side: null })
    expect(text('buy-message')).toBe('All money and guns reset')
    expect(text('buy-money')).toBe('$0')
    expect(text('buy-current')).toBe('Your gun: P-10')
    expect(reset.textContent).toBe('Reset money and guns')
    // no second click: nothing changes and the text comes back after 3 s
    game.economy!.money = 500
    reset.click()
    vi.advanceTimersByTime(3000)
    expect(reset.textContent).toBe('Reset money and guns')
    expect(game.economy!.money).toBe(500)
    // the single click has not reset anything, and an old timer does not make the next first click a second one
    reset.click()
    expect(game.economy!.money).toBe(500)
  })

  it('the end panel has no hint and no reset; the loadout panel has both', () => {
    setup(0, { prefix: 'endbuy' })
    expect([q('endbuy-hint'), q('endbuy-reset')]).toEqual([null, null])
    setup(0)
    expect(text('buy-hint')).toBe('You keep a bought gun until you die. Money is kept.')
    expect(q('buy-reset')).not.toBeNull()
  })
})

describe('the keyboard (BL-193 rule 6)', () => {
  it('the rows are buttons in the DOM order of the table; an ArrowDown keydown on glock18 focuses breaker12 and is defaultPrevented; ArrowUp on glock18 leaves the focus; the last row does not wrap', () => {
    setup(5000)
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button[data-slot]')]
    expect(buttons.map((b) => b.dataset.test!.slice(4))).toEqual(ORDER)
    const press = (id: string, key: string): KeyboardEvent => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      q(`buy-${id}`).dispatchEvent(e)
      return e
    }
    q('buy-glock18').focus()
    expect(press('glock18', 'ArrowDown').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(q('buy-breaker12'))
    q('buy-glock18').focus()
    press('glock18', 'ArrowUp')
    expect(document.activeElement).toBe(q('buy-glock18'))
    q('buy-petrel').focus()
    press('petrel', 'ArrowDown')
    expect(document.activeElement).toBe(q('buy-petrel'))
  })
})

describe('the loadout screen with the economy on (BL-193 rule 1)', () => {
  const make = (map: MapData, search = ''): void => {
    document.body.innerHTML = ''
    game = createGame(map)
    game.economy = createEconomy(memoryStorage())
    game.economy.money = 5000
    createUi(game, document, vi.fn(), search, () => 4242)
  }

  it('screen-loadout has the buy block and Start; the player rows are gone; the five bodyguard blocks of Ridgeline and the single block of Saltworks are still there, come after Start and change game.loadout', () => {
    make(ridgeline)
    openLoadout(game)
    for (const id of ['screen-loadout', 'buy-money', 'buy-current', 'buy-message', 'buy-reset', 'loadout-start']) expect(q(id), id).not.toBeNull()
    for (const id of ['loadout-primary-kestrel', 'loadout-primary2-hornet', 'loadout-secondary-p10']) expect(q(id), id).toBeNull()
    expect(q('loadout-guard-5-primary-ak47')).not.toBeNull()
    expect(q('loadout-guard-primary-ak47')).toBeNull()
    q('loadout-guard-3-primary-harrier').click()
    expect(game.loadout.guards[2]!.primary).toBe('harrier')
    const order = [...document.querySelectorAll<HTMLElement>('[data-test]')].map((e) => e.dataset.test!)
    expect(order.indexOf('buy-money')).toBeLessThan(order.indexOf('loadout-start'))
    expect(order.indexOf('loadout-start')).toBeLessThan(order.indexOf('loadout-guard-1-primary-kestrel'))
    make(saltworks)
    openLoadout(game)
    q('loadout-guard-primary-ak47').click()
    expect(game.loadout.guardPrimary).toBe('ak47')
  })

  it('loadout-start starts a live match whose player has loadoutOf and whose respawnLoadout is the pistol', () => {
    make(saltworks)
    openLoadout(game)
    q('buy-kestrel').click()
    q('loadout-start').click()
    expect(game.state.phase).toBe('live')
    expect(game.state.player.loadout).toEqual({ primary: 'kestrel', primary2: null, secondary: 'p10' })
    expect(game.state.respawnLoadout).toEqual({ primary: 'p10', primary2: null, secondary: null })
  })

  it('with a null economy the old rows are built unchanged (the economy-off screen)', () => {
    document.body.innerHTML = ''
    game = createGame(longshore)
    createUi(game, document, vi.fn(), '', () => 1)
    openLoadout(game)
    expect(q('loadout-primary-kestrel')).not.toBeNull()
    expect(q('buy-money')).toBeNull()
  })
})

describe('the end screen with the buy section (BL-193 rule 9)', () => {
  function endSetup(): { hud: ReturnType<typeof createHud>; sync: ReturnType<typeof vi.spyOn> } {
    document.body.innerHTML = ''
    game = createGame(saltworks)
    game.economy = createEconomy(memoryStorage())
    startMatch(game, START)
    const endPanel = createBuyPanel(document, game, 'endbuy')
    const sync = vi.spyOn(endPanel, 'sync')
    const hud = createHud(document, saltworks, document.body, () => {}, { session: game.economy, endPanel })
    return { hud, sync }
  }

  it('sync is called once on the first ended update with { enter: true, lost: [] } and not on the second; endbuy-money shows the money at that moment and endbuy-kestrel is ok', () => {
    const { hud, sync } = endSetup()
    hud.update(game.state, [], 16)
    expect(sync).not.toHaveBeenCalled()
    game.economy!.money = 4300 // a kill earned on the last tick, set between the live and the ended update
    game.state.phase = 'ended'
    hud.update(game.state, [], 16)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith({ enter: true, lost: [] })
    expect(text('endbuy-money')).toBe('$4,300')
    expect(q('endbuy-kestrel').dataset.state).toBe('ok')
    hud.update(game.state, [], 16)
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it('in phase ended endbuy-money and 17 endbuy-<gunId> rows are shown and a click buys; in phase live the end screen is display none', () => {
    const { hud } = endSetup()
    game.economy!.money = 5000
    hud.update(game.state, [], 16)
    expect(q('screen-end').style.display).toBe('none')
    game.state.phase = 'ended'
    hud.update(game.state, [], 16)
    expect(q('screen-end').style.display).toBe('flex')
    expect(document.querySelectorAll('button[data-test^="endbuy-"]')).toHaveLength(17)
    q('endbuy-kestrel').click()
    expect(game.economy).toMatchObject({ money: 900, main: 'kestrel' })
    expect(text('endbuy-message')).toBe('Bought Kestrel for $4,100')
    expect(q('screen-end').contains(q('endbuy-money'))).toBe(true)
  })
})
