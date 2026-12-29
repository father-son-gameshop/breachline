// BL-102: the checks that need a real GL context. They start headless Chromium through the Playwright of ai-agent/node_modules,
// so they are not part of `npm test`; run them with `npm run test:browser` (prerequisites: specs/README.md, Browser tests).
import { createRequire, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { segmentClear } from '../sim/raycast'
import { BODY } from '../sim/tuning'
import { cie76, cie76Rgb, lin, lit, litHex, NEW_RIG, normalsOf, OLD_RIG, srgb, type V3 } from '../testing/colour'
import { root } from '../testing/files'
import { WORLD_PAGE_LIB } from '../testing/worldpage'
import { TEAM_TOKENS } from './actors'
import { bloodArea } from './blood'
import { LOOK } from './look'
import { WORLD, WORLD_MATERIALS, type WorldMaterial } from './world'

type Route = { request(): { url(): string }; fulfill(o: object): Promise<void>; abort(): Promise<void> }

/** `rel` under `base`, or null when it leaves it (no `..` out of the repo). */
const under = (base: string, rel: string): string | null => {
  const p = path.resolve(base, `.${rel}`)
  return p.startsWith(base + path.sep) ? p : null
}

/** `f` when it is an existing file, else null: a path outside the base, a missing file or a directory fails the request (null) instead of throwing in the route handler. */
const isFile = (f: string | null): string | null => (f && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null)

/** Serves one page (`html`), the three.js build, `maps/`, `src/` (TypeScript stripped; an import without extension is a `.ts`) and `/textures/` (BL-105: read from `public/textures/`, as Vite serves it). Anything else, a missing file, a directory or a malformed % code is null. */
function serve(html: string, url: string): { body: string | Buffer; type: string } | null {
  const u = new URL(url)
  if (u.hostname !== 'breach.local') return null
  let p: string
  try { p = decodeURIComponent(u.pathname) } catch { return null }
  const bytes = (f: string | null, type: string) => (f ? { body: fs.readFileSync(f), type } : null)
  if (p === '/index.html') return { body: html, type: 'text/html' }
  if (p.startsWith('/textures/')) return bytes(isFile(under(path.join(root, 'public'), p)), 'image/jpeg')
  if (p.startsWith('/three/')) return bytes(isFile(under(path.join(root, 'node_modules'), p)), 'application/javascript')
  if (p.startsWith('/maps/')) return bytes(isFile(under(root, p)), 'application/json')
  if (p.startsWith('/src/')) {
    const f = under(root, p)
    const file = f && (isFile(f) ?? isFile(`${f}.ts`))
    return file ? { body: stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'strip' }), type: 'application/javascript' } : null
  }
  return null
}

/**
 * Opens `html` in headless Chromium (software GL), waits for `window.ready`, and hands the page to `check`. Page and console errors are in
 * `errors`, console warnings in `warnings`. With `abortTextures` every request for `/textures/` is aborted (BL-105: the files fail to load).
 */
async function inBrowser(
  html: string,
  check: (page: { evaluate(f: string): Promise<unknown> }, errors: string[], warnings: string[]) => Promise<void>,
  opts: { abortTextures?: boolean; viewport?: { width: number; height: number }; deviceScaleFactor?: number } = {},
): Promise<void> {
  const { chromium } = createRequire(import.meta.url)('../../ai-agent/node_modules/playwright')
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  try {
    const page = await browser.newPage({ viewport: opts.viewport ?? { width: 512, height: 512 }, deviceScaleFactor: opts.deviceScaleFactor ?? 1 }) // BL-184: a page of another size and device ratio
    const errors: string[] = []
    const warnings: string[] = []
    page.on('pageerror', (e: Error) => errors.push(e.message))
    page.on('console', (m: { type(): string; text(): string }) => (m.type() === 'error' ? errors.push(m.text()) : m.type() === 'warning' ? warnings.push(m.text()) : 0))
    await page.route('**/*', (route: Route) => {
      if (opts.abortTextures && new URL(route.request().url()).pathname.startsWith('/textures/')) return route.abort()
      const r = serve(html, route.request().url())
      return r ? route.fulfill({ status: 200, contentType: r.type, body: r.body, headers: { 'access-control-allow-origin': '*' } }) : route.abort()
    })
    const failed = new Promise<never>((_, reject) => page.once('pageerror', (e: Error) => reject(new Error(`page error before ready: ${e.message}`))))
    failed.catch(() => undefined) // a later page error must not become an unhandled rejection
    await page.goto('https://breach.local/index.html')
    await Promise.race([page.waitForFunction('window.ready === true', null, { timeout: 90000 }), failed])
    await check(page, errors, warnings)
  } finally {
    await browser.close()
  }
}

const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://breach.local/three/build/three.module.js","three/":"https://breach.local/three/"}}</script>`

/**
 * The game's own `createRenderer` on Saltworks with its 11 figures, as the page of the game builds it. `window.r` is the renderer, `window.frame(events)`
 * draws one frame of `window.state`. A missile, a bullet hole, a blast and a fading figure are added by the tests, not here.
 */
const rendererPage = (mapId: 'saltworks' | 'longshore' | 'ridgeline' | 'foundry', textures: 'none' | 'load', detail: 'none' | 'load' = 'none'): string => `<!doctype html><meta charset="utf-8">${IMPORTMAP}<body><script type="module">
import * as THREE from 'three'
import { createRenderer } from 'https://breach.local/src/render/renderer'
import { loadFigureDetail, loadWorldTextures } from 'https://breach.local/src/render/world'
import { validateMap } from 'https://breach.local/src/map/map'
import { createBotBrains, spawnBots } from 'https://breach.local/src/sim/bots'
import { createState } from 'https://breach.local/src/sim/state'
import { DEFAULT_SETTINGS } from 'https://breach.local/src/settings'
const map = validateMap(await (await fetch('https://breach.local/maps/${mapId}.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
spawnBots(state, createBotBrains(1), map)
state.tick = 200
window.state = state
window.THREE = THREE
// every texture the renderer is asked to upload, and how many were uploaded when the programs were first compiled (BL-105)
window.uploads = []
window.uploadsAtCompile = null
// three assigns both methods to the instance in its constructor, so a setter on the prototype catches the assignment and wraps the method
const wrap = {
  initTexture: (fn) => function (t) { window.uploads.push(t); return fn.call(this, t) },
  compile: (fn) => function (...a) { if (window.uploadsAtCompile === null) window.uploadsAtCompile = window.uploads.length; return fn.apply(this, a) },
}
for (const name of Object.keys(wrap)) {
  Object.defineProperty(THREE.WebGLRenderer.prototype, name, { configurable: true, set(fn) { Object.defineProperty(this, name, { value: wrap[name](fn), writable: true, configurable: true }) } })
}
// main.ts loads both sets together (BL-107); the figure set is the fifth parameter of createRenderer
const [textures, detail] = await Promise.all([${textures === 'load' ? 'loadWorldTextures()' : 'null'}, ${detail === 'load' ? 'loadFigureDetail()' : 'null'}])
window.textures = textures
window.detail = detail
window.r = createRenderer(document.body, map, DEFAULT_SETTINGS, window.textures, window.detail)
window.frame = (events = []) => window.r.render(window.state, events, 1 / 60)
window.sun = () => window.r.scene.children.find((o) => o.isDirectionalLight)
window.ready = true
</script>`
const RENDERER_PAGE = rendererPage('saltworks', 'none')

