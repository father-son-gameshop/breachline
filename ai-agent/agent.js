// Heuristic playtest agent (BL-49, C14). Assumes `npm run dev` already serves http://localhost:5180.
//   node ai-agent/agent.js [--map saltworks|longshore] --mode tdm --difficulty regular --seed 1 --log ai-agent/logs/run1.jsonl   (default map longshore)
//   node ai-agent/agent.js --matrix [--modes tdm,control] [--log ai-agent/logs]   (six runs, seeds 1 to 6)
//   node ai-agent/agent.js --map ridgeline --per-side N --seconds S   (BL-141: N ordinary fighters a side, 1 to teamSize(map); S sim seconds, default 300 on Ridgeline, below 600 the run is partial)
//   loadout picks: --primary <id> --primary2 <id> --secondary <p10|glock18|deagle> (clicked on the loadout screen before the match; the page runs with `&economy=off`, free guns)
//   --economy [--money N] [--primary <id>] [--economy-buy-after]   (BL-195: play the gun economy: a seeded save of N dollars (default 20000), buy a gun on the buy screen, then Start; --primary names the gun to buy)
// It plays through window.__game: start, setRealtime(false), then act(decision) + step(6) until phase `ended`.
// No model and no paid calls: the decisions come from lib/decide.js, so the same seed repeats.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { decide, newMemory } from './lib/decide.js'
import { parseArgs } from './lib/args.js'
import { boughtOutcome, chooseBuy, FOR_SALE, PRICES } from './lib/buy.js'
import { buildNav, segmentClear } from './lib/geom.js'
import { endFields, isPartial, runLine } from './lib/endfields.js'
import { TEAM_SIZES, loadMap } from './lib/maps.js'
import { stateLine } from './lib/stateline.js'

const URL = process.env.BREACHLINE_URL ?? 'http://localhost:5180'
const TICKS_PER_DECISION = 6
const STATE_EVERY = 60
const MAX_DECISIONS = 8000 // 10:00 is 6000 decisions; more than that means the match did not end
const MAX_ROUND_DECISIONS = 40000 // 15 rounds of 10 + 105 + 3 s are 17700 decisions; drawn rounds add to them
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

const commit = () => {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

async function serverUp() {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(3000) })
    return res.ok
  } catch {
    return false
  }
}

