// Click-to-start and click-to-resume overlays used before the M5 menus (BL-11, BL-71, C14), and the minimal loadout screen (BL-57, BL-82).
import { DEFAULT_START, type Game, openLoadout, parseStartParams, pauseGame, releaseForMenu, resumeGame, startMatch } from '../game'
import { attachMenuKeys } from '../input'
import { buyOpen } from '../sim/selectors'
import { GUNS, GUN_NAMES } from '../sim/tuning'
import { type BuyPanel, createBuyPanel } from './buy'

/** The two calls of the sound module the overlays make (BL-112): the Start click is the user gesture that creates and resumes the context. */
export interface UiAudio {
  startAudio(): Promise<void>
  uiTick(): void
}

/** Runs a sound call; an error, thrown or from a rejected promise (F4), becomes one console.warn and never stops the click handler or becomes a page error. */
function safely(fn: () => void | Promise<void>): void {
  const warn = (e: unknown): void => console.warn(`audio failed: ${e instanceof Error ? e.message : String(e)}`)
  try {
    void Promise.resolve(fn()).catch(warn)
  } catch (e) {
    warn(e)
  }
}

export interface Ui {
  startOverlay: HTMLElement
  resumeOverlay: HTMLElement
  /** The loadout screen: `loadout-primary-<gunId>`, `loadout-primary2-<gunId>`, `loadout-secondary-<gunId>`, the bodyguard's `loadout-guard-primary-<gunId>` and `loadout-guard-secondary-<gunId>` (on a five-guard map `loadout-guard-<n>-primary-<gunId>` and `loadout-guard-<n>-secondary-<gunId>` for n = 1 to 5), and `loadout-start` (C14). */
  loadoutScreen: HTMLElement
  /** Wire this to `pointerlockchange`. Pauses only when a held lock is lost, never because no lock was taken. */
  onLockChange(locked: boolean): void
}

const SECONDARIES = ['p10', 'glock18', 'deagle']
// Every gun that is not a secondary is a primary. The missile launcher (BL-83) is one of them.
const PRIMARIES = Object.keys(GUNS).filter((id) => !SECONDARIES.includes(id))

function overlay(doc: Document, test: string, text: string): HTMLElement {
  const el = doc.createElement('div')
  el.dataset.test = test
  el.textContent = text
  el.style.cssText =
    'position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(10,12,14,0.7);' +
    'color:#e8e8e8;font:600 24px system-ui,sans-serif;cursor:pointer;z-index:10;user-select:none'
  doc.body.appendChild(el)
  return el
}

const SLOT_LABEL: Record<'primary' | 'primary2' | 'secondary' | 'guardPrimary' | 'guardSecondary', string> = { primary: 'Main gun 1', primary2: 'Main gun 2', secondary: 'Secondary', guardPrimary: 'Bodyguard main gun', guardSecondary: 'Bodyguard secondary' }
// the bodyguard cannot aim a missile: every primary but the Petrel (BL-91)
const GUARD_PRIMARIES = PRIMARIES.filter((id) => id !== 'petrel')

/**
 * The loadout screen: one button per gun in each row, a pick marks `data-selected`, `loadout-start` begins the match. The two main-gun rows never hold the same gun: picking the other row's gun swaps them (BL-90).
 * With a buy `panel` (the economy is on, BL-193) the player's rows are replaced by it, Start follows it at once and the bodyguard blocks come after Start.
 */