describe('the look in a headless browser (BL-102)', () => {
  it('edge wear in a headless screenshot: a mid-face pixel of a large box shows no wear (its colour equals the face colour within 2 %), and a pixel on an edge does', async () => {
    // One 8 m box seen face-on in the sun, drawn twice with the same patch: the real one, and a control with the edge wear left out
    // (BL_NO_WEAR). The face colour is the control's pixel (mottle and contact shade are the same in both).
    const html = `<!doctype html><meta charset="utf-8">${IMPORTMAP}
<canvas id="c"></canvas><script type="module">
import * as THREE from 'three'
import { applySurfaceDetail, LOOK } from 'https://breach.local/src/render/look.ts'
const canvas = document.getElementById('c')
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(512, 512, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping
const scene = new THREE.Scene()
scene.add(new THREE.HemisphereLight(LOOK.hemisphere.sky, LOOK.hemisphere.ground, LOOK.hemisphere.intensity))
const sun = new THREE.DirectionalLight(LOOK.sun.color, LOOK.sun.intensity)
sun.position.set(...LOOK.sun.direction)
scene.add(sun, sun.target)
const box = (noWear) => {
  const m = new THREE.MeshLambertMaterial({ color: LOOK.palette.concrete })
  applySurfaceDetail(m, 'box')
  if (noWear) m.defines.BL_NO_WEAR = '1'
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), m, 1)
  mesh.setMatrixAt(0, new THREE.Matrix4().makeScale(8, 8, 8).setPosition(0, 4, 0))
  scene.add(mesh)
  return mesh
}
const real = box(false)
const control = box(true)
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100)
camera.position.set(0, 4, 20)
camera.lookAt(0, 4, 0)
const gl = renderer.getContext()
const row = (wear) => {
  real.visible = wear
  control.visible = !wear
  renderer.render(scene, camera)
  const a = new Uint8Array(512 * 4)
  gl.readPixels(0, 256, 512, 1, gl.RGBA, gl.UNSIGNED_BYTE, a)
  return Array.from({ length: 512 }, (_, x) => [a[x * 4], a[x * 4 + 1], a[x * 4 + 2]])
}
window.result = (() => {
  const withWear = row(true)
  const without = row(false)
  const first = withWear.findIndex((p) => p[0] + p[1] + p[2] > 0) // the first pixel of the box face on this row
  return { first, mid: [withWear[256], without[256]], edge: [withWear.slice(first, first + 4), without.slice(first, first + 4)] }
})()
window.ready = true
</script>`
    await inBrowser(html, async (page, errors) => {
      expect(errors).toEqual([]) // the patched shader compiled
      const r = (await page.evaluate('window.result')) as { first: number; mid: number[][]; edge: number[][][] }
      expect(r.first, 'the box face is on the row').toBeGreaterThan(0)
      const rel = (a: number[], b: number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!) / Math.max(b[i]!, 1)))
      expect(rel(r.mid[0]!, r.mid[1]!), 'mid-face pixel: no wear').toBeLessThanOrEqual(0.02)
      // the first four pixels of the face are within 0.04 m of its edge: the worn edge shows in them
      expect(Math.max(...r.edge[0]!.map((p, i) => rel(p, r.edge[1]![i]!))), 'edge pixels: worn').toBeGreaterThan(0.04)
    })
  }, 120_000)

  it('createRenderer on Saltworks with its figures, sky, fog and sun shadow draws with no page or console error, builds the sun\'s shadow map during setup, and compiles no new program when a missile, a bullet hole, a blast and a fading figure first appear', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const setup = (await page.evaluate(`(() => ({
        programs: window.r.three.info.programs.length,
        shadowMap: !!window.sun().shadow.map,
        shadowsOn: window.r.three.shadowMap.enabled,
      }))()`)) as { programs: number; shadowMap: boolean; shadowsOn: boolean }
      expect(setup.shadowsOn, 'shadows are on').toBe(true)
      expect(setup.shadowMap, 'the sun shadow map exists after setup').toBe(true)
      expect(setup.programs, 'the setup compiled programs').toBeGreaterThan(0)
      const after = (await page.evaluate(`(() => {
        for (let i = 0; i < 3; i++) window.frame()
        const s = window.state
        // all of it straight ahead of the camera (an object outside the view is culled and would compile nothing): a missile in flight,
        // a bullet hole, a blast, and a bot that died 1.67 s ago (half way through its 0.5 s fade)
        const [x, , z] = s.player.pos
        const ahead = (m, y) => [x - Math.sin(s.player.yaw) * m, y, z - Math.cos(s.player.yaw) * m]
        s.projectiles.push({ id: 9000, kind: 'missile', ownerId: 2, pos: ahead(4, 1.5), vel: [0, 0, -30], fuseTicks: 100 })
        const dead = s.bots[0]
        dead.alive = false
        dead.deathTick = s.tick - 100
        dead.pos = ahead(6, s.player.pos[1])
        const events = [{ type: 'hit', tick: s.tick, pos: ahead(8, 1), normal: [0, 1, 0] }, { type: 'explosion', tick: s.tick, pos: ahead(10, 1) }]
        window.frame(events)
        for (let i = 0; i < 2; i++) window.frame()
        return window.r.three.info.programs.length
      })()`)) as number
      expect(errors).toEqual([])
      expect(after, 'no program compiled in play').toBe(setup.programs)
    })
  }, 180_000)

  it('no program compiles in play when a first flash, tracer, particle, casing, hole and blast appear', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const programs = (await page.evaluate('window.r.three.info.programs.length')) as number
      const r = (await page.evaluate(`(() => {
        for (let i = 0; i < 3; i++) window.frame()
        const s = window.state
        const [x, , z] = s.player.pos
        const ahead = (m, y) => [x - Math.sin(s.player.yaw) * m, y, z - Math.cos(s.player.yaw) * m]
        const bot = s.bots[0]
        bot.pos = ahead(6, s.player.pos[1])
        window.frame()
        // a shot of the player (the gun's flash, a casing, a tracer), a shot of a bot in view (its flash and tracer), a hit on a box (a hole and particles),
        // a hit on a soldier (the blood spray), a blast (billboards, sparks, a scorch), then a few frames more
        window.frame([
          { type: 'shot', tick: s.tick, actorId: s.player.id, pos: [x, 1.65, z], weapon: 'kestrel', suppressed: false },
          { type: 'shot', tick: s.tick, actorId: bot.id, pos: bot.pos, weapon: 'kestrel', suppressed: false },
          { type: 'hit', tick: s.tick, actorId: s.player.id, pos: ahead(8, 1), normal: [0, 1, 0], weapon: 'kestrel' },
          { type: 'hit', tick: s.tick, actorId: s.player.id, targetId: bot.id, zone: 'body', pos: bot.pos, weapon: 'kestrel', damage: 20 }, // the blood spray (BL-184; the cloth puff before)
          { type: 'explosion', tick: s.tick, actorId: s.player.id, pos: ahead(10, 1), weapon: 'petrel' },
        ])
        const seen = { flashes: window.r.scene.getObjectByName('flashes').count, tracers: window.r.scene.getObjectByName('tracers').count, particles: window.r.scene.getObjectByName('particles').geometry.drawRange.count, casings: window.r.scene.getObjectByName('casings').count, holes: window.r.scene.getObjectByName('holes').count, blasts: window.r.scene.getObjectByName('blasts').count }
        for (let i = 0; i < 4; i++) window.frame()
        return { seen, programs: window.r.three.info.programs.length }
      })()`)) as { seen: Record<string, number>; programs: number }
      expect(errors).toEqual([])
      for (const [k, v] of Object.entries(r.seen)) expect(v, `${k} appeared`).toBeGreaterThan(0)
      expect(r.programs, 'no program compiled in play').toBe(programs)
      // BL-163: the player's bolt casing (`bolt_casings`) is a first casing too: a Longwatch shot, then the ticks to its ejection, compile nothing
      const bolt = (await page.evaluate(`(() => {
        const s = window.state
        s.player.weapon = 'longwatch'
        const t0 = s.tick
        window.frame([{ type: 'shot', tick: t0, actorId: s.player.id, pos: [s.player.pos[0], 1.65, s.player.pos[2]], weapon: 'longwatch', suppressed: false }])
        for (let k = 1; k <= 25; k++) {
          s.tick = t0 + k
          window.frame()
        }
        const n = window.r.scene.getObjectByName('bolt_casings').count
        for (let i = 0; i < 4; i++) window.frame()
        return { n, programs: window.r.three.info.programs.length }
      })()`)) as { n: number; programs: number }
      expect(errors).toEqual([])
      expect(bolt.n, 'a bolt casing appeared').toBe(1)
      expect(bolt.programs, 'no program compiled for the bolt casing').toBe(programs)
    })
  }, 180_000)

  it("a player's Longwatch shot produces one casing at the ejection tick, none for a bot's, and Renderer.casingBounces returns the first contact once (BL-163)", async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        const s = window.state
        const mesh = window.r.scene.getObjectByName('bolt_casings')
        s.player.weapon = 'longwatch'
        const run = (id) => {
          s.tick = 900
          window.frame() // the tick fell: a new match, the pool is cleared
          const t0 = 1000
          const counts = []
          const bounces = []
          s.tick = t0
          window.frame([{ type: 'shot', tick: t0, actorId: id, pos: [s.player.pos[0], 1.65, s.player.pos[2]], weapon: 'longwatch', suppressed: false }])
          counts.push(mesh.count)
          bounces.push(...window.r.casingBounces())
          for (let k = 1; k <= 70; k++) {
            s.tick = t0 + k
            window.frame()
            counts.push(mesh.count)
            bounces.push(...window.r.casingBounces())
          }
          return { counts, bounces, again: window.r.casingBounces() }
        }
        return { mine: run(s.player.id), bot: run(s.bots[0].id), id: s.player.id }
      })()`)) as { mine: { counts: number[]; bounces: { cls: string; spin: number; pos: number[] }[]; again: unknown[] }; bot: { counts: number[]; bounces: unknown[] }; id: number }
      expect(errors).toEqual([])
      expect(r.mine.counts.length).toBe(71)
      r.mine.counts.forEach((n, k) => expect(n, `tick ${1000 + k}`).toBe(k >= 19 ? 1 : 0))
      expect(r.mine.bounces.length, 'the first contact once').toBe(1)
      expect(r.mine.bounces[0]).toMatchObject({ cls: 'sniper', spin: 1019 * 7 + r.id })
      expect(r.mine.again).toEqual([])
      expect(r.bot.counts.every((n) => n === 0), 'a bot throws no bolt casing').toBe(true)
      expect(r.bot.bounces).toEqual([])
    })
  }, 180_000)

  it('the precompile covers the figure, animal and crate programs on Ridgeline: no program compiles in play when the first skinned figure, a fading one and the first crate appear (BL-137)', async () => {
    await inBrowser(rendererPage('ridgeline', 'load', 'load'), async (page, errors) => {
      const programs = (await page.evaluate('window.r.three.info.programs.length')) as number
      const r = (await page.evaluate(`(() => {
        const s = window.state
        s.pickups = [{ id: 1, pos: [s.player.pos[0] + 3, s.player.pos[1], s.player.pos[2]], dropTick: 0 }]
        for (let i = 0; i < 2; i++) window.frame()
        const dead = s.bots[0]
        dead.alive = false
        dead.deathTick = s.tick - 100 // fading
        for (let i = 0; i < 3; i++) window.frame()
        // the five animals stand 4 to 12 m in front of the player (BL-137 rule 4), one lies down, and a frag is in the air (BL-55): the same programs
        s.animals.forEach((a, i) => { a.pos = [s.player.pos[0] + 4 + 2 * i, s.player.pos[1], s.player.pos[2] - 4] })
        s.animals[4].hp = 0
        s.projectiles.push({ id: 900, kind: 'frag', ownerId: 1, pos: [s.player.pos[0], s.player.pos[1] + 1.5, s.player.pos[2] - 3], vel: [0, 0, -15], fuseTicks: 100 })
        const uploadsBefore = window.uploads.length
        for (let i = 0; i < 3; i++) window.frame()
        const fuse = window.r.scene.getObjectByName('fuse-number') // BL-55 rule 11 (e): the player's own frag shows its number, drawn by a program the precompile built
        const cellOf = () => { const m = fuse.material.map; return { text: fuse.userData.text, red: fuse.userData.red, ox: m.offset.x, oy: m.offset.y, rx: m.repeat.x, ry: m.repeat.y } }
        const cellWhite = cellOf()
        s.projectiles.find((p) => p.id === 900).fuseTicks = 30 // 0.5 s left: the red text 0.5
        window.frame()
        const cellRed = cellOf()
        const bodies = []
        window.r.scene.traverse((o) => { if (o.isSkinnedMesh) bodies.push(o) })
        const beasts = window.r.scene.getObjectByName('animals').children.filter((c) => c.visible)
        return { skinned: bodies.length, crates: window.r.scene.getObjectByName('pickups').children.length, animals: beasts.length, programs: window.r.three.info.programs.length, uploadsAfter: window.uploads.length, uploadsBefore, fuse: { visible: fuse.visible, text: cellWhite.text }, cellWhite, cellRed, fuseInScene: fuse.parent.parent === window.r.scene }
      })()`)) as { skinned: number; crates: number; animals: number; programs: number; uploadsAfter: number; uploadsBefore: number; fuse: { visible: boolean; text: string }; cellWhite: { text: string; red: boolean; ox: number; oy: number; rx: number; ry: number }; cellRed: { text: string; red: boolean; ox: number; oy: number; rx: number; ry: number }; fuseInScene: boolean }
      expect(errors).toEqual([])
      expect(r.skinned, 'a skinned body for each actor').toBe(44)
      expect(r.animals, 'the five animals are drawn').toBe(5)
      expect(r.crates).toBe(1)
      expect(r.programs, 'no program compiled in play').toBe(programs)
      expect(r.fuse, 'the frag of the player shows 1.7 over the ball').toEqual({ visible: true, text: '1.7' })
      // the sheet is 9 x 3 cells and a CanvasTexture has flipY true: offset.y = (3 - 1 - row) / 3; '1.7' is white cell 7 (row 0, column 7), '0.5' is red cell 21 (16 + 5: row 2, column 3)
      expect(r.cellWhite, 'the white 1.7 is cell 7 of the sheet').toMatchObject({ text: '1.7', red: false, rx: 1 / 9, ry: 1 / 3 })
      expect([r.cellWhite.ox, r.cellWhite.oy]).toEqual([7 / 9, 2 / 3])
      expect(r.cellRed, 'the red 0.5 is cell 21 of the sheet').toMatchObject({ text: '0.5', red: true, rx: 1 / 9, ry: 1 / 3 })
      expect([r.cellRed.ox, r.cellRed.oy]).toEqual([3 / 9, 0])
      expect(r.fuseInScene, 'the number has its own group in the scene, not inside effects.group').toBe(true)
      expect(r.uploadsAfter, 'the sprite changes cell by offset only: no texture is uploaded by the three frames').toBe(r.uploadsBefore)
    })
  }, 280_000)

  it('a Foundry page loads with 0 console errors and draws the shell, the hall, a loft and a spawn bay: 45 skinned figures, under 300 draw calls at each eye position, the roof drawn as one more instance (BL-189)', async () => {
    await inBrowser(rendererPage('foundry', 'load', 'load'), async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        const s = window.state
        const views = [[66, 0, 33, -Math.PI / 2], [70, 0, 55, 0], [15, 0, 6, Math.PI / 2], [19, 3.4, 27, -Math.PI / 2]] // the hall between two banks, its plaza, a spawn bay, the loft of c1r2 from the slab
        const calls = []
        for (const [x, y, z, yaw] of views) {
          s.player.pos = [x, y, z]
          s.player.yaw = yaw
          window.frame()
          calls.push([window.r.three.info.render.calls, window.r.three.info.render.triangles])
        }
        const bodies = []
        window.r.scene.traverse((o) => { if (o.isSkinnedMesh) bodies.push(o) })
        return { calls, skinned: bodies.length, mapId: s.mapId, bots: s.bots.length, animals: s.animals.length }
      })()`)) as { calls: number[][]; skinned: number; mapId: string; bots: number; animals: number }
      expect(errors).toEqual([])
      expect([r.mapId, r.bots, r.animals]).toEqual(['foundry', 44, 0])
      expect(r.skinned, 'a skinned body for each actor').toBe(44)
      for (const [calls, triangles] of r.calls) {
        expect(calls, 'draw calls in one frame').toBeGreaterThan(10)
        expect(calls, 'draw calls in one frame').toBeLessThan(300)
        expect(triangles).toBeGreaterThan(1000)
      }
    })
  }, 280_000)

  // BL-137 rule 8 (review 3, B9): 2,000 ms is a target set from a measurement with an unknown cause; it was measured on 2026-12-19 (650 ms at 45 actors on the real page, `reference/big-battle-measure-2026-12-18.md`
  // is the earlier 21.9 s), and the gate stays a todo until the owner wants it enforced: software GL timing is noisy.
  it.todo('with 45 actors on Ridgeline the largest requestAnimationFrame interval in the first 120 frames after the first figure is at most 2,000 ms')

  it('a frame drawn with the player far from the origin puts the sky dome at the camera position (BL-102: the renderer calls followCamera every frame)', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        window.state.player.pos = [90, 0, 80]
        window.frame()
        const sky = window.r.scene.getObjectByName('sky')
        const cam = window.r.scene.children.find((o) => o.isCamera)
        return { sky: sky.position.toArray(), cam: cam.position.toArray() }
      })()`)) as { sky: number[]; cam: number[] }
      expect(errors).toEqual([])
      expect(r.cam[0], 'the camera is far from the origin').toBeGreaterThan(50)
      expect(r.sky).toEqual(r.cam)
    })
  }, 180_000)

  it('after the WebGL context is lost and restored, createRenderer asks for a new shadow-map update', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(async () => {
        const { figureEnvironment } = await import('https://breach.local/src/render/surface')
        window.frame()
        const three = window.r.three
        const figureMaps = () => {
          const maps = new Set()
          window.r.scene.traverse((o) => { if (o.isMesh && o.material.envMap) maps.add(o.material.envMap) })
          return maps
        }
        const envBefore = figureEnvironment(three)
        const before = three.shadowMap.needsUpdate
        const gl = three.getContext()
        const lose = gl.getExtension('WEBGL_lose_context')
        return new Promise((resolve) => {
          window.r.canvas.addEventListener('webglcontextrestored', () => setTimeout(() => {
            const envAfter = figureEnvironment(three)
            const maps = figureMaps()
            // the precompile ran again in the restore handler: a missile, a bullet hole, a blast and a fading figure compile nothing in play
            const programsAfterRestore = three.info.programs.length
            const shadowMap = !!window.sun().shadow.map
            const needsUpdate = three.shadowMap.needsUpdate
            const s = window.state
            const [x, , z] = s.player.pos
            const ahead = (m, y) => [x - Math.sin(s.player.yaw) * m, y, z - Math.cos(s.player.yaw) * m]
            s.projectiles.push({ id: 9000, kind: 'missile', ownerId: 2, pos: ahead(4, 1.5), vel: [0, 0, -30], fuseTicks: 100 })
            const dead = s.bots[0]
            dead.alive = false
            dead.deathTick = s.tick - 100
            dead.pos = ahead(6, s.player.pos[1])
            window.frame([{ type: 'hit', tick: s.tick, pos: ahead(8, 1), normal: [0, 1, 0] }, { type: 'explosion', tick: s.tick, pos: ahead(10, 1) }])
            for (let i = 0; i < 2; i++) window.frame()
            resolve({
              programsAfterRestore,
              programsAfterPlay: three.info.programs.length,
              before,
              enabled: three.shadowMap.enabled,
              autoUpdate: three.shadowMap.autoUpdate,
              needsUpdate,
              shadowMap,
              newMap: envAfter !== envBefore,
              figuresHoldNew: maps.size === 1 && maps.has(envAfter),
              sceneEnvNull: window.r.scene.environment === null,
            })
          }, 0), { once: true })
          lose.loseContext()
          setTimeout(() => lose.restoreContext(), 50)
        })
      })()`)) as { programsAfterRestore: number; programsAfterPlay: number; before: boolean; enabled: boolean; autoUpdate: boolean; needsUpdate: boolean; shadowMap: boolean; newMap: boolean; figuresHoldNew: boolean; sceneEnvNull: boolean }
      expect(r.programsAfterPlay, 'no program compiled in play after the restore').toBe(r.programsAfterRestore)
      expect(r.before, 'the one update was spent before the loss').toBe(false)
      // the restore handler asks for the update and draws the precompile frame, which spends it and builds the new shadow map
      expect(r).toMatchObject({ enabled: true, autoUpdate: false, needsUpdate: false, shadowMap: true })
      // BL-104: the environment map lived in a render target of the lost context, so a new one is built and the figure and gun materials hold it
      expect(r.newMap, 'a new environment map after the restore').toBe(true)
      expect(r.figuresHoldNew, 'every figure and gun material holds the new map').toBe(true)
      expect(r.sceneEnvNull, 'scene.environment stays null').toBe(true)
      expect(errors.filter((e) => !/context/i.test(e))).toEqual([])
    })
  }, 180_000)

  it('rebuilding the environment map leaks nothing: after two rebuilds the renderer holds no more geometries and textures than before (the temporary sky dome and the old render target are disposed)', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(async () => {
        const { figureEnvironment } = await import('https://breach.local/src/render/surface')
        const m = window.r.three.info.memory
        const before = { geometries: m.geometries, textures: m.textures }
        figureEnvironment(window.r.three, true)
        figureEnvironment(window.r.three, true)
        return { before, after: { geometries: m.geometries, textures: m.textures } }
      })()`)) as { before: { geometries: number; textures: number }; after: { geometries: number; textures: number } }
      expect(r.after).toEqual(r.before)
      expect(errors).toEqual([])
    })
  }, 180_000)

  it('figureEnvironment is built once: two calls return the same texture, scene.environment is null after createRenderer, and only figure and gun materials have an envMap', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(async () => {
        const { figureEnvironment } = await import('https://breach.local/src/render/surface')
        window.frame()
        const a = figureEnvironment(window.r.three)
        const b = figureEnvironment(window.r.three)
        let withEnv = 0
        let viewGun = 0
        let strangers = 0
        window.r.scene.traverse((o) => {
          if (!o.isMesh || !o.material.envMap) return
          let p = o
          while (p && p.userData.actorId === undefined && !p.isCamera) p = p.parent
          if (p && p.isCamera && o.material.envMap === a) viewGun++ // the first-person gun is a child of the camera
          else if (p && o.material.envMap === a) withEnv++
          else strangers++
        })
        return { same: a === b, sceneEnvNull: window.r.scene.environment === null, withEnv, viewGun, strangers }
      })()`)) as { same: boolean; sceneEnvNull: boolean; withEnv: number; viewGun: number; strangers: number }
      expect(errors).toEqual([])
      expect(r.same, 'built once').toBe(true)
      expect(r.sceneEnvNull).toBe(true)
      expect(r.withEnv, 'every mesh of the 11 figures has the map (2 draw objects a figure since BL-137: the skinned body and the gun)').toBe(22)
      expect(r.viewGun, 'the 6 meshes of the first-person gun (the Kestrel: gun, hands, spare, support, mag, part) have the map (BL-104, BL-155)').toBe(6)
      expect(r.strangers, 'no other material has an envMap').toBe(0)
    })
  }, 180_000)

  it('a fading figure and an opaque figure of both teams with every gun class, and the first-person gun of every class, compile no new program after createRenderer\'s precompile', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        const setup = window.r.three.info.programs.length
        const s = window.state
        const guns = ['kestrel', 'hornet', 'breaker12', 'harrier', 'longwatch', 'gannet', 'petrel', 'p10']
        const [x, , z] = s.player.pos
        const ahead = (m, side) => [x - Math.sin(s.player.yaw) * m + Math.cos(s.player.yaw) * side, s.player.pos[1], z - Math.cos(s.player.yaw) * m - Math.sin(s.player.yaw) * side]
        // eight figures of both teams, one gun class each, in front of the camera (near and far), and two fading ones
        s.bots.forEach((b, i) => {
          b.team = i % 2 ? 'A' : 'B'
          b.weapon = guns[i % 8]
          if (i < 8) b.pos = ahead(4 + i * 3, ((i % 3) - 1) * 1.5)
        })
        for (const i of [8, 9]) {
          s.bots[i].alive = false
          s.bots[i].deathTick = s.tick - 100
          s.bots[i].pos = ahead(5 + i, i - 8.5)
        }
        for (const gun of guns) {
          s.player.weapon = gun // the first-person gun of every class
          window.frame()
        }
        window.frame()
        return { setup, after: window.r.three.info.programs.length }
      })()`)) as { setup: number; after: number }
      expect(errors).toEqual([])
      expect(r.after, 'no program compiled in play').toBe(r.setup)
    })
  }, 180_000)

  it('the first crate in the scene compiles no new shader program (BL-132, BL-102): the crates use the figures\' program', async () => {
    await inBrowser(RENDERER_PAGE, async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        const setup = window.r.three.info.programs.length
        const s = window.state
        const [x, y, z] = s.player.pos
        s.pickups.push({ id: 1, pos: [x - Math.sin(s.player.yaw) * 3, y, z - Math.cos(s.player.yaw) * 3], dropTick: s.tick })
        window.frame()
        window.frame()
        const crate = window.r.scene.getObjectByName('pickup-1')
        return { setup, after: window.r.three.info.programs.length, drawn: !!crate && crate.visible }
      })()`)) as { setup: number; after: number; drawn: boolean }
      expect(errors).toEqual([])
      expect(r.drawn).toBe(true)
      expect(r.after, 'no program compiled for the first crate').toBe(r.setup)
    })
  }, 180_000)

  // A figure with its camo, rendered under a stub light rig, in a page of its own: object-space camo sticks to the part wherever the figure stands and however it is turned.
  const CAMO_PAGE = `<!doctype html><meta charset="utf-8">${IMPORTMAP}<canvas id="c"></canvas><script type="module">
import * as THREE from 'three'
import { createActorViews } from 'https://breach.local/src/render/actors'
import { partOf } from 'https://breach.local/src/render/testing/parts'
import { validateMap } from 'https://breach.local/src/map/map'
import { createBotBrains, spawnBots } from 'https://breach.local/src/sim/bots'
import { createState } from 'https://breach.local/src/sim/state'
const map = validateMap(await (await fetch('https://breach.local/maps/saltworks.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
spawnBots(state, createBotBrains(1), map)
state.tick = 200
const bot = state.bots[0]
state.bots.slice(1).forEach((b) => { b.pos = [900, 0, 900] })
const views = createActorViews(null)
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(512, 512, false)
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x808080)
scene.add(new THREE.AmbientLight(0xffffff, 1.0)) // the stub light rig: no sun, no hemisphere light, no environment map, no fog
scene.add(views.group)
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
const gl = renderer.getContext()
const V = (x, y, z) => new THREE.Vector3(x, y, z)
/** Puts the figure at (x, z) with yaw, the camera 4 m in front (or behind) and 1.2 m high, draws, and returns the pixel colours at the given screen points (or the points). */
function shoot(x, z, yaw, behind, pixels) {
  bot.pos = [x, 0, z]
  bot.yaw = yaw
  state.player.pos = [x + 2, 0, z] // within 10 m: the near geometry
  views.update(state)
  const f = V(-Math.sin(yaw), 0, -Math.cos(yaw)).multiplyScalar(behind ? -4 : 4)
  camera.position.set(x + f.x, 1.2, z + f.z)
  camera.lookAt(x, 1.0, z)
  camera.updateMatrixWorld(true)
  renderer.render(scene, camera)
  const root = views.group.children.find((r) => r.userData.actorId === bot.id)
  root.updateMatrixWorld(true)
  if (!pixels) return { root }
  return pixels.map(([px, py]) => { const a = new Uint8Array(4); gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, a); return [a[0], a[1], a[2]] })
}
/** The ten body points in the world: chest, back, both upper arms, both forearms, both thighs and both shins. */
function points(root) {
  const part = (n) => partOf(root, n)
  const centre = (g, pick) => { const p = g.getAttribute('position'); const mk = g.getAttribute('mk'); const v = V(0, 0, 0); let k = 0; for (let i = 0; i < p.count; i++) if (pick(i, p, mk)) { v.add(V(p.getX(i), p.getY(i), p.getZ(i))); k++ } return v.divideScalar(k) }
  const out = [root.localToWorld(V(0, 1.3, 0)), root.localToWorld(V(0, 1.3, 0))]
  for (const n of ['armL', 'armR']) {
    const m = part(n)
    const g = m.geometry
    const elbow = centre(g, (i, p, mk) => mk.getX(i) === 3)
    const glove = centre(g, (i, p, mk) => mk.getX(i) === 8 && V(p.getX(i), p.getY(i), p.getZ(i)).length() > 0.45) // gloves are leather, kind 8 (BL-107)
    out.push(m.localToWorld(elbow.clone().multiplyScalar(0.15)), m.localToWorld(elbow.clone().lerp(glove, 0.4)))
  }
  for (const n of ['thighL', 'thighR', 'shinL', 'shinR']) out.push(part(n).localToWorld(V(0, -0.2, 0)))
  return out
}
function screen(world) {
  const v = world.clone().project(camera)
  return [Math.round((v.x * 0.5 + 0.5) * 512), Math.round((v.y * 0.5 + 0.5) * 512)]
}
/** Compares two placements: the pixels at the same screen points, front shot for nine points and back shot for the back point. */
window.compare = (a, b) => {
  const out = []
  for (const behind of [false, true]) {
    const { root } = shoot(a.x, a.z, a.yaw, behind)
    const pts = points(root).map(screen)
    const idx = behind ? [1] : [0, 2, 3, 4, 5, 6, 7, 8, 9]
    const sel = idx.map((i) => pts[i])
    const pa = shoot(a.x, a.z, a.yaw, behind, sel)
    const pb = shoot(b.x, b.z, b.yaw, behind, sel)
    idx.forEach((i, k) => out.push({ point: i, a: pa[k], b: pb[k], screen: sel[k] }))
  }
  return out
}
window.ready = true
</script>`

  const CAMO_POINTS = (rows: { a: number[]; b: number[] }[]): number => rows.reduce((s, r) => s + cie76Rgb(r.a, r.b), 0) / rows.length

  it('a figure drawn with its camo in a headless screenshot, and the same figure moved 6 m sideways at the same yaw, show the same pattern at the same body points: the mean CIE76 colour distance over ten body points is at most 8, both rendered under a stub light rig (one AmbientLight of intensity 1.0, no sun, no hemisphere light, no environment map, no fog)', async () => {
    await inBrowser(CAMO_PAGE, async (page, errors) => {
      const rows = (await page.evaluate('window.compare({ x: 10, z: 10, yaw: 0 }, { x: 16, z: 10, yaw: 0 })')) as { point: number; a: number[]; b: number[] }[]
      expect(errors).toEqual([])
      expect(rows).toHaveLength(10)
      expect(new Set(rows.map((r) => r.a.join())).size, 'the points land on different colours of the figure').toBeGreaterThan(3)
      expect(CAMO_POINTS(rows), 'mean CIE76 over the ten body points').toBeLessThanOrEqual(8)
      // the bound of 8 is the spec's; a camo that follows the world would still pass it (the tones are only 10 to 25 apart), so the same picture is also held to 1
      expect(CAMO_POINTS(rows), 'a camo fixed to the part shows the same pattern: mean CIE76 at most 1').toBeLessThanOrEqual(1)
    })
  }, 180_000)

  it('the same figure turned 90 degrees about the vertical axis at the same place, with the camera turned with it (4 m in front, 1.2 m high, looking at the figure), shows the same pattern at the same ten body points (the part centres chest, back, both upper arms, both forearms, both thighs and both shins): the mean CIE76 colour distance over the ten points is at most 8, both rendered under a stub light rig (one AmbientLight of intensity 1.0, no sun, no hemisphere light, no environment map, no fog)', async () => {
    await inBrowser(CAMO_PAGE, async (page, errors) => {
      const rows = (await page.evaluate(`window.compare({ x: 10, z: 10, yaw: 0 }, { x: 10, z: 10, yaw: ${Math.PI / 2} })`)) as { point: number; a: number[]; b: number[] }[]
      expect(errors).toEqual([])
      expect(rows).toHaveLength(10)
      expect(CAMO_POINTS(rows), 'mean CIE76 over the ten body points').toBeLessThanOrEqual(8)
      // as in the shift test: a camo that follows the world position also passes 8, so the same picture is held to 1 (the turned camera sees the same pixels)
      expect(CAMO_POINTS(rows), 'a camo fixed to the part shows the same pattern: mean CIE76 at most 1').toBeLessThanOrEqual(1)
    })
  }, 180_000)
})

