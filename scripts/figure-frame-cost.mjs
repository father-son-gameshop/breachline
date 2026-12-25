// Two hand checks (not part of `npm test` or `npm run test:browser`).
//
// 1. BL-137 rule 7: the frame cost of a crowd on a big map against the 15-figure Longshore frame (that frame is 1.00), in software GL:
//
//   node scripts/figure-frame-cost.mjs --figures 44 --animals 5 --map ridgeline [--repeats 3] [--only base|spread|worst|stall]
//
//   `--figures N` (default 44) is the biggest crowd; the crowds measured are 1, 8, 15 and N figures, each as "spread" (the pads of the map, most of them beyond 15 m: the
//   typical scene) and as "worst" (all in a fan in front of the camera, 6 to 100 m: every figure in view, at most 8 of them near). `--map` is saltworks, longshore or
//   ridgeline (default ridgeline). `--animals M` (default 0) puts the first M animals of the map in the fan in front of the camera, 8 to 36 m away, in every crowd run (the other animals stand far away, not drawn; the Longshore baseline has none). `--repeats R` (default 3) is
//   the number of batches of 12 frames whose median is taken. `--only` runs one part (each page takes minutes in software GL, so a part at a time stays inside a
//   10-minute call): `base` is the Longshore baseline, `spread` and `worst` the crowd runs, `stall` the first-frame stall at N actors (BL-137 rule 8: the largest
//   requestAnimationFrame interval in the 120 frames after the first figure is shown). Without `--only` everything runs. Headless Chromium from ai-agent/node_modules
//   with software GL (swiftshader), 1280 x 720, no server (the files are answered by Playwright routing), the textured world and the figure detail set.
//
// 2. BL-107: the frame cost of the round-3 soldiers and guns against today's (the positional form, kept as it was).
//
//   node scripts/figure-frame-cost.mjs <folder with src/ and maps/ of commit 8de775a> [repeats]
//
// "Today" is the code of 8de775a (the folder you pass: `git archive -o x.tar 8de775a src maps`, then `tar -x -C <folder>`): the BL-98 figures of the 2026-12-08
// text and the plain BL-102 world. "New" is this checkout with BL-105's 15 world files, and BL-107's four figure files and the metal plate loaded. Headless
// Chromium from ai-agent/node_modules with software GL (swiftshader), 1280 x 720, no server (the files are answered by Playwright routing), the median of 12
// frames after 3 warm-up frames, `repeats` runs (default 3) of each side. The figure part of a scene is (the scene minus its world-only run) over (today's scene
// minus today's world-only run); the world-only run is the same view with no soldiers (or, in first person, with the gun taken off the camera). The ceilings of
// BL-107 (owner decision D1): figure part at most 2.0 in the 16-soldier scene, 2.3 with 16 near soldiers, 3.0 for the first-person gun. The laptop play-test
// is the real check. The scenes are those of the prototype's shots.mjs: the Saltworks street at (56.6, 1.65, 57.5), 16 soldiers 5 to 40 m away, and the
// first-person view at (56, 1.65, 57), yaw 0.25, pitch -0.04.
import fs from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const flagMode = process.argv.slice(2).some((a) => a.startsWith('--'))
const today = !flagMode && process.argv[2] ? path.resolve(process.argv[2]) : null
const repeats = flagMode ? 3 : Number(process.argv[3] ?? 3)
if (!flagMode && (!today || !fs.existsSync(path.join(today, 'src')))) {
  console.error('usage: node scripts/figure-frame-cost.mjs <folder with src/ and maps/ of commit 8de775a> [repeats]')
  process.exit(1)
}
const { chromium } = createRequire(import.meta.url)(path.join(root, 'ai-agent/node_modules/playwright'))

const under = (base, rel) => {
  const p = path.resolve(base, `.${rel}`)
  return p.startsWith(base + path.sep) ? p : null
}

