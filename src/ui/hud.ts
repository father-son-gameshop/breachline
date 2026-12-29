// In-game HUD as a plain HTML/CSS overlay (BL-25 to BL-27, BL-29). It reads state through selectors and reacts
// to sim events for one-shot effects; it never writes the sim (BL-R4).
import { type Economy, formatMoney, rewardOf } from '../economy'
import type { MapData, Vec3 } from '../map/map'
import { actorName, buyOpen, clockText, crosshairGap, fuseCountdown, gunInReach, inSmoke, mapBoxModel, radarModel, resultOf, scopeShown, type MapBoxModel, type RadarModel } from '../sim/selectors'
import type { Actor, SimEvent, SimState } from '../sim/state'
import { BIG_BLAST, FX } from '../render/fxflag'
import { segmentClear } from '../sim/raycast'
import { GUARD_RING, RAKER_DOT } from '../render/tokens'
import { MOTION } from '../render/motion'
import { ARMOUR, BODY, FEEDBACK, GUN_NAMES, GRENADES, HEALTH, HEALTH_BAR, HUD, KILL_FEED, ROUNDS, SMOKE, TICK_RATE } from '../sim/tuning'

const GUARD_RING_CSS = `#${GUARD_RING.color.toString(16).padStart(6, '0')}`

export interface Hud {
  root: HTMLElement
  /** Call once per rendered frame with the events of the ticks since the last call and the frame time in ms. */
  update(state: SimState, events: SimEvent[], dtMs: number, watch?: number | null): void
  /** Shows or hides the scoreboard (BL-47). */
  setScoreboard(open: boolean): void
  /** The sound status word (BL-112): 'starting', 'on', 'blocked' or 'muted', shown small and always. Passed in by main.ts (the HUD imports no audio). */
  setSound(status: string): void
}

/** What the HUD may be given besides the map (BL-193 rule 9, BL-194): the session for the money readout and the popup, and the buy panel of the end screen. With none, neither exists. */
export interface HudOptions {
  session?: Economy | null
  endPanel?: { root: HTMLElement; sync(note?: { enter?: boolean; lost?: string[] }): void } | null
}

interface Arc {
  source: Vec3
  ageMs: number
  el: HTMLElement
}

/** BL-116 C7 (proposed): the vignette under 35 hp (edge alpha `low` plus or minus `swing`, period in ms) and the pulse of a hit (alpha, ms). */
export const VIGNETTE = { low: 0.2, swing: 0.05, periodMs: 1000, hurt: 0.55, hurtMs: 400 }

/** BL-55 rule 7 (b): the peak opacity at 0 m, the rise and the fade (ms) of a big blast's white flash. */
export const BLAST_FLASH = { peak: 0.9, riseMs: 100, fadeMs: 800 }
/** The flash's envelope 0..1 at `ms` after it started: a linear rise, then a linear fade. */
/** BL-183: the grenade countdown under the crosshair: offset from the centre, type sizes (the last second is bigger as well as red) and the red. */
export const FUSE_HUD = { offsetPx: 40, normalPx: 26, redPx: 32, red: '#ff4a3a' }
/** BL-194: the money readout above the health bar and the `+$300` popup above the crosshair; `enabled: false` hides both. */
export const MONEY_HUD = { enabled: true, left: 32, bottom: 56, readoutPx: 20, popupOffsetPx: 96, popupPx: 24, popupSec: 1.2, colour: '#ffd24a' }
const blastEnvelope =(ms: number): number => (ms < BLAST_FLASH.riseMs ? ms / BLAST_FLASH.riseMs : Math.max(0, 1 - (ms - BLAST_FLASH.riseMs) / BLAST_FLASH.fadeMs))

const RESULT_TEXT ={ win: 'Victory', loss: 'Defeat', draw: 'Draw' } as const

const ABS = 'position:absolute;'
const MAPBOX_W = 240
const MAPBOX_H = 180
const RADAR_PX = 170

function el(doc: Document, parent: HTMLElement, test: string, css: string, text = ''): HTMLElement {
  const e = doc.createElement('div')
  e.dataset.test = test
  e.style.cssText = ABS + css
  e.textContent = text
  parent.appendChild(e)
  return e
}

/** Bearing of a point relative to the view in degrees: 0 ahead, 90 right, 180 behind, 270 left (yaw 0 faces -z, C3). */
export function arcAngle(player: { pos: Vec3; aimYaw: number }, source: Vec3): number {
  const dx = source[0] - player.pos[0]
  const dz = source[2] - player.pos[2]
  const forward = dx * -Math.sin(player.aimYaw) + dz * -Math.cos(player.aimYaw)
  const right = dx * Math.cos(player.aimYaw) + dz * -Math.sin(player.aimYaw)
  return (((Math.atan2(right, forward) * 180) / Math.PI) % 360 + 360) % 360
}