// ---- the textured world (BL-105) and the building detail (BL-106) ------------------------------------------------------------------

/** A page with the game's own scene builder and the 15 files loaded (src/testing/worldpage.ts): `window.shoot`, `read`, `project`, `factors`. `body` runs after the helpers. */
const worldPage = (body = ''): string => `<!doctype html><meta charset="utf-8">${IMPORTMAP}<body style="margin:0"><script type="module">${WORLD_PAGE_LIB}\n${body}\nwindow.ready = true</script>`

type Page = { evaluate(f: string): Promise<unknown> }
const run = async <T>(page: Page, expr: string): Promise<T> => (await page.evaluate(expr)) as T
const maxDiff = (a: number[], b: number[]): number => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0)
const lum = (p: number[]): number => 0.2126 * p[0]! + 0.7152 * p[1]! + 0.0722 * p[2]!

/** The same sequence as the first `createRenderer` test: a missile, a bullet hole, a blast and a fading bot appear in front of the camera; returns the program count after it. */
const PLAY_NEW_THINGS = `(() => {
  for (let i = 0; i < 3; i++) window.frame()
  const s = window.state
  const [x, , z] = s.player.pos
  const ahead = (m, y) => [x - Math.sin(s.player.yaw) * m, y, z - Math.cos(s.player.yaw) * m]
  s.projectiles.push({ id: 9000, kind: 'missile', ownerId: 2, pos: ahead(4, 1.5), vel: [0, 0, -30], fuseTicks: 100 })
  const dead = s.bots[0]
  dead.alive = false
  dead.deathTick = s.tick - 100
  dead.pos = ahead(6, s.player.pos[1])
  window.frame([{ type: 'hit', tick: s.tick, pos: ahead(8, 1), normal: [0, 1, 0] }, { type: 'explosion', tick: s.tick, pos: ahead(10, 1) }])
  for (let i = 0; i < 2; i++) window.frame()
  return window.r.three.info.programs.length
})()`