/** `f` when it is an existing file, else null: a path outside the base, a missing file or a directory fails the request (null) instead of throwing in the route handler. */
const isFile = (f) => (f && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null)

/** Answers https://today.local and https://new.local from the two source trees (TypeScript stripped), three.js and public/textures; null for anything else. */
function serve(url, html) {
  const u = new URL(url)
  const base = u.hostname === 'today.local' ? today : u.hostname === 'new.local' ? root : null
  if (!base) return null
  let p
  try { p = decodeURIComponent(u.pathname) } catch { return null } // a malformed % code fails the request
  const bytes = (f, type) => (f ? { body: fs.readFileSync(f), type } : null)
  if (p === '/index.html') return { body: html, type: 'text/html' }
  if (p.startsWith('/three/')) return bytes(isFile(under(path.join(root, 'node_modules'), p)), 'application/javascript')
  if (p.startsWith('/textures/')) return bytes(isFile(under(path.join(root, 'public'), p)), 'image/jpeg')
  if (p.startsWith('/maps/')) return bytes(isFile(under(base, p)), 'application/json')
  if (p.startsWith('/src/')) {
    const f = under(base, p)
    const file = f && (isFile(f) ?? isFile(`${f}.ts`))
    return file ? { body: stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'strip' }), type: 'application/javascript' } : null
  }
  return null
}

/** One page per side and variant: `window.measure(scene)` draws the scene and returns the median frame time in ms. `detail` false hands createRenderer a null figure set. */
const pageHtml = (host, textured, detail) => `<!doctype html><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"https://${host}/three/build/three.module.js","three/":"https://${host}/three/"}}</script>
<body style="margin:0"><script type="module">
import { createRenderer } from 'https://${host}/src/render/renderer'
import { validateMap } from 'https://${host}/src/map/map'
import { createActor, createState } from 'https://${host}/src/sim/state'
import { DEFAULT_SETTINGS } from 'https://${host}/src/settings'
${textured ? `import { loadFigureDetail, loadWorldTextures } from 'https://${host}/src/render/world'` : ''}
const map = validateMap(await (await fetch('https://${host}/maps/saltworks.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
state.tick = 200
const textures = ${textured ? 'await loadWorldTextures()' : 'null'}
const detail = ${textured && detail ? 'await loadFigureDetail()' : 'null'}
${textured ? "if (!textures || (" + (detail ? 'true' : 'false') + " && !detail)) throw new Error('the texture files did not load')" : ''}
const settings = { ...DEFAULT_SETTINGS }
const r = createRenderer(document.body, map, settings, ${textured ? 'textures, detail' : ''})
const gl = r.three.getContext()
const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
const WP = ['kestrel', 'hornet', 'breaker12', 'harrier', 'gannet', 'p10', 'longwatch', 'petrel']
const bots = (list) => { state.bots = list.map(([team, pos, yaw, weapon], i) => Object.assign(createActor(2 + i, team, pos, yaw), { weapon })) }
const mixed = () => Array.from({ length: 16 }, (_, k) => [k % 2 ? 'A' : 'B', [[54.9, 58.3, 56.6][k % 3], 0, 57.5 - (5 + (35 * k) / 15)], Math.PI + 0.2 * Math.sin(k), WP[(k * 3) % 8]])
const near = () => Array.from({ length: 16 }, (_, k) => [k % 2 ? 'A' : 'B', [50 + (k % 8) * 1.7, 0, 57.5 - (k < 8 ? 5 : 9)], Math.PI, 'kestrel'])
const far = () => Array.from({ length: 16 }, (_, k) => [k % 2 ? 'A' : 'B', [[54.9, 58.3, 56.6][k % 3], 0, 40 - (k * 22) / 15], Math.PI + 0.2 * Math.sin(k), 'kestrel'])
const view = (pos, yaw, pitch, fov) => { state.player.pos = pos; state.player.yaw = state.player.aimYaw = yaw; state.player.pitch = state.player.aimPitch = pitch; /* the camera reads aimYaw and aimPitch */ settings.fov = fov; r.resize() }
const camera = r.scene.children.find((o) => o.isCamera)
const gunGroup = camera.children.find((o) => o.children.some((c) => c.name === 'gun'))
const SCENES = {
  'crowd': () => { bots(mixed()); view([56.6, 0, 57.5], 0, -0.02, DEFAULT_SETTINGS.fov) },
  'crowd-base': () => { bots([]); view([56.6, 0, 57.5], 0, -0.02, DEFAULT_SETTINGS.fov) },
  'near60': () => { bots(near()); view([56, 0, 57.5], 0, -0.03, 60) },
  'near60-base': () => { bots([]); view([56, 0, 57.5], 0, -0.03, 60) },
  'far': () => { bots(far()); view([56.6, 0, 57.5], 0, -0.02, DEFAULT_SETTINGS.fov) },
  ...Object.fromEntries(Object.entries({ rifle: 'kestrel', smg: 'hornet', shotgun: 'breaker12', marksman: 'harrier', sniper: 'longwatch', lmg: 'gannet', launcher: 'petrel', pistol: 'p10' }).map(([cls, id]) => [\`fp-\${cls}\`, () => { bots([]); camera.add(gunGroup); state.player.weapon = id; view([56, 0, 57], 0.25, -0.04, DEFAULT_SETTINGS.fov) }])),
  'fp-base': () => { bots([]); camera.remove(gunGroup); view([56, 0, 57], 0.25, -0.04, DEFAULT_SETTINGS.fov) },
}
window.measure = (scene, n = 12) => {
  SCENES[scene]()
  for (let i = 0; i < 3; i++) { r.render(state, [], 1 / 60); sync() }
  const t = []
  for (let i = 0; i < n; i++) { const t0 = performance.now(); r.render(state, [], 1 / 60); sync(); t.push(performance.now() - t0) }
  t.sort((a, b) => a - b)
  return { ms: (t[(n >> 1) - 1] + t[n >> 1]) / 2, triangles: r.three.info.render.triangles, calls: r.three.info.render.calls }
}
window.ready = true
</script>`

