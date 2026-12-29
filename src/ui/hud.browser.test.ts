// BL-77, BL-95, BL-96: the HUD checks that need real layout (happy-dom has none). They start headless Chromium through the Playwright
// of ai-agent/node_modules, so they are not part of `npm test`; run them with `npm run test:browser` (prerequisites: specs/README.md, Browser tests).
import { createRequire, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { root } from '../testing/files'

type Route = { request(): { url(): string }; fulfill(o: object): Promise<void>; abort(): Promise<void> }
interface Page {
  evaluate<T = unknown>(f: string): Promise<T>
  setViewportSize(s: { width: number; height: number }): Promise<void>
  screenshot(o: { clip: { x: number; y: number; width: number; height: number }; type: 'png' }): Promise<Buffer>
  keyboard: { press(key: string): Promise<void> }
}
interface Rect { left: number; top: number; right: number; bottom: number }

/** `rel` under `base`, or null when it leaves it (no `..` out of the repo). */
const under = (base: string, rel: string): string | null => {
  const p = path.resolve(base, `.${rel}`)
  return p.startsWith(base + path.sep) ? p : null
}

/** `f` when it is an existing file, else null: a path outside the base, a missing file or a directory fails the request (null) instead of throwing in the route handler. */
const isFile = (f: string | null): string | null => (f && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null)

/** Serves one page (`html`), `maps/`, `src/` (TypeScript stripped; an import without extension is a `.ts`) and `/textures/` (BL-105: read from `public/textures/`, as Vite serves it). Anything else, a missing file, a directory or a malformed % code is null. */
function serve(html: string, url: string): { body: string | Buffer; type: string } | null {
  const u = new URL(url)
  if (u.hostname !== 'breach.local') return null
  let p: string
  try { p = decodeURIComponent(u.pathname) } catch { return null }
  const bytes = (f: string | null, type: string) => (f ? { body: fs.readFileSync(f), type } : null)
  if (p === '/index.html') return { body: html, type: 'text/html' }
  if (p.startsWith('/textures/')) return bytes(isFile(under(path.join(root, 'public'), p)), 'image/jpeg')
  if (p.startsWith('/maps/')) return bytes(isFile(under(root, p)), 'application/json')
  if (p.startsWith('/src/')) {
    const f = under(root, p)
    const file = f && (isFile(f) ?? isFile(`${f}.ts`))
    return file ? { body: stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'strip' }), type: 'application/javascript' } : null
  }
  return null
}