describe('the textured world in a headless browser (BL-105)', () => {
  it('box-projected UVs: one 8 m wall box and two 4 m boxes side by side in the same plane draw the same pixels (every channel within 1/255 in a 64 x 64 patch across the join), so a scaled instance is not stretched and the pattern runs across boxes', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      const r = await run<{ one: number[]; two: number[] }>(page, `(() => {
        const box = (x0, x1) => ({ material: 'concrete', min: [x0, 0, 10], max: [x1, 8, 10.5] })
        // white instance colours: the grey factor of BL-102 is per box index, so it would tell the two scenes apart
        const cam = { w: 512, h: 512, fov: 30, pos: [4, 4, 30], target: [4, 4, 10], white: true }
        window.shoot({ ...cam, map: window.mkMap([box(0, 8)]) })
        const one = window.read(224, 224, 64, 64)
        window.shoot({ ...cam, map: window.mkMap([box(0, 4), box(4, 8)]) })
        return { one, two: window.read(224, 224, 64, 64) }
      })()`)
      expect(errors).toEqual([])
      expect(r.one).toHaveLength(64 * 64 * 3)
      expect(new Set(r.one).size, 'the patch shows a textured surface').toBeGreaterThan(20)
      expect(maxDiff(r.one, r.two), 'largest channel difference in the patch').toBeLessThanOrEqual(1)
    })
  }, 180_000)

  it('the means: the linear mean of each decoded diffuse map equals WORLD\'s mean within 0.5 %, and the mean of the factor f over the map (concrete and ground with the flatten) is 1 within 1 % per channel', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      for (const name of WORLD_MATERIALS) {
        const r = await run<{ mean: number[]; factorMean: number[] }>(page, `window.factors('${name}')`)
        const want = WORLD.materials[name].mean
        r.mean.forEach((v, k) => expect(Math.abs(v / want[k]! - 1), `${name} mean ${'rgb'[k]}: ${v} against ${want[k]}`).toBeLessThanOrEqual(0.005))
        r.factorMean.forEach((v, k) => expect(Math.abs(v - 1), `${name} mean of f ${'rgb'[k]}: ${v}`).toBeLessThanOrEqual(0.01))
      }
      expect(errors).toEqual([])
    })
  }, 180_000)

  /**
   * The repeat metric of the spec (the prototype's blotch scripts, carried here as a copy): the profile is the mean luminance of the pixel rows 110 to 189,
   * read at world x from 8 to 52 m in steps of tile / 160 and minus its moving mean over 2 tiles; V(T) is the variance of the 48 phase-bin means of the
   * profile folded at period T over the profile's variance; the metric is V(tile) over the median of V(T) of the other periods.
   */
  function repeatMetric(cols: number[], pixel8: number, pixel52: number, tile: number, periods: number[]): number {
    const step = tile / 160
    const n = Math.floor((52 - 8) / step + 1e-9) + 1
    const at = (x: number): number => {
      const u = pixel8 + ((x - 8) / (52 - 8)) * (pixel52 - pixel8) - 0.5 // the column mean i sits at coordinate i + 0.5
      const i = Math.floor(u)
      const t = u - i
      return cols[i]! * (1 - t) + cols[i + 1]! * t
    }
    const raw = Array.from({ length: n }, (_, i) => at(8 + i * step))
    const half = Math.round((2 * tile) / step / 2)
    const prefix = [0]
    raw.forEach((v) => prefix.push(prefix[prefix.length - 1]! + v))
    const profile = raw.map((v, i) => {
      const [a, b] = [Math.max(0, i - half), Math.min(n, i + half + 1)]
      return v - (prefix[b]! - prefix[a]!) / (b - a)
    })
    const mean = profile.reduce((s, v) => s + v, 0) / n
    const total = profile.reduce((s, v) => s + (v - mean) ** 2, 0) / n
    const share = (period: number): number => {
      const sum = new Array<number>(48).fill(0)
      const cnt = new Array<number>(48).fill(0)
      profile.forEach((v, i) => {
        const phase = (((8 + i * step - 8) % period) + period) % period / period
        const b = Math.min(47, Math.floor(phase * 48))
        sum[b]! += v
        cnt[b]!++
      })
      const bins = sum.map((s, b) => s / cnt[b]!).filter((v) => Number.isFinite(v))
      const m = bins.reduce((s, v) => s + v, 0) / bins.length
      return bins.reduce((s, v) => s + (v - m) ** 2, 0) / bins.length / total
    }
    const others = periods.map(share).sort((p, q) => p - q)
    const median = others.length % 2 ? others[(others.length - 1) / 2]! : (others[others.length / 2 - 1]! + others[others.length / 2]!) / 2
    return share(tile) / median
  }

  it('repeat metric: for a 50 m concrete wall seen frontally from 70 m the repeat metric at the 3.2 m period is at most 2.0 (prototype 7.68, with the flatten 1.23), and for the ground seen from above at the 4.0 m period at most 3.0 (prototype 5.66, with the flatten 2.33)', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      // the wall: a 50 m concrete box seen frontally from 70 m, 1600 x 300 pixels, vertical field of view 11 degrees
      const wall = await run<{ cols: number[]; u8: number; u52: number }>(page, `(() => {
        window.shoot({ map: window.mkMap([{ material: 'concrete', min: [5, 0, 15], max: [55, 6, 15.3] }], [60, 12, 100]), w: 1600, h: 300, fov: 11, pos: [30, 3, 85], target: [30, 3, 15] })
        return { cols: window.columns(110, 189), u8: window.projectF([8, 3, 15.3])[0], u52: window.projectF([52, 3, 15.3])[0] }
      })()`)
      // the ground: ground only, 60 m across the picture from 80 m up
      const ground = await run<{ cols: number[]; u8: number; u52: number }>(page, `(() => {
        const fov = 2 * Math.atan((60 * 300 / 1600 / 2) / 80) * 180 / Math.PI
        window.shoot({ map: window.mkMap([], [60, 12, 50]), w: 1600, h: 300, fov, pos: [30, 80, 22], target: [30, 0, 22.2] })
        return { cols: window.columns(110, 189), u8: window.projectF([8, 0, 22])[0], u52: window.projectF([52, 0, 22])[0] }
      })()`)
      expect(errors).toEqual([])
      const wallPeriods: number[] = []
      for (let t = 1.8; t <= 5.0 + 1e-9; t += 0.0731) if (Math.abs(t - 3.2) >= 0.25 && Math.abs(t - 1.6) >= 0.25 && Math.abs(t - 6.4) >= 0.25) wallPeriods.push(t)
      const groundPeriods: number[] = []
      for (let k = 0.55; k <= 1.7 + 1e-9; k += 0.0131) if (Math.abs(k - 1) >= 0.15 && Math.abs(k - 0.5) >= 0.1 && Math.abs(k - 2) >= 0.1) groundPeriods.push(k * 4.0)
      const w = repeatMetric(wall.cols, wall.u8, wall.u52, 3.2, wallPeriods)
      const g = repeatMetric(ground.cols, ground.u8, ground.u52, 4.0, groundPeriods)
      console.log(`repeat metric: wall ${w.toFixed(2)} over ${wallPeriods.length} periods, ground ${g.toFixed(2)} over ${groundPeriods.length} periods`)
      expect(w, 'concrete wall, 3.2 m period').toBeLessThanOrEqual(2.0)
      expect(g, 'ground, 4.0 m period').toBeLessThanOrEqual(3.0)
    })
  }, 180_000)

  it('the means test and the repeat metric run for the new sets: asphalt at most 3.0 (the ground limit; prototype value not measured), plaster and brick at most 2.0 (the concrete limit)', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      // the means: the linear mean of each decoded diffuse map equals WORLD's mean within 0.5 %, and the mean of the factor f is 1 within 1 % per channel
      for (const name of ['brick', 'plaster', 'asphalt', 'apron'] as const) {
        const r = await run<{ mean: number[]; factorMean: number[] }>(page, `window.factors('${name}')`)
        const want = WORLD.materials[name].mean
        r.mean.forEach((v, k) => expect(Math.abs(v / want[k]! - 1), `${name} mean ${'rgb'[k]}: ${v} against ${want[k]}`).toBeLessThanOrEqual(0.005))
        r.factorMean.forEach((v, k) => expect(Math.abs(v - 1), `${name} mean of f ${'rgb'[k]}: ${v}`).toBeLessThanOrEqual(0.01))
      }
      // the periods other than the tile (and its halves and doubles): the same fractions of the tile as the BL-105 lines (the wall from 1.8 to 5.0 m of 3.2, the ground from 0.55 to 1.7 tiles)
      const wallPeriods = (tile: number): number[] => {
        const out: number[] = []
        for (let k = 1.8 / 3.2; k <= 5.0 / 3.2 + 1e-9; k += 0.0731 / 3.2) if (Math.abs(k - 1) >= 0.25 / 3.2 && Math.abs(k - 0.5) >= 0.25 / 3.2 && Math.abs(k - 2) >= 0.25 / 3.2) out.push(k * tile)
        return out
      }
      const results: Record<string, number> = {}
      // the wall: a 50 m box of the new wall kind seen frontally from 70 m, 1600 x 300 pixels
      for (const kind of ['brick', 'plaster'] as const) {
        const wall = await run<{ cols: number[]; u8: number; u52: number }>(page, `(() => {
          window.shoot({ map: window.mkMap([{ material: 'concrete', min: [5, 0, 15], max: [55, 6, 15.3] }], [60, 12, 100]), w: 1600, h: 300, fov: 11, pos: [30, 3, 85], target: [30, 3, 15], wallKind: '${kind}' })
          return { cols: window.columns(110, 189), u8: window.projectF([8, 3, 15.3])[0], u52: window.projectF([52, 3, 15.3])[0] }
        })()`)
        results[kind] = repeatMetric(wall.cols, wall.u8, wall.u52, WORLD.materials[kind].tile, wallPeriods(WORLD.materials[kind].tile))
      }
      // the asphalt: the whole ground is the street zone, seen from above, 60 m across the picture
      const ground = await run<{ cols: number[]; u8: number; u52: number }>(page, `(() => {
        const fov = 2 * Math.atan((60 * 300 / 1600 / 2) / 80) * 180 / Math.PI
        window.shoot({ map: window.mkMap([], [60, 12, 50]), w: 1600, h: 300, fov, pos: [30, 80, 22], target: [30, 0, 22.2], zones: [{ kind: 0, r: [-1, -1, 61, 51] }] })
        return { cols: window.columns(110, 189), u8: window.projectF([8, 0, 22])[0], u52: window.projectF([52, 0, 22])[0] }
      })()`)
      const tile = WORLD.materials.asphalt.tile
      const groundPeriods: number[] = []
      for (let k = 0.55; k <= 1.7 + 1e-9; k += 0.0131) if (Math.abs(k - 1) >= 0.15 && Math.abs(k - 0.5) >= 0.1 && Math.abs(k - 2) >= 0.1) groundPeriods.push(k * tile)
      results.asphalt = repeatMetric(ground.cols, ground.u8, ground.u52, tile, groundPeriods)
      expect(errors).toEqual([])
      console.log(`repeat metric of the new sets: brick ${results.brick!.toFixed(2)}, plaster ${results.plaster!.toFixed(2)}, asphalt ${results.asphalt!.toFixed(2)}`)
      // the proposed limits; they are met with the tile break (WORLD.tileBreak: each block of 3 tiles of a wall kind, 2 tiles of the street zone, looks its texture up at its own offset)
      console.log(`repeat metric limits: brick 2.0, plaster 2.0, asphalt 3.0; measured ${JSON.stringify(results)}`)
      expect(results.brick, 'brick wall').toBeLessThanOrEqual(2.0)
      expect(results.plaster, 'plaster wall').toBeLessThanOrEqual(2.0)
      expect(results.asphalt, 'asphalt ground').toBeLessThanOrEqual(3.0)
    })
  }, 300_000)

  it('the open-ground mean colour in a top-down view of Longshore at (111.5, 29.5) from 5 m is within 6 CIE76 of the procedural ground\'s (now 1.8)', async () => {
    // BL-111: the spot (12, 80) of BL-105 is in the apron zone now; (111.5, 29.5) is the one open earth of the map that is 6 m clear of every box and every zone
    const page = `import { validateMap } from 'https://breach.local/src/map/map'
const longshore = validateMap(await (await fetch('https://breach.local/maps/longshore.json')).json())
window.longshore = longshore`
    await inBrowser(worldPage(page), async (p, errors) => {
      const r = await run<{ textured: number[]; plain: number[] }>(p, `(() => {
        // 6 m of open ground across the picture: a camera 5 m up with a vertical field of view of 2 atan(3 / 5)
        // noSky: the textures only, drawn in BL-102's light like the plain control (the new light of BL-108 would move the colour by itself)
        const o = { map: window.longshore, w: 256, h: 256, fov: 2 * Math.atan(3 / 5) * 180 / Math.PI, pos: [111.5, 5, 29.5], target: [111.5, 0, 29.4], noSky: true }
        window.shoot(o)
        const textured = window.meanColour()
        window.shoot({ ...o, textured: false })
        return { textured, plain: window.meanColour() }
      })()`)
      expect(errors).toEqual([])
      const d = cie76Rgb(r.textured, r.plain)
      console.log(`open ground: textured ${r.textured.map((v) => v.toFixed(1))}, procedural ${r.plain.map((v) => v.toFixed(1))}, CIE76 ${d.toFixed(2)}`)
      expect(d).toBeLessThanOrEqual(6)
    })
  }, 180_000)

  /** The texel-band rule of BL-105 for `names`: the lowest distance of every (material, normal, light) is at least 6 CIE76 from the lit team vests. */
  const texelBand = async (names: readonly WorldMaterial[]): Promise<void> => {
    const bases: Record<string, number[]> = { concrete: [LOOK.palette.concrete], container: LOOK.containers, metal: [LOOK.palette.metal], wood: [LOOK.palette.wood, LOOK.world.palette.wood!], ground: [LOOK.palette.ground, LOOK.world.zones.asphalt, LOOK.world.zones.apron], brick: [LOOK.world.kinds.brick], plaster: [LOOK.world.kinds.plaster], asphalt: [LOOK.world.zones.asphalt], apron: [LOOK.world.zones.apron] }
    const lowest: Record<string, number> = {}
    await inBrowser(worldPage(), async (page, errors) => {
      for (const name of names) {
        const { samples } = await run<{ samples: number[][] }>(page, `window.factors('${name}')`)
        expect(samples, `${name}: every 16th pixel in x and y`).toHaveLength(4096)
        // the 5th and 95th percentile of the luminance of the factor over the 4,096 samples; the samples between them are kept
        const lumOf = (f: number[]): number => 0.2126 * f[0]! + 0.7152 * f[1]! + 0.0722 * f[2]!
        const sorted = samples.map(lumOf).sort((a, b) => a - b)
        const [lo, hi] = [sorted[Math.floor(0.05 * sorted.length)]!, sorted[Math.floor(0.95 * sorted.length)]!]
        const band = samples.filter((f) => lumOf(f) >= lo && lumOf(f) <= hi)
        expect(band.length, `${name} band`).toBeGreaterThan(3500)
        // BL-108: under BL-102's light and under the new one (the photographed sky's sun and hemisphere)
        for (const [light, rig] of [['old', OLD_RIG], ['new', NEW_RIG]] as const) {
          for (const [nn, n] of Object.entries(normalsOf(rig))) {
            for (const hex of bases[name]!) {
              for (const m of [0.92, 0.74, 0.68]) {
                const base = srgb(hex).map((v) => lin(v * m))
                for (const f of band) {
                  for (const team of [TEAM_TOKENS.A, TEAM_TOKENS.B]) {
                    const d = cie76(lit(base.map((v, k) => v * f[k]!) as V3, n, rig), litHex(team, n, 1, rig))
                    const key = `${name} ${nn} ${light}`
                    lowest[key] = Math.min(lowest[key] ?? Infinity, d)
                  }
                }
              }
            }
          }
        }
      }
      expect(errors).toEqual([])
    })
    console.log('lowest texel-band distances', JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([k, v]) => [k, Number(v.toFixed(1))]))))
    for (const [key, d] of Object.entries(lowest)) expect(d, key).toBeGreaterThanOrEqual(6)
  }

  it('colour distance, texel band: for every textured material (and, for containers, each of the four instance colours), the texels between the 5th and 95th percentile of factor luminance, times 0.92, 0.74 and 0.68, lit and ACES-mapped by the shared helper (`lit`, `litHex`, `NORMALS` and `cie76` move, with the ACES function and the other helpers they use, from `look.test.ts`, where they are private, into `src/testing/colour.ts`, which today holds only the unlit `cie76Hex`; both `look.test.ts` and `look.browser.test.ts` import them from there; spec review round 3), are at least 6 CIE76 from the lit Meridian and Ashfall vest colours under the same normal (up, sun, shade)', async () => {
    await texelBand(WORLD_MATERIALS.filter((m) => !['brick', 'plaster', 'asphalt', 'apron'].includes(m)))
  }, 180_000)

  it('colour distance, texel band: the BL-105 line runs for the 4 new sets, at least 6 CIE76 from the lit team vests (up, sun, shade)', async () => {
    await texelBand(['brick', 'plaster', 'asphalt', 'apron'])
  }, 180_000)

  /** Three runs of the same page (BL-105): every `createRenderer` case below uses this. */
  const programsAfterPlay = async (mapId: 'saltworks' | 'longshore', textures: 'none' | 'load', detail: 'none' | 'load' = 'none'): Promise<{ setup: number; after: number; warnings: string[] }> => {
    let out: { setup: number; after: number; warnings: string[] } | undefined
    await inBrowser(rendererPage(mapId, textures, detail), async (page, errors, warnings) => {
      const setup = await run<number>(page, 'window.r.three.info.programs.length')
      const after = await run<number>(page, PLAY_NEW_THINGS)
      expect(errors, `${mapId} ${textures} ${detail}`).toEqual([])
      out = { setup, after, warnings }
    })
    return out!
  }

  it('createRenderer with the 15 textures on Saltworks and on Longshore draws with no page or console error (a console.warn is allowed only in the failure cases), and compiles no new program when a missile, a bullet hole, a blast and a fading figure first appear', async () => {
    for (const mapId of ['saltworks', 'longshore'] as const) {
      const plain = await programsAfterPlay(mapId, 'none')
      for (const detail of ['none', 'load'] as const) {
        const textured = await programsAfterPlay(mapId, 'load', detail) // BL-107: once without the figure set and once with it
        // (the browser's own "GPU stall" driver messages are not the game's warnings)
        expect(textured.warnings.filter((w) => !/GL Driver Message/.test(w)), `${mapId} ${detail}: no console.warn without a failure`).toEqual([])
        expect(textured.after, `${mapId} ${detail}: no program compiled in play`).toBe(textured.setup)
        expect(plain.after).toBe(plain.setup)
        // two runs of the same setup: the world adds the trim program and the water's own program (5 world programs against 3); the ground and box programs replace today's two
        // BL-108 and BL-109 add four more, drawn on both maps: the perimeter skin, the apron, the sea and the skyline (the photographed sky replaces the gradient dome's program, so it adds none)
        // BL-110, BL-111 and BL-117: the glass patch and the decals add programs, the interior water takes the sea's shader (in place of the BL_BOX Lambert), the wall kinds share the box program: one more in all
        expect(textured.setup - plain.setup, `${mapId} ${detail}: programs`).toBe(7)
      }
    }
  }, 900_000)

  it('no program compiles in play, with a set and without one: createRenderer on Saltworks with the 15 textures and a FigureDetail set loaded from public/textures, and once more with the same textures and null as the fifth parameter, each compiles the same figure program before the first live frame and no new program when a fresh figure, a fading figure and the first-person gun first appear (renderer.info.programs.length unchanged)', async () => {
    const counts: number[] = []
    for (const detail of ['load', 'none'] as const) {
      const r = await programsAfterPlay('saltworks', 'load', detail)
      expect(r.after, `${detail}: no program compiled in play`).toBe(r.setup)
      counts.push(r.setup)
    }
    expect(counts[0], 'the same programs with a set and without one (the five samplers are always bound)').toBe(counts[1])
  }, 600_000)

  it('initial upload: createRenderer with the 15 textures and a FigureDetail set calls renderer.initTexture (wrapped by the test) for each of the 39 distinct textures (the 27 world files, the sky, the contact grid from BuiltScene.contactTexture, the decal atlas from BuiltScene.decalAtlas, the 4 figure files, the 2 wood files, the effects atlas, the blob shadow and the fuse number sheet; the fifth figure file is one of the 27) before the precompile, so nothing uploads in the first live frame', async () => {
    await inBrowser(rendererPage('saltworks', 'load', 'load'), async (page, errors) => {
      const r = await run<{ bones: number; total: number; distinct: number; atCompile: number; world: number; sky: number; contact: number; atlas: number; figure: number; before: number; after: number }>(page, `(() => {
        const set = new Set(window.uploads)
        const world = Object.values(window.textures).flatMap((m) => (m.diff ? [m.diff, m.nor, m.arm] : []))
        const figure = Object.values(window.detail)
        const before = window.r.three.info.memory.textures
        for (let i = 0; i < 3; i++) window.frame()
        let bones = 0
        window.r.scene.traverse((o) => { if (o.isSkinnedMesh && o.skeleton.boneTexture) bones++ })
        return {
          bones,
          total: window.uploads.length, distinct: set.size, atCompile: window.uploadsAtCompile,
          world: world.filter((t) => set.has(t)).length,
          sky: set.has(window.textures.sky) ? 1 : 0,
          figure: figure.filter((t) => set.has(t)).length,
          contact: window.uploads.filter((t) => t.isDataTexture && t.format === window.THREE.RedFormat && !t.generateMipmaps).length,
          atlas: window.uploads.filter((t) => t.isCanvasTexture).length,
          before, after: window.r.three.info.memory.textures,
        }
      })()`)
      expect(errors).toEqual([])
      expect(r.world, 'the 27 world files').toBe(27)
      expect(r.figure, 'the 9 figure textures (the plate normal map and the two gun metal maps of BL-197 are among the 27; the two wood maps of BL-124)').toBe(9)
      expect(r.sky, 'the sky picture (BL-108)').toBe(1)
      expect(r.contact, 'the contact grid').toBe(1)
      expect(r.atlas, 'the decal atlas of BL-111, the effects atlas of BL-113 and the fuse number sheet of BL-55 rule 11, drawn in code').toBe(3)
      expect(r.distinct, 'distinct textures: 27 + the sky + the contact grid + the decal atlas + 4 + 2 wood + the effects atlas + the blob shadow + the fuse number sheet (27 pictures, ONE texture)').toBe(39)
      expect(r.total, 'each uploaded once').toBe(39)
      expect(r.atCompile, 'all of them before the first compile').toBe(39)
      // BL-137: three makes a tiny data texture (the bone matrices, 8 x 4 floats) for each skinned figure body when it is first drawn: no file or generated picture is uploaded, only these
      expect(r.after - r.bones, 'the first live frames upload no new texture but the bone texture of each skinned figure').toBe(r.before)
    })
  }, 180_000)

  /** A small map with one concrete wall 5.5 m in front of the player's spawn, drawn by the game's own `createRenderer`; `window.patch()` is the luminance and the pixels of the 64 x 64 centre of the frame. */
  const WALL_PAGE = (textures: boolean): string => `<!doctype html><meta charset="utf-8">${IMPORTMAP}<body style="margin:0"><script type="module">
import * as THREE from 'three'
import { createRenderer } from 'https://breach.local/src/render/renderer'
import { loadWorldTextures } from 'https://breach.local/src/render/world'
import { createState } from 'https://breach.local/src/sim/state'
import { DEFAULT_SETTINGS } from 'https://breach.local/src/settings'
const map = {
  id: 'wall', bounds: { min: [0, 0, 0], max: [100, 20, 100] }, materials: ['concrete'],
  boxes: [{ material: 'concrete', min: [44, 0, 44], max: [56, 6, 44.5] }],
  spawns: [{ team: 'A', pos: [50, 0, 50], yaw: 0 }, { team: 'B', pos: [50, 0, 10], yaw: Math.PI }],
  waypoints: [], edges: [], coverPoints: [], capturePoints: [],
}
window.THREE = THREE
window.uploads = []
const wrap = { initTexture: (fn) => function (t) { window.uploads.push(t); return fn.call(this, t) } }
Object.defineProperty(THREE.WebGLRenderer.prototype, 'initTexture', { configurable: true, set(fn) { Object.defineProperty(this, 'initTexture', { value: wrap.initTexture(fn), writable: true, configurable: true }) } })
window.state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
window.textures = ${textures ? 'await loadWorldTextures()' : 'null'}
window.r = createRenderer(document.body, map, DEFAULT_SETTINGS, window.textures)
window.frame = () => window.r.render(window.state, [], 1 / 60)
window.patch = () => {
  window.frame()
  const gl = window.r.three.getContext()
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
  const a = new Uint8Array(64 * 64 * 4)
  gl.readPixels((w >> 1) - 32, (h >> 1) - 32, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, a)
  const px = []
  for (let i = 0; i < a.length; i += 4) px.push(a[i], a[i + 1], a[i + 2])
  const l = []
  for (let i = 0; i < px.length; i += 3) l.push(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])
  // fine detail: how far a pixel is from the mean of its four neighbours (the grain of a photo texture; the mottle of the plain look is smooth)
  let hf = 0
  for (let y = 1; y < 63; y++) for (let x = 1; x < 63; x++) hf += Math.abs(l[y * 64 + x] - (l[y * 64 + x - 1] + l[y * 64 + x + 1] + l[y * 64 + x - 64] + l[y * 64 + x + 64]) / 4)
  return { px, hf: hf / (62 * 62) }
}
window.ready = true
</script>`

  it('after the WebGL context is lost and restored with the textures, the 16 textures are uploaded again before the next live frame, no program compiles in play, and a mid-wall pixel is still textured (not the flat palette colour)', async () => {
    // the flat palette colour is BL-102's look: the same wall drawn with no textures, in a page of its own, is the control
    let plainHf = 0
    await inBrowser(WALL_PAGE(false), async (page) => {
      plainHf = (await run<{ hf: number }>(page, 'window.patch()')).hf
    })
    await inBrowser(WALL_PAGE(true), async (page, errors) => {
      const r = await run<{ before: { px: number[]; hf: number }; uploadsBefore: number; uploadsAfterRestore: number; distinctAfter: number; programsAfterRestore: number; programsAfterPlay: number; after: { px: number[]; hf: number } }>(page, `(async () => {
        const three = window.r.three
        const before = window.patch()
        const uploadsBefore = window.uploads.length
        const lose = three.getContext().getExtension('WEBGL_lose_context')
        return new Promise((resolve) => {
          window.r.canvas.addEventListener('webglcontextrestored', () => setTimeout(() => {
            // before any live frame: the restore handler uploaded the textures again, and ran the precompile
            const uploadsAfterRestore = window.uploads.length
            const distinctAfter = new Set(window.uploads.slice(uploadsBefore)).size
            const programsAfterRestore = three.info.programs.length
            const after = window.patch()
            for (let i = 0; i < 3; i++) window.frame()
            resolve({ before, uploadsBefore, uploadsAfterRestore, distinctAfter, programsAfterRestore, programsAfterPlay: three.info.programs.length, after })
          }, 0), { once: true })
          lose.loseContext()
          setTimeout(() => lose.restoreContext(), 50)
        })
      })()`)
      console.log(`wall centre patch, fine detail: textured ${r.before.hf.toFixed(2)} before, ${r.after.hf.toFixed(2)} after the restore; plain ${plainHf.toFixed(2)}`)
      expect(r.uploadsBefore, 'the 27 maps, the sky, the contact grid, the effects atlas, the blob shadow and the fuse number sheet at set-up (a test map has no decals)').toBe(32)
      expect(r.uploadsAfterRestore - r.uploadsBefore, 'uploaded again by the restore handler').toBe(32)
      expect(r.distinctAfter, 'all 32 distinct').toBe(32)
      expect(r.programsAfterPlay, 'no program compiled in play after the restore').toBe(r.programsAfterRestore)
      expect(r.before.hf, 'the wall is textured: far more fine detail than the flat palette colour').toBeGreaterThan(plainHf * 2)
      expect(r.after.hf, 'still textured after the restore').toBeGreaterThan(plainHf * 2)
      expect(maxDiff(r.before.px, r.after.px), 'the same picture after the restore').toBeLessThanOrEqual(2)
      expect(errors.filter((e) => !/context/i.test(e))).toEqual([])
    })
  }, 300_000)

  it('a page whose texture files all fail to load starts, draws today\'s look (tally 45 / 53 with the effects on, 108 / 140 with 8 meshes a figure), logs one console.warn per loader (three when both loaders run, as main.ts runs them: the world textures, the five figure maps and the AK-47 wood pair, BL-124) and no page error', async () => {
    // both loaders run, as main.ts runs them: one warning each, and the figure loader warns once for the five maps and once for the optional wood pair
    for (const [mapId, tally] of [['saltworks', 108 + 3 - 11 * 6], ['longshore', 140 + 3 - 15 * 6]] as const) { // + 3: the first-person gun is 6 meshes, not 3 (BL-155); meshes drawn with the effects on: 1 hole mesh in place of 64, the blob shadow, the new effects; a figure is 2 draw objects, not 8 (BL-137)
      await inBrowser(rendererPage(mapId, 'load', 'load'), async (page, errors, warnings) => {
        const r = await run<{ textures: unknown; detail: unknown; meshes: number; trim: boolean; ground: string }>(page, `(() => {
          const events = Array.from({ length: 74 }, () => ({ type: 'hit', tick: 0, pos: [1, 1, 1], normal: [0, 1, 0] }))
          window.frame(events)
          let meshes = 0
          window.r.scene.traverseVisible((o) => { if (o.isMesh) meshes++ })
          return { textures: window.textures, detail: window.detail, meshes, trim: window.r.scene.children.some((o) => o.userData.trim), ground: window.r.scene.children.find((o) => o.userData.ground).geometry.type }
        })()`)
        expect(r.textures, mapId).toBeNull()
        expect(r.detail, `${mapId} no figure set`).toBeNull()
        expect(r.meshes, `${mapId} tally`).toBe(tally)
        expect(r.trim, 'no trim mesh').toBe(false)
        expect(r.ground, 'a plain ground plane').toBe('PlaneGeometry')
        expect(warnings.filter((w) => /world textures/.test(w)), `${mapId} one console.warn from the world loader`).toHaveLength(1)
        expect(warnings.filter((w) => /figure detail textures/.test(w)), `${mapId} one console.warn from the figure loader`).toHaveLength(1)
        expect(warnings.filter((w) => /wood textures/.test(w)), `${mapId} one console.warn from the wood pair loader`).toHaveLength(1)
        expect(warnings.filter((w) => /gun metal textures/.test(w)), `${mapId} one console.warn from the gun metal loader`).toHaveLength(1)
        expect(warnings.filter((w) => !/GL Driver Message/.test(w)), `${mapId} four console.warn in all`).toHaveLength(4)
        // the aborted requests are logged by the browser as failed resources; nothing else is an error
        expect(errors.filter((e) => !/Failed to load resource/.test(e)), mapId).toEqual([])
      }, { abortTextures: true })
    }
  }, 300_000)
})