function loadoutScreen(doc: Document, game: Game, start: () => void, panel: BuyPanel | null): { screen: HTMLElement; start: HTMLButtonElement; sync: () => void } {
  const screen = doc.createElement('div')
  screen.dataset.test = 'screen-loadout'
  screen.style.cssText =
    `position:fixed;inset:0;display:none;flex-direction:column;align-items:center;justify-content:safe center;overflow-y:auto;gap:${panel ? 8 : 16}px;background:rgba(10,12,14,0.85);` +
    'color:#e8e8e8;font:600 20px system-ui,sans-serif;z-index:10;user-select:none'
  const buttons: { el: HTMLButtonElement; on: () => boolean }[] = []
  /** One row of gun buttons: `test` is the data-test prefix, `get` reads the pick, `set` writes it. */
  const row = (label: string, test: string, ids: string[], get: () => string, set: (id: string) => void): void => {
    const r = doc.createElement('div')
    r.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;justify-content:center;max-width:90vw'
    const text = doc.createElement('span')
    text.textContent = label
    text.style.cssText = 'width:100%;text-align:center'
    r.appendChild(text)
    for (const id of ids) {
      const b = doc.createElement('button')
      b.dataset.test = `${test}-${id}`
      b.textContent = GUN_NAMES[id]!
      b.style.cssText = 'font:600 18px system-ui,sans-serif;padding:8px 16px;cursor:pointer;border:2px solid transparent'
      b.addEventListener('click', () => {
        set(id)
        sync()
      })
      buttons.push({ el: b, on: () => get() === id })
      r.appendChild(b)
    }
    screen.appendChild(r)
  }
  const mine = (slot: 'primary' | 'primary2' | 'secondary', ids: string[]): void =>
    row(SLOT_LABEL[slot], `loadout-${slot}`, ids, () => game.loadout[slot], (id) => {
      const other = slot === 'primary' ? 'primary2' : slot === 'primary2' ? 'primary' : null
      if (other && game.loadout[other] === id) game.loadout[other] = game.loadout[slot]
      game.loadout[slot] = id
    })
  const go = doc.createElement('button')
  go.dataset.test = 'loadout-start'
  go.textContent = 'Start'
  go.style.cssText = `font:600 22px system-ui,sans-serif;padding:8px 28px;cursor:pointer${panel ? ';box-sizing:border-box;height:48px;flex:none' : ''}`
  go.addEventListener('click', start)
  if (panel) screen.append(panel.root, go)
  else {
    mine('primary', PRIMARIES)
    mine('primary2', PRIMARIES)
    mine('secondary', SECONDARIES)
  }
  if ((game.map.bodyguards ?? 1) > 1) { // the map field itself: the UI imports no value from sim/state (BL-R4)
    // BL-145 rule 2: a block "Bodyguards" with a primary and a secondary row for each of the five
    game.loadout.guards.forEach((guard, i) => {
      row(`Bodyguard ${i + 1} main gun`, `loadout-guard-${i + 1}-primary`, GUARD_PRIMARIES, () => guard.primary, (id) => void (guard.primary = id))
      row(`Bodyguard ${i + 1} secondary`, `loadout-guard-${i + 1}-secondary`, SECONDARIES, () => guard.secondary, (id) => void (guard.secondary = id))
    })
  } else if (game.map.bodyguards !== 0) { // BL-210: no rows on a map without a bodyguard
    row(SLOT_LABEL.guardPrimary, 'loadout-guard-primary', GUARD_PRIMARIES, () => game.loadout.guardPrimary, (id) => void (game.loadout.guardPrimary = id))
    row(SLOT_LABEL.guardSecondary, 'loadout-guard-secondary', SECONDARIES, () => game.loadout.guardSecondary, (id) => void (game.loadout.guardSecondary = id))
  }
  if (!panel) screen.appendChild(go)
  doc.body.appendChild(screen)

  const sync = (): void => {
    for (const b of buttons) {
      const on = b.on()
      b.el.dataset.selected = String(on)
      b.el.style.borderColor = on ? '#ffd24a' : 'transparent'
      b.el.style.background = on ? '#ffd24a' : '#efefef' // the pick must be easy to see (robot test: the border alone was invisible)
    }
  }
  sync()
  return { screen, start: go, sync }
}

/**
 * Builds the overlays and routes them to the game. `search` is location.search: with `?mode=&difficulty=&seed=`
 * the match starts at once, live and with no pointer lock (C7). `randomSeed` picks the seed of a click start.
 * Without parameters the start overlay opens the loadout screen and `loadout-start` begins the match.
 */