async function measureAll(browser, host, textured, detail, scenes) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => (m.type() === 'error' ? errors.push(m.text()) : 0))
  const html = pageHtml(host, textured, detail)
  await page.route('**/*', (route) => {
    const r = serve(route.request().url(), html)
    return r ? route.fulfill({ status: 200, contentType: r.type, body: r.body, headers: { 'access-control-allow-origin': '*' } }) : route.abort()
  })
  await page.goto(`https://${host}/index.html`)
  await page.waitForFunction('window.ready === true', null, { timeout: 180000 })
  const out = {}
  for (const s of scenes) out[s] = await page.evaluate(`window.measure(${JSON.stringify(s)}, ${s.startsWith('fp') ? 15 : 12})`) // the median of 15 frames in first person, 12 elsewhere (the prototype's)
  await page.close()
  if (errors.length) throw new Error(errors.join('; '))
  return out
}

// ---- BL-137: the crowd on a big map against the 15-figure Longshore frame ------------------------------------------------------------------------

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i < 0 ? fallback : argv[i + 1]
}
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** A page on this checkout: `window.run(spec)` poses a crowd and returns `repeats` batches of the median frame time (12 frames after 3 warm-up frames) with the draw calls and triangles of the last frame. */
const crowdHtml = (mapId) => `<!doctype html><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"https://new.local/three/build/three.module.js","three/":"https://new.local/three/"}}</script>
<body style="margin:0"><script type="module">
import { createRenderer } from 'https://new.local/src/render/renderer'
import { validateMap } from 'https://new.local/src/map/map'
import { createActor, createState } from 'https://new.local/src/sim/state'
import { DEFAULT_SETTINGS } from 'https://new.local/src/settings'
import { loadFigureDetail, loadWorldTextures } from 'https://new.local/src/render/world'
const map = validateMap(await (await fetch('https://new.local/maps/${mapId}.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
state.tick = 200
const textures = await loadWorldTextures()
const detail = await loadFigureDetail()
if (!textures || !detail) throw new Error('the texture files did not load')
const settings = { ...DEFAULT_SETTINGS }
const t0 = performance.now()
const r = createRenderer(document.body, map, settings, textures, detail)
window.createMs = performance.now() - t0
const gl = r.three.getContext()
const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
const start = state.player.pos.slice()
const centre = [(map.bounds.min[0] + map.bounds.max[0]) / 2, (map.bounds.min[2] + map.bounds.max[2]) / 2]
const yaw = Math.atan2(-(centre[0] - start[0]), -(centre[1] - start[2])) // yaw 0 faces -z, positive turns left
const ahead = [-Math.sin(yaw), -Math.cos(yaw)]
const side = [-ahead[1], ahead[0]]
/** 'spread': the pads of the map in order, most of them beyond 15 m; 'worst': a fan in front of the camera from 6 m to 100 m, every figure in view. */
const place = (kind, n, animals = 0) => {
  // the first N animals (N is the animals argument) stand in the fan in front of the camera (8 to 36 m, in view), the others far away (not drawn); a map without animals has none to place
  state.animals.forEach((a, k) => {
    const d = 8 + k * 7
    const lat = (k - 2) * d * 0.2
    a.pos = k < animals ? [start[0] + ahead[0] * d + side[0] * lat, start[1], start[2] + ahead[1] * d + side[1] * lat] : [-1e5, 0, -1e5]
    a.yaw = yaw + Math.PI * 0.5
  })
  state.bots = Array.from({ length: n }, (_, k) => {
    const pos = kind === 'spread' ? map.spawns[k % map.spawns.length].pos.slice() : (() => { const d = 6 + k * 2.2; const lat = Math.sin(k * 1.7) * d * 0.35; return [start[0] + ahead[0] * d + side[0] * lat, start[1], start[2] + ahead[1] * d + side[1] * lat] })()
    return createActor(2 + k, k % 2 ? 'A' : 'B', pos, yaw + Math.PI)
  })
  state.player.yaw = state.player.aimYaw = yaw
  state.player.pitch = state.player.aimPitch = -0.02
  r.resize()
}
window.run = (kind, n, batches, animals = 0) => {
  place(kind, n, animals)
  for (let i = 0; i < 3; i++) { r.render(state, [], 1 / 60); sync() }
  const out = []
  for (let b = 0; b < batches; b++) {
    const t = []
    for (let i = 0; i < 12; i++) { const t1 = performance.now(); r.render(state, [], 1 / 60); sync(); t.push(performance.now() - t1) }
    t.sort((x, y) => x - y)
    out.push((t[5] + t[6]) / 2)
  }
  return { ms: out, calls: r.three.info.render.calls, triangles: r.three.info.render.triangles }
}
/** The first-frame stall: figures appear in a running requestAnimationFrame loop; the largest interval of the next 120 frames (the first interval is the one that ends at the first frame with a figure). */
window.stall = (n, animals = 0) => new Promise((resolve) => {
  const intervals = []
  let last = performance.now()
  let frame = 0
  const tick = (now) => {
    if (frame === 2) place('spread', n, animals)
    r.render(state, [], 1 / 60)
    if (frame >= 2) intervals.push(now - last)
    last = now
    if (++frame < 123) requestAnimationFrame(tick)
    else resolve({ max: Math.max(...intervals), at: intervals.indexOf(Math.max(...intervals)), first: intervals[0], n: intervals.length, calls: r.three.info.render.calls })
  }
  requestAnimationFrame(tick)
})
window.ready = true
</script>`