describe('the photographed sky in a headless browser (BL-108)', () => {
  it('with the HDR loaded the pixel at elevation 0 degrees (camera pitch 0, a frame of the dome alone with no map, apron or sea) equals the fog colour within 2 % per channel (tolerance proposed, the pattern of BL-106\'s 2 % lines), and the sky above 30 degrees is not a vertical gradient: 16 columns of 1 pixel differ by more than 3 % in luminance somewhere', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      const r = await run<{ horizon: number[]; sky: number[][]; hasSky: boolean }>(page, `(() => {
        // no boxes, so no backdrop (the map is not one of the two) and no walls: the ground ends 15 m away, 6 degrees under the horizon
        const map = window.mkMap([], [30, 12, 30])
        // an odd height puts the middle of the centre row on the horizon: pitch 0, elevation 0
        window.shoot({ map, w: 512, h: 511, fov: 70, pos: [15, 1.65, 15], target: [16, 1.65, 15] })
        const horizon = window.read(256, 255, 1, 1)
        // 16 pixels at one elevation, 45 degrees, all the way round: the camera turns about the vertical axis, so the middle pixel stays on one circle of the sky
        const sky = Array.from({ length: 16 }, (_, i) => {
          const az = (i / 16) * 2 * Math.PI
          window.shoot({ map, w: 64, h: 65, fov: 20, pos: [15, 1.65, 15], target: [15 + Math.cos(az), 1.65 + 1, 15 + Math.sin(az)] })
          return window.read(32, 32, 1, 1)
        })
        return { horizon, sky, hasSky: !!window.textures.sky }
      })()`)
      expect(errors).toEqual([])
      expect(r.hasSky, 'the loader handed over the HDR').toBe(true)
      const fog = [(LOOK.world.fog.color >> 16) & 255, (LOOK.world.fog.color >> 8) & 255, LOOK.world.fog.color & 255]
      console.log(`horizon pixel ${r.horizon} against the fog colour ${fog}; luminance of 16 sky columns at 45 degrees: ${r.sky.map((p) => lum(p).toFixed(0))}`)
      r.horizon.forEach((v, k) => expect(Math.abs(v - fog[k]!) / 255, `horizon ${'rgb'[k]}: ${v} against ${fog[k]}`).toBeLessThanOrEqual(0.02))
      const l = r.sky.map(lum)
      expect((Math.max(...l) - Math.min(...l)) / Math.max(...l), 'the sky is not one vertical gradient: its luminance changes along the row').toBeGreaterThan(0.03)
    })
  }, 180_000)

  it('the figure environment is baked from the sky shader: renderer.info.render.calls is unchanged after the bake and scene.environment is null', async () => {
    await inBrowser(rendererPage('saltworks', 'load'), async (page, errors) => {
      const r = await run<{ before: number; after: number; env: unknown; baked: string[]; maps: number }>(page, `(async () => {
        const { figureEnvironment } = await import('https://breach.local/src/render/surface')
        const three = window.r.three
        window.frame()
        const before = three.info.render.calls
        // watch what the bake draws: the shader of its one mesh
        const baked = []
        const original = window.THREE.PMREMGenerator.prototype.fromScene
        window.THREE.PMREMGenerator.prototype.fromScene = function (scene, ...a) { baked.push(scene.children.map((o) => o.material.fragmentShader).join('')); return original.call(this, scene, ...a) }
        const fresh = figureEnvironment(three, true, window.textures.sky)
        window.THREE.PMREMGenerator.prototype.fromScene = original
        window.frame()
        const maps = new Set()
        window.r.scene.traverse((o) => { if (o.isMesh && o.material.envMap) maps.add(o.material.envMap) })
        return { before, after: three.info.render.calls, env: window.r.scene.environment, baked: baked.map((s) => (s.includes('tSky') ? 'sky' : 'gradient')), maps: maps.size, fresh: !!fresh }
      })()`)
      expect(errors).toEqual([])
      expect(r.baked, 'the bake draws the sky shader').toEqual(['sky'])
      expect(r.after, 'a frame after the bake draws as many calls as before it').toBe(r.before)
      expect(r.env, 'scene.environment stays null for the world').toBeNull()
    })
  }, 180_000)
})