export function createUi(game: Game, doc: Document, requestLock: () => void, search: string, randomSeed: () => number, audio?: UiAudio): Ui {
  const startOverlay = overlay(doc, 'start-overlay', 'Click to start')
  const resumeOverlay = overlay(doc, 'resume-overlay', 'Click to resume')
  const rounds = game.map.rounds === true // BL-215, BL-216: no pre-match screen; the buying is in the match
  const panel = game.economy && !rounds ? createBuyPanel(doc, game, 'buy') : null // read once, at build time (BL-193 rule 9): main.ts sets game.economy before createUi
  const start = (): void => {
    // a sound error never blocks the start of a match
    safely(() => audio?.startAudio())
    safely(() => audio?.uiTick())
    requestLock()
    startMatch(game, { ...DEFAULT_START, seed: randomSeed() })
  }
  const loadout = loadoutScreen(doc, game, start, panel)
  // BL-215: the in-match buy menu, B opens and closes it, Escape closes it; it needs the mouse, so the pointer lock is let go meanwhile
  let menu: { box: HTMLElement; panel: BuyPanel } | null = null
  if (rounds) {
    const box = doc.createElement('div')
    box.dataset.test = 'round-buy'
    box.style.cssText = 'position:fixed;inset:0;display:none;flex-direction:column;align-items:center;justify-content:safe center;overflow-y:auto;gap:8px;background:rgba(10,12,14,0.75);color:#e8e8e8;font:600 16px system-ui,sans-serif;z-index:10;user-select:none'
    const shop = createBuyPanel(doc, game, 'roundbuy')
    const note = doc.createElement('div')
    note.textContent = 'B or Escape closes'
    box.append(shop.root, note)
    doc.body.appendChild(box)
    menu = { box, panel: shop }
  }
  let buying = false
  const setBuying = (on: boolean): void => {
    if (!menu) return
    buying = on
    menu.box.style.display = on ? 'flex' : 'none'
    if (!on) return
    releaseForMenu(game)
    doc.exitPointerLock?.()
    menu.panel.sync({ enter: true })
  }
  if (menu) {
    attachMenuKeys(doc, (code) => {
      if (code === 'KeyB') {
        if (buying) {
          setBuying(false)
          requestLock()
        } else if (buyOpen(game.state, game.map)) setBuying(true)
      } else if (code === 'Escape' && buying) {
        setBuying(false)
        pauseGame(game) // Escape is no gesture that may take the lock back: the resume click does
      }
    })
  }
  let previous: string | null = null
  const refresh = (): void => {
    const phase = game.state.phase
    startOverlay.style.display = phase === 'menu' ? 'flex' : 'none'
    resumeOverlay.style.display = phase === 'paused' ? 'flex' : 'none'
    loadout.screen.style.display = phase === 'loadout' ? 'flex' : 'none'
    loadout.sync()
    if (buying && phase !== 'live') setBuying(false)
    else if (buying) menu!.panel.sync()
    if (panel) {
      // only the edge into the loadout screen writes the first message and takes the focus: a bodyguard pick or a buy click refreshes too and moves nothing
      const enter = phase === 'loadout' && previous !== 'loadout'
      panel.sync(enter ? { enter: true } : undefined)
      if (enter) loadout.start.focus() // after display:flex: an autofocus attribute does not focus an element shown later
    }
    previous = phase
  }
  game.onChange = refresh
  startOverlay.addEventListener('click', () => {
    safely(() => audio?.startAudio())
    if (rounds) start()
    else openLoadout(game)
  })
  resumeOverlay.addEventListener('click', () => {
    safely(() => audio?.startAudio())
    requestLock()
    resumeGame(game)
  })
  const fromUrl = parseStartParams(search, randomSeed)
  if (fromUrl) startMatch(game, fromUrl)
  refresh()
  return {
    startOverlay,
    resumeOverlay,
    loadoutScreen: loadout.screen,
    onLockChange(locked) {
      if (locked || buying || game.state.phase !== 'live') return
      game.keyboard.releaseAll()
      pauseGame(game)
    },
  }
}