async function crowdPage(browser, mapId) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => (m.type() === 'error' ? errors.push(m.text()) : 0))
  const html = crowdHtml(mapId)
  await page.route('**/*', (route) => {
    const r = serve(route.request().url(), html)
    return r ? route.fulfill({ status: 200, contentType: r.type, body: r.body, headers: { 'access-control-allow-origin': '*' } }) : route.abort()
  })
  await page.goto('https://new.local/index.html')
  await page.waitForFunction('window.ready === true', null, { timeout: 300000 })
  return { page, errors, close: async () => { await page.close(); if (errors.length) throw new Error(errors.join('; ')) } }
}

if (flagMode) {
  const figures = Number(flag('figures', 44))
  const animals = Number(flag('animals', 0))
  const mapId = flag('map', 'ridgeline')
  const batches = Number(flag('repeats', 3))
  const only = flag('only', 'all')
  const counts = [...new Set([1, 8, 15, figures])].sort((a, b) => a - b)
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const log = (...a) => console.log(...a)
  try {
    if (animals > 0) log(`animals: ${animals} of the map's animals are drawn in front of the camera in every crowd run (the Longshore baseline has none)`)
    let baseline = Number(flag('baseline', 0))
    if (only === 'all' || only === 'base') {
      const b = await crowdPage(browser, 'longshore')
      const res = await b.page.evaluate(`window.run('spread', 15, ${batches})`)
      await b.close()
      baseline = median(res.ms)
      log(`baseline: Longshore, 15 figures spread: ${baseline.toFixed(1)} ms (batches ${res.ms.map((m) => m.toFixed(1)).join(', ')}), ${res.calls} draw calls, ${res.triangles} triangles = 1.00`)
    }
    for (const kind of ['spread', 'worst']) {
      if (only !== 'all' && only !== kind) continue
      const b = await crowdPage(browser, mapId)
      log(`${mapId} page ready (createRenderer ${(await b.page.evaluate('window.createMs')).toFixed(0)} ms)`)
      for (const n of [0, ...counts]) {
        const res = await b.page.evaluate(`window.run(${JSON.stringify(kind)}, ${n}, ${batches}, ${animals})`)
        const ms = median(res.ms)
        log(`${mapId} ${kind} ${String(n).padStart(2)} figures: ${ms.toFixed(1)} ms (batches ${res.ms.map((m) => m.toFixed(1)).join(', ')}), ${res.calls} draw calls, ${res.triangles} triangles${baseline ? `, ratio ${(ms / baseline).toFixed(2)} against the 15-figure Longshore frame` : ''}`)
      }
      await b.close()
    }
    if (only === 'all' || only === 'stall') {
      const b = await crowdPage(browser, mapId)
      const res = await b.page.evaluate(`window.stall(${figures}, ${animals})`)
      await b.close()
      log(`first-frame stall at ${figures + 1} actors on ${mapId}: the largest requestAnimationFrame interval in ${res.n} frames is ${res.max.toFixed(0)} ms (frame ${res.at}); the first interval ${res.first.toFixed(0)} ms; ${res.calls} draw calls`)
    }
  } finally {
    await browser.close()
  }
}