describe('figure detail in a headless browser (BL-107)', () => {
  it('after the WebGL context is lost and restored, the seven figure textures (the five maps and the AK-47 wood pair, BL-124) are uploaded again before the next live frame: renderer.initTexture, wrapped by the test, is called once for each of the seven detail textures between webglcontextrestored and the next frame, and no program compiles in play', async () => {
    await inBrowser(rendererPage('saltworks', 'load', 'load'), async (page, errors) => {
      const r = await run<{ counts: number[]; programsAfterRestore: number; programsAfterPlay: number; laterUploads: number }>(page, `(async () => {
        const three = window.r.three
        window.frame()
        const detail = Object.values(window.detail)
        const lose = three.getContext().getExtension('WEBGL_lose_context')
        const start = window.uploads.length
        return new Promise((resolve) => {
          window.r.canvas.addEventListener('webglcontextrestored', () => setTimeout(() => {
            // before any live frame: the restore handler uploaded the textures again and ran the precompile
            const slice = window.uploads.slice(start)
            const counts = detail.map((t) => slice.filter((u) => u === t).length)
            const programsAfterRestore = three.info.programs.length
            for (let i = 0; i < 3; i++) window.frame()
            resolve({ counts, programsAfterRestore, programsAfterPlay: three.info.programs.length, laterUploads: window.uploads.length - start - slice.length })
          }, 0), { once: true })
          lose.loseContext()
          setTimeout(() => lose.restoreContext(), 50)
        })
      })()`)
      expect(r.counts, 'each of the nine detail textures uploaded once by the restore handler').toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
      expect(r.laterUploads, 'the live frames upload nothing').toBe(0)
      expect(r.programsAfterPlay, 'no program compiled in play after the restore').toBe(r.programsAfterRestore)
      expect(errors.filter((e) => !/context/i.test(e))).toEqual([])
    })
  }, 300_000)

  it('with the textures blocked the game starts and a figure is drawn', async () => {
    await inBrowser(rendererPage('saltworks', 'none', 'load'), async (page, errors, warnings) => {
      const r = await run<{ detail: unknown; figures: number; calls: number; uDetail: number[] }>(page, `(() => {
        window.state.bots.forEach((b, i) => { if (i === 0) b.pos = [window.state.player.pos[0] + 3, window.state.player.pos[1], window.state.player.pos[2]] })
        for (let i = 0; i < 3; i++) window.frame()
        const mats = new Set()
        let figures = 0
        window.r.scene.traverseVisible((o) => { if (o.isMesh && o.name === 'figureBody') { figures++; mats.add(o.material) } })
        return { detail: window.detail, figures, calls: window.r.three.info.render.calls, uDetail: [...mats].map((m) => m.userData.uDetail.value) }
      })()`)
      expect(r.detail, 'no figure set').toBeNull()
      expect(r.figures, 'figures are drawn').toBeGreaterThan(0)
      expect(r.calls).toBeGreaterThan(0)
      expect(r.uDetail.every((v) => v === 0), 'uDetail 0 with a null set').toBe(true)
      expect(warnings.filter((w) => /figure detail textures/.test(w)), 'one console.warn from the figure loader').toHaveLength(1)
      expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([])
    }, { abortTextures: true })
  }, 180_000)

  // One near figure drawn twice (the views with the detail set, and the views without), lit by a sun: the pixels around a part differ where the bumps are.
  const DETAIL_PAGE = `<!doctype html><meta charset="utf-8">${IMPORTMAP}<canvas id="c"></canvas><script type="module">
import * as THREE from 'three'
import { createActorViews } from 'https://breach.local/src/render/actors'
import { TEAM_TOKENS } from 'https://breach.local/src/render/actors'
import { partOf } from 'https://breach.local/src/render/testing/parts'
import { loadFigureDetail } from 'https://breach.local/src/render/world'
import { validateMap } from 'https://breach.local/src/map/map'
import { createBotBrains, spawnBots } from 'https://breach.local/src/sim/bots'
import { createState } from 'https://breach.local/src/sim/state'
const detail = await loadFigureDetail()
if (!detail) throw new Error('the figure files did not load')
const map = validateMap(await (await fetch('https://breach.local/maps/saltworks.json')).json())
const state = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
spawnBots(state, createBotBrains(1), map)
state.tick = 200
const bot = state.bots.find((b) => b.team === 'B')
state.bots.filter((b) => b !== bot).forEach((b) => { b.pos = [900, 0, 900] })
bot.pos = [10, 0, 10]
bot.yaw = 0
bot.weapon = 'kestrel'
state.player.pos = [12, 0, 10]
const withSet = createActorViews(null, detail)
const without = createActorViews(null, null)
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(512, 512, false)
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x808080)
scene.add(new THREE.AmbientLight(0xffffff, 0.6))
const sun = new THREE.DirectionalLight(0xffffff, 2.2)
sun.position.set(3, 5, 4)
scene.add(sun, withSet.group, without.group)
withSet.update(state)
without.update(state)
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100)
const gl = renderer.getContext()
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const ray = new THREE.Raycaster()
const root = (views) => views.group.children.find((r) => r.userData.actorId === bot.id)
root(withSet).updateMatrixWorld(true)
const colourIs = (g, i, hex) => { const c = new THREE.Color(hex); const a = g.getAttribute('color'); return Math.abs(a.getX(i) - c.r) < 1e-4 && Math.abs(a.getY(i) - c.g) < 1e-4 && Math.abs(a.getZ(i) - c.b) < 1e-4 }
/** The visible vertices (first hit of the ray from the camera) of the part that pass \`pick\`, as the median world point. */
function spot(name, pick) {
  const mesh = partOf(root(withSet), name) // the part cut out of the merged body (BL-137), in its own coordinates
  const g = mesh.geometry
  const p = g.getAttribute('position')
  const mk = g.getAttribute('mk')
  const seen = []
  const targets = root(withSet).children.length ? [root(withSet)] : []
  for (let i = 0; i < p.count; i++) {
    if (!pick(g, i, mk.getX(i), V(p.getX(i), p.getY(i), p.getZ(i)))) continue
    const w = V(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(mesh.matrixWorld)
    ray.set(camera.position, w.clone().sub(camera.position).normalize())
    const hit = ray.intersectObjects(targets, true)[0]
    if (hit && hit.distance >= w.distanceTo(camera.position) - 0.004) seen.push(w)
  }
  if (!seen.length) return null
  const med = (k) => seen.map((v) => v[k]).sort((a, b) => a - b)[seen.length >> 1]
  return V(med('x'), med('y'), med('z'))
}
const patch = (w) => {
  const v = w.clone().project(camera)
  const px = Math.round((v.x * 0.5 + 0.5) * 512), py = Math.round((v.y * 0.5 + 0.5) * 512)
  const a = new Uint8Array(32 * 32 * 4)
  gl.readPixels(px - 16, py - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, a)
  return a
}
const meanAbs = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) for (let k = 0; k < 3; k++) s += Math.abs(a[i + k] - b[i + k]); return s / (a.length / 4 * 3) }
/** One shot from \`eye\` at \`look\`; the patch differences (mean absolute 8-bit values) of the named spots between the two sets. */
window.shot = (eye, look, spots) => {
  camera.position.set(...eye)
  camera.lookAt(...look)
  camera.updateMatrixWorld(true)
  const found = Object.fromEntries(Object.entries(spots).map(([k, [name, pick]]) => [k, spot(name, pick)]))
  const out = {}
  const draw = (views) => { withSet.group.visible = views === withSet; without.group.visible = views === without; renderer.render(scene, camera) }
  for (const [k, w] of Object.entries(found)) {
    if (!w) { out[k] = null; continue }
    draw(withSet); const a = patch(w)
    draw(without); const b = patch(w)
    out[k] = meanAbs(a, b)
  }
  return out
}
window.TEAM = TEAM_TOKENS
window.colourIs = colourIs
window.ready = true
</script>`

  it('a near figure drawn with the textures and the same figure with null detail differ in the pixels of the sleeve, the glove and the stock (mean absolute difference above 0 in each of three 32 x 32 patches) and have the same pixels in the team-mark patches within 2 / 255', async () => {
    await inBrowser(DETAIL_PAGE, async (page, errors) => {
      // the figure faces -z; its right side (the player's right hand, the stock in the right shoulder) is at +x. Seen from the right and a little in front, then from the front for the chest patch.
      const right = (await page.evaluate(`window.shot([11.6, 1.45, 9.4], [10.1, 1.3, 9.85], {
        sleeve: ['armR', (g, i, mk) => mk === 0],
        glove: ['armR', (g, i, mk) => mk === 8],
        stock: ['gun', (g, i, mk, v) => v.z > -0.14 && colourIs(g, i, 0x3b3f3c)],
        armband: ['armR', (g, i, mk) => mk === 1 && colourIs(g, i, window.TEAM.B)],
      })`)) as Record<string, number | null>
      const front = (await page.evaluate(`window.shot([10, 1.4, 8.6], [10, 1.3, 10], {
        chest: ['body', (g, i, mk, v) => mk === 1 && colourIs(g, i, window.TEAM.B) && v.z < 0],
      })`)) as Record<string, number | null>
      expect(errors).toEqual([])
      console.log('detail patch differences (8-bit mean abs)', JSON.stringify({ ...right, ...front }))
      for (const k of ['sleeve', 'glove', 'stock']) {
        expect(right[k], `${k} patch is seen`).not.toBeNull()
        expect(right[k]!, `${k} patch differs with the bumps`).toBeGreaterThan(0)
      }
      for (const [k, v] of [['armband', right.armband], ['chest patch', front.chest]] as const) {
        expect(v, `${k} patch is seen`).not.toBeNull()
        expect(v!, `${k} keeps its colour within 2 / 255`).toBeLessThanOrEqual(2)
      }
    })
  }, 300_000)
})

