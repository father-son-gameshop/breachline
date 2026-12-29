// BL-198 hand check (not part of `npm test`): the frame cost of the first-person gun before and after the gun work.
//
//   node scripts/gun-frame-cost.mjs <folder with src/, maps/ and public/textures/ of the commit before the gun work> [repeats]
//
// (`git archive <commit> src maps public/textures`, unpacked). Both sides draw the game's scene (textured world, figure and gun maps) with the player
// alone on Saltworks, holding the Kestrel and then the AK-47 at rest. Headless Chromium from ai-agent/node_modules with software GL (swiftshader),
// 1280 x 720, no server (the files are answered by Playwright routing), the median of 12 frames after 3 warm-up frames, `repeats` runs (default 3) of
// each side, the two sides in turn. Ceiling: after / before at most 1.15 for each gun. A ratio only: no real GPU is measured.
import fs from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const before = process.argv[2] ? path.resolve(process.argv[2]) : null
const repeats = Number(process.argv[3] ?? 3)
if (!before || !fs.existsSync(path.join(before, 'src'))) {
  console.error('usage: node scripts/gun-frame-cost.mjs <folder with src/, maps/, public/textures/ of the commit before the gun work> [repeats]')
  process.exit(1)
}
const { chromium } = createRequire(import.meta.url)(path.join(root, 'ai-agent/node_modules/playwright'))

/** `base + rel` when it is an existing file inside `base`, else null. */
const file = (base, rel) => {
  const p = path.resolve(base, `.${rel}`)
  return p.startsWith(base + path.sep) && fs.existsSync(p) && fs.statSync(p).isFile() ? p : null
}

/** Answers https://before.local and https://after.local from the two trees (TypeScript stripped); three.js from this checkout. */
function serve(url, html) {
  const u = new URL(url)
  const base = u.hostname === 'before.local' ? before : u.hostname === 'after.local' ? root : null
  if (!base) return null
  const p = decodeURIComponent(u.pathname)
  const bytes = (f, type) => (f ? { body: fs.readFileSync(f), type } : null)
  if (p === '/index.html') return { body: html, type: 'text/html' }
  if (p.startsWith('/three/')) return bytes(file(path.join(root, 'node_modules'), p), 'application/javascript')
  if (p.startsWith('/textures/')) return bytes(file(path.join(base, 'public'), p), 'image/jpeg')
  if (p.startsWith('/maps/')) return bytes(file(base, p), 'application/json')
  if (p.startsWith('/src/')) {
    const f = file(base, p) ?? file(base, `${p}.ts`)
    return f ? { body: stripTypeScriptTypes(fs.readFileSync(f, 'utf8'), { mode: 'strip' }), type: 'application/javascript' } : null
  }
  return null
}

const pageHtml = (host, gun) => `<!doctype html><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"https://${host}/three/build/three.module.js","three/":"https://${host}/three/"}}</script>
<body style="margin:0"><script type="module">
import { createRenderer } from 'https://${host}/src/render/renderer'
import { validateMap } from 'https://${host}/src/map/map'
import { createState, equip } from 'https://${host}/src/sim/state'
import { DEFAULT_SETTINGS } from 'https://${host}/src/settings'
import { loadFigureDetail, loadWorldTextures } from 'https://${host}/src/render/world'
const map = validateMap(await (await fetch('https://${host}/maps/saltworks.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
state.tick = 200
state.player.pos = [56.6, 0, 57.5]
state.player.yaw = state.player.aimYaw = 0
state.player.pitch = state.player.aimPitch = -0.02
equip(state.player, '${gun}', 'p10')
const r = createRenderer(document.body, map, DEFAULT_SETTINGS, await loadWorldTextures(), await loadFigureDetail())
const gl = r.three.getContext()
const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
window.measure = (n) => {
  for (let i = 0; i < 3; i++) { r.render(state, [], 1 / 60); sync() }
  const t = []
  for (let i = 0; i < n; i++) { const t0 = performance.now(); r.render(state, [], 1 / 60); sync(); t.push(performance.now() - t0) }
  t.sort((a, b) => a - b)
  return (t[(n >> 1) - 1] + t[n >> 1]) / 2
}
window.ready = true
</script>`

async function measure(browser, host, gun) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const html = pageHtml(host, gun)
  await page.route('**/*', (route) => {
    const r = serve(route.request().url(), html)
    return r ? route.fulfill({ status: 200, contentType: r.type, body: r.body, headers: { 'access-control-allow-origin': '*' } }) : route.abort()
  })
  await page.goto(`https://${host}/index.html`)
  await page.waitForFunction('window.ready === true', null, { timeout: 120000 })
  const ms = await page.evaluate('window.measure(12)')
  await page.close()
  if (errors.length) throw new Error(errors.join('; '))
  return ms
}

const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
let over = false
for (const gun of ['kestrel', 'ak47']) {
  const ms = { before: [], after: [] }
  for (let i = 0; i < repeats; i++) for (const side of ['before', 'after']) ms[side].push(await measure(browser, `${side}.local`, gun))
  const ratio = median(ms.after) / median(ms.before)
  if (ratio > 1.15) over = true
  console.log(`${gun}: before ${ms.before.map((v) => v.toFixed(1))} after ${ms.after.map((v) => v.toFixed(1))} ms, ratio ${ratio.toFixed(3)} (ceiling 1.15)`)
}
await browser.close()
process.exit(over ? 1 : 0)
