// Boot only: wires the pieces together. The logic lives in game.ts, ui/overlays.ts, input.ts and the sim.
import { installDebug } from './debug'
import { createEconomy, memoryStorage, parseEconomyParam, parseMoneyParam, saveEconomy } from './economy'
import { createAudio, leadIn } from './audio'
import { createGame, leaveMatch, runFrame, takeEvents } from './game'
import { attachInput, attachScoreboardKey, lockPointer, onGesture } from './input'
import { frameMicros } from './loop'
import { MAPS, parseMapParam } from './map'
import { forwardBounces } from './render/casing'
import { createRenderer } from './render/renderer'
import { loadFigureDetail, loadWorldTextures } from './render/world'
import { createBuyPanel } from './ui/buy'
import { createHud } from './ui/hud'
import { createUi } from './ui/overlays'

const map = MAPS[parseMapParam(location.search)]
const game = createGame(map)
// BL-190 rule 9: reading window.localStorage can throw (blocked site data): then the session lives in memory and the page still boots.
let storage: Parameters<typeof createEconomy>[0]
try {
  storage = window.localStorage
} catch {
  storage = memoryStorage()
}
// BL-193 rule 9: the session is set BEFORE createUi, which reads game.economy once and runs the address start (no free gun by the address).
// `?economy=off` and `?money=N` are test hooks of dev builds only (BL-195 rule 3).
if (parseEconomyParam(location.search, import.meta.env.DEV) && !map.rounds) { // BL-216 rule 3: a round match never reads or writes the wallet
  game.economy = createEconomy(storage)
  const money = parseMoneyParam(location.search, import.meta.env.DEV)
  if (money !== null) {
    game.economy.money = money
    saveEconomy(game.economy)
  }
}
// BL-105: the world's image files load first. While they do, #app shows the plain word and nothing else exists (no menu, Start button, input or
// HUD), so Start cannot be pressed without a view. A failed or late load gives null and today's look; it never blocks the game.
const app = document.getElementById('app')!
app.textContent = 'Loading'
const [textures, detail] = await Promise.all([loadWorldTextures(), loadFigureDetail()]) // BL-107: the figure bumps load beside the world; neither waits for the other
app.replaceChildren()
const audio = createAudio({ map, settings: game.settings })
void audio.preload() // BL-112: the 54 files are fetched at boot, not awaited (a failure never blocks it); nothing is decoded before the Start click
const view = createRenderer(app, map, game.settings, textures, detail)
const isLocked = (): boolean => document.pointerLockElement === view.canvas
const endPanel = game.economy ? createBuyPanel(document, game, 'endbuy') : null
const hud = createHud(document, map, document.body, () => leaveMatch(game), { session: game.economy, endPanel })
// the scoreboard is a live-match feature: on the buy and end screens Tab moves the focus between the buttons (BL-193 rule 6)
attachScoreboardKey(window, hud.setScoreboard, () => game.state.phase === 'live' || game.state.phase === 'paused')
const ui = createUi(game, document, () => lockPointer(view.canvas), location.search, () => Math.floor(Math.random() * 2 ** 31), audio)
attachInput(game.keyboard, window, isLocked)
document.addEventListener('pointerlockchange', () => ui.onLockChange(isLocked()))
window.addEventListener('resize', view.resize)
// BL-112: once audio has started, any click or key press calls startAudio() again, which resumes a context that is not running (a blocked one). Never throws or rejects.
onGesture(window, () => (audio.graph ? audio.startAudio() : undefined))
installDebug(game)
if (import.meta.env.DEV) {
  const dev = window as unknown as { __audio?: unknown; __leadIn?: unknown }
  dev.__audio = audio // dev only: the Start smoke reads the started voices (ai-agent/smoke.js)
  dev.__leadIn = leadIn // dev only: the smoke checks that every shot and blast file is heard within 80 ms of the lead-in the game uses
}

const tink: Parameters<typeof forwardBounces>[1] = (p, c, s) => audio.casingTink(p, c, s) // made once, not a closure a frame
let last = performance.now()
function frame(now: number): void {
  const dtMs = now - last
  runFrame(game, frameMicros(dtMs))
  last = now
  const events = takeEvents(game)
  if (game.state.phase === 'ended' && document.pointerLockElement) document.exitPointerLock() // the end screen needs the mouse
  hud.update(game.state, events, dtMs, game.watch)
  audio.update(game.state, events, dtMs / 1000, game.watch) // before the render: a slow frame (software GL) must not delay the sound of a shot
  hud.setSound(audio.soundStatus())
  view.render(game.state, events, dtMs / 1000, game.watch)
  forwardBounces(view.casingBounces(), tink) // BL-163: the first floor contact of a bolt casing, a frame late at most
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