describe('building detail in a headless browser (BL-106)', () => {
  it('no fake seam lines: two concrete boxes of one size side by side, and two stacked, seen face-on in the sun, show on the line of the join a colour equal to the face centre within 2 % in every channel, while a free edge shows at least 5 % wear', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      // The face colour is the pixel of the same view drawn as one big box (the texture is a function of the world position, so the same
      // pixel is the same texel): a join that draws a wear line differs from it, a flush join does not.
      const r = await run<Record<string, number[][]>>(page, `(() => {
        const box = (min, max) => ({ material: 'concrete', min, max })
        const view = (target) => ({ w: 512, h: 512, fov: 30, pos: [target[0], target[1], 30], target, white: true })
        const around = (p) => [Math.floor(p[0]) - 2, Math.floor(p[1]) - 2]
        const out = {}
        // side by side: two 4 x 4 m faces, join at x = 4
        let o = view([4, 2, 10.5])
        window.shoot({ ...o, map: window.mkMap([box([0, 0, 10], [4, 4, 10.5]), box([4, 0, 10], [8, 4, 10.5])]) })
        const joinPx = window.projectF([4, 2, 10.5])
        out.sideJoin = [window.read(...around(joinPx), 5, 5)]
        const edgePx = window.projectF([0.02, 2, 10.5])
        out.sideEdge = [window.read(Math.floor(edgePx[0]), Math.floor(edgePx[1]), 2, 1)]
        window.shoot({ ...o, map: window.mkMap([box([0, 0, 10], [8, 4, 10.5])]) })
        out.sideFace = [window.read(...around(joinPx), 5, 5)]
        window.shoot({ ...o, map: window.mkMap([box([-8, 0, 10], [16, 4, 10.5])]) })
        out.sideEdgeFace = [window.read(Math.floor(edgePx[0]), Math.floor(edgePx[1]), 2, 1)]
        // stacked: two 4 x 4 m faces, join at y = 4
        o = view([2, 4, 10.5])
        window.shoot({ ...o, map: window.mkMap([box([0, 0, 10], [4, 4, 10.5]), box([0, 4, 10], [4, 8, 10.5])]) })
        const stackPx = window.projectF([2, 4, 10.5])
        out.stackJoin = [window.read(...around(stackPx), 5, 5)]
        window.shoot({ ...o, map: window.mkMap([box([0, 0, 10], [4, 8, 10.5])]) })
        out.stackFace = [window.read(...around(stackPx), 5, 5)]
        return out
      })()`)
      expect(errors).toEqual([])
      const rel = (a: number[], b: number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!) / Math.max(b[i]!, 1)))
      expect(rel(r.sideJoin![0]!, r.sideFace![0]!), 'side by side: the join shows the face colour').toBeLessThanOrEqual(0.02)
      expect(rel(r.stackJoin![0]!, r.stackFace![0]!), 'stacked: the join shows the face colour').toBeLessThanOrEqual(0.02)
      expect(rel(r.sideEdge![0]!, r.sideEdgeFace![0]!), 'a free edge shows wear').toBeGreaterThanOrEqual(0.05)
    })
  }, 180_000)

  it('ground contact shade: on the one-wall fixture of the contact-grid test (a map with bounds (0, 0, 0) to (30, 10, 30) and one concrete box min (10, 0, 10), max (16, 3, 10.3)), the ground pixel at the world point (13, 0, 10.35), 0.05 m from the wall foot on the sunny side, is darker than the ground pixel at (13, 0, 13.3), 3 m from the wall, by at least 20 % in luminance', async () => {
    await inBrowser(worldPage(), async (page, errors) => {
      const r = await run<{ near: number[]; far: number[]; nearPx: number[]; farPx: number[] }>(page, `(() => {
        window.shoot({ map: window.mkMap([{ material: 'concrete', min: [10, 0, 10], max: [16, 3, 10.3] }], [30, 10, 30]), w: 640, h: 360, fov: 60, pos: [13, 9, 11.9], target: [13, 0, 11.9] })
        const nearPx = window.project([13, 0, 10.35])
        const farPx = window.project([13, 0, 13.3])
        return { nearPx, farPx, near: window.read(nearPx[0], nearPx[1]), far: window.read(farPx[0], farPx[1]) }
      })()`)
      expect(errors).toEqual([])
      const [near, far] = [lum(r.near), lum(r.far)]
      console.log(`ground contact shade: ${near.toFixed(1)} at 0.05 m (pixel ${r.nearPx}) against ${far.toFixed(1)} at 3 m (pixel ${r.farPx}): ${((1 - near / far) * 100).toFixed(0)} % darker`)
      expect(near, 'darker near the wall foot').toBeLessThanOrEqual(far * 0.8)
    })
  }, 180_000)

  it('a window with its frame and sill and a doorway are drawn: the pixel in the middle of a doorway shows the view through it (no trim colour) and the pixel on a frame bar shows the frame colour', async () => {
    // Longshore: the first doorway and the first window with a clear view from 3 m in front of it. A picture with the trim mesh hidden is the control:
    // where the trim lies the picture changes (a darker band, the frame colour is 31 to 48 % darker than the concrete wall behind it), where it
    // must not lie (the middle of the doorway, the glass) it is the same.
    const solid = longshore.boxes.filter((b) => b.material !== 'glass')
    const clear = (a: [number, number, number], b: [number, number, number]): boolean => segmentClear(solid, a, b, 'solid')
    type Shot = { pos: [number, number, number]; target: [number, number, number]; open: [number, number, number]; bar: [number, number, number] }
    const shots = (): { door: Shot; window: Shot } => {
      let door: Shot | undefined
      for (const bd of longshore.buildings!) {
        for (const d of bd.doorways) {
          const alongX = d.z1 - d.z0 < d.x1 - d.x0
          const [cx, cz] = [(d.x0 + d.x1) / 2, (d.z0 + d.z1) / 2]
          for (const s of [-1, 1]) {
            const face = alongX ? (s < 0 ? d.z0 - 0.03 : d.z1 + 0.03) : (s < 0 ? d.x0 - 0.03 : d.x1 + 0.03)
            // a side bar's front face, at the height of the opening's middle; the camera 3 m out on the same side
            const bar: [number, number, number] = alongX ? [d.x0 - 0.035, 1.2, face] : [face, 1.2, d.z0 - 0.035]
            const pos: [number, number, number] = alongX ? [cx, 1.2, face + s * 3] : [face + s * 3, 1.2, cz]
            const open: [number, number, number] = [cx, 1.2, cz]
            const near = (p: [number, number, number]): [number, number, number] => [p[0] + (pos[0] - p[0]) * 1e-3, p[1], p[2] + (pos[2] - p[2]) * 1e-3]
            if (!door && clear(pos, open) && clear(pos, near(bar))) door = { pos, target: open, open, bar }
          }
        }
      }
      let win: Shot | undefined
      for (const g of longshore.boxes.filter((b) => b.material === 'glass')) {
        const [dx, dz] = [g.max[0] - g.min[0], g.max[2] - g.min[2]]
        if (Math.min(dx, dz) > 0.5) continue
        const alongX = dz < dx
        const [cx, cy, cz] = [(g.min[0] + g.max[0]) / 2, (g.min[1] + g.max[1]) / 2, (g.min[2] + g.max[2]) / 2]
        for (const s of [-1, 1]) {
          // the sill: 0.07 tall under the opening, 0.05 proud; look at its front face
          const sill: [number, number, number] = alongX ? [cx, g.min[1] - 0.035, (s < 0 ? g.min[2] : g.max[2]) + s * 0.05] : [(s < 0 ? g.min[0] : g.max[0]) + s * 0.05, g.min[1] - 0.035, cz]
          const pos: [number, number, number] = alongX ? [cx, cy, sill[2] + s * 3] : [sill[0] + s * 3, cy, cz]
          const near = (p: [number, number, number]): [number, number, number] => [p[0] + (pos[0] - p[0]) * 1e-3, p[1] + (pos[1] - p[1]) * 1e-3, p[2] + (pos[2] - p[2]) * 1e-3]
          if (!win && clear(pos, [cx, cy, cz]) && clear(pos, near(sill))) win = { pos, target: [cx, cy, cz], open: [cx, cy, cz], bar: sill }
        }
      }
      if (!door || !win) throw new Error('no doorway or window with a clear view')
      return { door, window: win }
    }
    const { door, window: win } = shots()
    const page = `import { validateMap } from 'https://breach.local/src/map/map'
window.longshore = validateMap(await (await fetch('https://breach.local/maps/longshore.json')).json())`
    await inBrowser(worldPage(page), async (p, errors) => {
      for (const [name, s] of [['doorway', door], ['window', win]] as const) {
        const r = await run<{ on: { open: number[]; bar: number[] }; off: { open: number[]; bar: number[] } }>(p, `(() => {
          const s = ${JSON.stringify(s)}
          const o = { map: window.longshore, w: 512, h: 512, fov: 40, pos: s.pos, target: s.target }
          const at = (q) => { const px = window.project(q); return window.read(px[0], px[1]) }
          window.shoot(o)
          const on = { open: at(s.open), bar: at(s.bar) }
          window.shoot({ ...o, hideTrim: true })
          return { on, off: { open: at(s.open), bar: at(s.bar) } }
        })()`)
        console.log(`${name}: middle ${r.on.open} with the trims, ${r.off.open} without; frame bar ${r.on.bar} with, ${r.off.bar} without`)
        expect(maxDiff(r.on.open, r.off.open), `${name}: the middle shows the view through it, no trim colour`).toBeLessThanOrEqual(2)
        // the bar is not the wall it stands on: its colour is the frame colour (0xafa389 drawn) against the wall (the concrete 0xd8d0bf, darker than the bar of today's frame; since BL-110 the wall may be brick or yellow plaster, so the bar may be the lighter of the two)
        const ratio = lum(r.on.bar) / lum(r.off.bar)
        expect(ratio, `${name}: the frame bar is drawn in the frame colour (${r.on.bar} against ${r.off.bar})`).toBeGreaterThan(0.5)
        expect(ratio, `${name}: the frame bar is drawn in the frame colour (${r.on.bar} against ${r.off.bar})`).toBeLessThan(5)
        expect(Math.abs(ratio - 1), `${name}: the frame bar is not the wall colour`).toBeGreaterThan(0.08)
      }
      expect(errors).toEqual([])
    })
  }, 300_000)
})