/** One match. Returns the end line. Throws when the match does not end. */
async function playMatch(browser, opts, logPath, nav) {
  const rounds = loadMap(opts.map).rounds === true // BL-214: no screen before the match, and a match is many rounds long
  if (rounds && (opts.economy || opts.primary || opts.primary2 || opts.secondary)) throw new Error(`${opts.map} has no screen before the match: --economy and the gun picks do not apply`)
  mkdirSync(dirname(resolve(logPath)), { recursive: true })
  writeFileSync(logPath, '')
  const tickOf = { value: 0 }
  const write = (line) => appendFileSync(logPath, JSON.stringify(line) + '\n')
  const perSide = opts.perSide ?? TEAM_SIZES[opts.map] // ordinary fighters a side actually used (BL-141, BL-146: the bodyguards are not counted)
  const partialRun = isPartial(opts.seconds) // a run that may be stopped by --seconds; if the match ends first it is read as a finished one (BL-141 rule 1, fix-1)
  write({ ...runLine(opts, perSide), commit: commit() })

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const solid = nav.boxes.filter((b) => b.material !== 'glass')
  const glass = nav.boxes.filter((b) => b.material === 'glass')
  const decideNav = opts.glass ? { ...nav, boxes: solid } : nav
  const taken = new Set()
  /** One screenshot per name, after a short wait so a rendered frame shows the HUD and effects. */
  const shot = async (name, wait = 120) => {
    if (!opts.shots || taken.has(name)) return
    taken.add(name)
    await page.waitForTimeout(wait)
    await page.screenshot({ path: resolve(opts.shots, `${opts.mode}-${opts.difficulty}-${opts.primary ?? 'kestrel'}${opts.secondary ? `-${opts.secondary}` : ''}-s${opts.seed}-${name}.png`) })
  }
  const feature = (tick, name, extra = {}) => write({ type: 'feature', tick, name, ...extra })
  page.on('console', (m) => {
    const level = m.type() === 'error' ? 'error' : m.type() === 'warning' ? 'warning' : null
    if (level) write({ type: 'console', tick: tickOf.value, level, text: m.text() })
  })
  page.on('pageerror', (e) => write({ type: 'console', tick: tickOf.value, level: 'error', text: `uncaught: ${e.message}` }))
  // `economy=off` (a dev-only test hook, BL-195 rule 3) keeps the free guns of every flag below; --economy plays the real economy on a seeded save instead
  if (opts.economy) await page.addInitScript(([key, save]) => window.localStorage.setItem(key, save), ['breachline.economy.v1', JSON.stringify({ v: 1, money: opts.money, main: null, side: null })])
  await page.goto(`${URL}/?map=${opts.map}${opts.economy ? '' : '&economy=off'}`) // no start parameter: `__game.start` below starts the match (a start parameter here would start one too)
  await page.waitForFunction(() => window.__game !== undefined, null, { timeout: 15000 })
  const moneyOn = async (test) => Number((await page.textContent(`[data-test="${test}"]`)).replace(/[$,]/g, ''))
  let bought = null
  if (opts.economy) {
    // The buy screen (BL-195 rule 4): read the money, buy what chooseBuy picks (or the --primary gun when affordable), then Start; `__game.start` below is a SECOND start that replaces this one.
    await page.click('[data-test="start-overlay"]')
    await page.waitForSelector('[data-test="screen-loadout"]', { state: 'visible', timeout: 5000 })
    await shot('buy-screen', 200)
    if (opts.primary && !FOR_SALE.some((g) => g.id === opts.primary)) throw new Error(`--primary ${opts.primary} is not for sale (a for-sale gun id, not p10)`) // a bad id would make page.click wait 30 s
    const before = await moneyOn('buy-money')
    bought =opts.primary ? (PRICES[opts.primary] <= before ? opts.primary : null) : chooseBuy(before, { main: null, side: null }, PRICES)
    if (bought) {
      await page.click(`[data-test="buy-${bought}"]`)
      const message = await page.textContent('[data-test="buy-message"]')
      feature(0, 'buy', { gun: bought, price: PRICES[bought], moneyBefore: before, moneyAfter: await moneyOn('buy-money'), message })
      if (!message.startsWith('Bought')) throw new Error(`the buy of ${bought} was refused: ${message}`)
      await shot(`buy-${bought}`, 200)
    } else feature(0, 'buy', { gun: null, moneyBefore: before })
    await page.click('[data-test="loadout-start"]')
  } else if (!rounds && (opts.primary || opts.primary2 || opts.secondary || opts.shots)) {
    // The loadout screen: click through it as a player would; `__game.start` below then starts the match with the pick.
    await page.click('[data-test="start-overlay"]')
    await page.waitForSelector('[data-test="screen-loadout"]', { state: 'visible', timeout: 5000 })
    await shot('loadout-screen', 200)
    if (opts.primary) {
      await page.click(`[data-test="loadout-primary-${opts.primary}"]`)
      const sel = await page.evaluate((id) => document.querySelector(`[data-test="loadout-primary-${id}"]`)?.dataset.selected, opts.primary)
      feature(0, 'loadout-pick', { gun: opts.primary, selected: sel })
      await shot(`loadout-pick-${opts.primary}`, 200)
    }
    if (opts.primary2) {
      await page.click(`[data-test="loadout-primary2-${opts.primary2}"]`)
      const sel = await page.evaluate((id) => document.querySelector(`[data-test="loadout-primary2-${id}"]`)?.dataset.selected, opts.primary2)
      feature(0, 'loadout-pick', { slot: 2, gun: opts.primary2, selected: sel })
    }
    if (opts.secondary) {
      await page.click(`[data-test="loadout-secondary-${opts.secondary}"]`)
      const sel = await page.evaluate((id) => document.querySelector(`[data-test="loadout-secondary-${id}"]`)?.dataset.selected, opts.secondary)
      feature(0, 'loadout-pick', { slot: 3, gun: opts.secondary, selected: sel })
    }
  }
  await page.evaluate((o) => {
    window.__game.start(o)
    window.__game.setRealtime(false)
  }, { mode: opts.mode, difficulty: opts.difficulty, seed: opts.seed, ...(opts.perSide === null ? {} : { perSide: opts.perSide }) }) // `bodyguards` is left out: the page starts the picks' bodyguards (BL-145)

  const mem = newMemory(opts.seed)
  const usedActions = new Set()
  let lastEventTick = 0
  let lastStateTick = -STATE_EVERY
  let openedBoard = false
  let view = await page.evaluate(() => window.__game.state())
  let decisions = 0
  // Slot keys (BL-90): press 2, 3, then 1 once each, a few seconds apart, and log which gun is in hand afterwards.
  const keyPresses = [{ key: 'weapon2', tick: 300 }, { key: 'weapon3', tick: 420 }, { key: 'weapon1', tick: 540 }]

  const logView = (v) => {
    for (const e of v.events) {
      if (e.tick <= lastEventTick) continue
      write({ type: 'event', tick: e.tick, event: e })
    }
    if (v.events.length > 0) lastEventTick = v.events[v.events.length - 1].tick
    if (v.tick - lastStateTick >= STATE_EVERY) {
      lastStateTick = v.tick
      write(stateLine(v))
    }
  }
  logView(view)

  const hud = () =>
    page.evaluate(() => {
      const q = (t) => document.querySelector(`[data-test="${t}"]`)
      return {
        barWidth: q('health-bar')?.style.width,
        barClass: q('health-bar')?.className,
        value: q('health-value')?.textContent,
        scope: q('scope') ? getComputedStyle(q('scope')).display : 'missing',
        crosshair: q('crosshair') ? getComputedStyle(q('crosshair')).display : 'missing',
        feed: [...document.querySelectorAll('[data-test="kill-line"]')].map((e) => e.textContent),
      }
    })
  const eyeOf = (p) => [p.pos[0], p.pos[1] + 1.65, p.pos[2]]
  const chestOf = (b) => [b.pos[0], b.pos[1] + 1.1, b.pos[2]]
  // true when the only thing between a and b is glass
  const glassOnly = (a, b) => segmentClear(solid, a, b) && !segmentClear(glass, a, b)
  const nearGlass = (pos) => glass.some((g) => pos.every((v, i) => v >= g.min[i] - 0.7 && v <= g.max[i] + 0.7))
  /** True when the player's aim is within `rad` of the direction from `from` to `to`, on the yaw plane. */
  const facing = (p, from, to, rad) => {
    const a = p.aimYaw - Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))
    return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) < rad
  }
  const SCOPED = ['longwatch', 'harrier', 'awp', 'aug']
  let prevHp = 100
  let lastMs = 0
  const decisionMs = [] // wall time of every decision step, for the `end` line (the first 10 are the warm-up)
  let spawnShotDone = false
  let lastWin = -1000
  let lastScope = ''
  const watch = async (view, fresh) => {
    const p = view.player
    const tick = view.tick
    if (!spawnShotDone && tick >= 12) {
      spawnShotDone = true
      feature(tick, 'health-full', await hud())
      await shot('health-full')
    }
    if (p.alive && p.hp < prevHp - 0.01 && p.hp < 100) {
      feature(tick, 'health-damage', { hp: p.hp, ...(await hud()) })
      await shot('health-damage')
    } else if (p.alive && p.hp > prevHp + 0.01 && p.hp < 100) {
      feature(tick, 'health-regen', { hp: p.hp, ...(await hud()) })
      await shot('health-regen')
    }
    prevHp = p.alive ? p.hp : 100
    if (p.alive && p.ads && SCOPED.includes(p.weapon)) {
      const h = await hud() // the picture shows once the zoom has blended in (BL-79), so wait for it
      if (h.scope !== lastScope) feature(tick, `scope-${p.weapon}`, h)
      lastScope = h.scope
      if (h.scope === 'block') await shot(`scope-${p.weapon}`)
    } else if (p.alive && p.ads && tick % 300 === 0) feature(tick, `ads-unscoped-${p.weapon}`, await hud())
    if (view.projectiles.some((q) => q.kind === 'missile')) {
      feature(tick, 'missile-in-flight', { missiles: view.projectiles.filter((q) => q.kind === 'missile').map((q) => ({ pos: q.pos.map((v) => Math.round(v * 10) / 10), fuse: q.fuseTicks })) })
      await shot('missile-in-flight', 30)
    }
    const eye = eyeOf(p)
    if (p.alive) {
      for (const b of view.bots) {
        if (!b.alive || b.team === 'A') continue
        const d = Math.hypot(b.pos[0] - eye[0], b.pos[2] - eye[2])
        if (d < 12 && segmentClear(solid, eye, chestOf(b)) && segmentClear(glass, eye, chestOf(b))) {
          feature(tick, 'figure-closeup', { bot: b.id, dist: Math.round(d * 10) / 10, weapon: b.weapon })
          await shot('figure-closeup', 40)
        }
        if (b.stance && b.stance !== 'stand' && d < 18 && facing(p, eye, chestOf(b), 0.35) && segmentClear(nav.boxes, eye, chestOf(b))) {
          feature(tick, `figure-${b.stance}`, { bot: b.id, dist: Math.round(d * 10) / 10 })
          await shot(`figure-${b.stance}`, 40)
        }
        if (d < 30 && glassOnly(eye, chestOf(b)) && tick - lastWin > 120) {
          lastWin = tick
          const c = chestOf(b)
          const off = Math.abs(Math.atan2(Math.sin(p.aimYaw - Math.atan2(-(c[0] - eye[0]), -(c[2] - eye[2]))), Math.cos(p.aimYaw - Math.atan2(-(c[0] - eye[0]), -(c[2] - eye[2])))))
          feature(tick, 'window-sight', { bot: b.id, dist: Math.round(d * 10) / 10, offAxisDeg: Math.round((off * 180) / Math.PI) })
          if (off < 0.1) await shot('window-someone-behind', 40) // only worth keeping when the player faces them
        }
      }
    }
    // events of this decision
    const byTick = new Map()
    for (const e of fresh) {
      if (!byTick.has(e.tick)) byTick.set(e.tick, [])
      byTick.get(e.tick).push(e)
    }
    for (const [t, evs] of byTick) {
      const ex = evs.find((e) => e.type === 'explosion' && e.weapon === 'petrel')
      if (ex) {
        const hits = evs.filter((e) => e.type === 'hit' && e.weapon === 'petrel')
        const targets = [...new Set(hits.map((e) => e.targetId))]
        feature(t, 'missile-blast', { pos: ex.pos, targets, damages: hits.map((e) => [e.targetId, Math.round(e.damage)]), nearGlass: ex.pos ? nearGlass(ex.pos) : false })
        const inView = ex.pos && Math.hypot(ex.pos[0] - eye[0], ex.pos[2] - eye[2]) < 35 && facing(p, eye, ex.pos, 0.5)
        if (inView) await shot('missile-explosion', 0)
        if (inView && targets.length >= 2) await shot('missile-blast-multi', 0)
      }
      for (const e of evs) {
        if (e.type === 'hit' && e.actorId === p.id && e.targetId !== p.id && e.weapon !== 'petrel' && glassOnly(eye, [view.bots.find((b) => b.id === e.targetId)?.pos[0] ?? 0, (view.bots.find((b) => b.id === e.targetId)?.pos[1] ?? 0) + 1.1, view.bots.find((b) => b.id === e.targetId)?.pos[2] ?? 0]))
          feature(t, 'window-bullet-hit', { target: e.targetId, weapon: e.weapon })
        if (e.type === 'kill') {
          await page.waitForTimeout(100)
          feature(t, 'killfeed', { killer: e.actorId, victim: e.targetId, weapon: e.weapon, feed: (await hud()).feed })
        }
      }
    }
  }

  while (view.phase === 'live' && decisions < (rounds ? MAX_ROUND_DECISIONS : MAX_DECISIONS) && !(partialRun && view.tick >= opts.seconds * 60)) {
    const { input, names } = decide(view, mem, decideNav)
    for (const name of names) {
      if (usedActions.has(name)) continue
      usedActions.add(name)
      write({ type: 'action', tick: view.tick, name })
    }
    const t0 = Date.now()
    view = await page.evaluate(
      ({ input, n }) => {
        window.__game.act(input)
        window.__game.step(n)
        return window.__game.state()
      },
      { input, n: TICKS_PER_DECISION },
    )
    lastMs = Date.now() - t0
    decisionMs.push(lastMs)
    if (lastMs > 1500) write({ type: 'stall', tick: view.tick, ms: lastMs })
    tickOf.value = view.tick
    const before = lastEventTick
    logView(view)
    if (opts.shots) await watch(view, view.events.filter((e) => e.tick > before))
    decisions += 1
    const nextKey = keyPresses[0]
    if (nextKey && view.tick >= nextKey.tick && view.player.alive) {
      keyPresses.shift()
      const after = await page.evaluate((key) => {
        window.__game.act({ buttons: { [key]: true } })
        window.__game.step(1)
        window.__game.act({ buttons: { [key]: false } })
        window.__game.step(1)
        const p = window.__game.state().player
        return { weapon: p.weapon, slot: p.slot, mag: p.mag, mags: p.mags }
      }, nextKey.key)
      feature(view.tick, 'weapon-key', { key: nextKey.key, ...after })
    }
    if (opts.pace > 0) await page.waitForTimeout(opts.pace)
    if (!openedBoard && view.tick >= 600) {
      openedBoard = true
      await page.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' }))
      })
      await page.waitForTimeout(150)
      const rows = await page.evaluate(() => document.querySelectorAll('[data-test="score-row"]').length)
      write({ type: 'screen', tick: view.tick, name: 'screen-scoreboard', rows })
      await page.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab' }))
      })
    }
  }
  let matchEnd
  if (!partialRun && view.phase !== 'ended') {
    await page.close()
    throw new Error(`match did not end (phase ${view.phase}, tick ${view.tick})`)
  }
  if (view.phase === 'ended') {
    await page.waitForTimeout(250) // one rendered frame so the HUD shows the end screen
    const endText = await page.evaluate(() => ({
      shown: getComputedStyle(document.querySelector('[data-test="screen-end"]')).display !== 'none',
      result: document.querySelector('[data-test="end-result"]')?.textContent ?? '',
      score: document.querySelector('[data-test="end-score"]')?.textContent ?? '',
    }))
    matchEnd = [...view.events].reverse().find((e) => e.type === 'match_end')
    write({ type: 'screen', tick: view.tick, name: 'screen-end', shown: endText.shown, result: endText.result, score: endText.score })
    if (opts.economy) await shot('end-buy', 200)
  }
  if (opts.economy) {
    // what the match did to the session: the bought gun kept or lost (a death clears it) and the money (BL-195 rule 4 (c))
    const eco = await page.evaluate(() => window.__game.economy())
    feature(view.tick, 'economy-end', { ...eco, bought, ...boughtOutcome(bought, eco) })
    if (opts.economyBuyAfter && view.phase === 'ended') {
      const gun = chooseBuy(eco.money, eco, PRICES)
      if (gun) {
        await page.click(`[data-test="endbuy-${gun}"]`)
        feature(view.tick, 'buy-after', { gun, price: PRICES[gun], moneyBefore: eco.money, message: await page.textContent('[data-test="endbuy-message"]') })
      }
    }
  }
  const end = endFields({ decisionMs, tick: view.tick, score: view.round?.wins ?? view.score, matchEnd, seconds: opts.seconds, perSide })
  write(end)
  await page.close()
  return end
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!(await serverUp())) {
    console.error(`ai-agent: nothing answers at ${URL}. Start the game first with \`npm run dev\` (the agent does not start the server).`)
    process.exit(2)
  }
  const map = loadMap(args.map)
  const nav = buildNav(map)
  if (args.headed && args.pace === null) args.pace = 100
  const browser = await chromium.launch(
    args.headed
      ? { headless: false, args: ['--window-size=1320,820'] }
      : { headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  )
  try {
    if (args.matrix) {
      const dir = args.log ?? resolve(here, 'logs')
      const plan = []
      const combos = args.modes.flatMap((mode) => ['recruit', 'regular', 'veteran'].map((difficulty) => ({ mode, difficulty })))
      combos.forEach((c, i) => plan.push({ ...args, ...c, seed: i + 1 })) // the loadout flags and --shots carry into every match
      for (const o of plan) {
        const file = resolve(dir, `matrix-${o.mode}-${o.difficulty}-${o.seed}.jsonl`)
        const end = await playMatch(browser, o, file, nav)
        console.log(`${file}: ${o.mode} ${o.difficulty} seed ${o.seed} -> ${end.result} ${end.score.A}-${end.score.B}`)
      }
    } else {
      const file = resolve(args.log ?? resolve(here, 'logs', `run-${args.mode}-${args.difficulty}-${args.seed}.jsonl`))
      const end = await playMatch(browser, args, file, nav)
      console.log(`${file}: ${args.mode} ${args.difficulty} seed ${args.seed} -> ${end.result} ${end.score.A}-${end.score.B}`)
    }
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error(`ai-agent: ${e.message}`)
  process.exit(1)
})