if (!flagMode) {
  const CLASSES = ['rifle', 'smg', 'shotgun', 'marksman', 'sniper', 'lmg', 'launcher', 'pistol']
  // The scenes without soldiers come first: `createActorViews` keeps the views of bots that have left the state, so a world-only run after a soldier run would still draw them.
  const SCENES = ['crowd-base', 'near60-base', 'fp-base', ...CLASSES.map((c) => `fp-${c}`), 'crowd', 'near60', 'far']
  const part = (n, nb, t, tb) => (n - nb) / (t - tb)
  const f1 = (v) => v.toFixed(1)
  const f2 = (v) => v.toFixed(2)

  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  try {
    const runs = []
    for (let i = 0; i < repeats; i++) {
      const t = await measureAll(browser, 'today.local', false, false, SCENES)
      const n = await measureAll(browser, 'new.local', true, true, SCENES)
      const n0 = await measureAll(browser, 'new.local', true, false, ['fp-rifle', 'near60'])
      // the world-only runs of the new side are the same for the detail-off page
      runs.push({ t, n, n0 })
      const ms = (o, s) => f1(o[s].ms)
      console.log(`run ${i + 1}: crowd ${ms(t, 'crowd')} -> ${ms(n, 'crowd')} (world only ${ms(t, 'crowd-base')} -> ${ms(n, 'crowd-base')}); near60 ${ms(t, 'near60')} -> ${ms(n, 'near60')} (world ${ms(t, 'near60-base')} -> ${ms(n, 'near60-base')}); far ${ms(t, 'far')} -> ${ms(n, 'far')}; fp-rifle ${ms(t, 'fp-rifle')} -> ${ms(n, 'fp-rifle')} (world ${ms(t, 'fp-base')} -> ${ms(n, 'fp-base')})`)
    }
    const rows = []
    const add = (name, ceiling, fn) => {
      const v = runs.map(fn)
      rows.push({ name, ceiling, v })
      console.log(`${name}: ${v.map((x) => x.toFixed(3)).join(', ')}${ceiling ? ` (ceiling ${ceiling}) ${Math.max(...v) <= ceiling ? 'OK' : 'ABOVE THE CEILING'}` : ''}`)
    }
    add('figure part, 16 soldiers as in the game (crowd)', 2.0, (r) => part(r.n.crowd.ms, r.n['crowd-base'].ms, r.t.crowd.ms, r.t['crowd-base'].ms))
    add('whole scene, 16 soldiers as in the game: textured world + new soldiers / today', null, (r) => r.n.crowd.ms / r.t.crowd.ms)
    add('figure part, 16 near soldiers, 60 degree view', 2.3, (r) => part(r.n.near60.ms, r.n['near60-base'].ms, r.t.near60.ms, r.t['near60-base'].ms))
    add('whole scene, 16 near soldiers, 60 degree view', null, (r) => r.n.near60.ms / r.t.near60.ms)
    add('figure part, 16 near soldiers, 60 degree view, bumps off', null, (r) => part(r.n0.near60.ms, r.n['near60-base'].ms, r.t.near60.ms, r.t['near60-base'].ms))
    add('figure part, 16 far soldiers', null, (r) => part(r.n.far.ms, r.n['crowd-base'].ms, r.t.far.ms, r.t['crowd-base'].ms))
    add('figure part, first person, rifle', 3.0, (r) => part(r.n['fp-rifle'].ms, r.n['fp-base'].ms, r.t['fp-rifle'].ms, r.t['fp-base'].ms))
    add('figure part, first person, rifle, bumps off', null, (r) => part(r.n0['fp-rifle'].ms, r.n['fp-base'].ms, r.t['fp-rifle'].ms, r.t['fp-base'].ms))
    for (const c of CLASSES.slice(1)) add(`figure part, first person, ${c}`, 3.0, (r) => part(r.n[`fp-${c}`].ms, r.n['fp-base'].ms, r.t[`fp-${c}`].ms, r.t['fp-base'].ms))
    console.log(`triangles (last run) today / new: crowd ${runs.at(-1).t.crowd.triangles} / ${runs.at(-1).n.crowd.triangles}, near60 ${runs.at(-1).t.near60.triangles} / ${runs.at(-1).n.near60.triangles}, far ${runs.at(-1).t.far.triangles} / ${runs.at(-1).n.far.triangles}, draw calls crowd ${runs.at(-1).t.crowd.calls} / ${runs.at(-1).n.crowd.calls}`)
    const worst = rows.filter((r) => r.ceiling).some((r) => Math.max(...r.v) > r.ceiling)
    console.log(worst ? 'AT LEAST ONE CEILING BROKEN (see above)' : 'every ceiling holds')
  } finally {
    await browser.close()
  }

}
