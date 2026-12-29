// The buy panel (BL-193): the 17 guns for sale as rows, the money, the guns in hand and one message line. One builder for the loadout screen
// (prefix `buy`) and the end screen (prefix `endbuy`, a compact copy with no hint and no reset). It reads prices and notes from src/economy.ts
// and writes only the session, through `buy` and `resetEconomy`; it never reads the sim beyond the phase.
import { buy, type Economy, forSale, formatMoney, killsNeeded, loadoutOf, NOTES, PRICES, resetEconomy } from '../economy'
import { type Game, orderBuy } from '../game'
import { roundWallet } from '../sim/selectors'
import { GUN_NAMES } from '../sim/tuning'

export interface BuyNote {
  /** The edge into the screen: the one thing that rewrites the message line. */
  enter?: boolean
  /** Names of the guns the player lost on his last death (the end screen). */
  lost?: string[]
}

export interface BuyPanel {
  root: HTMLElement
  sync(note?: BuyNote): void
}

const GOLD = '#ffd24a'
const FIRST_TIME = 'You have the P-10. Earn $300 for each enemy you kill, then buy a gun here.'
const HINT = 'You keep a bought gun until you die. Money is kept.'

export function createBuyPanel(doc: Document, game: Game, prefix: 'buy' | 'endbuy' | 'roundbuy'): BuyPanel {
  const end = prefix !== 'buy' // the compact copy: the end screen and the in-match menu of a round match
  const round = prefix === 'roundbuy' // BL-215: the money and guns are the match's, and the sim takes the order
  const wallet = (): Economy => (round ? roundWallet(game.state) : game.economy!)
  const rowH = end ? 32 : 40
  const mk = (tag: string, test: string, css: string, text = ''): HTMLElement => {
    const e = doc.createElement(tag)
    if (test) e.dataset.test = test
    e.style.cssText = css
    e.textContent = text
    return e
  }
  const root = mk('div', `${prefix}-panel`, `display:flex;flex-direction:column;gap:${end ? 10 : 8}px;width:min(800px,94vw);box-sizing:border-box;font:400 14px system-ui,sans-serif;color:#e8e8e8`)

  // header: line 1 (28 px) the money and the guns in hand; the loadout screen adds line 2 (20 px) with the hint and the reset button
  const header = mk('div', `${prefix}-header`, `display:flex;flex-direction:column;box-sizing:border-box;height:${end ? 28 : 48}px`)
  const line1 = mk('div', '', 'display:flex;justify-content:space-between;align-items:center;height:28px')
  const moneyEl = mk('span', `${prefix}-money`, `font:700 ${end ? 20 : 22}px/28px system-ui,sans-serif;color:${GOLD}`)
  const currentEl = mk('span', `${prefix}-current`, 'font:400 15px/28px system-ui,sans-serif')
  line1.append(moneyEl, currentEl)
  header.appendChild(line1)
  const message = mk('div', `${prefix}-message`, `box-sizing:border-box;height:${end ? 24 : 28}px;font:600 15px/${end ? 24 : 28}px system-ui,sans-serif;text-align:center;color:${GOLD};white-space:nowrap;overflow:hidden`)
  message.setAttribute('role', 'status')
  const setMessage = (text: string): void => void (message.textContent = text)

  if (!end) {
    const line2 = mk('div', '', 'display:flex;justify-content:space-between;align-items:center;height:20px')
    const hint = mk('span', `${prefix}-hint`, 'font:400 13px/20px system-ui,sans-serif;opacity:0.8', HINT)
    const reset = mk('button', `${prefix}-reset`, 'box-sizing:border-box;height:20px;padding:0 8px;font:600 12px/18px system-ui,sans-serif;cursor:pointer', 'Reset money and guns') as HTMLButtonElement
    reset.type = 'button'
    let armed: ReturnType<typeof setTimeout> | null = null
    reset.addEventListener('click', () => {
      if (armed === null) {
        reset.textContent = 'Click again to reset'
        armed = setTimeout(() => {
          armed = null
          reset.textContent = 'Reset money and guns'
        }, 3000)
        return
      }
      clearTimeout(armed)
      armed = null
      reset.textContent = 'Reset money and guns'
      resetEconomy(game.economy!)
      setMessage('All money and guns reset')
      sync()
    })
    line2.append(hint, reset)
    header.appendChild(line2)
  }

  // the list: two columns filled top to bottom, 9 rows then 8
  const list = mk('div', `${prefix}-list`, `display:grid;grid-auto-flow:column;grid-template-rows:repeat(9,${rowH}px);grid-template-columns:repeat(2,minmax(0,380px));gap:4px 16px;justify-content:center`)
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const at = rows.findIndex((r) => r.el === e.target)
    if (at < 0) return
    e.preventDefault() // the page must not scroll
    rows[at + (e.key === 'ArrowDown' ? 1 : -1)]?.el.focus() // no wrapping
  })

  const rows = forSale().map(({ id, slot, price }) => {
    const name = GUN_NAMES[id]!
    const el = mk(
      'button',
      `${prefix}-${id}`,
      // the 2 px border is always there (transparent unless owned), so line 1 and line 2 sit at the same place in every row
      `display:flex;flex-direction:column;justify-content:center;box-sizing:border-box;height:${rowH}px;min-width:0;padding:${end ? 0 : 1}px 8px;border:2px solid transparent;border-radius:3px;` +
        'background:#1f252a;color:#e8e8e8;text-align:left;cursor:pointer;overflow:hidden',
    ) as HTMLButtonElement
    el.type = 'button'
    el.dataset.price = String(price)
    el.dataset.slot = slot
    const l1 = mk('span', '', `display:flex;align-items:center;gap:10px;height:${end ? 15 : 18}px;font:600 ${end ? 14 : 16}px/${end ? 15 : 18}px system-ui,sans-serif;white-space:nowrap;overflow:hidden`)
    const nameEl = mk('span', '', 'flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis', name)
    const priceEl = mk('span', '', 'font-weight:700;flex:none', formatMoney(price))
    const killsEl = mk('span', '', 'flex:none;font-weight:400;opacity:0.85', `${killsNeeded(price)} kills`)
    const tag = mk('span', '', `flex:none;font:400 ${end ? 11 : 12}px/${end ? 15 : 18}px system-ui,sans-serif;opacity:0.7`, slot)
    l1.append(nameEl, priceEl, killsEl, tag)
    const l2 = mk('span', '', `display:flex;align-items:center;height:${end ? 13 : 16}px;font:400 13px/${end ? 13 : 16}px system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0.85`)
    const note = mk('span', '', 'min-width:0;overflow:hidden;text-overflow:ellipsis', NOTES[id]!)
    l2.appendChild(note)
    el.append(l1, l2)
    el.addEventListener('click', () => {
      const eco = wallet()
      const r = round ? orderBuy(game, id) : buy(eco, id, game.state.phase)
      if (r.ok) setMessage(`Bought ${name} for ${formatMoney(price)}`)
      else if (r.reason === 'not_enough_money') setMessage(`Not enough money: ${name} costs ${formatMoney(price)}, you have ${formatMoney(eco.money)}`)
      else if (r.reason === 'owned') setMessage(`You already own the ${name}`)
      else if (r.reason === 'not_in_window') setMessage(round ? 'Buying is closed' : 'Buying is only possible before a match or after it')
      else setMessage(`${name} is not for sale`)
      sync()
    })
    list.appendChild(el)
    return { id, slot, el, killsEl, l2, note, warn: null as HTMLElement | null }
  })

  root.append(header, list, message)

  function sync(note?: BuyNote): void {
    const eco = wallet()
    moneyEl.textContent = formatMoney(eco.money)
    const l = loadoutOf(eco)
    const held = [l.primary, l.secondary].filter((g): g is string => g !== null).map((g) => GUN_NAMES[g]!)
    currentEl.textContent = `${held.length > 1 ? 'Your guns' : 'Your gun'}: ${held.join(' and ')}`
    for (const r of rows) {
      const key = r.slot === 'main' ? 'main' : 'side'
      const price = PRICES[r.id]!
      const state = eco[key] === r.id ? 'owned' : price > eco.money ? 'poor' : 'ok'
      r.el.dataset.state = state
      if (state === 'ok') r.el.removeAttribute('aria-disabled')
      else r.el.setAttribute('aria-disabled', 'true')
      r.el.style.opacity = state === 'poor' ? '0.45' : '1'
      r.el.style.borderColor = state === 'owned' ? GOLD : 'transparent'
      r.killsEl.textContent = state === 'owned' ? 'Owned' : `${killsNeeded(price)} kills`
      const other = state === 'owned' ? null : eco[key]
      if (other && !r.warn) {
        r.warn = mk('span', `${prefix}-${r.id}-warn`, `min-width:0;overflow:hidden;text-overflow:ellipsis;color:${GOLD}`)
        r.l2.appendChild(r.warn)
      } else if (!other && r.warn) {
        r.warn.remove()
        r.warn = null
      }
      if (r.warn) r.warn.textContent = `replaces ${GUN_NAMES[other!]}, no refund`
      r.note.style.display = r.warn ? 'none' : '' // the row is two lines and never grows: the warning takes the place of the note
    }
    if (note?.enter) {
      const lost = note.lost ?? []
      if (lost.length > 0) setMessage(`You died: your ${lost.join(' and ')} ${lost.length > 1 ? 'were' : 'was'} lost`)
      else setMessage(eco.main === null && eco.side === null ? FIRST_TIME : '')
    }
  }
  sync()
  return { root, sync }
}