/** The game's own HUD on a live match of map `?map=`; `window.update(events)` runs one HUD update, `window.state` is the sim state. */
const HUD_PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script type="module">
import { createHud } from 'https://breach.local/src/ui/hud'
import { createEconomy, memoryStorage } from 'https://breach.local/src/economy'
import { validateMap } from 'https://breach.local/src/map/map'
import { createBotBrains, spawnBots } from 'https://breach.local/src/sim/bots'
import { createState } from 'https://breach.local/src/sim/state'
const id = new URLSearchParams(location.search).get('map')
const map = validateMap(await (await fetch('https://breach.local/maps/' + id + '.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
spawnBots(state, createBotBrains(1), map)
state.phase = 'live'
const session = createEconomy(memoryStorage()) // the money readout and the popup (BL-194) are on in every HUD case
session.money = 1650
const hud = createHud(document, map, document.body, () => {}, { session })
window.state = state
window.hud = hud
window.update = (events = []) => hud.update(state, events, 16)
window.rect = (test) => { const r = document.querySelector('[data-test="' + test + '"]').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }
// five kill lines, so the kill feed has its full size
window.update(Array.from({ length: 5 }, (_, i) => ({ type: 'kill', tick: i, actorId: 2, targetId: 3 + i, weapon: 'kestrel', zone: 'body' })))
window.ready = true
</script>`

/**
 * The game's own screens on a map `?map=`: createUi with a game with an economy of $5,000 (BL-193), the end screen's buy panel in the HUD, and the same
 * scoreboard-key line as main.ts. `window.toEnded()` puts the game in phase `ended` as step does (no onChange) and runs one HUD update.
 */
const BUY_PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script type="module">
import { createGame, leaveMatch } from 'https://breach.local/src/game'
import { createEconomy, memoryStorage } from 'https://breach.local/src/economy'
import { attachScoreboardKey } from 'https://breach.local/src/input'
import { validateMap } from 'https://breach.local/src/map/map'
import { createBuyPanel } from 'https://breach.local/src/ui/buy'
import { createHud } from 'https://breach.local/src/ui/hud'
import { createUi } from 'https://breach.local/src/ui/overlays'
const id = new URLSearchParams(location.search).get('map')
const map = validateMap(await (await fetch('https://breach.local/maps/' + id + '.json')).json())
const game = createGame(map)
game.economy = createEconomy(memoryStorage())
game.economy.money = 5000
const endPanel = createBuyPanel(document, game, 'endbuy')
const hud = createHud(document, map, document.body, () => leaveMatch(game), { session: game.economy, endPanel })
attachScoreboardKey(window, hud.setScoreboard, () => game.state.phase === 'live' || game.state.phase === 'paused')
createUi(game, document, () => {}, '', () => 1)
window.game = game
window.hud = hud
window.openBuy = () => document.querySelector('[data-test="start-overlay"]').click()
window.toEnded = () => { game.state.phase = 'ended'; game.onChange(); hud.update(game.state, [], 16) }
window.update = () => hud.update(game.state, [], 16)
window.rect = (test) => { const r = document.querySelector('[data-test="' + test + '"]').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }
window.ready = true
</script>`

const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
  { width: 3840, height: 992 },
  { width: 3840, height: 2160 },
]
const MAP_IDS = ['saltworks', 'longshore', 'foundry', 'sandgate']

/** Runs `check` on the live HUD (or, with `html` BUY_PAGE, the game's screens) for every map, every device pixel ratio and every window size. */
async function eachCase(check: (page: Page, label: string, size: { width: number; height: number }) => Promise<void>, mapIds: string[] = MAP_IDS, sizes = SIZES, html: string = HUD_PAGE): Promise<void> {
  const { chromium } = createRequire(import.meta.url)('../../ai-agent/node_modules/playwright')
  const browser = await chromium.launch({ headless: true })
  try {
    for (const map of mapIds) {
      for (const dpr of [1, 2]) {
        const page = await browser.newPage({ viewport: sizes[0], deviceScaleFactor: dpr })
        try {
          const errors: string[] = []
          page.on('pageerror', (e: Error) => errors.push(e.message))
          await page.route('**/*', (route: Route) => {
            const r = serve(html, route.request().url())
            return r ? route.fulfill({ status: 200, contentType: r.type, body: r.body }) : route.abort()
          })
          await page.goto(`https://breach.local/index.html?map=${map}`)
          await page.waitForFunction('window.ready === true', null, { timeout: 30000 })
          for (const size of sizes) {
            await page.setViewportSize(size)
            await page.evaluate('window.update()')
            await check(page, `${map} dpr ${dpr} ${size.width}x${size.height}`, size)
          }
          expect(errors).toEqual([])
        } finally {
          await page.close()
        }
      }
    }
  } finally {
    await browser.close()
  }
}

const inside = (r: Rect, size: { width: number; height: number }): boolean => r.left >= 0 && r.top >= 0 && r.right <= size.width && r.bottom <= size.height && r.right > r.left && r.bottom > r.top
const intersect = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('the HUD in a headless browser (BL-77, BL-95, BL-96)', () => {
  it('at 800x600, 1280x720, 3840x992 and 3840x2160 the health bar rectangle lies inside the window, live, on both maps, at dpr 1 and 2', async () => {
    await eachCase(async (page, label, size) => {
      expect(inside(await page.evaluate<Rect>('window.rect("health")'), size), label).toBe(true)
    })
  }, 120000)

  it('the health bar is not covered: the HUD takes no pointer (pointer-events none), the scope, which fills the screen, comes before the health bar among the HUD children so the bar paints on top of it, and the rectangles of the map box, the radar and the kill feed do not intersect the health bar rectangle', async () => {
    await eachCase(async (page, label) => {
      // the HUD is click-through: nothing in it takes the pointer, so what counts is the paint order and the rectangles
      expect(await page.evaluate<string>('getComputedStyle(document.querySelector(\'[data-test="hud"]\')).pointerEvents'), label).toBe('none')
      const health = await page.evaluate<Rect>('window.rect("health")')
      for (const other of ['mapbox', 'radar', 'kill-feed']) {
        expect(intersect(health, await page.evaluate<Rect>(`window.rect("${other}")`)), `${label}: ${other}`).toBe(false)
      }
      // the scope fills the screen when shown, so the health bar must paint after it (a later sibling paints on top)
      const order = await page.evaluate<string[]>('[...document.querySelector(\'[data-test="hud"]\').children].map((e) => e.dataset.test)')
      expect(order.indexOf('scope'), label).toBeGreaterThanOrEqual(0)
      expect(order.indexOf('scope'), label).toBeLessThan(order.indexOf('health'))
    })
  }, 120000)

  it("a dead player's health bar is visible: its frame has a non-zero size and a border, and the text reads Dead", async () => {
    await eachCase(async (page, label, size) => {
      await page.evaluate('window.state.player.hp = 0; window.state.player.alive = false; window.update()')
      const r = await page.evaluate<Rect>('window.rect("health")')
      expect(inside(r, size), label).toBe(true)
      expect(await page.evaluate<string>('getComputedStyle(document.querySelector(\'[data-test="health"]\')).borderTopWidth'), label).not.toBe('0px')
      expect(await page.evaluate<string>('document.querySelector(\'[data-test="health-value"]\').textContent'), label).toBe('Dead')
      await page.evaluate('window.state.player.hp = 100; window.state.player.alive = true; window.update()')
    })
  }, 120000)

  it('the map box lies fully inside the window at 800x600, 1280x720, 3840x992 and 3840x2160, on Saltworks and Longshore, at dpr 1 and 2', async () => {
    await eachCase(async (page, label, size) => {
      expect(inside(await page.evaluate<Rect>('window.rect("mapbox")'), size), label).toBe(true)
    })
  }, 120000)

  it('the document does not scroll with the HUD live: scrollWidth and scrollHeight equal the window, at the same sizes and maps', async () => {
    await eachCase(async (page, label, size) => {
      expect(await page.evaluate<number[]>('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]'), label).toEqual([size.width, size.height])
    })
  }, 120000)

  it('the 45-row scoreboard stays inside the window and the page does not scroll at 800x600, 1280x720 and 3840x992, on Ridgeline, at dpr 1 and 2 (BL-134, BL-146)', async () => {
    await eachCase(
      async (page, label, size) => {
        await page.evaluate('window.hud.setScoreboard(true); window.update()')
        expect(await page.evaluate<number>('document.querySelectorAll(\'[data-test="score-row"]\').length'), label).toBe(45)
        expect(inside(await page.evaluate<Rect>('window.rect("screen-scoreboard")'), size), label).toBe(true)
        // fix-2 (review 2 render SHOULD 2): the pointer is locked while Tab is held, so the board cannot be scrolled: it needs no scroll, and every row lies inside the window
        expect(await page.evaluate<boolean>('(() => { const b = document.querySelector(\'[data-test="screen-scoreboard"]\'); return b.scrollHeight <= b.clientHeight })()'), `${label}: no scroll needed`).toBe(true)
        expect(
          await page.evaluate<boolean>(
            '[...document.querySelectorAll(\'[data-test="score-row"]\')].every((r) => { const b = r.getBoundingClientRect(); return b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight })',
          ),
          `${label}: every row inside the window`,
        ).toBe(true)
        expect(await page.evaluate<number[]>('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]'), label).toEqual([size.width, size.height])
        await page.evaluate('window.hud.setScoreboard(false)')
      },
      ['ridgeline', 'foundry'],
      SIZES.slice(0, 3),
    )
  }, 240000)

  it('the radar lies fully inside the window at the same sizes, maps and dpr', async () => {
    await eachCase(async (page, label, size) => {
      expect(inside(await page.evaluate<Rect>('window.rect("radar")'), size), label).toBe(true)
    })
  }, 120000)

  it('a 4-digit reserve (1,000) and the refill hint fit: the ammo line and the hint lie inside the window, the hint is under the ammo line and neither meets a slot label, at the same sizes, maps and dpr (BL-133, BL-132)', async () => {
    await eachCase(async (page, label, size) => {
      await page.evaluate('window.state.player.reserve[0] = 1000; window.update()')
      const ammo = await page.evaluate<Rect>('window.rect("ammo")')
      expect(inside(ammo, size), label).toBe(true)
      expect(await page.evaluate<string>('document.querySelector(\'[data-test="ammo"]\').textContent'), label).toBe('30 / 1000')
      await page.evaluate('window.state.player.mag = 0; window.state.player.reserve[0] = 0; window.state.player.refill[0] = 840; window.update()')
      const hint = await page.evaluate<Rect>('window.rect("ammo-refill")')
      expect(await page.evaluate<string>('document.querySelector(\'[data-test="ammo-refill"]\').textContent'), label).toBe('refill in 14 s')
      expect(inside(hint, size), label).toBe(true)
      expect(hint.top, label).toBeGreaterThanOrEqual(ammo.bottom - 1)
      for (const slot of ['slot-1', 'slot-2', 'slot-3']) {
        expect(intersect(hint, await page.evaluate<Rect>(`window.rect("${slot}")`)), `${label}: ${slot}`).toBe(false)
      }
      await page.evaluate('window.state.player.mag = 30; window.state.player.reserve[0] = 90; window.state.player.refill[0] = 0; window.update()')
    })
  }, 120000)

  it('the grenades line lies inside the window and clear of the ammo line, slot labels, ammo-toast and ammo-refill at 800x600, 1280x720 and 3840x992, on all maps, at dpr 1 and 2 (BL-63)', async () => {
    await eachCase(async (page, label, size) => {
      await page.evaluate('window.state.player.mag = 0; window.state.player.reserve[0] = 0; window.state.player.refill[0] = 840; window.update(); document.querySelector(\'[data-test="ammo-toast"]\').style.display = "block"')
      const g = await page.evaluate<Rect>('window.rect("grenades")')
      expect(await page.evaluate<string>('document.querySelector(\'[data-test="grenades"]\').textContent'), label).toBe('grenades 20/20')
      expect(inside(g, size), label).toBe(true)
      for (const other of ['ammo', 'ammo-refill', 'ammo-toast', 'slot-1', 'slot-2', 'slot-3']) {
        expect(intersect(g, await page.evaluate<Rect>(`window.rect("${other}")`)), `${label}: ${other}`).toBe(false)
      }
      await page.evaluate('window.state.player.mag = 30; window.state.player.reserve[0] = 90; window.state.player.refill[0] = 0; window.update()')
    })
  }, 120000)
})

describe('the gun prompt in a headless browser (BL-208)', () => {
  it('gun-prompt lies inside the window at the four sizes and meets no other HUD element', async () => {
    await eachCase(async (page, label, size) => {
      // the busiest HUD: the longest gun name, the countdown, the refill hint, the toast and the kill feed
      await page.evaluate(`(() => {
        const s = window.state
        s.guns = [{ id: 1, weapon: 'deagle', mag: 7, reserve: 21, pos: [...s.player.pos], dropTick: 0 }]
        s.player.grenadeFuse = 144; s.player.mag = 0; s.player.reserve[0] = 0; s.player.refill[0] = 840
        window.update([{ type: 'pickup', tick: 1, actorId: s.player.id, pos: [0, 0, 0], gained: [500, 0, 0] }])
      })()`)
      const r = await page.evaluate<Rect>('window.rect("gun-prompt")')
      expect(inside(r, size), label).toBe(true)
      for (const other of ['crosshair-left', 'crosshair-right', 'crosshair-top', 'crosshair-bottom', 'fuse-count', 'health', 'armour', 'mapbox', 'radar', 'kill-feed', 'ammo', 'ammo-refill', 'ammo-toast', 'grenades', 'smokes', 'slot-1', 'slot-2', 'slot-3', 'sound-status', 'match-bar']) {
        expect(intersect(r, await page.evaluate<Rect>(`window.rect("${other}")`)), `${label}: ${other}`).toBe(false)
      }
      await page.evaluate('window.state.guns = []; window.state.player.grenadeFuse = 0; window.state.player.mag = 30; window.state.player.reserve[0] = 90; window.state.player.refill[0] = 0; window.update()')
    })
  }, 240000)
})

describe('the grenade countdown in a headless browser (BL-183)', () => {
  it('the fuse number lies inside the window at 800x600, 1280x720, 3840x992 and 3840x2160, on the maps of MAP_IDS, at dpr 1 and 2, with grenadeFuse 144 and again with 59, and its rectangle meets none of the four crosshair ticks, grenades, ammo, slot-1 to slot-3 and the kill feed', async () => {
    await eachCase(async (page, label, size) => {
      for (const fuse of [144, 59]) {
        await page.evaluate(`window.state.player.grenadeFuse = ${fuse}; window.update()`)
        const r = await page.evaluate<Rect>('window.rect("fuse-count")')
        expect(inside(r, size), `${label} fuse ${fuse}`).toBe(true)
        for (const other of ['crosshair-left', 'crosshair-right', 'crosshair-top', 'crosshair-bottom', 'grenades', 'ammo', 'slot-1', 'slot-2', 'slot-3', 'kill-feed']) {
          expect(intersect(r, await page.evaluate<Rect>(`window.rect("${other}")`)), `${label} fuse ${fuse}: ${other}`).toBe(false)
        }
      }
      await page.evaluate('window.state.player.grenadeFuse = 0; window.update()')
    })
  }, 240000)

  it('the picture of the number: with grenadeFuse 144 the element\'s clip holds light pixels (every channel at least 200, at least 20 of them) and no red pixel (red at least 200, green and blue under 100); with grenadeFuse 59 the same clip holds at least 20 red pixels, and textContent reads 1.0', async () => {
    await eachCase(async (page, label) => {
      await page.evaluate("document.body.style.background = '#000'") // HUD_PAGE sets none: on black every light pixel is the number
      /** Screenshots the element's rectangle, decodes the PNG in the page and counts the light and the red pixels. */
      const count = async (fuse: number): Promise<{ light: number; red: number; text: string }> => {
        await page.evaluate(`window.state.player.grenadeFuse = ${fuse}; window.update()`)
        const r = await page.evaluate<Rect>('window.rect("fuse-count")')
        const x = Math.floor(r.left)
        const y = Math.floor(r.top)
        const png = await page.screenshot({ clip: { x, y, width: Math.ceil(r.right) - x, height: Math.ceil(r.bottom) - y }, type: 'png' })
        const [light, red] = await page.evaluate<[number, number]>(`(async () => {
          const img = new Image()
          img.src = 'data:image/png;base64,${png.toString('base64')}'
          await img.decode()
          const c = document.createElement('canvas')
          c.width = img.width
          c.height = img.height
          const g = c.getContext('2d')
          g.drawImage(img, 0, 0)
          const d = g.getImageData(0, 0, c.width, c.height).data
          let light = 0, red = 0
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] >= 200 && d[i + 1] >= 200 && d[i + 2] >= 200) light++
            else if (d[i] >= 200 && d[i + 1] < 100 && d[i + 2] < 100) red++
          }
          return [light, red]
        })()`)
        return { light, red, text: await page.evaluate<string>('document.querySelector(\'[data-test="fuse-count"]\').textContent') }
      }
      const white = await count(144)
      expect(white.light, `${label} 2.4 light`).toBeGreaterThanOrEqual(20)
      expect(white.red, `${label} 2.4 red`).toBe(0)
      const red = await count(59)
      expect(red.red, `${label} 1.0 red`).toBeGreaterThanOrEqual(20)
      expect(red.text, label).toBe('1.0')
      await page.evaluate("document.body.style.background = ''; window.state.player.grenadeFuse = 0; window.update()")
    })
  }, 240000)
})

describe('the money readout and the popup in a headless browser (BL-194)', () => {
  it('the readout and the popup (shown by a forced kill event) lie inside the window at the four sizes, on the maps of MAP_IDS, at dpr 1 and 2, and intersect none of the elements of rule 4', async () => {
    await eachCase(async (page, label, size) => {
      await page.evaluate(`(() => {
        const s = window.state
        s.player.grenadeFuse = 144; s.player.mag = 0; s.player.reserve[0] = 0; s.player.refill[0] = 840
        const enemy = s.bots.find((b) => b.team !== s.player.team)
        window.update([{ type: 'kill', tick: 99, actorId: s.player.id, targetId: enemy.id, weapon: 'kestrel', zone: 'body' }])
        document.querySelector('[data-test="ammo-toast"]').style.display = 'block'
      })()`)
      expect(await page.evaluate<string>('document.querySelector(\'[data-test="money-popup"]\').textContent'), label).toMatch(/^\+\$[\d,]+00$/) // +$300, or more when the kills of the earlier sizes are still showing (the popup adds up)
      const readout = await page.evaluate<Rect>('window.rect("money")')
      const popup = await page.evaluate<Rect>('window.rect("money-popup")')
      expect(inside(readout, size), `${label}: money`).toBe(true)
      expect(inside(popup, size), `${label}: popup`).toBe(true)
      for (const other of ['health', 'armour', 'mapbox', 'radar', 'kill-feed', 'ammo', 'grenades', 'slot-1', 'slot-2', 'slot-3', 'ammo-toast', 'fuse-count', 'crosshair-left', 'crosshair-right', 'crosshair-top', 'crosshair-bottom']) {
        const r = await page.evaluate<Rect>(`window.rect("${other}")`)
        expect(intersect(readout, r), `${label}: money meets ${other}`).toBe(false)
        expect(intersect(popup, r), `${label}: popup meets ${other}`).toBe(false)
      }
      await page.evaluate('window.state.player.grenadeFuse = 0; window.state.player.mag = 30; window.state.player.reserve[0] = 90; window.state.player.refill[0] = 0; window.update()')
    })
  }, 240000)
})

describe('the buy screen in a headless browser (BL-193)', () => {
  /** Every row's clip checks: nothing wider or taller than its box, both lines inside the row rectangle. */
  const CLIPS = `(prefix) => [...document.querySelectorAll('button[data-test^="' + prefix + '-"][data-slot]')].map((row) => {
    const r = row.getBoundingClientRect()
    const lines = [...row.children].map((l) => l.getBoundingClientRect())
    const within = lines.every((l) => l.left >= r.left - 0.5 && l.right <= r.right + 0.5 && l.top >= r.top - 0.5 && l.bottom <= r.bottom + 0.5)
    return { id: row.dataset.test, clipped: row.scrollWidth > row.clientWidth || row.scrollHeight > row.clientHeight, within, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom, lineCount: lines.length }
  })`

  it('at 800x600, 1280x720, 3840x992, 3840x2160 and 1024x768 (dpr 1 and 2) the header, message, first and ninth row, Start and last row lie inside the window with no scroll for the player block, the columns do not intersect, no row is wider than its column and no line is clipped', async () => {
    await eachCase(
      async (page, label, size) => {
        await page.evaluate('window.openBuy()')
        for (const id of ['buy-money', 'buy-current', 'buy-message', 'buy-glock18', 'buy-deagle', 'buy-petrel', 'loadout-start']) expect(inside(await page.evaluate<Rect>(`window.rect("${id}")`), size), `${label}: ${id}`).toBe(true)
        const rows = await page.evaluate<{ id: string; clipped: boolean; within: boolean; w: number; h: number; left: number; top: number; right: number; bottom: number; lineCount: number }[]>(`(${CLIPS})("buy")`)
        expect(rows, label).toHaveLength(17)
        for (const r of rows) {
          expect(r.clipped, `${label}: ${r.id} clipped`).toBe(false)
          expect(r.within, `${label}: ${r.id} line outside the row`).toBe(true)
          expect([Math.round(r.h), r.lineCount], `${label}: ${r.id}`).toEqual([40, 2])
          expect(r.w, `${label}: ${r.id} wider than its column`).toBeLessThanOrEqual(380.01)
        }
        const [left, right] = [rows.slice(0, 9), rows.slice(9)]
        for (const a of left) for (const b of right) expect(intersect(a, b), `${label}: ${a.id} meets ${b.id}`).toBe(false)
        expect(Math.max(...left.map((r) => r.right)), label).toBeLessThanOrEqual(Math.min(...right.map((r) => r.left)))
        // the buy block needs no scroll: the screen starts at its top and Start ends within the window
        expect(await page.evaluate<number>('document.querySelector(\'[data-test="screen-loadout"]\').scrollTop'), label).toBe(0)
      },
      ['ridgeline', 'longshore'],
      [...SIZES, { width: 1024, height: 768 }],
      BUY_PAGE,
    )
  }, 240000)

  it('the end screen with the buy section at 800x600 and 1280x720: end-result, end-score, endbuy-money, the first and the ninth endbuy row and end-continue lie inside the window and do not intersect each other, and no endbuy row is clipped', async () => {
    await eachCase(
      async (page, label, size) => {
        await page.evaluate('window.toEnded()')
        const ids = ['end-result', 'end-score', 'endbuy-money', 'endbuy-glock18', 'endbuy-deagle', 'end-continue']
        const rects = await Promise.all(ids.map((id) => page.evaluate<Rect>(`window.rect("${id}")`)))
        rects.forEach((r, i) => expect(inside(r, size), `${label}: ${ids[i]}`).toBe(true))
        for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(intersect(rects[i]!, rects[j]!), `${label}: ${ids[i]} meets ${ids[j]}`).toBe(false)
        const rows = await page.evaluate<{ id: string; clipped: boolean; within: boolean; h: number }[]>(`(${CLIPS})("endbuy")`)
        expect(rows, label).toHaveLength(17)
        for (const r of rows) expect([r.clipped, r.within, Math.round(r.h)], `${label}: ${r.id}`).toEqual([false, true, 32])
      },
      ['ridgeline'],
      SIZES.slice(0, 2),
      BUY_PAGE,
    )
  }, 240000)

  it('the keyboard on the real buy screen (real key presses): Tab moves the focus from Start to the next control and the scoreboard stays closed, Shift+Tab goes back, ArrowDown on a row focuses the next row, Enter on the Glock-18 row buys it ($3,350), Space on the owned row answers `You already own the Glock-18`', async () => {
    const active = (page: Page): Promise<string> => page.evaluate<string>('document.activeElement.dataset.test ?? document.activeElement.tagName')
    await eachCase(
      async (page, label) => {
        await page.evaluate('window.openBuy()')
        expect(await active(page), label).toBe('loadout-start')
        await page.keyboard.press('Tab')
        const next = await active(page)
        expect(next, `${label}: Tab leaves Start`).not.toBe('loadout-start')
        expect(next, `${label}: Tab goes to the next control (the first bodyguard button)`).toMatch(/^loadout-guard-1-primary-/)
        expect(await page.evaluate<string>('document.querySelector(\'[data-test="screen-scoreboard"]\').style.display'), `${label}: the scoreboard stays closed`).toBe('none')
        await page.keyboard.press('Shift+Tab')
        expect(await active(page), label).toBe('loadout-start')
        await page.evaluate('document.querySelector(\'[data-test="buy-glock18"]\').focus()')
        await page.keyboard.press('ArrowDown')
        expect(await active(page), label).toBe('buy-breaker12')
        await page.keyboard.press('ArrowUp')
        expect(await active(page), label).toBe('buy-glock18')
        await page.keyboard.press('Enter')
        expect(await page.evaluate<string>('document.querySelector(\'[data-test="buy-money"]\').textContent'), label).toBe('$3,350')
        expect(await active(page), `${label}: a buy click moves no focus`).toBe('buy-glock18')
        await page.keyboard.press('Space')
        expect(await page.evaluate<string>('document.querySelector(\'[data-test="buy-message"]\').textContent'), label).toBe('You already own the Glock-18')
        expect(await page.evaluate<string>('window.game.state.phase'), `${label}: Enter on a row starts no match`).toBe('loadout')
      },
      ['ridgeline'],
      SIZES.slice(1, 2),
      BUY_PAGE,
    )
  }, 240000)
})