// Three choices of the builder that the spec did not foresee, each measured: (1) the baseline frame carries the SAME hit with no zone, not no hit at all, because the
// figure flinches at any `hit` on it (actors.ts) and a flinch alone changes thousands of pixels at 0.5 m; (2) the first-person gun's corner of the box is left out, its
// breathing drift (G2) differs between two sequences with no hit; (3) the pool and the figure are let to settle with 4 frames of 0.5 s and 2 of 1/60 s, not 48 of 1/60 s
// (half the time in software GL). The control (two baselines against each other) reads 0 changed pixels with these.
describe('blood in a headless browser (BL-184)', () => {
  type Counts = Record<string, Record<number, number>>
  type Run = { dpr: number; innerH: number; bufH: number; control: number; counts: Counts; small40: number; before: number[]; after: number[]; ms: number }

  /** A spawn point and a yaw with 45 m of clear line at eye height on Ridgeline (the test fails with a message if none is found). */
  const spot = (): { feet: number[]; yaw: number } => {
    const solid = ridgeline.boxes.filter((b) => b.material !== 'glass')
    for (const sp of ridgeline.spawns) {
      for (let k = 0; k < 8; k++) {
        const yaw = (k * Math.PI) / 4
        const eye: [number, number, number] = [sp.pos[0], sp.pos[1] + BODY.eyeStand, sp.pos[2]]
        const end: [number, number, number] = [eye[0] - Math.sin(yaw) * 45, eye[1], eye[2] - Math.cos(yaw) * 45]
        if (segmentClear(solid, eye, end, 'solid')) return { feet: sp.pos, yaw }
      }
    }
    throw new Error('blood test: no spawn point of Ridgeline has 45 m of clear line at eye height')
  }

  /** The procedure of BL-184 on one page: per origin depth, a baseline with no hit event, the same frames with ONE hit on the first, the changed pixels of the 640 x 640 device-pixel box. */
  const run = async (viewport: { width: number; height: number }, deviceScaleFactor: number, where: { feet: number[]; yaw: number }): Promise<Run> => {
    let out: Run | undefined
    await inBrowser(
      rendererPage('ridgeline', 'none'),
      async (page, errors) => {
        const t0 = Date.now()
        out = (await page.evaluate(`(async () => {
          const P = ${JSON.stringify({ ...where, eye: BODY.eyeStand })}
          const { BLOOD } = await import('https://breach.local/src/render/fxflag')
          const s = window.state
          const gl = window.r.three.getContext()
          const dir = [-Math.sin(P.yaw), -Math.cos(P.yaw)]
          const p = s.player
          p.pos = [...P.feet]; p.vel = [0, 0, 0]; p.yaw = p.aimYaw = P.yaw; p.pitch = p.aimPitch = 0
          const bot = s.bots[0]
          const eyeY = P.feet[1] + P.eye
          const frames = (n) => { for (let i = 0; i < n; i++) window.frame() }
          const quiet = () => { for (let i = 0; i < 4; i++) window.r.render(s, [], 0.5); frames(2) } // 2 s pass: the pool empties, the flinch ends, the figure settles (the 48 frames of 1/60 s of the spec cost twice as much)
          const box = () => {
            const a = new Uint8Array(640 * 640 * 4)
            gl.readPixels((gl.drawingBufferWidth - 640) >> 1, (gl.drawingBufferHeight - 640) >> 1, 640, 640, gl.RGBA, gl.UNSIGNED_BYTE, a)
            return a
          }
          // the first-person gun sways with the time (G2: a slow breathing drift), so its corner of the box (the right 200 and the bottom 380 pixel rows; readPixels counts rows from the bottom) differs between two sequences with no hit at all and is left out
          const changed = (a, b) => {
            let n = 0
            for (let i = 0; i < a.length; i += 4) {
              const px = (i / 4) % 640, py = Math.floor(i / 4 / 640)
              if (px >= 440 && py <= 380) continue
              if (Math.abs(a[i] - b[i]) >= 16 || Math.abs(a[i + 1] - b[i + 1]) >= 16 || Math.abs(a[i + 2] - b[i + 2]) >= 16) n++
            }
            return n
          }
          // frames 1 .. max(idx) from now; the first frame carries a hit of the player on the bot: with hit a body hit (blood), without it the SAME hit with no zone, which
          // the figure answers with the same flinch (actors.ts) and the effects with nothing, so the figure's own reaction cancels in the difference; the box is read in the same task as the frame it follows
          const seq = (idx, hit) => {
            const o = {}
            for (let f = 1; f <= Math.max(...idx); f++) {
              const zone = hit ? { zone: 'body' } : {}
              window.frame(f === 1 ? [{ type: 'hit', tick: s.tick, actorId: p.id, targetId: bot.id, ...zone, damage: 20, weapon: 'kestrel', pos: hit ? [bot.pos[0], bot.pos[1] + 1.225, bot.pos[2]] : [...p.pos] }] : [])
              if (idx.includes(f)) o[f] = box()
            }
            return o
          }
          const place = (d) => { bot.pos = [P.feet[0] + dir[0] * (d + 0.25), eyeY - 1.225, P.feet[2] + dir[1] * (d + 0.25)]; quiet() } // the burst origin (0.25 m toward the player) is at depth d, at the eye's height; the pass lets the figure settle after the move
          const measure = (d, idx) => {
            place(d)
            const base = seq(idx, false)
            quiet() // the flinch ends
            const hit = seq(idx, true)
            const r = {}
            for (const f of idx) r[f] = changed(base[f], hit[f])
            quiet() // the pool empties
            return r
          }
          frames(8)
          const holes = window.r.scene.getObjectByName('holes')
          const stat = () => [holes.count, window.r.scene.children.length, window.r.three.info.programs.length]
          const before = stat()
          const counts = {}
          counts['0.25'] = measure(0.25, [1])
          counts['0.5'] = measure(0.5, [2])
          counts['1'] = measure(1, [2])
          counts['25'] = measure(25, [8])
          counts['40'] = measure(40, [8])
          // a control: two no-hit sequences against each other (what the method itself reads as changed)
          place(25)
          const c1 = seq([8], false)
          quiet()
          const c2 = seq([8], false)
          const control = changed(c1[8], c2[8])
          // the low end of the size range at 40 m: every droplet 0.22 (the 3 px floor)
          const keep = BLOOD.size
          let small40
          try {
            BLOOD.size = [0.22, 0.22]
            small40 = measure(40, [8])[8]
          } finally {
            BLOOD.size = keep
          }
          quiet()
          return { dpr: window.devicePixelRatio, innerH: window.innerHeight, bufH: gl.drawingBufferHeight, control, counts, small40, before, after: stat() }
        })()`)) as Run
        expect(errors).toEqual([])
        out!.ms = Date.now() - t0
      },
      { viewport, deviceScaleFactor },
    )
    return out!
  }

  it('blood is seen at 25 and 40 m in device pixels, is capped and faded near the camera, and leaves nothing behind (BL-184)', async () => {
    const where = spot()
    const one = await run({ width: 1920, height: 1080 }, 1, where)
    const two = await run({ width: 960, height: 540 }, 2, where)
    const n = (r: Run, d: string, f: number): number => r.counts[d]![f]!
    console.log(`blood pictures (changed pixels against the no-hit frame): DPR 1 ${JSON.stringify(one.counts)} low-end 40 m ${one.small40} control ${one.control} ${one.ms} ms; DPR 2 ${JSON.stringify(two.counts)} low-end 40 m ${two.small40} control ${two.control} ${two.ms} ms`)
    expect([one.dpr, one.bufH, two.dpr, two.bufH, two.innerH], 'the pages are 1080 device px high at ratios 1 and 2').toEqual([1, 1080, 2, 1080, 540])
    for (const r of [one, two]) {
      expect(r.control, `two sequences with no blood differ in no pixel (ratio ${r.dpr}): what the method reads as changed is blood`).toBe(0)
      expect(n(r, '0.25', 1), `origin 0.25 m, frame 1: the near fade hides it (ratio ${r.dpr})`).toBe(0)
      for (const d of ['0.5', '1']) expect(n(r, d, 2), `${d} m is capped (ratio ${r.dpr})`).toBeLessThanOrEqual(18 * 15 ** 2 + 41 ** 2)
      expect(n(r, '1', 2), `1 m shows something (ratio ${r.dpr})`).toBeGreaterThanOrEqual(1)
      for (const d of [25, 40]) expect(n(r, String(d), 8), `${d} m (ratio ${r.dpr})`).toBeGreaterThanOrEqual(0.5 * bloodArea(18, d, 1080, false))
      expect(r.small40, `40 m at the low end of the size (ratio ${r.dpr})`).toBeGreaterThanOrEqual(0.5 * bloodArea(18, 40, 1080, false, 0.22))
      expect(r.after, `nothing is left behind (holes, scene children, programs; ratio ${r.dpr})`).toEqual(r.before)
    }
    for (const [d, f] of [['1', 2], ['25', 8], ['40', 8]] as const) {
      const [a, b] = [n(one, d, f), n(two, d, f)]
      expect(Math.abs(a - b) / Math.max(a, b), `the two ratios agree at ${d} m (${a} against ${b})`).toBeLessThanOrEqual(0.15)
    }
  }, 300_000)
})

describe('the first-person gun look in a headless browser (BL-196, BL-197)', () => {
  it("the first-person Kestrel pixels change when uGun is set and a third-person soldier's gun pixels do not, and no program is compiled for either", async () => {
    await inBrowser(rendererPage('saltworks', 'none', 'load'), async (page, errors) => {
      const r = (await page.evaluate(`(() => {
        const s = window.state
        s.player.weapon = 'kestrel'
        const [x, y, z] = s.player.pos
        s.bots[0].pos = [x - Math.sin(s.player.yaw) * 4, y, z - Math.cos(s.player.yaw) * 4] // a soldier with his gun straight ahead
        for (let i = 0; i < 4; i++) window.frame()
        const gl = window.r.three.getContext()
        let gun = null
        window.r.scene.traverse((o) => { if (o.name === 'gun' && o.parent.getObjectByName('hands')) gun ??= o }) // the first-person mesh by its parent (the one with the hands): a soldier has a mesh named gun too
        const uGun = gun.material.userData.uGun
        const shot = () => { window.r.render(window.state, [], 0); const a = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4); gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, a); return a }
        const differ = () => { uGun.value = 1; const a = shot(); uGun.value = 0; const b = shot(); uGun.value = 1; let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n }
        const programs = window.r.three.info.programs.length
        const withGun = differ()
        gun.parent.children.forEach((m) => m.layers.set(1)) // the view gun is not drawn: what is left of the picture has no first-person gun
        const viewToggle = differ()
        const others = []
        window.r.scene.traverse((o) => { const u = o.material?.userData.uGun; if (u && u !== uGun) others.push(u) })
        const was = others.map((u) => u.value)
        const drawn = (v) => { others.forEach((u, i) => { u.value = v ?? was[i] }); return shot() }
        const count = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n }
        const off = drawn(0)
        const soldiers = count(drawn(), off) // as the game set them against forced off: a soldier drawn with the gun look differs
        const inSight = count(drawn(1), off)
        drawn()
        return { withGun, viewToggle, soldiers, inSight, before: programs, after: window.r.three.info.programs.length }
      })()`)) as { withGun: number; viewToggle: number; soldiers: number; inSight: number; before: number; after: number }
      expect(errors).toEqual([])
      expect(r.withGun, 'gun pixels change with uGun').toBeGreaterThan(1000)
      expect(r.viewToggle, "the view gun's uGun changes no other pixel").toBe(0)
      expect(r.inSight, 'the soldier is in sight: the gun look on him would change pixels').toBeGreaterThan(100)
      expect(r.soldiers, 'no soldier pixel carries the gun look').toBe(0)
      expect(r.after, 'no program compiled').toBe(r.before)
    }, { viewport: { width: 1280, height: 720 } }) // the gun sits in the lower right: a wide page shows it
  }, 180_000)
})