export function createHud(doc: Document, map: MapData, parent: HTMLElement = doc.body, onContinue: () => void = () => {}, options: HudOptions = {}): Hud {
  const session = options.session ?? null
  const endPanel = options.endPanel ?? null
  const root = doc.createElement('div')
  root.dataset.test = 'hud'
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:5;font:700 28px system-ui,sans-serif;color:#f2f2f2'
  parent.appendChild(root)
  // BL-201 rule 7: the inside of a cloud, the first child so every readout stays above it
  const smokeVeil = el(doc, root, 'smoke-veil', 'inset:0;display:none;background:radial-gradient(circle at 30% 40%,#e8e8e8,transparent 45%),radial-gradient(circle at 70% 65%,#151515,transparent 50%),radial-gradient(circle at 65% 20%,#cfcfcf,transparent 40%),radial-gradient(circle at 20% 80%,#222,transparent 45%),#7d7d7d')

  const crosshair = el(doc, root, 'crosshair', 'left:50%;top:50%;width:0;height:0')
  const ticks = (['left', 'right', 'top', 'bottom'] as const).map((side) => {
    const horizontal = side === 'left' || side === 'right'
    return { side, e: el(doc, crosshair, `crosshair-${side}`, `background:#fff;box-shadow:0 0 2px #000;width:${horizontal ? 8 : 2}px;height:${horizontal ? 2 : 8}px;margin:${horizontal ? '-1px 0 0 -4px' : '-4px 0 0 -1px'}`) }
  })
  // Scope picture (BL-79): a dark ring around a round aperture of 80% of the screen height, a thin cross with a centre dot and ticks.
  const scope = el(doc, root, 'scope', 'inset:0;display:none;background:radial-gradient(circle at 50% 50%,#0000 0,#0000 39.8vh,#050607 40vh)')
  const reticleLine = (css: string): void => void el(doc, scope, 'scope-reticle', `background:#0c0d0e;${css}`)
  reticleLine('left:calc(50% - 40vh);width:80vh;top:calc(50% - 1px);height:2px') // horizontal hair
  reticleLine('top:calc(50% - 40vh);height:80vh;left:calc(50% - 1px);width:2px') // vertical hair
  reticleLine('left:calc(50% - 3px);top:calc(50% - 3px);width:6px;height:6px;border-radius:50%;background:#e02020') // centre dot
  for (const k of [-3, -2, -1, 1, 2, 3]) {
    reticleLine(`left:calc(50% + ${k * 5}vh - 1px);top:calc(50% - 6px);width:2px;height:12px`) // ticks on the horizontal hair
    reticleLine(`top:calc(50% + ${k * 5}vh - 1px);left:calc(50% - 6px);height:2px;width:12px`) // ticks on the vertical hair
  }
  // Health (BL-77): a fill bar and the number; the classes show a loss, a gain and low health.
  const health = el(doc, root, 'health', 'left:32px;bottom:24px;width:220px;height:22px;background:rgba(10,12,14,0.6);border:1px solid #000')
  const healthBar = el(doc, health, 'health-bar', 'left:0;top:0;height:100%;width:100%;background:#4fb86a')
  const healthValue = el(doc, health, 'health-value', 'left:8px;top:-2px;font-size:20px;text-shadow:0 0 4px #000', '100')
  // Armour (BL-120): to the right of the health bar, same height, 8 px gap (the health block is 220 px plus a 1 px border each side, so it ends at 254 and the armour starts at 262); a fill, the number and a helmet icon drawn in CSS.
  const armour = el(doc, root, 'armour', 'left:262px;bottom:24px;width:140px;height:22px;background:rgba(10,12,14,0.6);border:1px solid #000')
  const armourBar = el(doc, armour, 'armour-bar', `left:0;top:0;height:100%;width:100%;background:${HUD.armourBar}`)
  const armourValue = el(doc, armour, 'armour-value', 'left:30px;top:-2px;font-size:20px;text-shadow:0 0 4px #000', '100')
  const helmetIcon = el(doc, armour, 'helmet-icon', 'left:6px;top:4px;width:16px;height:10px;border-radius:8px 8px 0 0;border:2px solid #f2f2f2;border-bottom-width:3px;box-sizing:content-box')
  // BL-194: the money readout (read-only, in a match) just above the health bar, and the popup of a paying kill; both stay in the tree and are display none when not shown.
  const money = el(doc, root, 'money', `left:${MONEY_HUD.left}px;bottom:${MONEY_HUD.bottom}px;font-size:${MONEY_HUD.readoutPx}px;font-weight:bold;color:${MONEY_HUD.colour};text-shadow:0 0 4px #000;white-space:nowrap;pointer-events:none;display:none`)
  const moneyPopup = el(doc, root, 'money-popup', `left:50%;top:calc(50% - ${MONEY_HUD.popupOffsetPx}px);transform:translateX(-50%);font-size:${MONEY_HUD.popupPx}px;font-weight:bold;color:${MONEY_HUD.colour};text-shadow:0 0 4px #000;white-space:nowrap;pointer-events:none;display:none`)
  let popupMs = 0
  let popupTotal = 0
  const lost: string[] = [] // names of the bought guns the player lost since the last end screen (BL-194 rule 5)
  let lostNow: string[] = [] // the ones lost in the last death only: what the respawn toast names
  let wasEnded = false
  const sound = el(doc, root, 'sound-status', 'right:12px;top:8px;font-size:12px;font-weight:400;opacity:0.7;text-shadow:0 0 3px #000', 'Sound starting')
  // The ammo line reads "mag / reserve" (BL-122): two spans, the reserve turns red at 0 (class `reserve-empty`).
  const ammo = el(doc, root, 'ammo', 'right:32px;bottom:24px;text-shadow:0 0 4px #000')
  const ammoPart = (test: string): HTMLElement => {
    const e = doc.createElement('span')
    e.dataset.test = test
    ammo.appendChild(e)
    return e
  }
  const ammoMag = ammoPart('ammo-mag')
  ammo.appendChild(doc.createTextNode(' / '))
  const ammoReserve = ammoPart('ammo-reserve')
  ammoMag.textContent = '0'
  ammoReserve.textContent = '0'
  // BL-133: "refill in N s" under the ammo line while the gun in hand has no round and its refill timer runs; empty and hidden otherwise (so the ammo text stays "mag / reserve").
  const ammoRefill = el(doc, ammo, 'ammo-refill', 'right:0;top:100%;font-size:14px;white-space:nowrap;display:none')
  // BL-132: "+ ammo" for 1.2 s after the player takes a crate, just above the slot labels at the right (they stand at bottom 64 px); the node stays when hidden.
  const ammoToast = el(doc, root, 'ammo-toast', 'right:32px;bottom:92px;font-size:20px;color:#ffd24a;text-shadow:0 0 4px #000;display:none', '+ ammo')
  // BL-63: "grenades N/20" above the ammo toast; the count drops at the press (BL-55 rule 3); class `grenades-empty` at 0.
  const grenades = el(doc, root, 'grenades', 'right:32px;bottom:126px;font-size:16px;white-space:nowrap;text-shadow:0 0 4px #000', `grenades ${GRENADES.start}/${GRENADES.start}`)
  const smokes = el(doc, root, 'smokes', 'right:32px;bottom:148px;font-size:16px;white-space:nowrap;text-shadow:0 0 4px #000', `smoke ${SMOKE.start}/${SMOKE.start}`) // BL-201 rule 8
  // BL-183: seconds left on the player's own grenade, armed or flying; after scope and grenades so it paints above the scope.
  const fuseCount = el(doc, root, 'fuse-count', `left:50%;top:calc(50% + ${FUSE_HUD.offsetPx}px);transform:translateX(-50%);font-size:${FUSE_HUD.normalPx}px;font-weight:bold;color:#f2f2f2;text-shadow:0 0 4px #000;white-space:nowrap;display:none`)
  fuseCount.style.pointerEvents = 'none'
  // BL-208: under the crosshair, below the grenade countdown, while E would take a gun
  const gunPrompt = el(doc, root, 'gun-prompt', 'left:50%;top:calc(50% + 88px);transform:translateX(-50%);font-size:18px;white-space:nowrap;text-shadow:0 0 4px #000;display:none')
  let fuseLook = 'normal' // the look last written to the number (the element starts in the normal one)
  let toastMs = 0
  // Three slot labels above the ammo line (BL-90); `slot-active` marks the gun in hand.
  const slotLabels = [1, 2, 3].map((n) => el(doc, root, `slot-${n}`, `right:${32 + (3 - n) * 130}px;bottom:64px;font-size:16px;text-shadow:0 0 4px #000;opacity:0.6`))
  // BL-113: with FX on the muzzle flash is drawn in the world and on the gun, so the CSS blob is not made; with FX off it is today's
  const flash = FX.enabled ? null : el(doc, root, 'muzzle-flash', 'left:50%;bottom:0;width:160px;height:120px;margin-left:-80px;opacity:0;background:radial-gradient(#ffe9a0,#ffb04000 70%)')
  // BL-116 C7: a red edge vignette, a radial-gradient overlay div like the arcs (no CSS filter on the canvas, no desaturation), and a static corner darkening of 10 %
  // on #app (CSS, not a post pass). With MOTION off neither exists.
  const vignette = MOTION.enabled ? el(doc, root, 'damage-vignette', 'inset:0;opacity:0;background:radial-gradient(ellipse at center,rgba(224,32,32,0) 55%,rgba(224,32,32,1) 100%)') : null
  if (MOTION.enabled && !doc.querySelector('style[data-test="corner-darkening"]')) {
    const st = doc.createElement('style')
    st.dataset.test = 'corner-darkening'
    st.textContent = '#app::after{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(ellipse at center,rgba(0,0,0,0) 55%,rgba(0,0,0,0.1) 100%)}'
    doc.head.appendChild(st)
  }
  const marker = el(doc, root, 'hitmarker', 'left:50%;top:50%;width:0;height:0;opacity:0;color:#fff;text-shadow:0 0 3px #000', '×')
  const arcs = el(doc, root, 'damage-arcs', 'left:50%;top:50%;width:0;height:0')
  const bar = el(doc, root, 'match-bar', 'left:50%;top:12px;transform:translateX(-50%);text-align:center;text-shadow:0 0 4px #000')
  const score = el(doc, bar, 'score', 'position:static;font-size:30px')
  const timer = el(doc, bar, 'timer', 'position:static;font-size:22px')
  // BL-214, BL-215, BL-217: the round line under the clock, and the name of the watched teammate; empty elsewhere
  const roundLine = el(doc, bar, 'round-info', 'position:static;font-size:16px;white-space:nowrap')
  const watching = el(doc, root, 'watching', 'left:50%;bottom:96px;transform:translateX(-50%);font-size:20px;white-space:nowrap;text-shadow:0 0 4px #000;display:none')
  // Map box (BL-95) and radar (BL-96): 2D canvases painted from the pure models; the nodes stay when hidden.
  const canvas = (test: string, css: string, w: number, h: number): HTMLCanvasElement => {
    const c = doc.createElement('canvas')
    c.dataset.test = test
    c.width = w
    c.height = h
    c.style.cssText = ABS + css
    root.appendChild(c)
    return c
  }
  const mapbox = canvas('mapbox', 'left:24px;top:12px;width:240px;height:180px;display:none;background:#1b2024;border:1px solid #000', MAPBOX_W, MAPBOX_H)
  const mapboxFloor = el(doc, root, 'mapbox-floor', 'left:30px;top:14px;font-size:14px;display:none;text-shadow:0 0 3px #000')
  const radar = canvas('radar', 'right:24px;top:160px;width:170px;height:170px;display:none;border-radius:50%;background:rgba(10,12,14,0.55);border:1px solid #000', RADAR_PX, RADAR_PX)
  const feed = el(doc, root, 'kill-feed', 'right:24px;top:12px;font-size:18px;text-align:right;text-shadow:0 0 3px #000')

  const board = el(doc, root, 'screen-scoreboard', 'left:50%;top:4%;transform:translateX(-50%);min-width:520px;max-width:96vw;padding:10px 16px;display:none;background:rgba(10,12,14,0.8);font-size:14px;box-sizing:border-box;max-height:90vh;overflow-y:auto') // two columns (team A left, team B right) with compact rows, so all 45 rows show without a scroll: the pointer is locked while Tab is held, so a scroll could not be reached (BL-134 rule 4, fix-2)
  // With the buy section (BL-193 rule 7) the screen is one column of 536 px: the result 44 px, the score 26 px, the panel, Continue 44 px, gaps of 10 px; it scrolls as a safety.
  const buyEnd = endPanel !== null
  const end = el(doc, root, 'screen-end', `inset:0;display:none;flex-direction:column;align-items:center;justify-content:${buyEnd ? 'safe center;overflow-y:auto' : 'center'};gap:${buyEnd ? 10 : 16}px;background:rgba(10,12,14,0.8);pointer-events:auto`)
  const endResult = el(doc, end, 'end-result', buyEnd ? 'position:static;font-size:44px;line-height:44px' : 'position:static;font-size:56px')
  const endScore = el(doc, end, 'end-score', buyEnd ? 'position:static;font-size:26px;line-height:26px' : 'position:static;font-size:32px')
  if (endPanel) end.appendChild(endPanel.root)
  const endContinue = doc.createElement('button')
  endContinue.dataset.test = 'end-continue'
  endContinue.textContent = 'Continue'
  endContinue.style.cssText = `font:600 22px system-ui,sans-serif;padding:8px 28px;cursor:pointer${buyEnd ? ';box-sizing:border-box;height:44px;flex:none' : ''}`
  endContinue.addEventListener('click', () => onContinue())
  end.appendChild(endContinue)

  let flashMs = 0
  // BL-55 rule 7 (b): the white flash of a big blast: a HUD layer (the viewer's own body is not in it), peak 0.9 x (1 - d / radius), 0.1 s rise and 0.8 s fade
  const blastFlash = el(doc, root, 'blast-flash', 'inset:0;opacity:0;background:#fff;pointer-events:none') // pointer-events on the div itself: a reparenting under an auto-events layer must not make a click-eater
  let blastPeak = 0
  let blastMs = 0
  let lastBlastTick = 0
  let clockMs = 0 // the HUD's own clock for the low-health pulse
  let hurtMs = 0 // time left of the hit pulse of the vignette
  let markerMs = 0
  let markerKind: 'hit' | 'kill' | '' = ''
  const live: Arc[] = []
  const lines: { ageMs: number; el: HTMLElement; tick: number; link: boolean; own: boolean }[] = [] // `link`: a link-death line, `own`: the player's own death line (BL-144 rule 4)
  let boardOpen = false
  // The HUD's own memory of the last health read (BL-77); the sim keeps none of it.
  let prevHp: number = HEALTH.max
  let prevAlive = true
  let damageMs = 0
  let regenMs = 0
  const CUE_MS = HEALTH_BAR.cueSec * 1000

  let lastPlayer: Actor | null = null

  const updateHealth = (player: Actor, dtMs: number): void => {
    const hp = player.alive && Number.isFinite(player.hp) ? Math.min(HEALTH.max, Math.max(0, player.hp)) : 0 // a non-finite hp reads as 0 (BL-77)
    if (player !== lastPlayer) {
      // a new match has a new player object: its first frame is not a gain over the last frame of the old one
      lastPlayer = player
      prevHp = hp
      prevAlive = player.alive
      damageMs = regenMs = 0
    }
    damageMs = Math.max(0, damageMs - dtMs)
    regenMs = Math.max(0, regenMs - dtMs)
    if (hp < prevHp) {
      damageMs = CUE_MS
      regenMs = 0
    } else if (hp > prevHp && player.alive && prevAlive) regenMs = CUE_MS // a respawn is not a gain
    if (player.alive && !prevAlive) damageMs = regenMs = 0
    prevHp = hp
    prevAlive = player.alive
    healthBar.style.width = `${(hp / HEALTH.max) * 100}%`
    // a dead player's bar stays visible: an amber frame and the word Dead (BL-77)
    healthValue.textContent = player.alive ? String(Math.round(hp)) : 'Dead'
    health.style.border = player.alive ? '1px solid #000' : '2px solid #e0a030'
    healthBar.classList.toggle('health-dead', !player.alive)
    const low = hp < HEALTH_BAR.lowHp
    healthBar.classList.toggle('health-low', low)
    healthBar.classList.toggle('health-damage', damageMs > 0)
    healthBar.classList.toggle('health-regen', regenMs > 0)
    const fill = HEALTH_BAR.fill
    healthBar.style.background = damageMs > 0 ? fill.damage : regenMs > 0 ? fill.regen : low ? fill.low : fill.normal
  }

  // BL-120: the bar is the armour as a percentage; the number rounds up so a bar that shows any armour never reads 0; the helmet shows only with armour left.
  const updateArmour = (player: Actor): void => {
    const a = Number.isFinite(player.armour) ? Math.min(ARMOUR.start, Math.max(0, player.armour)) : 0
    armourBar.style.width = `${(a / ARMOUR.start) * 100}%`
    armourValue.textContent = String(Math.ceil(a))
    helmetIcon.style.display = player.helmet && a > 0 ? 'block' : 'none'
  }

  let baseLayer: HTMLCanvasElement | null = null
  const paintMapbox = (state: SimState, model: MapBoxModel): void => {
    const g = mapbox.getContext('2d')
    if (!g) return
    const { min, max } = map.bounds
    const k = Math.min(MAPBOX_W / (max[0] - min[0]), MAPBOX_H / (max[2] - min[2]))
    const px = (x: number): number => (x - min[0]) * k
    const pz = (z: number): number => (z - min[2]) * k
    if (!baseLayer) {
      // the ground and the boxes never change: paint them once, then copy
      baseLayer = doc.createElement('canvas')
      baseLayer.width = MAPBOX_W
      baseLayer.height = MAPBOX_H
      const bg = baseLayer.getContext('2d')!
      bg.fillStyle = '#2a3036'
      bg.fillRect(0, 0, MAPBOX_W, MAPBOX_H)
      // a box that covers the whole map (Foundry's roof, BL-185 rule 2) is not painted: sortedBoxes would draw it last, over every wall, and it would set topMax
      const drawn = model.boxes.filter((b) => !(b.x0 <= min[0] && b.z0 <= min[2] && b.x1 >= max[0] && b.z1 >= max[2]))
      const topMax = Math.max(1, ...drawn.map((b) => b.top))
      for (const b of drawn) {
        const light = 28 + 40 * Math.min(1, b.top / topMax) // taller = lighter
        bg.fillStyle = b.material === 'water' ? '#2c6aa8' : b.material === 'glass' ? '#a9d4e6' : `hsl(30 8% ${light}%)`
        bg.fillRect(px(b.x0), pz(b.z0), Math.max(1, (b.x1 - b.x0) * k), Math.max(1, (b.z1 - b.z0) * k)) // a thin wall still draws one pixel (BL-138 rule 12, every map)
      }
    }
    g.drawImage(baseLayer, 0, 0)
    if (state.mode === 'control') {
      g.font = '700 12px system-ui,sans-serif'
      g.textAlign = 'center'
      for (const p of map.capturePoints) {
        g.strokeStyle = '#ffd24a'
        g.lineWidth = 1 // the guard ring below leaves 1.5 set between frames
        g.beginPath()
        g.arc(px(p.pos[0]), pz(p.pos[2]), p.radius * k, 0, Math.PI * 2)
        g.stroke()
        g.fillStyle = '#ffd24a'
        g.fillText(p.id, px(p.pos[0]), pz(p.pos[2]) + 4)
      }
    }
    for (const d of model.dots) {
      g.fillStyle = d.team === state.player.team ? '#3d8bff' : '#ff8a2a'
      g.beginPath()
      if (d.kind === 'self') {
        // an arrow along the facing; yaw 0 faces -z (C3)
        const fx = -Math.sin(d.yaw)
        const fz = -Math.cos(d.yaw)
        const x = px(d.x)
        const z = pz(d.z)
        g.moveTo(x + fx * 7, z + fz * 7)
        g.lineTo(x - fx * 4 - fz * 4, z - fz * 4 + fx * 4)
        g.lineTo(x - fx * 4 + fz * 4, z - fz * 4 - fx * 4)
        g.closePath()
        g.fill()
      } else {
        g.arc(px(d.x), pz(d.z), 3, 0, Math.PI * 2)
        g.fill()
        if (d.kind === 'guard') {
          g.strokeStyle = GUARD_RING_CSS
          g.lineWidth = GUARD_RING.width
          g.beginPath()
          g.arc(px(d.x), pz(d.z), 3 + GUARD_RING.offset, 0, Math.PI * 2)
          g.stroke()
        }
      }
      if (d.label) {
        g.fillStyle = '#fff'
        g.font = '700 10px system-ui,sans-serif'
        g.textAlign = 'left'
        g.fillText(d.label, px(d.x) + 5, pz(d.z) - 4)
      }
    }
    for (const an of model.animals) {
      // BL-140 rule 13, BL-148 rule 11: neutral grey for a Brindle or a Rover; a red dot with a white ring and a radius one pixel larger than a fighter's for the Raker
      const raker = an.kind === 'raker'
      g.fillStyle = raker ? `#${RAKER_DOT.toString(16).padStart(6, '0')}` : '#9aa0a6'
      g.beginPath()
      g.arc(px(an.x), pz(an.z), raker ? 4 : 3, 0, Math.PI * 2)
      g.fill()
      if (raker) {
        g.strokeStyle = '#fff'
        g.lineWidth = 1
        g.beginPath()
        g.arc(px(an.x), pz(an.z), 6, 0, Math.PI * 2)
        g.stroke()
      }
    }
  }

  const paintRadar = (model: RadarModel, team: string): void => {
    const g = radar.getContext('2d')
    if (!g) return
    const c = RADAR_PX / 2
    const k = c / model.radius
    g.clearRect(0, 0, RADAR_PX, RADAR_PX)
    g.save()
    g.beginPath()
    g.arc(c, c, c, 0, Math.PI * 2)
    g.clip()
    g.fillStyle = '#6b7075'
    for (const w of model.walls) {
      g.beginPath()
      w.corners.forEach(([x, z], i) => (i ? g.lineTo(c + x * k, c + z * k) : g.moveTo(c + x * k, c + z * k)))
      g.closePath()
      g.fill()
    }
    for (const b of model.blips) {
      const a = (b.bearing * Math.PI) / 180
      const x = c + Math.sin(a) * b.dist * k
      const y = c - Math.cos(a) * b.dist * k
      g.globalAlpha = b.sameFloor ? 1 : 0.45
      g.fillStyle = b.team === team ? '#3d8bff' : '#ff8a2a'
      g.beginPath()
      const r = b.exact ? 2.5 : 5
      g.arc(x, y, r, 0, Math.PI * 2) // rough enemies are blobs, exact ones sharp dots
      g.fill()
      if (b.guard) {
        g.strokeStyle = GUARD_RING_CSS
        g.lineWidth = GUARD_RING.width
        g.beginPath()
        g.arc(x, y, r + GUARD_RING.offset, 0, Math.PI * 2)
        g.stroke()
      }
      if (!b.sameFloor) {
        g.fillStyle = '#fff'
        g.font = '700 10px system-ui,sans-serif'
        g.fillText(String(b.floor), x + 5, y - 4)
      }
    }
    g.restore()
    g.fillStyle = '#fff'
    g.beginPath()
    g.moveTo(c, c - 6)
    g.lineTo(c - 4, c + 4)
    g.lineTo(c + 4, c + 4)
    g.closePath()
    g.fill()
  }

  /** Adds a line and cuts the feed to its newest lines; the player's own death line of the same tick is never the one cut (BL-144 rule 4). */
  const pushLine = (el: HTMLElement, tick: number, link: boolean, own: boolean): void => {
    feed.appendChild(el)
    lines.push({ ageMs: 0, el, tick, link, own })
    while (lines.length > KILL_FEED.lines) {
      const cut = lines.findIndex((l) => !(l.own && l.tick === tick))
      lines.splice(cut, 1)[0]!.el.remove()
    }
  }

  const addKillLine = (ev: SimEvent, state: SimState): void => {
    if (ev.targetId === undefined) return
    if (ev.weapon === 'scratch') {
      // the Raker's kill (BL-148 rule 6): nobody is credited, so the line names only the victim
      const l = doc.createElement('div')
      l.dataset.test = 'kill-line'
      l.dataset.weapon = 'scratch'
      l.textContent = `${actorName(state, ev.targetId)} was scratched`
      pushLine(l, ev.tick, false, ev.targetId === state.player.id)
      return
    }
    if (ev.weapon === 'link') {
      // the bodyguard fell with the player (BL-91): nobody is credited; two or more in one tick make ONE grouped line (BL-144 rule 4)
      const grouped = lines.find((l) => l.link && l.tick === ev.tick)
      if (grouped) {
        grouped.el.textContent = 'Bodyguards fell with you'
        return
      }
      const l = doc.createElement('div')
      l.dataset.test = 'kill-line'
      l.dataset.weapon = 'link'
      l.textContent = `${actorName(state, ev.targetId)} fell with you`
      pushLine(l, ev.tick, true, false)
      return
    }
    if (ev.actorId === undefined) return
    const killer = actorName(state, ev.actorId)
    const victim = actorName(state, ev.targetId)
    const e = doc.createElement('div')
    e.dataset.test = 'kill-line'
    e.dataset.weapon = ev.weapon ?? ''
    const w = ev.weapon ?? ''
    const gun = GUN_NAMES[w] ?? w.charAt(0).toUpperCase() + w.slice(1) // frag, barrage, wasp: the id, capitalised
    e.textContent = ev.actorId === ev.targetId ? `${victim} died` : `${killer} ▸ ${victim} [${gun}]`
    pushLine(e, ev.tick, false, ev.targetId === state.player.id)
  }

  const fillBoard = (state: SimState): void => {
    const rows = [state.player, ...state.bots].sort((a: Actor, b: Actor) => (a.team === b.team ? b.kills - a.kills : a.team < b.team ? -1 : 1))
    const row = (test: string, cells: (string | number)[], me = false): HTMLElement => {
      const r = doc.createElement('div')
      r.dataset.test = test
      if (me) r.dataset.me = 'true'
      r.style.cssText = `display:flex;gap:8px;line-height:18px;${me ? 'font-weight:900;color:#ffd24a' : ''}`
      cells.forEach((c, i) => {
        const cell = doc.createElement('span')
        cell.textContent = String(c)
        cell.style.cssText = i === 0 ? 'flex:1;text-align:left;white-space:nowrap' : 'width:36px;text-align:right'
        r.appendChild(cell)
      })
      return r
    }
    const column = (team: Actor['team']): HTMLElement => {
      const c = doc.createElement('div')
      c.style.cssText = 'flex:1;min-width:0'
      c.append(row('score-header', [`Team ${team}`, 'K', 'D', 'A']), ...rows.filter((a) => a.team === team).map((a) => row('score-row', [actorName(state, a.id), a.kills, a.deaths, a.assists], a.id === state.player.id)))
      return c
    }
    const columns = doc.createElement('div')
    columns.style.cssText = 'display:flex;gap:24px;align-items:flex-start'
    columns.append(column('A'), column('B'))
    board.replaceChildren(columns)
  }

  const showMarker = (kind: 'hit' | 'kill'): void => {
    if (kind === 'hit' && markerKind === 'kill' && markerMs > 0) return
    markerKind = kind
    markerMs = (kind === 'kill' ? FEEDBACK.killmarker : FEEDBACK.hitmarker) * 1000
  }

  const arcKeys = new Set<string>() // (tick, shooter) pairs that already made an arc in this update
  const addArc = (source: Vec3): void => {
    const e = el(doc, arcs, 'damage-arc', 'width:8px;height:120px;margin:-150px 0 0 -4px;border-radius:4px;background:#e02020;transform-origin:4px 150px')
    live.push({ source, ageMs: 0, el: e })
  }

  const onEvent = (ev: SimEvent, state: SimState): void => {
    const me = state.player.id
    if (ev.type === 'shot' && ev.actorId === me && !ev.suppressed && flash) flashMs = FEEDBACK.muzzleFlash * 1000
    else if (ev.type === 'hit' && ev.actorId === me && ev.targetId !== undefined && ev.targetId !== me) showMarker('hit')
    else if (ev.type === 'kill' && ev.actorId === me && ev.targetId !== me) showMarker('kill')
    if (ev.type === 'kill') addKillLine(ev, state)
    if (session) {
      const reward = rewardOf(ev, state) // the same rule the session counts with (BL-190 rule 4)
      if (reward > 0) {
        popupTotal = popupMs > 0 ? popupTotal + reward : reward
        popupMs = MONEY_HUD.popupSec * 1000
      }
      if (ev.type === 'kill' && ev.targetId === me) {
        // the dead player's loadout still holds the bought guns until the respawn re-equips (BL-194 rule 5)
        const l = state.player.ownLoadout ?? state.player.loadout // a taken gun is never named (BL-207 rule 7)
        lostNow = []
        for (const gun of l ? [l.primary, l.secondary] : []) {
          const name = gun && gun !== 'p10' ? GUN_NAMES[gun] : undefined
          if (!name) continue
          lostNow.push(name)
          if (!lost.includes(name)) lost.push(name)
        }
      }
      if (ev.type === 'spawn' && ev.actorId === me && lostNow.length > 0) {
        toastMs = 1200
        ammoToast.textContent = `${lostNow.join(' and ')} lost`
        lostNow = []
      }
    }
    if ((ev.type === 'pickup' || ev.type === 'refill') && ev.actorId === me) {
      toastMs = 1200
      ammoToast.textContent = ev.type === 'pickup' ? `+${Math.max(0, ...(ev.gained ?? [0]))} ammo` : 'ammo restored' // BL-132: the largest gain of the three guns (500); BL-133
    }
    if (ev.type === 'explosion' && ev.pos && (ev.radius ?? 0) >= BIG_BLAST.radius && state.player.alive) {
      const eye: Vec3 = [state.player.pos[0], state.player.pos[1] + BODY.eyeStand, state.player.pos[2]]
      const d = Math.hypot(ev.pos[0] - eye[0], ev.pos[1] - eye[1], ev.pos[2] - eye[2])
      if (d < ev.radius! && segmentClear(map.boxes, eye, ev.pos, 'sight')) {
        const peak = BLAST_FLASH.peak * (1 - d / ev.radius!)
        const running = blastMs < BLAST_FLASH.riseMs ? blastPeak : blastPeak * blastEnvelope(blastMs) // while the first is still rising its envelope is near 0, but its peak is what comes (fix-2, review 2 render NIT 3)
        if (peak >= running && peak > 0) { // a second blast restarts the flash only when it would be brighter than what is left
          blastPeak = peak
          blastMs = 0
        }
      }
    }
    if (ev.type === 'scratch' && ev.targetId === me && ev.pos) {
      // BL-26, BL-148 rule 10: the arc points at the Raker's position and the hurt pulse shows (the bars read the state)
      hurtMs = VIGNETTE.hurtMs
      const key = `${ev.tick}:animal${ev.animalId}`
      if (!arcKeys.has(key)) {
        arcKeys.add(key)
        addArc(ev.pos)
      }
    }
    if (ev.type === 'hit' && ev.targetId === me && ev.actorId !== me) hurtMs = VIGNETTE.hurtMs
    if (ev.type === 'hit' && ev.targetId === me && ev.actorId !== me) {
      // A bullet points to the shooter; an explosion, shell or drone hit has no zone and points to the blast position (BL-26).
      const shooter = ev.zone ? state.bots.find((b) => b.id === ev.actorId) : undefined
      const source = shooter?.pos ?? ev.pos
      const key = `${ev.tick}:${ev.actorId}` // the 8 pellets of one shot are 8 hit events and make one arc (BL-53)
      if (source && !arcKeys.has(key)) {
        arcKeys.add(key)
        addArc(source)
      }
    }
  }

  return {
    root,
    setSound(status) {
      sound.textContent = `Sound ${status}`
    },
    setScoreboard(open) {
      boardOpen = open
      board.style.display = open ? 'block' : 'none'
    },
    update(state, events, dtMs, watch = null) {
      arcKeys.clear()
      if (state.tick < lastBlastTick) {
        blastPeak = 0 // a new match: no white-out left over from the old one (fix-2, review 2 render NIT 4)
        lost.length = 0 // nor lost guns, when the match was restarted with no end screen (BL-194 rule 5)
        lostNow = []
      }
      lastBlastTick = state.tick
      for (const ev of events) onEvent(ev, state)
      const round = state.round
      const points = round?.wins ?? state.score // BL-214 rule 6: round wins on a round match
      score.textContent = `${points.A} – ${points.B}`
      timer.textContent = clockText(state.timeLeft)
      roundLine.textContent = !round
        ? ''
        : [round.freeze > 0 ? `Freeze ${Math.ceil(round.freeze / TICK_RATE)}` : `Round ${round.n}, first to ${ROUNDS.wins}`, buyOpen(state, map) ? 'Buy open (B)' : ''].filter(Boolean).join(' · ')
      watching.textContent = watch === null ? '' : `Watching ${actorName(state, watch)}`
      watching.style.display = watch === null ? 'none' : 'block'
      const feedLife = KILL_FEED.life * 1000
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!
        line.ageMs += dtMs
        if (line.ageMs >= feedLife) {
          line.el.remove()
          lines.splice(i, 1)
        } else line.el.style.opacity = String(Math.min(1, (feedLife - line.ageMs) / 1000)) // full for 4 s, then fades
      }
      if (boardOpen) fillBoard(state)
      const ended = state.phase === 'ended'
      end.style.display = ended ? 'flex' : 'none'
      if (ended) {
        const result = resultOf(points)
        end.dataset.result = result
        endResult.textContent = RESULT_TEXT[result]
        endScore.textContent = `${points.A} – ${points.B}`
      }
      // BL-193 rule 9: checkMatchEnd sets `ended` inside step, where no onChange runs, so the end panel is synced here: once on each first ended update, with the guns lost
      if (ended && !wasEnded) {
        endPanel?.sync({ enter: true, lost: [...lost] })
        lost.length = 0
      }
      wasEnded = ended
      if (state.phase === 'menu' || state.phase === 'loadout') {
        lost.length = 0
        lostNow = []
      }
      if (session) {
        // BL-194: read-only in a match; the buy screens show the money themselves
        money.textContent = formatMoney(session.money)
        money.style.display = MONEY_HUD.enabled && (state.phase === 'live' || state.phase === 'paused') ? 'block' : 'none'
      }
      if (round) {
        money.textContent = formatMoney(round.money)
        money.style.display = state.phase === 'live' || state.phase === 'paused' ? 'block' : 'none'
      }
      updateHealth(state.player, dtMs)
      updateArmour(state.player)
      const showMaps = state.phase === 'live' || state.phase === 'paused'
      mapbox.style.display = mapboxFloor.style.display = showMaps ? 'block' : 'none'
      const radarData = showMaps ? radarModel(state, map, state.player.id) : null
      radar.style.display = radarData ? 'block' : 'none'
      if (showMaps) {
        const boxModel = mapBoxModel(state, map)
        mapboxFloor.textContent = boxModel.floorLabel
        paintMapbox(state, boxModel)
        if (radarData) paintRadar(radarData, state.player.team)
      }
      const scoped = scopeShown(state, watch ?? state.player.id)
      scope.style.display = scoped ? 'block' : 'none'
      crosshair.style.display = scoped || watch !== null ? 'none' : 'block' // a spectator aims nothing
      const gap = crosshairGap(state)
      crosshair.dataset.gap = String(gap)
      for (const { side, e } of ticks) {
        const dx = side === 'left' ? -gap : side === 'right' ? gap : 0
        const dy = side === 'top' ? -gap : side === 'bottom' ? gap : 0
        e.style.transform = `translate(${dx}px,${dy}px)`
      }
      const reserve = state.player.reserve[state.player.slot]
      ammoMag.textContent = String(state.player.mag)
      ammoReserve.textContent = String(reserve)
      ammoReserve.classList.toggle('reserve-empty', reserve === 0)
      ammoReserve.style.color = reserve === 0 ? '#ff4a3a' : ''
      const left = state.player.refill[state.player.slot]
      const waiting = state.player.alive && state.player.mag === 0 && reserve === 0 && left > 0
      ammoRefill.textContent = waiting ? `refill in ${Math.ceil(left / TICK_RATE)} s` : ''
      ammoRefill.style.display = waiting ? 'block' : 'none'
      grenades.textContent = `grenades ${state.player.grenades}/${GRENADES.start}`
      grenades.classList.toggle('grenades-empty', state.player.grenades === 0)
      smokes.textContent = `smoke ${state.player.smokes}/${SMOKE.start}`
      const watched = state.bots.find((b) => b.id === watch)
      smokeVeil.style.display = inSmoke(watched ? { ...state, player: watched } : state) ? 'block' : 'none' // BL-201 rule 7: nothing is seen from inside a cloud
      const near = gunInReach(state, state.player)
      gunPrompt.textContent = near ? `E: take ${GUN_NAMES[near.weapon]}` : ''
      gunPrompt.style.display = near ? 'block' : 'none'
      const fuse = fuseCountdown(state)
      const display = fuse ? 'block' : 'none'
      if (fuseCount.style.display !== display) fuseCount.style.display = display
      const text = fuse ? fuse.text : ''
      if (fuseCount.textContent !== text) fuseCount.textContent = text // the DOM is written when the text changes, not every frame
      fuseCount.classList.toggle('fuse-red', !!fuse?.red)
      const look = fuse?.red ? 'red' : 'normal' // the browser rewrites a colour string, so the guard compares this key, not the style
      if (look !== fuseLook) {
        fuseLook = look
        fuseCount.style.color = fuse?.red ? FUSE_HUD.red : '#f2f2f2'
        fuseCount.style.fontSize = `${fuse?.red ? FUSE_HUD.redPx : FUSE_HUD.normalPx}px`
      }
      if (fuse) {
        if (fuseCount.dataset.left !== String(fuse.left)) fuseCount.dataset.left = String(fuse.left)
      } else if ('left' in fuseCount.dataset) delete fuseCount.dataset.left
      slotLabels.forEach((e, i) => {
        const l = state.player.loadout
        const gun = l && [l.primary, l.primary2, l.secondary][i]
        e.textContent = gun ? `${i + 1} ${GUN_NAMES[gun]}` : ''
        e.classList.toggle('slot-active', state.player.slot === i)
        e.style.opacity = state.player.slot === i ? '1' : '0.6'
      })

      flashMs = Math.max(0, flashMs - dtMs)
      blastMs += dtMs
      if (!state.player.alive) blastPeak = 0 // a viewer shot dead within the fade sees no white-out over the death view (fix-2, review 2 render NIT 4)
      const blastAlpha = blastPeak * blastEnvelope(blastMs)
      blastFlash.style.opacity = String(blastAlpha)
      blastFlash.dataset.peak = String(blastPeak)
      toastMs = Math.max(0, toastMs - dtMs)
      ammoToast.style.display = toastMs > 0 ? 'block' : 'none'
      popupMs = Math.max(0, popupMs - dtMs)
      const popup = MONEY_HUD.enabled && popupMs > 0
      moneyPopup.style.display = popup ? 'block' : 'none'
      moneyPopup.textContent = popup ? `+${formatMoney(popupTotal)}` : ''
      if (flash) {
        flash.classList.toggle('on', flashMs > 0)
        flash.style.opacity = flashMs > 0 ? '1' : '0'
      }
      if (vignette) {
        clockMs += dtMs
        hurtMs = Math.max(0, hurtMs - dtMs)
        const hp = state.player.alive ? state.player.hp : 0
        const low = state.player.alive && hp < HEALTH_BAR.lowHp
        // edge alpha 0.2 under 35 hp, pulsing between 0.15 and 0.25 with a period of 1.0 s; a hit lights it up for a moment
        const base = low ? VIGNETTE.low + VIGNETTE.swing * Math.sin((2 * Math.PI * clockMs) / VIGNETTE.periodMs) : 0
        const alpha = Math.max(base, (hurtMs / VIGNETTE.hurtMs) * VIGNETTE.hurt)
        vignette.style.opacity = String(alpha)
        vignette.dataset.alpha = String(alpha)
      }

      markerMs = Math.max(0, markerMs - dtMs)
      if (markerMs === 0) markerKind = ''
      marker.className = markerKind
      marker.style.opacity = markerKind ? '1' : '0'
      marker.style.color = markerKind === 'kill' ? '#ff4040' : '#ffffff'
      marker.textContent = markerKind === 'kill' ? '✕' : '×'

      const life = FEEDBACK.arc * 1000
      for (let i = live.length - 1; i >= 0; i--) {
        const arc = live[i]!
        arc.ageMs += dtMs
        if (arc.ageMs >= life) {
          arc.el.remove()
          live.splice(i, 1)
          continue
        }
        const angle = arcAngle(state.player, arc.source)
        arc.el.dataset.angle = String(angle)
        arc.el.style.transform = `rotate(${angle}deg)`
        arc.el.style.opacity = String(1 - arc.ageMs / life)
      }
    },
  }
}
