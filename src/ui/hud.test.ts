// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { foundry } from '../map/foundry'
import { longshore } from '../map/longshore'
import { ridgeline } from '../map/ridgeline'
import { sandgate } from '../map/sandgate'
import { saltworks } from '../map/saltworks'
import { crosshairGap, mapBoxModel, radarModel } from '../sim/selectors'
import { createActor, createState, equip, type SimEvent, type SimState } from '../sim/state'
import { FEEDBACK, HEALTH_BAR, HUD } from '../sim/tuning'
import { cie76DeutanHex, cie76Hex } from '../testing/colour'
import { arena, botWorld, sim } from '../testing/helpers'
import { FX } from '../render/fx'
import { GUARD_RING } from '../render/tokens'
import { cancelArmedGrenade } from '../sim/grenades'
import { createEconomy, type Economy, memoryStorage } from '../economy'
import { arcAngle, createHud, FUSE_HUD, MONEY_HUD, type Hud, type HudOptions } from './hud'

let state: SimState
let hud: Hud
const q = (test: string): HTMLElement => document.querySelector(`[data-test="${test}"]`) as HTMLElement
const arcs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-test="damage-arc"]')]
const ME = 1

beforeEach(() => {
  document.body.innerHTML = ''
  state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
  state.bots.push(createActor(2, 'B', [state.player.pos[0], 0, state.player.pos[2] + 10], 0)) // 10 m behind (south of) the player
  hud = createHud(document, saltworks)
})

const hit = (over: Partial<SimEvent> = {}): SimEvent => ({ type: 'hit', tick: 1, actorId: ME, targetId: 2, pos: [0, 1, 0], weapon: 'kestrel', zone: 'body', damage: 30, ...over })

describe('sound status (BL-112)', () => {
  it('the HUD shows the sound status word and follows a change', () => {
    expect(q('sound-status').textContent).toBe('Sound starting')
    for (const s of ['on', 'blocked', 'muted', 'starting']) {
      hud.setSound(s)
      expect(q('sound-status').textContent).toBe(`Sound ${s}`)
    }
    hud.update(state, [], 16)
    expect(q('sound-status').textContent).toBe('Sound starting') // an update leaves it alone
  })
})

describe('crosshair and ammo (BL-29)', () => {
  it('crosshair gap grows with the spread value', () => {
    hud.update(state, [], 16)
    const hip = Number(q('crosshair').dataset.gap)
    expect(hip).toBeCloseTo(crosshairGap(state), 9)
    state.player.adsT = 1
    hud.update(state, [], 16)
    const ads = Number(q('crosshair').dataset.gap)
    state.player.adsT = 0
    state.player.grounded = false
    hud.update(state, [], 16)
    const air = Number(q('crosshair').dataset.gap)
    expect(ads).toBeLessThan(hip)
    expect(air).toBeGreaterThan(hip)
    expect(q('crosshair-right').style.transform).toBe(`translate(${air}px,0px)`)
    expect(q('crosshair-top').style.transform).toBe(`translate(0px,${-air}px)`)
  })
  it('the ammo element (data-test ammo) reads "mag / reserve" with the children ammo-mag and ammo-reserve; ammo-reserve has the class reserve-empty at reserve 0 and not above (BL-122)', () => {
    hud.update(state, [], 16)
    expect(q('ammo').textContent).toBe(`${state.player.mag} / ${state.player.reserve[0]}`)
    expect(q('ammo').textContent).toBe('30 / 90')
    expect(q('ammo-mag').textContent).toBe('30')
    expect(q('ammo-reserve').textContent).toBe('90')
    expect(q('ammo-reserve').parentElement).toBe(q('ammo'))
    expect(q('ammo-reserve').classList.contains('reserve-empty')).toBe(false)
    state.player.mag = 7
    state.player.reserve[0] = 1
    hud.update(state, [], 16)
    expect(q('ammo').textContent).toBe('7 / 1')
    expect(q('ammo-reserve').classList.contains('reserve-empty')).toBe(false)
    state.player.reserve[0] = 0
    hud.update(state, [], 16)
    expect(q('ammo').textContent).toBe('7 / 0')
    expect(q('ammo-reserve').classList.contains('reserve-empty')).toBe(true)
    expect(q('ammo-reserve').style.color).not.toBe('')
    expect(q('ammo-mag').style.color).toBe('')
  })
  it('the AK-47 in hand reads 50 / 150 in ammo-mag and ammo-reserve (BL-176)', () => {
    state.player.weapon = 'ak47'
    state.player.mag = 50
    state.player.reserve[0] = 150
    hud.update(state, [], 16)
    expect(q('ammo').textContent).toBe('50 / 150')
    expect(q('ammo-mag').textContent).toBe('50')
    expect(q('ammo-reserve').textContent).toBe('150')
  })
  it('with slot 2 or 3 in hand the ammo line shows the mag and the reserve of that gun, not the stowed mags[slot] (BL-90, BL-122)', () => {
    state.player.mags = [11, 22, 33] // stowed values that must never show for the slot in hand
    state.player.reserve = [101, 102, 103]
    for (const [slot, mag] of [[1, 5], [2, 9]] as const) {
      state.player.slot = slot
      state.player.mag = mag
      hud.update(state, [], 16)
      expect(q('ammo').textContent).toBe(`${mag} / ${state.player.reserve[slot]}`)
    }
  })
})

describe('hitmarker and kill marker (BL-25)', () => {
  it('hit event shows the hitmarker class; kill event shows the kill-X class', () => {
    hud.update(state, [], 16)
    expect(q('hitmarker').className).toBe('')
    hud.update(state, [hit()], 16)
    expect(q('hitmarker').className).toBe('hit')
    hud.update(state, [hit(), { type: 'kill', tick: 1, actorId: ME, targetId: 2, weapon: 'kestrel', zone: 'body' }], 16)
    expect(q('hitmarker').className).toBe('kill')
    expect(q('hitmarker').textContent).not.toBe('×')
  })
  it('the marker goes away after its time; a hit does not replace a kill marker that is showing', () => {
    hud.update(state, [hit()], 16)
    hud.update(state, [], FEEDBACK.hitmarker * 1000)
    expect(q('hitmarker').className).toBe('')
    hud.update(state, [{ type: 'kill', tick: 1, actorId: ME, targetId: 2, weapon: 'kestrel', zone: 'body' }], 16)
    hud.update(state, [hit()], 16)
    expect(q('hitmarker').className).toBe('kill')
  })
  it("only the player's own hits count: a hit by a bot on the player shows no marker", () => {
    hud.update(state, [hit({ actorId: 2, targetId: ME })], 16)
    expect(q('hitmarker').className).toBe('')
    hud.update(state, [hit({ targetId: undefined })], 16) // a bullet on a wall
    expect(q('hitmarker').className).toBe('')
  })
})

describe('muzzle flash (BL-27), the CSS flash with FX.enabled false (H6)', () => {
  beforeEach(() => {
    FX.enabled = false
    document.body.innerHTML = ''
    hud = createHud(document, saltworks)
  })
  afterEach(() => void (FX.enabled = true))
  const shot = (suppressed: boolean, actorId = ME): SimEvent => ({ type: 'shot', tick: 1, actorId, pos: [0, 1, 0], weapon: 'kestrel', suppressed })
  it('a shot event with suppressed true shows no muzzle flash; with suppressed false it does', () => {
    hud.update(state, [shot(true)], 1)
    expect(q('muzzle-flash').classList.contains('on')).toBe(false)
    hud.update(state, [shot(false)], 1)
    expect(q('muzzle-flash').classList.contains('on')).toBe(true)
  })
  it("the flash is short, and another actor's shot does not show it", () => {
    hud.update(state, [shot(false)], 1)
    hud.update(state, [], FEEDBACK.muzzleFlash * 1000)
    expect(q('muzzle-flash').classList.contains('on')).toBe(false)
    hud.update(state, [shot(false, 2)], 1)
    expect(q('muzzle-flash').classList.contains('on')).toBe(false)
  })
})

describe('damage direction arcs (BL-26)', () => {
  it('a hit from behind shows the arc at 180 degrees (+-15) relative to view', () => {
    hud.update(state, [hit({ actorId: 2, targetId: ME })], 16)
    expect(arcs().length).toBe(1)
    expect(Math.abs(Number(arcs()[0]!.dataset.angle) - 180)).toBeLessThanOrEqual(15)
  })
  it('the arc follows the view: after turning right by 90 degrees a source behind is on the right', () => {
    hud.update(state, [hit({ actorId: 2, targetId: ME })], 16)
    state.player.aimYaw = -Math.PI / 2 // turn right
    hud.update(state, [], 16)
    expect(Number(arcs()[0]!.dataset.angle)).toBeCloseTo(90, 6)
  })
  it('arcAngle: ahead 0, right 90, behind 180, left 270', () => {
    const p = { pos: [0, 0, 0] as [number, number, number], aimYaw: 0 }
    expect(arcAngle(p, [0, 0, -5])).toBeCloseTo(0, 9)
    expect(arcAngle(p, [5, 0, 0])).toBeCloseTo(90, 9)
    expect(arcAngle(p, [0, 0, 5])).toBeCloseTo(180, 9)
    expect(arcAngle(p, [-5, 0, 0])).toBeCloseTo(270, 9)
  })
  it('arcs fade out over 1.0 s and are removed', () => {
    hud.update(state, [hit({ actorId: 2, targetId: ME })], 0)
    expect(Number(arcs()[0]!.style.opacity)).toBe(1)
    hud.update(state, [], 500)
    expect(Number(arcs()[0]!.style.opacity)).toBeCloseTo(0.5, 9)
    hud.update(state, [], 500)
    expect(arcs().length).toBe(0)
  })
  it('eight pellets that hit the player in one tick from one source add one damage arc', () => {
    state.bots.push(createActor(3, 'B', [state.player.pos[0] + 10, 0, state.player.pos[2]], 0))
    const pellets = Array.from({ length: 8 }, () => hit({ actorId: 2, targetId: ME, weapon: 'breaker12' }))
    hud.update(state, pellets, 16)
    expect(arcs().length).toBe(1)
    hud.update(state, [...pellets, hit({ actorId: 3, targetId: ME, weapon: 'breaker12' })], 16) // a second shooter in the same tick makes a second arc
    expect(arcs().length).toBe(3)
  })
  it('a self-hit shows no arc; an explosion or shell hit (no zone) points to the blast position', () => {
    hud.update(state, [hit({ actorId: ME, targetId: ME })], 16)
    expect(arcs().length).toBe(0)
    const east: SimEvent = { type: 'hit', tick: 1, actorId: 2, targetId: ME, pos: [state.player.pos[0] + 8, 0, state.player.pos[2]], weapon: 'frag', damage: 50 }
    hud.update(state, [east], 16)
    expect(Number(arcs()[0]!.dataset.angle)).toBeCloseTo(90, 6)
  })
})

describe('match HUD (BL-46)', () => {
  const kill = (killer: number, victim: number): SimEvent => ({ type: 'kill', tick: 1, actorId: killer, targetId: victim, weapon: 'kestrel', zone: 'body' })
  const lines = (): string[] => [...document.querySelectorAll('[data-test="kill-line"]')].map((l) => l.textContent ?? '')
  const addBots = (): void => {
    state.bots.length = 0
    state.bots.push(createActor(2, 'A', [0, 0, 0], 0), createActor(3, 'B', [0, 0, 0], 0), createActor(4, 'B', [0, 0, 0], 0))
  }

  it('timer shows 10:00 at tick 0 and 9:59 at tick 60', () => {
    hud.update(state, [], 16)
    expect(q('timer').textContent).toBe('10:00')
    state.tick = 60
    state.timeLeft = 36000 - 60
    hud.update(state, [], 16)
    expect(q('timer').textContent).toBe('9:59')
    state.timeLeft = 59 * 60 + 1
    hud.update(state, [], 16)
    expect(q('timer').textContent).toBe('1:00')
    state.timeLeft = 0
    hud.update(state, [], 16)
    expect(q('timer').textContent).toBe('0:00')
  })
  it('the score shows both teams', () => {
    state.score = { A: 12, B: 7 }
    hud.update(state, [], 16)
    expect(q('score').textContent).toBe('12 – 7')
  })
  it('a kill event adds a kill-feed line naming killer and victim (the player is "You")', () => {
    addBots()
    hud.update(state, [kill(ME, 3), kill(4, 2)], 16)
    expect(lines()).toEqual(['You ▸ Ashfall-1 [Kestrel]', 'Ashfall-2 ▸ Meridian-2 [Kestrel]'])
    hud.update(state, [kill(2, ME)], 16)
    expect(lines()[2]).toBe('Meridian-2 ▸ You [Kestrel]')
  })
  it('the kill feed shows "Bodyguard fell with you" for a link death', () => {
    addBots()
    state.bots[0]!.guardOf = ME
    hud.update(state, [{ type: 'kill', tick: 1, targetId: 2, weapon: 'link' }], 16)
    expect(lines()).toEqual(['Bodyguard fell with you'])
    hud.update(state, [kill(3, 2)], 16)
    expect(lines()[1]).toBe('Ashfall-1 ▸ Bodyguard [Kestrel]') // his own death is an ordinary kill line
  })
  it('a scratch kill adds the feed line "<name> was scratched" and no hit marker; an animal kill adds no line and no marker; the scoreboard shows the victim\'s death and no kill for anybody (BL-148 rule 6, BL-140 rule 9)', () => {
    addBots()
    state.bots[0]!.deaths = 1
    hud.update(state, [{ type: 'kill', tick: 1, targetId: 2, weapon: 'scratch' }], 16)
    expect(lines()).toEqual(['Meridian-2 was scratched'])
    expect(q('hitmarker').className).toBe('')
    hud.update(state, [{ type: 'animal_down', tick: 2, actorId: ME, targetId: 1, pos: [0, 0, 0], weapon: 'kestrel' }, { type: 'animal_hit', tick: 2, actorId: ME, targetId: 1, pos: [0, 0, 0], weapon: 'kestrel', damage: 30 }], 16)
    expect(lines()).toEqual(['Meridian-2 was scratched'])
    expect(q('hitmarker').className).toBe('')
    hud.setScoreboard(true)
    hud.update(state, [], 16)
    const row = [...document.querySelectorAll('[data-test="score-row"]')].map((r) => [...r.children].map((c) => c.textContent))
    expect(row.find((r) => r[0] === 'Meridian-2')).toEqual(['Meridian-2', '0', '1', '0'])
    expect(row.every((r) => r[1] === '0')).toBe(true)
  })
  it('a scratch on the player makes a damage arc that points at the Raker\'s position, one arc per scratch, and the bars follow the state (BL-26, BL-77, BL-120)', () => {
    state.player.pos = [10, 0, 10]
    state.player.aimYaw = 0 // facing north (-z)
    const scratch = (tick: number): SimEvent => ({ type: 'scratch', tick, animalId: 5, targetId: ME, armourLost: 5, hpLost: 0, pos: [10, 0, 0] })
    hud.update(state, [scratch(1)], 16)
    expect(arcs()).toHaveLength(1)
    expect(arcAngle(state.player, [10, 0, 0])).toBeCloseTo(0, 6) // straight ahead
    hud.update(state, [scratch(2), scratch(2)], 16) // two events of the same tick and animal make one arc
    expect(arcs()).toHaveLength(2)
    state.player.armour = 95
    state.player.hp = 100
    hud.update(state, [], 16)
    expect(q('armour-value').textContent).toBe('95')
    state.player.armour = 0
    state.player.hp = 95
    hud.update(state, [], 16)
    expect(q('armour-value').textContent).toBe('0')
    expect(q('health-value').textContent).toBe('95')
    hud.update(state, [{ ...scratch(2), targetId: 3 }], 16) // a scratch on somebody else makes no arc
    expect(arcs()).toHaveLength(2)
  })
  describe('five bodyguards (BL-144 rule 4)', () => {
    const link = (id: number, tick = 1): SimEvent => ({ type: 'kill', tick, targetId: id, weapon: 'link' })
    const five = (): void => {
      state.bots.length = 0
      for (let i = 0; i < 5; i++) {
        const g = createActor(2 + i, 'A', [0, 0, 0], 0)
        ;[g.guardOf, g.guardSlot] = [ME, i + 1]
        state.bots.push(g)
      }
      for (let i = 0; i < 20; i++) state.bots.push(createActor(7 + i, 'B', [0, 0, 0], 0))
      state.bodyguards = Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' }))
    }
    it('a single link death shows "Bodyguard N fell with you", and "Bodyguard fell with you" on a one-guard map', () => {
      five()
      hud.update(state, [link(4)], 16)
      expect(lines()).toEqual(['Bodyguard 3 fell with you'])
    })
    it('six kill events in one tick (the player\'s own and five link kills) show two lines: the player\'s own death line and ONE line "Bodyguards fell with you"; the three newest earlier lines are kept', () => {
      five()
      hud.update(state, [kill(ME, 8), kill(ME, 9), kill(ME, 10)], 16)
      hud.update(state, [{ ...kill(7, ME), tick: 5 }, ...[2, 3, 4, 5, 6].map((id) => link(id, 5))], 16)
      expect(lines()).toEqual(['You ▸ Ashfall-2 [Kestrel]', 'You ▸ Ashfall-3 [Kestrel]', 'You ▸ Ashfall-4 [Kestrel]', 'Ashfall-1 ▸ You [Kestrel]', 'Bodyguards fell with you'])
    })
    it('a Petrel blast that kills the player, 20 enemies and the five links in one tick leaves 5 lines: the player\'s own death line (kept although it is an early event), the newest 3 enemy lines and the ONE grouped line, in event order', () => {
      five()
      const t = 9
      const enemies = Array.from({ length: 20 }, (_, i) => ({ ...kill(ME, 7 + i), tick: t, weapon: 'petrel' }))
      hud.update(state, [...enemies.slice(0, 2), { ...kill(7, ME), tick: t, weapon: 'petrel' }, ...enemies.slice(2), ...[2, 3, 4, 5, 6].map((id) => link(id, t))], 16)
      const got = lines()
      expect(got).toHaveLength(5)
      expect(got[0]).toBe('Ashfall-1 ▸ You [Petrel]')
      expect(got.slice(1, 4)).toEqual(['You ▸ Ashfall-18 [Petrel]', 'You ▸ Ashfall-19 [Petrel]', 'You ▸ Ashfall-20 [Petrel]'])
      expect(got[4]).toBe('Bodyguards fell with you')
    })
    it('two link kills in one tick give one grouped line; link kills in different ticks give one line each; a link kill and an ordinary kill in the same tick stay two lines', () => {
      five()
      hud.update(state, [link(2, 3), link(3, 3)], 16)
      expect(lines()).toEqual(['Bodyguards fell with you'])
      hud.update(state, [link(4, 4), link(5, 5)], 16)
      expect(lines().slice(1)).toEqual(['Bodyguard 3 fell with you', 'Bodyguard 4 fell with you'])
      hud.update(state, [link(6, 6), { ...kill(7, 8), tick: 6 }], 16)
      expect(lines().slice(-2)).toEqual(['Bodyguard 5 fell with you', 'Ashfall-1 ▸ Ashfall-2 [Kestrel]'])
    })
  })
  it('a kill-feed line reads "killer ▸ victim [Gun name]" with the display name of the weapon; frag, barrage and wasp show the capitalised id; a self-kill reads "victim died"', () => {
    addBots()
    const by = (weapon: string): SimEvent => ({ ...kill(ME, 3), weapon })
    hud.update(state, [by('breaker12'), by('p10'), by('frag'), by('barrage'), by('wasp')], 16)
    expect(lines()).toEqual(['You ▸ Ashfall-1 [Breaker-12]', 'You ▸ Ashfall-1 [P-10]', 'You ▸ Ashfall-1 [Frag]', 'You ▸ Ashfall-1 [Barrage]', 'You ▸ Ashfall-1 [Wasp]'])
    hud.update(state, [{ ...kill(3, 3), weapon: 'harrier' }], 16)
    expect(lines().slice(-1)).toEqual(['Ashfall-1 died'])
  })
  it('the kill feed line of a kill with each new gun shows its display name', () => {
    addBots()
    const names: [string, string][] = [['harrier', 'Harrier'], ['gannet', 'Gannet'], ['wren', 'Wren'], ['petrel', 'Petrel'], ['hailstone', 'Hailstone'], ['ak47', 'AK-47'],
      ['glock18', 'Glock-18'], ['deagle', 'Desert Eagle'], ['awp', 'AWP'], ['aug', 'AUG'], ['p90', 'P90'], ['xm1014', 'XM1014'], ['m249', 'M249']]
    for (const [id, name] of names) {
      document.querySelectorAll('[data-test="kill-line"]').forEach((l) => l.remove())
      hud.update(state, [{ ...kill(ME, 3), weapon: id }], 16)
      expect(lines()).toEqual([`You ▸ Ashfall-1 [${name}]`])
    }
  })
  it('a self-kill reads as a death', () => {
    addBots()
    hud.update(state, [kill(3, 3)], 16)
    expect(lines()).toEqual(['Ashfall-1 died'])
  })
  it('the feed keeps the last 5 kills', () => {
    addBots()
    hud.update(state, [kill(ME, 3), kill(ME, 4), kill(2, 3), kill(2, 4), kill(3, 2), kill(4, ME)], 16)
    expect(lines()).toEqual(['You ▸ Ashfall-2 [Kestrel]', 'Meridian-2 ▸ Ashfall-1 [Kestrel]', 'Meridian-2 ▸ Ashfall-2 [Kestrel]', 'Ashfall-1 ▸ Meridian-2 [Kestrel]', 'Ashfall-2 ▸ You [Kestrel]'])
  })
  it('a blast that kills 20 actors in one tick leaves 5 kill-feed lines, the last 5 kill events in order (BL-134 rule 5)', () => {
    state.bots.length = 0
    for (let i = 0; i < 20; i++) state.bots.push(createActor(2 + i, 'B', [0, 0, 0], 0))
    hud.update(state, Array.from({ length: 20 }, (_, i) => kill(ME, 2 + i)), 16)
    expect(lines()).toEqual(Array.from({ length: 5 }, (_, i) => `You ▸ Ashfall-${16 + i} [Kestrel]`))
  })
  it('each line fades and is gone after 5 s', () => {
    addBots()
    hud.update(state, [kill(ME, 3)], 0)
    hud.update(state, [], 3900)
    expect(document.querySelector<HTMLElement>('[data-test="kill-line"]')!.style.opacity).toBe('1')
    hud.update(state, [], 600) // 4.5 s
    expect(Number(document.querySelector<HTMLElement>('[data-test="kill-line"]')!.style.opacity)).toBeCloseTo(0.5, 5)
    hud.update(state, [], 500) // 5.0 s
    expect(lines()).toEqual([])
  })
  it('a kill by the player still shows the kill marker and adds a line', () => {
    addBots()
    hud.update(state, [kill(ME, 3)], 16)
    expect(q('hitmarker').className).toBe('kill')
    expect(lines()).toHaveLength(1)
  })
})

describe('scoreboard (BL-47)', () => {
  const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-test="score-row"]')]
  const fullTeams = (): void => {
    state.bots.length = 0
    for (let i = 0; i < 5; i++) state.bots.push(createActor(2 + i, 'A', [0, 0, 0], 0))
    for (let i = 0; i < 6; i++) state.bots.push(createActor(7 + i, 'B', [0, 0, 0], 0))
  }
  it('is hidden until opened and has the data-test name screen-scoreboard', () => {
    hud.update(state, [], 16)
    expect(q('screen-scoreboard').style.display).toBe('none')
    hud.setScoreboard(true)
    expect(q('screen-scoreboard').style.display).toBe('block')
    hud.setScoreboard(false)
    expect(q('screen-scoreboard').style.display).toBe('none')
  })
  it('has 12 rows; the player row is marked', () => {
    fullTeams()
    hud.setScoreboard(true)
    hud.update(state, [], 16)
    expect(rows()).toHaveLength(12)
    const mine = rows().filter((r) => r.dataset.me === 'true')
    expect(mine).toHaveLength(1)
    expect(mine[0]!.textContent).toContain('You')
  })
  it('has one row for every actor: 45 on Ridgeline (25 and 20), 16 on Longshore, 12 on Saltworks; the player row is marked; the board has two columns (team A, team B), 14 px rows and a max-height of 90 % of the window (BL-134, BL-146, fix-2)', () => {
    for (const [teamA, teamB] of [[25, 20], [8, 8], [6, 6]]) {
      state.bots.length = 0
      for (let i = 0; i < teamA - 1; i++) state.bots.push(createActor(2 + i, 'A', [0, 0, 0], 0))
      for (let i = 0; i < teamB; i++) state.bots.push(createActor(60 + i, 'B', [0, 0, 0], 0))
      hud.setScoreboard(true)
      hud.update(state, [], 16)
      expect(rows(), `${teamA} and ${teamB}`).toHaveLength(teamA + teamB)
      expect(rows().filter((r) => r.dataset.me === 'true')).toHaveLength(1)
    }
    expect(q('screen-scoreboard').style.maxHeight).toBe('90vh')
    expect(q('screen-scoreboard').style.fontSize).toBe('14px')
    // two columns: the team A rows (the player's team, 25 on Ridgeline) on the left, the team B rows (20) on the right, so all rows show with no scroll (fix-2)
    state.bots.length = 0
    for (let i = 0; i < 24; i++) state.bots.push(createActor(2 + i, 'A', [0, 0, 0], 0))
    for (let i = 0; i < 20; i++) state.bots.push(createActor(60 + i, 'B', [0, 0, 0], 0))
    hud.update(state, [], 16)
    const cols = [...q('screen-scoreboard').firstElementChild!.children]
    expect(cols.map((c) => c.querySelectorAll('[data-test="score-row"]').length)).toEqual([25, 20])
    expect(cols.map((c) => c.querySelectorAll('[data-test="score-header"]').length)).toEqual([1, 1])
  })
  it('values equal match state', () => {
    fullTeams()
    state.player.kills = 4
    state.player.deaths = 2
    state.player.assists = 1
    state.bots[6]!.kills = 9
    state.bots[6]!.deaths = 3
    state.bots[6]!.assists = 5
    hud.setScoreboard(true)
    hud.update(state, [], 16)
    const cells = (r: HTMLElement): string[] => [...r.querySelectorAll('span')].map((c) => c.textContent ?? '')
    const byName = new Map(rows().map((r) => [cells(r)[0]!, cells(r)]))
    expect(byName.get('You')).toEqual(['You', '4', '2', '1'])
    expect(byName.get('Ashfall-2')).toEqual(['Ashfall-2', '9', '3', '5'])
    expect(byName.get('Meridian-6')).toEqual(['Meridian-6', '0', '0', '0'])
  })
  it('an open scoreboard follows the state on the next update', () => {
    fullTeams()
    hud.setScoreboard(true)
    hud.update(state, [], 16)
    state.player.kills = 3
    hud.update(state, [], 16)
    expect(rows().find((r) => r.dataset.me)!.textContent).toContain('3')
  })
})

describe('end-of-match screen (BL-48)', () => {
  it('is hidden while the match is live', () => {
    hud.update(state, [], 16)
    expect(q('screen-end').style.display).toBe('none')
  })
  it('the end screen shows the result and the final score', () => {
    state.phase = 'ended'
    state.score = { A: 50, B: 31 }
    hud.update(state, [], 16)
    expect(q('screen-end').style.display).toBe('flex')
    expect(q('end-result').textContent).toBe('Victory')
    expect(q('end-score').textContent).toBe('50 – 31')
    state.score = { A: 12, B: 12 }
    hud.update(state, [], 16)
    expect(q('end-result').textContent).toBe('Draw')
    state.score = { A: 2, B: 9 }
    hud.update(state, [], 16)
    expect(q('end-result').textContent).toBe('Defeat')
    expect(q('screen-end').dataset.result).toBe('loss')
  })
  it('end-continue calls the continue handler', () => {
    document.body.innerHTML = ''
    let n = 0
    createHud(document, saltworks, document.body, () => n++)
    q('end-continue').click()
    expect(n).toBe(1)
  })
})

describe('health bar (BL-77)', () => {
  const FRAME = 1000 / 60
  const width = (): number => parseFloat(q('health-bar').style.width)
  const has = (cls: string): boolean => q('health-bar').classList.contains(cls)
  /** A hit of `damage` taken now: the sim's own fields, so regeneration runs by the real step (BL-21). */
  const hurt = (s: ReturnType<typeof sim>, damage: number): void => {
    s.state.player.hp -= damage
    s.state.player.lastDamageTick = s.state.tick
  }
  /** One sim tick, then one HUD update of one frame. */
  const tickHud = (s: ReturnType<typeof sim>, n = 1): void => {
    for (let i = 0; i < n; i++) {
      s.tick(1)
      hud.update(s.state, [], FRAME)
    }
  }
  const world = (): ReturnType<typeof sim> => {
    const s = sim(saltworks)
    hud.update(s.state, [], FRAME)
    return s
  }

  it('the health bar shows 100 at the start, with the fill at full width (100, +-0.01, numeric)', () => {
    world()
    expect(q('health-value').textContent).toBe('100')
    expect(Math.abs(width() - 100)).toBeLessThanOrEqual(0.01)
    expect(has('health-damage') || has('health-regen') || has('health-low')).toBe(false)
  })
  it('after a hit of 40 the health value is 60, the fill is 60% wide and health-damage is set; the class is cleared after 18 updates of dtMs 1000/60 (+-1)', () => {
    const s = world()
    hurt(s, 40)
    hud.update(s.state, [], FRAME)
    expect(q('health-value').textContent).toBe('60')
    expect(Math.abs(width() - 60)).toBeLessThanOrEqual(0.01)
    expect(has('health-damage')).toBe(true)
    for (let i = 0; i < 17; i++) hud.update(s.state, [], FRAME)
    expect(has('health-damage')).toBe(true)
    for (let i = 0; i < 2; i++) hud.update(s.state, [], FRAME) // 19 updates after the one that saw the hit
    expect(has('health-damage')).toBe(false)
  })
  it('239 ticks after the hit the value is still 60 and health-regen is not set; at 240 ticks it is 61 (60.83), the fill is 60.83% wide and health-regen is set', () => {
    const s = world()
    hurt(s, 40)
    tickHud(s, 239)
    expect(q('health-value').textContent).toBe('60')
    expect(has('health-regen')).toBe(false)
    tickHud(s)
    expect(q('health-value').textContent).toBe('61')
    expect(Math.abs(width() - 60.83)).toBeLessThanOrEqual(0.01)
    expect(has('health-regen')).toBe(true)
  })
  it('the value reaches 100 at 287 ticks after the hit (+-1), and health-regen is cleared 18 updates of dtMs 1000/60 (+-1) after the last rise', () => {
    const s = world()
    hurt(s, 40)
    let full = 0
    for (let t = 1; t <= 400 && full === 0; t++) {
      tickHud(s)
      if (q('health-value').textContent === '100' && s.state.player.hp >= 100) full = t
    }
    expect(Math.abs(full - 287)).toBeLessThanOrEqual(1)
    expect(has('health-regen')).toBe(true)
    for (let i = 0; i < 17; i++) hud.update(s.state, [], FRAME)
    expect(has('health-regen')).toBe(true)
    for (let i = 0; i < 2; i++) hud.update(s.state, [], FRAME)
    expect(has('health-regen')).toBe(false)
  })
  it('a hit during regeneration sets health-damage and clears health-regen', () => {
    const s = world()
    hurt(s, 40)
    tickHud(s, 250)
    expect(has('health-regen')).toBe(true)
    hurt(s, 10)
    hud.update(s.state, [], FRAME)
    expect(has('health-damage')).toBe(true)
    expect(has('health-regen')).toBe(false)
  })
  it('health under 35 sets health-low; 35 does not', () => {
    const s = world()
    s.state.player.hp = 35
    hud.update(s.state, [], FRAME)
    expect(has('health-low')).toBe(false)
    s.state.player.hp = 34
    hud.update(s.state, [], FRAME)
    expect(has('health-low')).toBe(true)
  })
  it('health is compared unrounded (BL-77): 34.6 sets health-low; 35.0 and 35.4 do not', () => {
    const s = world()
    s.state.player.hp = 34.6
    hud.update(s.state, [], FRAME)
    expect(has('health-low')).toBe(true)
    for (const hp of [35, 35.4]) {
      s.state.player.hp = hp
      hud.update(s.state, [], FRAME)
      expect(has('health-low')).toBe(false)
    }
  })
  it('a dead player shows 0; after respawn (hp 0 to 100) it shows 100 with neither health-regen nor health-damage set, because the regen cue needs a rise while the player stays alive', () => {
    const s = world()
    s.state.player.hp = 0
    s.state.player.alive = false
    hud.update(s.state, [], FRAME)
    expect(q('health-value').textContent).toBe('Dead') // the 0 is shown as Dead since the 2026-12-09 decision
    expect(width()).toBe(0)
    for (let i = 0; i < 30; i++) hud.update(s.state, [], FRAME) // the death cue is over
    s.state.player.hp = 100
    s.state.player.alive = true
    hud.update(s.state, [], FRAME)
    expect(q('health-value').textContent).toBe('100')
    expect(has('health-regen')).toBe(false)
    expect(has('health-damage')).toBe(false)
  })
  /** The frame's border as the style holds it, with the colour in any notation reduced to lower-case hex. */
  const frameBorder = (): string => {
    const b = q('health').style.border.toLowerCase()
    return b.includes('rgb(224, 160, 48)') ? b.replace('rgb(224, 160, 48)', '#e0a030') : b
  }
  it("a dead player's health bar carries health-dead, keeps its frame visible, shows the text Dead and a 0% fill; after respawn health-dead is removed and the text is 100", () => {
    const s = world()
    expect(has('health-dead')).toBe(false)
    s.state.player.hp = 0
    s.state.player.alive = false
    hud.update(s.state, [], FRAME)
    expect(has('health-dead')).toBe(true)
    expect(q('health').style.display).not.toBe('none')
    expect(frameBorder()).toContain('2px')
    expect(frameBorder()).toContain('#e0a030')
    expect(q('health-value').textContent).toBe('Dead')
    expect(Math.abs(width())).toBeLessThanOrEqual(0.01)
    s.state.player.hp = 100
    s.state.player.alive = true
    hud.update(s.state, [], FRAME)
    expect(has('health-dead')).toBe(false)
    expect(q('health-value').textContent).toBe('100')
  })
  it('a NaN or undefined hp shows 0 or Dead with a numeric fill between 0 and 100, never the text NaN', () => {
    const s = world()
    for (const bad of [NaN, undefined, Infinity] as unknown as number[]) {
      s.state.player.hp = bad
      hud.update(s.state, [], FRAME)
      expect(['0', 'Dead']).toContain(q('health-value').textContent)
      expect(width()).toBeGreaterThanOrEqual(0)
      expect(width()).toBeLessThanOrEqual(100)
    }
  })
  it('the health bar never goes blank: in every state of a scripted match (full, hit, regen, low, dead, respawn) the fill is a percent from 0 to 100, the text is a whole number or Dead, and the frame has display block', () => {
    const s = world()
    const steps: [string, () => void][] = [
      ['full', () => {}],
      ['hit', () => hurt(s, 40)],
      ['regen', () => tickHud(s, 250)],
      ['low', () => { s.state.player.hp = 20 }],
      ['dead', () => { s.state.player.hp = 0; s.state.player.alive = false }],
      ['respawn', () => { s.state.player.hp = 100; s.state.player.alive = true }],
    ]
    for (const [name, act] of steps) {
      act()
      hud.update(s.state, [], FRAME)
      const text = q('health-value').textContent ?? ''
      expect(width(), name).toBeGreaterThanOrEqual(0)
      expect(width(), name).toBeLessThanOrEqual(100)
      expect(text === 'Dead' || /^\d+$/.test(text), `${name}: text ${text}`).toBe(true)
      const frame = q('health')
      expect(frame.ownerDocument.defaultView!.getComputedStyle(frame).display, name).toBe('block')
      if (name === 'dead') expect(text).toBe('Dead')
    }
  })
  it('a new match (tick 0, hp 100) after one that ended at 40 hp does not flash health-regen', () => {
    const s = world()
    s.state.player.hp = 40
    hud.update(s.state, [], FRAME)
    const next = sim(saltworks)
    hud.update(next.state, [], FRAME)
    expect(q('health-value').textContent).toBe('100')
    expect(has('health-regen')).toBe(false)
    expect(has('health-damage')).toBe(false)
  })
})

describe('slot labels (BL-90)', () => {
  const active = (): string[] => [1, 2, 3].filter((n) => q(`slot-${n}`).classList.contains('slot-active')).map(String)
  it('the slot labels show the real names of the new guns (BL-129): AWP, Desert Eagle and Glock-18', () => {
    equip(state.player, 'awp', 'deagle', 'm249')
    hud.update(state, [], 16)
    expect([1, 2, 3].map((n) => q(`slot-${n}`).textContent)).toEqual(['1 AWP', '2 M249', '3 Desert Eagle'])
    equip(state.player, 'aug', 'glock18', 'xm1014')
    hud.update(state, [], 16)
    expect([1, 2, 3].map((n) => q(`slot-${n}`).textContent)).toEqual(['1 AUG', '2 XM1014', '3 Glock-18'])
  })
  it('the three slot labels show the gun names and exactly one has slot-active, the one in hand', () => {
    hud.update(state, [], 16)
    expect([1, 2, 3].map((n) => q(`slot-${n}`).textContent)).toEqual(['1 Kestrel', '2 Hornet', '3 P-10'])
    expect(active()).toEqual(['1'])
    const s = sim(saltworks)
    s.tick(1, { buttons: ['weapon3'] })
    hud.update(s.state, [], 16)
    expect(active()).toEqual(['3'])
    s.tick(1, {})
    s.tick(1, { buttons: ['weapon2'] })
    hud.update(s.state, [], 16)
    expect(active()).toEqual(['2'])
  })
  it('a slot with no gun shows no name', () => {
    equip(state.player, 'kestrel', 'p10')
    hud.update(state, [], 16)
    expect(q('slot-2').textContent).toBe('')
    expect(q('slot-3').textContent).toBe('3 P-10')
  })
})

describe('scope overlay (BL-79)', () => {
  const display = (test: string): string => q(test).style.display
  const aimed = (gun: string, adsT: number, ads = true): SimState => {
    const s = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    equip(s.player, gun, 'p10')
    s.player.ads = ads
    s.player.adsT = adsT
    return s
  }

  it('the scope overlay is shown with the Longwatch at full ADS zoom (data-test="scope")', () => {
    hud.update(aimed('longwatch', 1), [], 16)
    expect(display('scope')).toBe('block')
  })
  it('the scope overlay follows the Harrier too: shown at full zoom, hidden at adsT 0.9', () => {
    hud.update(aimed('harrier', 1), [], 16)
    expect(display('scope')).toBe('block')
    hud.update(aimed('harrier', 0.9), [], 16)
    expect(display('scope')).toBe('none')
  })
  it('the scope overlay is shown with the AWP at full ADS zoom (6 x 0.95 or more) and hidden at the hip and while adsZoom is below 0.95 x ADS_ZOOM (BL-126)', () => {
    hud.update(aimed('awp', 1), [], 16)
    expect(display('scope')).toBe('block')
    hud.update(aimed('awp', 0.9), [], 16)
    expect(display('scope')).toBe('none')
    hud.update(aimed('awp', 0, false), [], 16)
    expect(display('scope')).toBe('none')
  })
  it('the scope overlay follows the AUG: shown at full zoom (3), hidden at adsT 0.9 (BL-127)', () => {
    hud.update(aimed('aug', 1), [], 16)
    expect(display('scope')).toBe('block')
    hud.update(aimed('aug', 0.9), [], 16)
    expect(display('scope')).toBe('none')
  })
  it("the scope overlay is not shown at hip, with the Kestrel, or while adsZoom is below 0.95 x the gun's ADS_ZOOM", () => {
    hud.update(aimed('longwatch', 0, false), [], 16)
    expect(display('scope')).toBe('none')
    hud.update(aimed('kestrel', 1), [], 16)
    expect(display('scope')).toBe('none')
    hud.update(aimed('longwatch', 0.9), [], 16)
    expect(display('scope')).toBe('none')
  })
  it('the scope overlay hides the crosshair and both return when ADS ends', () => {
    hud.update(aimed('longwatch', 1), [], 16)
    expect(display('crosshair')).toBe('none')
    hud.update(aimed('longwatch', 0, false), [], 16)
    expect(display('scope')).toBe('none')
    expect(display('crosshair')).toBe('block')
  })
  it('a reload while aimed with the Longwatch hides the scope', () => {
    const s = sim(saltworks)
    equip(s.state.player, 'longwatch', 'p10')
    s.state.player.mag = 3
    s.tick(60, { buttons: ['ads'] })
    hud.update(s.state, [], 16)
    expect(display('scope')).toBe('block')
    s.tick(1, { buttons: ['ads', 'reload'] })
    hud.update(s.state, [], 16)
    expect(s.state.player.reloading).toBe(true)
    expect(display('scope')).toBe('none')
    expect(display('crosshair')).toBe('block')
  })
})

describe('map box and radar (BL-95, BL-96)', () => {
  const style = (test: string): CSSStyleDeclaration => q(test).style
  const texts = (state: SimState): string[] => {
    // happy-dom has no canvas: a recording stand-in for the 2D context
    const drawn: string[] = []
    const ctx = new Proxy({}, { get: (_t, name) => (name === 'fillText' ? (t: string) => drawn.push(t) : () => {}), set: () => true })
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    document.body.innerHTML = ''
    createHud(document, saltworks).update(state, [], 16)
    spy.mockRestore()
    return drawn
  }

  /** Paints one frame and returns the 2D calls of the map box and the radar, in order; `['fillStyle', value]` records a colour set. */
  const paint = (state: SimState): { mapbox: unknown[][]; radar: unknown[][] } => {
    const log = { mapbox: [] as unknown[][], radar: [] as unknown[][] }
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const calls = log[this.dataset.test as 'mapbox' | 'radar'] ?? []
      return new Proxy({}, { get: (_t, name) => (...args: unknown[]) => calls.push([name, ...args]), set: (_t, name, value) => !!calls.push([name, value]) }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    createHud(document, saltworks).update(state, [], 16)
    spy.mockRestore()
    return log
  }

  it('the map box has north up, a self arrow along the yaw and team colours', () => {
    const { min, max } = saltworks.bounds
    const k = Math.min(240 / (max[0] - min[0]), 180 / (max[2] - min[2])) // MAPBOX_W x MAPBOX_H canvas pixels
    state.phase = 'live'
    const me = state.player
    me.pos = [min[0] + 20, 0, min[2] + 5]
    me.yaw = 0
    state.bots.length = 0
    state.bots.push(createActor(3, 'A', [min[0] + 20, 0, min[2] + 30], 0)) // 25 m south of the player
    const north = paint(state).mapbox
    const [tx, ty] = north.find((c) => c[0] === 'moveTo')!.slice(1) as number[]
    expect(tx).toBeCloseTo(20 * k, 6) // x east
    expect(ty).toBeCloseTo(5 * k - 7, 6) // facing north (-z): the tip is above the centre, and a player near the north edge is near the top
    me.yaw = -Math.PI / 2 // facing east (+x)
    const [ex, ey] = paint(state).mapbox.find((c) => c[0] === 'moveTo')!.slice(1) as number[]
    expect(ex).toBeCloseTo(20 * k + 7, 6)
    expect(ey).toBeCloseTo(5 * k, 6)
    // the mate is a blue dot below (south of) the player: the first arc after the colour is set
    const colours = north.filter((c) => c[0] === 'fillStyle').map((c) => c[1])
    expect(colours).toContain('#3d8bff')
    const arc = north.find((c) => c[0] === 'arc' && c[3] === 3)!
    expect(arc[2] as number).toBeCloseTo(30 * k, 6) // z 30 m from the north edge: lower on the canvas than the player's 5 m
  })
  it('the map box draws a neutral grey dot for a living Brindle or Rover and a red dot with a white ring and a radius one pixel larger than a fighter\'s for a living Raker, and none for a down animal; the radar has none (BL-140 rule 13, BL-148 rule 11)', () => {
    const { min } = saltworks.bounds
    state.phase = 'live'
    state.bots.length = 0
    const at = (x: number, z: number) => ({ x: min[0] + x, z: min[2] + z })
    state.animals = createState({ ...saltworks, animalZone: { x0: min[0] + 1, z0: min[2] + 1, x1: min[0] + 30, z1: min[2] + 30 }, animals: [at(5, 5), at(6, 6)], roamers: [{ kind: 'rover', ...at(10, 10) }, { kind: 'raker', ...at(20, 20) }] }, { mode: 'tdm', difficulty: 'regular', seed: 1 }).animals
    state.animals[1]!.hp = 0 // a down Brindle
    const { mapbox, radar } = paint(state)
    expect(mapbox.filter((c) => c[0] === 'fillStyle').map((c) => c[1])).toEqual(expect.arrayContaining(['#9aa0a6', '#d02020']))
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 3)).toHaveLength(2) // the living Brindle and the Rover: a fighter's radius
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 4)).toHaveLength(1) // the Raker: one pixel larger
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 6)).toHaveLength(1) // and its white ring
    expect(mapbox.find((c) => c[0] === 'strokeStyle' && c[1] === '#fff')).toBeDefined()
    expect(radar.filter((c) => c[0] === 'arc')).toHaveLength(1) // only the clip circle
    // BL-148: the red is apart from both team colours of the map box
    expect(cie76Hex(0xd02020, 0x3d8bff)).toBeGreaterThan(20)
    expect(cie76Hex(0xd02020, 0xff8a2a)).toBeGreaterThan(20)
  })
  it('the radar draws an enemy straight ahead above its centre', () => {
    state.phase = 'live'
    state.player.yaw = 0
    state.player.weapon = 'longwatch' // 80 m
    state.player.pos = [saltworks.bounds.min[0] + 40, 0, saltworks.bounds.min[2] + 40]
    state.echoUntilTick.A = 100
    state.bots.length = 0
    state.bots.push(createActor(2, 'B', [state.player.pos[0], 0, state.player.pos[2] - 20], 0)) // 20 m ahead (north)
    const calls = paint(state).radar
    const c = 85 // RADAR_PX / 2, from the style 170 px
    const dot = calls.filter((x) => x[0] === 'arc')[1]! // arc 0 is the clip circle
    expect(dot[1] as number).toBeCloseTo(c, 6)
    expect(dot[2] as number).toBeCloseTo(c - (20 / 80) * c, 6)
  })
  it('the HUD has a mapbox with style left:24px; top:12px; width:240px; height:180px while the phase is live or paused', () => {
    for (const phase of ['live', 'paused'] as const) {
      state.phase = phase
      hud.update(state, [], 16)
      expect(style('mapbox').cssText).toContain('left: 24px')
      expect(style('mapbox').cssText).toContain('top: 12px')
      expect(style('mapbox').cssText).toContain('width: 240px')
      expect(style('mapbox').cssText).toContain('height: 180px')
      expect(style('mapbox').display).toBe('block')
    }
  })
  it('the HUD has a radar (data-test radar) with style right:24px; top:160px; width:170px; height:170px, which does not cover the kill feed', () => {
    hud.update(state, [], 16)
    const s = style('radar')
    expect([s.right, s.top, s.width, s.height]).toEqual(['24px', '160px', '170px', '170px'])
    expect(s.display).toBe('block')
    // the kill feed is at top 12 px with 5 lines of 18 px = 102 px: it ends above 160 px
    expect(12 + 5 * 18).toBeLessThan(160)
  })
  it('map box and radar are hidden outside live and paused', () => {
    for (const phase of ['menu', 'loadout', 'ended'] as const) {
      state.phase = phase
      hud.update(state, [], 16)
      expect(style('mapbox').display).toBe('none')
      expect(style('radar').display).toBe('none')
      expect(style('mapbox-floor').display).toBe('none')
      expect(q('mapbox')).not.toBeNull() // the node is kept
    }
  })
  it('the radar node is kept with display none while the player is dead', () => {
    state.player.alive = false
    hud.update(state, [], 16)
    expect(q('radar')).not.toBeNull()
    expect(style('radar').display).toBe('none')
    expect(style('mapbox').display).toBe('block') // the map box stays
  })
  it('the map box has a mapbox-floor text element that reads "Floor N" for the player\'s floor', () => {
    hud.update(state, [], 16)
    expect(q('mapbox-floor').textContent).toBe('Floor 1')
    state.player.pos = [state.player.pos[0], 3.6, state.player.pos[2]]
    hud.update(state, [], 16)
    expect(q('mapbox-floor').textContent).toBe('Floor 2')
  })
  it('the map box canvas attributes are 240 by 180 and equal its CSS width and height', () => {
    const c = q('mapbox') as HTMLCanvasElement
    expect([c.width, c.height]).toEqual([240, 180])
    expect([c.style.width, c.style.height]).toEqual(['240px', '180px'])
  })
  it("a map with bounds from (10, 5) to (110, 55) and a 2:1 aspect is drawn letterboxed: every filled pixel of the base layer lies inside 0..240 by 0..180 and a box at the map's min corner is drawn at (0, 0)", () => {
    const map = {
      ...saltworks,
      bounds: { min: [10, 0, 5], max: [110, 10, 55] },
      boxes: [
        { min: [10, 0, 5], max: [20, 3, 15], material: 'concrete' },
        { min: [100, 0, 45], max: [110, 3, 55], material: 'concrete' },
      ],
      capturePoints: [],
    } as unknown as typeof saltworks
    const rects: number[][] = []
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const base = !this.dataset.test // the base layer is the canvas the HUD makes without a data-test
      return new Proxy({}, { get: (_t, name) => (...args: number[]) => (base && name === 'fillRect' ? rects.push(args) : 0), set: () => true }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    state.phase = 'live'
    createHud(document, map).update(state, [], 16)
    spy.mockRestore()
    expect(rects.length).toBe(3) // the ground and the two boxes
    for (const [x, y, w, h] of rects) {
      expect(x!).toBeGreaterThanOrEqual(0)
      expect(y!).toBeGreaterThanOrEqual(0)
      expect(x! + w!).toBeLessThanOrEqual(240 + 1e-9)
      expect(y! + h!).toBeLessThanOrEqual(180 + 1e-9)
    }
    expect(rects[1]!.slice(0, 2)).toEqual([0, 0]) // the box at the min corner
    expect(rects[2]![0]! + rects[2]![2]!).toBeCloseTo(240, 6) // the far box ends at the box edge: k = 2.4
    expect(rects[2]![1]! + rects[2]![3]!).toBeCloseTo(120, 6)
  })
  /** The fill rectangles of the base layer of a map box drawn for `map`, the ground first. */
  const baseRects = (map: typeof saltworks): number[][] => {
    const rects: number[][] = []
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const base = !this.dataset.test
      return new Proxy({}, { get: (_t, name) => (...args: number[]) => (base && name === 'fillRect' ? rects.push(args) : 0), set: () => true }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    state.phase = 'live'
    createHud(document, map).update(state, [], 16)
    spy.mockRestore()
    return rects
  }
  const wallMap = (bounds: { min: number[]; max: number[] }, boxes: [number, number, number, number][]): typeof saltworks =>
    ({ ...saltworks, bounds, boxes: boxes.map(([x0, z0, x1, z1]) => ({ min: [x0, 0, z0], max: [x1, 3, z1], material: 'concrete' })), capturePoints: [] }) as unknown as typeof saltworks
  it('the Ridgeline map box has k 0.667 and draws a 0.3 m wall as at least one pixel (fill width and height at least 1 px)', () => {
    const b = ridgeline.bounds
    const k = Math.min(240 / (b.max[0] - b.min[0]), 180 / (b.max[2] - b.min[2]))
    expect(k).toBeCloseTo(0.667, 3)
    const x = b.min[0] + 50
    const z = b.min[2] + 50
    const rects = baseRects(wallMap(b, [[x, z, x + 0.3, z + 30], [x + 10, z, x + 40, z + 30]]))
    expect(rects).toHaveLength(3)
    expect(rects[1]!.slice(2)).toEqual([1, 30 * k]) // 0.3 m = 0.2 px wide is drawn 1 px; the length is exact
    expect(rects[2]![2]).toBeCloseTo(30 * k, 6)
    for (const [, , w, h] of rects) expect(Math.min(w!, h!)).toBeGreaterThanOrEqual(1)
  })
  it('the Sandgate map box stays 240 x 180 and the 90 x 80 m map fills 202.5 x 180 from the top left (BL-212)', () => {
    const [ground, all] = baseRects(wallMap(sandgate.bounds, [[0, 0, 90, 79]]))
    expect(ground).toEqual([0, 0, 240, 180])
    expect(all!.slice(0, 2)).toEqual([0, 0])
    expect(all![2]).toBeCloseTo(202.5, 6)
    expect(all![3]).toBeCloseTo((79 * 180) / 80, 6)
  })
  it('on Longshore and Saltworks a 0.3 m wall (0.6 px) is now drawn 1 px wide, and a box of one pixel or more is drawn at its exact size', () => {
    for (const map of [saltworks, longshore]) {
      const b = map.bounds
      const k = Math.min(240 / (b.max[0] - b.min[0]), 180 / (b.max[2] - b.min[2]))
      const rects = baseRects(wallMap(b, [[b.min[0] + 5, b.min[2] + 5, b.min[0] + 5.3, b.min[2] + 15], [b.min[0] + 10, b.min[2] + 5, b.min[0] + 14, b.min[2] + 15]]))
      expect(rects[1]![2], map.id).toBe(1) // 0.3 m x k is under one pixel
      expect(rects[1]![3]).toBeCloseTo(10 * k, 6)
      expect(rects[2]!.slice(2), map.id).toEqual([expect.closeTo(4 * k, 6), expect.closeTo(10 * k, 6)]) // at its exact size
      expect(4 * k).toBeGreaterThan(1)
    }
  })
  it('the map box on Ridgeline has k 0.667 and 45 fighter dots', () => {
    state = botWorld(ridgeline).state
    state.phase = 'live'
    expect(mapBoxModel(state, ridgeline).dots).toHaveLength(45)
    const { mapbox } = (() => {
      const log = { mapbox: [] as unknown[][] }
      const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const calls = log[this.dataset.test as 'mapbox'] ?? []
        return new Proxy({}, { get: (_t, name) => (...args: unknown[]) => calls.push([name, ...args]), set: () => true }) as unknown as CanvasRenderingContext2D
      } as never)
      document.body.innerHTML = ''
      createHud(document, ridgeline).update(state, [], 16)
      spy.mockRestore()
      return log
    })()
    const { min, max } = ridgeline.bounds
    const k = Math.min(240 / (max[0] - min[0]), 180 / (max[2] - min[2]))
    expect(k).toBeCloseTo(0.667, 3)
    const p = state.player.pos
    const [tx] = mapbox.find((c) => c[0] === 'moveTo')!.slice(1) as number[]
    expect(Math.abs(tx! - (p[0] - min[0]) * k)).toBeLessThanOrEqual(7.0001) // the self arrow, tip within 7 px of the player's dot at k
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 3)).toHaveLength(44 + state.animals.filter((a) => a.hp > 0 && a.kind !== 'raker').length) // the 44 other fighters, plus the neutral animal dots of the same radius
  })
  /** Paints one frame on `map` and returns the 2D calls of the map box and the radar. */
  const paintOn = (st: SimState, map: typeof saltworks): { mapbox: unknown[][]; radar: unknown[][] } => {
    const log = { mapbox: [] as unknown[][], radar: [] as unknown[][] }
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const calls = log[this.dataset.test as 'mapbox' | 'radar'] ?? []
      return new Proxy({}, { get: (_t, name) => (...args: unknown[]) => calls.push([name, ...args]), set: (_t, name, value) => !!calls.push([name, value]) }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    createHud(document, map).update(st, [], 16)
    spy.mockRestore()
    return log
  }
  /** Every stroke of a recorded canvas with the radius of its arc and the line width, colour and alpha set before it. */
  const strokes = (calls: unknown[][]): { r: number; lineWidth: unknown; colour: unknown; alpha: unknown }[] => {
    const out: { r: number; lineWidth: unknown; colour: unknown; alpha: unknown }[] = []
    let r = 0
    const set: Record<string, unknown> = {}
    for (const c of calls) {
      if (c[0] === 'arc') r = c[3] as number
      else if (c[0] === 'lineWidth' || c[0] === 'strokeStyle' || c[0] === 'globalAlpha') set[c[0] as string] = c[1]
      else if (c[0] === 'stroke') out.push({ r, lineWidth: set.lineWidth, colour: set.strokeStyle, alpha: set.globalAlpha })
    }
    return out
  }
  const picks = (n: number) => Array.from({ length: n }, () => ({ primary: 'kestrel', secondary: 'p10' }))
  const liveWorld = (map: typeof saltworks, n: number | null): SimState => {
    const st = botWorld(map, { bodyguards: n === null ? null : picks(n) }).state
    st.phase = 'live'
    st.player.weapon = 'longwatch' // 80 m radar
    return st
  }
  it('the map box draws a white ring of radius 5 and lineWidth 1.5 around each guard dot (five on Ridgeline, one on Longshore) and around no other fighter dot', () => {
    const ring = (map: typeof saltworks, n: number | null) => strokes(paintOn(liveWorld(map, n), map).mapbox).filter((s) => s.r === 5)
    const five = ring(ridgeline, 5)
    expect(five).toHaveLength(5)
    for (const s of five) expect(s).toMatchObject({ lineWidth: 1.5, colour: '#ffffff' })
    expect(ring(longshore, 1)).toHaveLength(1)
    expect(ring(ridgeline, null)).toHaveLength(0) // no bodyguards: no ring
    const dead = liveWorld(ridgeline, 5)
    dead.bots.find((b) => b.guardSlot === 3)!.alive = false
    expect(strokes(paintOn(dead, ridgeline).mapbox).filter((s) => s.r === 5)).toHaveLength(4)
  })
  it("the map box on Ridgeline still has 45 fighter dots (filled arcs of radius 3 and the player's arrow) and the animals are unchanged, the rings being extra stroked arcs", () => {
    const st = liveWorld(ridgeline, 5)
    const { mapbox } = paintOn(st, ridgeline)
    expect(mapBoxModel(st, ridgeline).dots).toHaveLength(45)
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 3)).toHaveLength(44 + st.animals.filter((a) => a.hp > 0 && a.kind !== 'raker').length)
    expect(mapbox.filter((c) => c[0] === 'moveTo')).toHaveLength(1) // the player's arrow
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 4)).toHaveLength(st.animals.filter((a) => a.hp > 0 && a.kind === 'raker').length)
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 5)).toHaveLength(5)
  })
  it('the Raker ring (radius 6, lineWidth 1, red dot radius 4) is told apart from the guard ring (radius 5, lineWidth 1.5, blue dot radius 3) by the recorded stroke calls', () => {
    const st = liveWorld(ridgeline, 5)
    expect(st.animals.some((a) => a.hp > 0 && a.kind === 'raker')).toBe(true)
    const { mapbox } = paintOn(st, ridgeline)
    const all = strokes(mapbox)
    expect(all.filter((s) => s.r === 6)).toEqual([expect.objectContaining({ lineWidth: 1 })])
    expect(all.filter((s) => s.r === 5).every((s) => s.lineWidth === 1.5)).toBe(true)
    expect(mapbox.filter((c) => c[0] === 'arc' && c[3] === 4)).toHaveLength(1) // the red dot
  })
  it('in Control the capture ring is stroked at lineWidth 1 in the second frame too, while the guard ring is 1.5 (no width leaks between frames)', () => {
    const st = liveWorld(saltworks, 1)
    st.mode = 'control'
    const log = { mapbox: [] as unknown[][], radar: [] as unknown[][] }
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const calls = log[this.dataset.test as 'mapbox' | 'radar'] ?? []
      return new Proxy({}, { get: (_t, name) => (...args: unknown[]) => calls.push([name, ...args]), set: (_t, name, value) => !!calls.push([name, value]) }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    const h = createHud(document, saltworks)
    h.update(st, [], 16)
    const firstFrame = log.mapbox.length
    h.update(st, [], 16)
    spy.mockRestore()
    // one recorder across both frames: strokes() replays the line width set by earlier calls
    const second = strokes(log.mapbox).slice(strokes(log.mapbox.slice(0, firstFrame)).length)
    const capture = second.filter((s) => s.colour === '#ffd24a')
    expect(capture).toHaveLength(saltworks.capturePoints.length)
    for (const s of capture) expect(s.lineWidth).toBe(1)
    expect(second.filter((s) => s.r === 5)).toEqual([expect.objectContaining({ lineWidth: 1.5 })])
  })
  it('GUARD_RING is color 0xffffff, width 1.5, offset 2', () => {
    expect(GUARD_RING).toEqual({ color: 0xffffff, width: 1.5, offset: 2 })
  })
  it("the radar draws a white ring of radius 4.5 and lineWidth 1.5 around each guard blip and around no other blip, with the blip's globalAlpha", () => {
    const st = liveWorld(ridgeline, 5)
    const p = st.player.pos // an enemy and an ordinary mate beside the player, so "no other ring" is not vacuous
    st.bots.find((a) => a.team === 'B' && a.alive)!.pos = [p[0] + 4, p[1], p[2]]
    st.bots.find((a) => a.team === 'A' && a.alive && a.guardOf !== 1 && a.id !== 1)!.pos = [p[0] - 4, p[1], p[2]]
    const blips = radarModel(st, ridgeline, 1)!.blips
    expect(blips.some((b) => b.team === 'B')).toBe(true) // an enemy and an ordinary mate are really in range, so "no other ring" is not vacuous
    expect(blips.some((b) => b.team === 'A' && !b.guard)).toBe(true)
    const radarCalls = paintOn(st, ridgeline).radar
    const rings = strokes(radarCalls)
    const names = radarCalls.map((c) => c[0])
    const clip = names.indexOf('clip')
    expect(clip).toBeGreaterThan(-1)
    expect(names.indexOf('stroke')).toBeGreaterThan(clip) // rings are drawn inside the clip
    expect(names.lastIndexOf('stroke')).toBeLessThan(names.indexOf('restore'))
    expect(rings).toHaveLength(5)
    for (const s of rings) expect(s).toMatchObject({ r: 4.5, lineWidth: 1.5, colour: '#ffffff', alpha: 1 })
    // a bodyguard on another floor is dimmer, and its ring with it
    st.bots.find((b) => b.guardSlot === 1)!.pos[1] = 4
    expect(strokes(paintOn(st, ridgeline).radar).filter((s) => s.alpha === 0.45)).toHaveLength(1)
    // no bodyguards: no ring
    expect(strokes(paintOn(liveWorld(ridgeline, null), ridgeline).radar)).toHaveLength(0)
  })
  it('the map box draws the capture points from map.capturePoints in Control only, and its node is kept with display none when hidden', () => {
    expect(saltworks.capturePoints.length).toBeGreaterThan(0)
    state.mode = 'tdm'
    expect(texts(state)).not.toContain('A')
    state.mode = 'control'
    expect(texts(state)).toEqual(expect.arrayContaining(saltworks.capturePoints.map((p) => p.id)))
    state.phase = 'menu'
    document.body.innerHTML = ''
    createHud(document, saltworks).update(state, [], 16)
    expect(q('mapbox').style.display).toBe('none')
  })
})

describe('damage vignette and corner darkening (BL-116 C7)', () => {
  const alpha = (): number => Number(q('damage-vignette').dataset.alpha)
  it('the static corner darkening is a CSS radial-gradient on #app whose darkest alpha is 0.08 to 0.12, with no CSS filter on the canvas or on #app', () => {
    const style = document.querySelector('style[data-test="corner-darkening"]')!
    expect(style).toBeTruthy()
    const css = style.textContent!
    expect(css).toMatch(/^#app::after\{/)
    expect(css).toContain('radial-gradient')
    const alphas = [...css.matchAll(/rgba\(0,0,0,([\d.]+)\)/g)].map((m) => Number(m[1]))
    expect(Math.max(...alphas)).toBeGreaterThanOrEqual(0.08)
    expect(Math.max(...alphas)).toBeLessThanOrEqual(0.12)
    expect(css).not.toMatch(/filter/i)
    const app = document.createElement('div')
    app.id = 'app'
    const canvas = document.createElement('canvas')
    app.appendChild(canvas)
    document.body.appendChild(app)
    expect(app.style.filter).toBe('')
    expect(canvas.style.filter).toBe('')
    for (const c of document.querySelectorAll('canvas')) expect((c as HTMLElement).style.filter).toBe('')
    expect(q('hud').style.cssText).not.toMatch(/filter/i)
  })

  it('a hit on the player shows the red vignette and under 35 hp it stays faint; the canvas has no CSS filter', () => {
    hud.update(state, [], 16)
    expect(alpha()).toBe(0)
    hud.update(state, [hit({ actorId: 2, targetId: ME, zone: 'body' })], 16)
    expect(alpha()).toBeGreaterThan(0.4) // a hit lights the edge up
    expect(q('damage-vignette').style.background).toContain('radial-gradient')
    expect(q('damage-vignette').style.background).toContain('224,32,32')
    for (let i = 0; i < 40; i++) hud.update(state, [], 16)
    expect(alpha()).toBe(0) // and it goes out again at full health
    // 35 hp is not low; 34 is
    state.player.hp = 35
    for (let i = 0; i < 70; i++) hud.update(state, [], 16)
    expect(alpha()).toBe(0)
    state.player.hp = 34
    const samples: number[] = []
    for (let i = 0; i < 400; i++) {
      hud.update(state, [], 10)
      samples.push(alpha())
    }
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(0.15 - 1e-9)
    expect(Math.max(...samples)).toBeLessThanOrEqual(0.25 + 1e-9)
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length
    expect(Math.abs(mean - 0.2)).toBeLessThan(0.02)
    // period 1.0 s: the upward crossings of 0.2 are 100 steps of 10 ms apart
    const ups = samples.flatMap((v, i) => (i > 0 && samples[i - 1]! < 0.2 && v >= 0.2 ? [i] : []))
    expect(ups.length).toBeGreaterThanOrEqual(3)
    expect(Math.abs((ups[2]! - ups[1]!) * 0.01 - 1.0)).toBeLessThanOrEqual(0.05)
    state.player.hp = 35 // one running at 35 stops
    hud.update(state, [], 10)
    expect(alpha()).toBe(0)
    expect(document.querySelectorAll('canvas').length).toBeGreaterThan(0)
    for (const c of document.querySelectorAll('canvas')) expect((c as HTMLElement).style.filter).toBe('')
  })
})

describe('armour on the HUD (BL-120)', () => {
  const hex = (css: string): number => parseInt(css.slice(1), 16)
  const MERIDIAN = 0x5b8db8
  const ASHFALL = 0xd9822b
  const fills = Object.values(HEALTH_BAR.fill).map(hex)

  it('the armour bar fill is 100 percent wide at armour 100 and 37.5 percent at armour 37.5; armour-value reads 100 and 38', () => {
    hud.update(state, [], 16)
    expect(q('armour-bar').style.width).toBe('100%')
    expect(q('armour-value').textContent).toBe('100')
    state.player.armour = 37.5
    hud.update(state, [], 16)
    expect(parseFloat(q('armour-bar').style.width)).toBeCloseTo(37.5, 9)
    expect(q('armour-value').textContent).toBe('38')
    state.player.armour = 0.2
    hud.update(state, [], 16)
    expect(q('armour-value').textContent).toBe('1') // rounded up: a bar that shows any armour never reads 0
    state.player.armour = 0
    hud.update(state, [], 16)
    expect(q('armour-value').textContent).toBe('0')
  })
  it('the helmet icon is shown with helmet true and armour above 0, and hidden at armour 0 and with helmet false (the node stays)', () => {
    hud.update(state, [], 16)
    expect(q('helmet-icon').style.display).not.toBe('none')
    state.player.armour = 0
    hud.update(state, [], 16)
    expect(q('helmet-icon')).not.toBeNull()
    expect(q('helmet-icon').style.display).toBe('none')
    state.player.armour = 50
    state.player.helmet = false
    hud.update(state, [], 16)
    expect(q('helmet-icon').style.display).toBe('none')
  })
  it('the armour block is to the right of the health bar, the same height, inside the window and not covered by the ammo or slot labels', () => {
    const h = q('health').style
    const a = q('armour').style
    // an 8 px gap between the borders: the width excludes the 1 px border on each side of the health block (content-box)
    expect(parseFloat(h.borderWidth)).toBe(1)
    expect(parseFloat(a.left)).toBe(parseFloat(h.left) + parseFloat(h.width) + 2 * parseFloat(h.borderWidth) + 8)
    expect([a.bottom, a.height, a.width]).toEqual([h.bottom, h.height, '140px'])
    // at the narrowest supported window (1280 px) the block ends at 400 px; the leftmost slot label starts 32 + 2 x 130 px from the right edge, far to its right
    expect(parseFloat(a.left) + parseFloat(a.width)).toBeLessThan(1280 - (32 + 2 * 130) - 130)
  })
  it('the armour block writes no state', () => {
    const run = (withHud: boolean): string => {
      const s = sim(saltworks)
      for (let i = 0; i < 30; i++) {
        s.tick(1, { buttons: ['fire'] })
        if (withHud) hud.update(s.state, s.events, 16)
      }
      return JSON.stringify(s.state)
    }
    expect(run(true)).toBe(run(false))
  })
  it('the armour bar colour token HUD.armourBar is at least 20 CIE76 from Meridian #5B8DB8, Ashfall #D9822B and each of the four HEALTH_BAR.fill colours', () => {
    const bar = hex(HUD.armourBar)
    for (const other of [MERIDIAN, ASHFALL, ...fills]) expect(cie76Hex(bar, other), other.toString(16)).toBeGreaterThanOrEqual(20)
  })
  it('the armour bar stays distinct under simulated deuteranopia: after the simulation HUD.armourBar is at least 20 CIE76 from Meridian #5B8DB8 and from each HEALTH_BAR.fill colour', () => {
    const bar = hex(HUD.armourBar)
    for (const other of [MERIDIAN, ...fills]) expect(cie76DeutanHex(bar, other), other.toString(16)).toBeGreaterThanOrEqual(20)
  })
})

describe('ammo toast (BL-132)', () => {
  const pick = (over: Partial<SimEvent> = {}): SimEvent => ({ type: 'pickup', tick: 5, actorId: ME, pos: [50, 0, 50], gained: [500, 500, 500], ...over })
  it('ammo-toast reads "+ ammo", is hidden before a pickup, shown for 1.2 s after a pickup event of the player and then hidden with its node kept', () => {
    hud.update(state, [], 16)
    expect(q('ammo-toast').textContent).toBe('+ ammo')
    expect(q('ammo-toast').style.display).toBe('none')
    hud.update(state, [pick({ actorId: 2 })], 16) // another actor's pickup shows nothing
    expect(q('ammo-toast').style.display).toBe('none')
    hud.update(state, [pick()], 16)
    expect(q('ammo-toast').style.display).not.toBe('none')
    expect(q('ammo-toast').textContent).toBe('+500 ammo')
    for (let ms = 16; ms < 1200 - 16; ms += 16) hud.update(state, [], 16)
    expect(q('ammo-toast').style.display).not.toBe('none')
    for (let i = 0; i < 3; i++) hud.update(state, [], 16) // past 1.2 s, within one frame
    expect(q('ammo-toast').style.display).toBe('none')
    expect(q('ammo-toast')).not.toBeNull()
  })
  it('a second pickup inside the 1.2 s restarts it', () => {
    hud.update(state, [pick()], 16)
    for (let i = 0; i < 50; i++) hud.update(state, [], 16) // 800 ms
    hud.update(state, [pick({ tick: 60 })], 16)
    for (let i = 0; i < 50; i++) hud.update(state, [], 16) // 800 ms more: 1.6 s after the first, 0.8 s after the second
    expect(q('ammo-toast').style.display).not.toBe('none')
    for (let i = 0; i < 30; i++) hud.update(state, [], 16)
    expect(q('ammo-toast').style.display).toBe('none')
  })
  it('it is inside the window just above the slot labels, not covered by the ammo or slot labels, at the right', () => {
    const t = q('ammo-toast').style
    const a = q('ammo').style
    const slot = q('slot-3').style
    expect(t.right).toBe(a.right)
    expect(parseFloat(t.bottom)).toBeGreaterThanOrEqual(parseFloat(slot.bottom) + 16 + 4) // the slot labels are 16 px type at 64 px
    expect(parseFloat(t.bottom)).toBeGreaterThan(parseFloat(a.bottom) + 28) // above the ammo line
    expect(parseFloat(t.bottom) + 20).toBeLessThan(720) // inside the smallest supported window height
  })
  it('the toast writes no state', () => {
    const before = JSON.stringify(state)
    hud.update(state, [pick()], 16)
    expect(JSON.stringify(state)).toBe(before)
  })
})

describe('grenade count (BL-63)', () => {
  it('grenades reads "grenades 20/20" at the start of a match, "grenades 19/20" after a press, and "grenades 19/20" after a respawn; it reads "grenades 0/20" with the class grenades-empty at 0', () => {
    hud.update(state, [], 16)
    expect(q('grenades').textContent).toBe('grenades 20/20')
    expect(q('grenades').classList.contains('grenades-empty')).toBe(false)
    state.player.grenades = 19 // the press (BL-55 rule 3)
    hud.update(state, [], 16)
    expect(q('grenades').textContent).toBe('grenades 19/20')
    state.player.alive = false
    hud.update(state, [], 16)
    state.player.alive = true // a respawn keeps the count (BL-55 rule 2)
    hud.update(state, [], 16)
    expect(q('grenades').textContent).toBe('grenades 19/20')
    state.player.grenades = 0
    hud.update(state, [], 16)
    expect(q('grenades').textContent).toBe('grenades 0/20')
    expect(q('grenades').classList.contains('grenades-empty')).toBe(true)
  })
})

describe('free refill hint and toast (BL-133)', () => {
  const dry = (left: number): void => {
    state.player.mag = 0
    state.player.reserve[0] = 0
    state.player.refill[0] = left
  }
  it('ammo-refill is a child of ammo, reads "refill in 14 s" for 840 ticks, rounds up, and is empty and hidden when the gun in hand is not dry with a timer running', () => {
    hud.update(state, [], 16)
    expect(q('ammo-refill').parentElement).toBe(q('ammo'))
    expect(q('ammo-refill').style.display).toBe('none')
    expect(q('ammo').textContent).toBe('30 / 90') // the hidden hint adds no text
    dry(840)
    hud.update(state, [], 16)
    expect(q('ammo-refill').style.display).not.toBe('none')
    expect(q('ammo-refill').textContent).toBe('refill in 14 s')
    dry(1)
    hud.update(state, [], 16)
    expect(q('ammo-refill').textContent).toBe('refill in 1 s')
    dry(1200)
    hud.update(state, [], 16)
    expect(q('ammo-refill').textContent).toBe('refill in 20 s')
    state.player.reserve[0] = 5 // a round came (a crate): the timer is gone in the sim, and a reserve above 0 hides the hint at once
    hud.update(state, [], 16)
    expect(q('ammo-refill').style.display).toBe('none')
    expect(q('ammo-refill').textContent).toBe('')
  })
  it('the hint follows the gun in hand: a dry stowed gun with a timer shows nothing', () => {
    state.player.refill[2] = 600
    state.player.mags[2] = 0
    state.player.reserve[2] = 0
    hud.update(state, [], 16)
    expect(q('ammo-refill').style.display).toBe('none')
    state.player.slot = 2
    state.player.mag = 0
    hud.update(state, [], 16)
    expect(q('ammo-refill').textContent).toBe('refill in 10 s')
  })
  it('a 4-digit reserve is written whole', () => {
    state.player.reserve[0] = 1000
    hud.update(state, [], 16)
    expect(q('ammo').textContent).toBe('30 / 1000')
    expect(q('ammo').style.width).toBe('') // no fixed width: the line grows to the left from its right edge
  })
  it('a refill event of the player shows the toast "ammo restored" for 1.2 s, and a pickup after it shows "+500 ammo"', () => {
    const refill: SimEvent = { type: 'refill', tick: 9, actorId: ME, weapon: 'kestrel' }
    hud.update(state, [{ ...refill, actorId: 2 }], 16)
    expect(q('ammo-toast').style.display).toBe('none')
    hud.update(state, [refill], 16)
    expect(q('ammo-toast').style.display).not.toBe('none')
    expect(q('ammo-toast').textContent).toBe('ammo restored')
    for (let i = 0; i < 80; i++) hud.update(state, [], 16)
    expect(q('ammo-toast').style.display).toBe('none')
    hud.update(state, [{ type: 'pickup', tick: 99, actorId: ME, pos: [0, 0, 0], gained: [500, 0, 0] }], 16)
    expect(q('ammo-toast').textContent).toBe('+500 ammo')
  })
})

describe('blast-flash (BL-55 rule 7)', () => {
  it('the flash div sets pointer-events:none on itself, so it never eats a click (fix-1, review 1 render SHOULD 2)', () => {
    document.body.innerHTML = ''
    createHud(document, arena())
    expect(q('blast-flash').style.pointerEvents).toBe('none')
  })
  /** A player at (50, 0, 50) in a 100 m arena with the given boxes, and its HUD. */
  const setup = (boxes: { min: [number, number, number]; max: [number, number, number]; material?: string }[] = []) => {
    document.body.innerHTML = ''
    const map = arena(boxes)
    const s = createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    s.player.pos = [50, 0, 50]
    return { s, h: createHud(document, map) }
  }
  const frag = (d: number): SimEvent => ({ type: 'explosion', tick: 1, actorId: ME, pos: [50, 1.65, 50 - d], weapon: 'frag', radius: 50 })
  const opacity = (): number => Number(q('blast-flash').style.opacity)

  it('a viewer inside the radius with a clear line gets a peak opacity of 0.9 x (1 - d / 50) for a frag of radius 50, rise 0.1 s and fade 0.8 s; behind a solid wall or beyond the radius none', () => {
    const { s, h } = setup()
    expect(opacity()).toBe(0)
    h.update(s, [frag(25)], 0)
    expect(Number(q('blast-flash').dataset.peak)).toBeCloseTo(0.45, 9) // 0.9 x (1 - 25 / 50)
    h.update(s, [], 50) // halfway up the 0.1 s rise
    expect(opacity()).toBeCloseTo(0.225, 9)
    h.update(s, [], 50)
    expect(opacity()).toBeCloseTo(0.45, 9) // the peak
    h.update(s, [], 400) // half of the 0.8 s fade
    expect(opacity()).toBeCloseTo(0.225, 9)
    h.update(s, [], 400)
    expect(opacity()).toBeCloseTo(0, 9)
    h.update(s, [], 1000)
    expect(opacity()).toBe(0)
    // at 0 m the peak is 0.9; at 49 m a little over 0
    const near = setup()
    near.h.update(near.s, [frag(0)], 0)
    expect(Number(q('blast-flash').dataset.peak)).toBeCloseTo(0.9, 9)
    // beyond the radius: none
    const far = setup()
    far.h.update(far.s, [frag(50), frag(60)], 100)
    expect(opacity()).toBe(0)
    // behind a solid wall: none; behind glass: the flash shows
    const wall = setup([{ min: [40, 0, 40], max: [60, 5, 41], material: 'concrete' }])
    wall.h.update(wall.s, [frag(25)], 100)
    expect(opacity()).toBe(0)
    const glass = setup([{ min: [40, 0, 40], max: [60, 5, 41], material: 'glass' }])
    glass.h.update(glass.s, [frag(25)], 100)
    expect(opacity()).toBeCloseTo(0.45, 9)
    // a Petrel (7 m) is no big blast; a dead viewer sees no flash
    const petrel = setup()
    petrel.h.update(petrel.s, [{ type: 'explosion', tick: 1, actorId: 2, pos: [50, 1.65, 45], weapon: 'petrel', radius: 7 }], 100)
    expect(opacity()).toBe(0)
    const dead = setup()
    dead.s.player.alive = false
    dead.h.update(dead.s, [frag(25)], 100)
    expect(opacity()).toBe(0)
  })

  it('a dimmer blast during the first 100 ms does not replace a brighter one that is still rising (fix-2, review 2 render NIT 3)', () => {
    const { s, h } = setup()
    h.update(s, [frag(0)], 0)
    h.update(s, [frag(40)], 30)
    expect(Number(q('blast-flash').dataset.peak)).toBeCloseTo(0.9, 9)
    h.update(s, [], 900) // the first flash is over: a new dim one starts
    h.update(s, [frag(45)], 0)
    expect(Number(q('blast-flash').dataset.peak)).toBeCloseTo(0.9 * (1 - 45 / 50), 9)
  })

  it('a viewer shot dead within the fade loses the white-out at once, and a new match (the tick goes back) starts clean (fix-2, review 2 render NIT 4)', () => {
    const { s, h } = setup()
    h.update(s, [frag(25)], 0)
    h.update(s, [], 150)
    expect(opacity()).toBeGreaterThan(0)
    s.player.alive = false
    h.update(s, [], 16)
    expect(opacity()).toBe(0)
    expect(Number(q('blast-flash').dataset.peak)).toBe(0)
    const next = setup()
    next.s.tick = 600
    next.h.update(next.s, [frag(25)], 0)
    next.h.update(next.s, [], 150)
    expect(opacity()).toBeGreaterThan(0)
    next.s.tick = 0 // the new match, the same HUD
    next.h.update(next.s, [], 16)
    expect(opacity()).toBe(0)
  })
})

describe('grenade countdown (BL-183, BL-55 rule 11)', () => {
  const WHITE = 'rgb(242, 242, 242)'
  const RED = 'rgb(255, 74, 58)'
  /** happy-dom may keep a hex colour as typed: turn #rrggbb into rgb(r, g, b) before comparing. */
  const rgb = (c: string): string => (/^#[0-9a-f]{6}$/i.test(c) ? `rgb(${parseInt(c.slice(1, 3), 16)}, ${parseInt(c.slice(3, 5), 16)}, ${parseInt(c.slice(5, 7), 16)})` : c)
  const frag = (ownerId: number, fuseTicks: number) => state.projectiles.push({ id: 7, kind: 'frag', ownerId, pos: [0, 1, 0], vel: [0, 0, 0], fuseTicks })
  const show = (): HTMLElement => {
    hud.update(state, [], 16)
    return q('fuse-count')
  }

  it('FUSE_HUD is { offsetPx 40, normalPx 26, redPx 32, red #ff4a3a }, and at the start (grenadeFuse 0, no frag) fuse-count exists, has display none and an empty text', () => {
    expect(FUSE_HUD).toEqual({ offsetPx: 40, normalPx: 26, redPx: 32, red: '#ff4a3a' })
    const e = show()
    expect(e).not.toBeNull()
    expect(e.style.display).toBe('none')
    expect(e.textContent).toBe('')
    expect(e.hasAttribute('data-left')).toBe(false)
  })

  it('grenadeFuse 150 shows 2.5, 144 shows 2.4, 120 shows 2.0, 90 shows 1.5 and 60 shows 1.0, each with data-left equal to the ticks, display not none, no fuse-red, colour rgb(242, 242, 242) and 26 px; 59 shows 1.0 with fuse-red, colour rgb(255, 74, 58) and 32 px; 30 shows 0.5 and 1 shows 0.0, both with fuse-red; 0 with no frag is display none, empty and without a data-left attribute again', () => {
    const rows: [number, string, boolean][] = [[150, '2.5', false], [144, '2.4', false], [120, '2.0', false], [90, '1.5', false], [60, '1.0', false], [59, '1.0', true], [30, '0.5', true], [1, '0.0', true]]
    for (const [left, text, red] of rows) {
      state.player.grenadeFuse = left
      const e = show()
      expect(e.textContent).toBe(text)
      expect(e.dataset.left).toBe(String(left))
      expect(e.style.display).not.toBe('none')
      expect(e.classList.contains('fuse-red')).toBe(red)
      expect(rgb(e.style.color)).toBe(red ? RED : WHITE)
      expect(e.style.fontSize).toBe(red ? '32px' : '26px')
    }
    state.player.grenadeFuse = 0
    const e = show()
    expect(e.style.display).toBe('none')
    expect(e.textContent).toBe('')
    expect(e.hasAttribute('data-left')).toBe(false)
    expect(e.classList.contains('fuse-red')).toBe(false)
  })

  it('the number follows the throw: grenadeFuse 125 shows 2.1 (left 125, 2.083 rounds to 2.1); after the release (grenadeFuse 0 and a frag of ownerId 1 with fuseTicks 110) it shows 1.8 with data-left 110; the frag with fuseTicks 59 shows 1.0 in fuse-red; the frag removed (the explosion) hides it', () => {
    state.player.grenadeFuse = 125
    expect(show().textContent).toBe('2.1')
    expect(q('fuse-count').dataset.left).toBe('125')
    state.player.grenadeFuse = 0
    frag(ME, 110)
    expect(show().textContent).toBe('1.8')
    expect(q('fuse-count').dataset.left).toBe('110')
    state.projectiles[0]!.fuseTicks = 59
    expect(show().textContent).toBe('1.0')
    expect(q('fuse-count').classList.contains('fuse-red')).toBe(true)
    state.projectiles.length = 0
    expect(show().style.display).toBe('none')
  })

  it('the number is hidden for a dead player with grenadeFuse 100 and for a dead player with a frag of his in the air, for a frag of ownerId 2 with fuseTicks 100, and in phase ended; a paused state with the player\'s frag at fuseTicks 100 still shows 1.7; after cancelArmedGrenade on an armed grenade of 100 it is hidden on the next update', () => {
    state.player.grenadeFuse = 100
    expect(show().style.display).not.toBe('none')
    state.player.alive = false
    expect(show().style.display).toBe('none')
    state.player.grenadeFuse = 0
    frag(ME, 100)
    expect(show().style.display).toBe('none')
    state.player.alive = true
    state.phase = 'paused'
    expect(show().textContent).toBe('1.7')
    state.phase = 'ended'
    expect(show().style.display).toBe('none')
    state.phase = 'live'
    state.projectiles.length = 0
    frag(2, 100)
    expect(show().style.display).toBe('none')
    state.projectiles.length = 0
    state.player.grenadeFuse = 100
    expect(show().style.display).not.toBe('none')
    cancelArmedGrenade(state)
    expect(show().style.display).toBe('none')
    expect(q('fuse-count').hasAttribute('data-left')).toBe(false)
  })

  it('fuse-count is a child of the HUD root that comes after scope and after grenades among the root\'s children, its inline style.pointerEvents is none, and it is not a child of crosshair, so it stays visible while the scope is shown', () => {
    const e = q('fuse-count')
    const root = e.parentElement!
    const order = [...root.children]
    expect(order.indexOf(e)).toBeGreaterThan(order.indexOf(q('scope')))
    expect(order.indexOf(e)).toBeGreaterThan(order.indexOf(q('grenades')))
    expect(e.style.pointerEvents).toBe('none')
    expect(q('crosshair').contains(e)).toBe(false)
    expect(q('scope').contains(e)).toBe(false)
  })
})

describe('the top-down map of Foundry is not covered by the roof (BL-185 rule 2)', { timeout: 30_000 }, () => {
  it('on Foundry the base layer paints every box but the roof: no fillRect covers the whole map, the walls get the lightest grey of the walls and not of the roof, and a map whose box covers its whole bounds is the roof only: no other bundled map has one', () => {
    const base: unknown[][] = []
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const sink = this.dataset.test ? [] : base // the offscreen base layer has no data-test
      return new Proxy({}, { get: (_t, name) => (...args: unknown[]) => sink.push([name, ...args]), set: (_t, name, value) => !!sink.push([name, value]) }) as unknown as CanvasRenderingContext2D
    } as never)
    document.body.innerHTML = ''
    const s = createState(foundry, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    s.phase = 'live'
    createHud(document, foundry).update(s, [], 16)
    spy.mockRestore()
    const rects = base.filter((c) => c[0] === 'fillRect')
    expect(rects).toHaveLength(foundry.boxes.length) // the background and every box but the roof
    expect(rects.slice(1).filter((c) => (c[3] as number) >= 239 && (c[4] as number) >= 170)).toEqual([])
    // topMax is taken over the boxes that are drawn: the 6.8 m walls are the tallest, so they get 28 + 40 = 68 % (65.8 % under a 7.2 m roof)
    expect(base.filter((c) => c[0] === 'fillStyle').map((c) => c[1])).toContain('hsl(30 8% 68%)')
    for (const m of [saltworks, longshore, ridgeline]) {
      const whole = m.boxes.filter((b) => b.min[0] <= m.bounds.min[0] && b.min[2] <= m.bounds.min[2] && b.max[0] >= m.bounds.max[0] && b.max[2] >= m.bounds.max[2])
      expect(whole, m.id).toEqual([])
    }
  })
})

describe('the money readout and the +$300 popup (BL-194)', () => {
  let eco: Economy
  const make = (money = 1650, endPanel: HudOptions['endPanel'] = null): void => {
    document.body.innerHTML = ''
    eco = createEconomy(memoryStorage())
    eco.money = money
    state.phase = 'live'
    hud = createHud(document, saltworks, document.body, () => {}, { session: eco, endPanel })
  }
  const kill = (over: Partial<SimEvent> = {}): SimEvent => ({ type: 'kill', tick: 1, actorId: ME, targetId: 2, weapon: 'kestrel', ...over })
  const shown = (test: string): boolean => q(test).style.display !== 'none'

  afterEach(() => {
    MONEY_HUD.enabled = true
  })

  it('MONEY_HUD is pinned; without a session money and money-popup are display none; with a session of money 1650 and phase live money reads $1,650 and is shown', () => {
    expect(MONEY_HUD).toEqual({ enabled: true, left: 32, bottom: 56, readoutPx: 20, popupOffsetPx: 96, popupPx: 24, popupSec: 1.2, colour: '#ffd24a' })
    hud.update(state, [kill()], 16) // the plain HUD of the file's beforeEach: no session
    expect([shown('money'), shown('money-popup')]).toEqual([false, false])
    make(1650)
    hud.update(state, [], 16)
    expect(q('money').textContent).toBe('$1,650')
    expect(shown('money')).toBe(true)
    expect(q('money').style.left).toBe('32px')
    expect(q('money').style.bottom).toBe('56px')
    expect(q('money').style.fontSize).toBe('20px')
  })

  it('in phases menu, loadout and ended the money readout is display none (the text kept); paused shows it', () => {
    make(1650)
    for (const [phase, on] of [['menu', false], ['loadout', false], ['ended', false], ['paused', true], ['live', true]] as const) {
      state.phase = phase
      hud.update(state, [], 16)
      expect(shown('money'), phase).toBe(on)
      expect(q('money').textContent, phase).toBe('$1,650')
    }
  })

  it('a kill of the player on a team B bot makes money-popup show +$300 and 1.2 s of updates later hide it; two paying kills 0.5 s apart show +$600; a kill by actorId 2, a kill with no actorId, a kill of the player and an animal_down show nothing', () => {
    make()
    hud.update(state, [kill()], 16)
    expect([shown('money-popup'), q('money-popup').textContent]).toEqual([true, '+$300'])
    hud.update(state, [], 1200)
    expect([shown('money-popup'), q('money-popup').textContent]).toEqual([false, ''])
    hud.update(state, [kill()], 16)
    hud.update(state, [], 484) // 0.5 s after the first
    expect(shown('money-popup')).toBe(true)
    hud.update(state, [kill({ tick: 40 })], 16)
    expect(q('money-popup').textContent).toBe('+$600')
    hud.update(state, [], 1200)
    expect(shown('money-popup')).toBe(false)
    hud.update(state, [kill({ actorId: 2, targetId: 3 }), kill({ actorId: undefined, weapon: 'link' }), kill({ actorId: 2, targetId: ME }), { type: 'animal_down', tick: 1, actorId: ME, targetId: 2 }], 16)
    expect([shown('money-popup'), q('money-popup').textContent]).toEqual([false, ''])
  })

  it('with MONEY_HUD.enabled false neither element is shown after a paying kill', () => {
    make()
    MONEY_HUD.enabled = false
    hud.update(state, [kill()], 16)
    expect([shown('money'), shown('money-popup')]).toEqual([false, false])
  })

  it('money and money-popup are children of the HUD root after scope and after health, with no pointer events', () => {
    make()
    const order = [...q('hud').children].map((e) => (e as HTMLElement).dataset.test)
    for (const test of ['money', 'money-popup']) {
      expect(order.indexOf(test), test).toBeGreaterThan(order.indexOf('scope'))
      expect(order.indexOf(test), test).toBeGreaterThan(order.indexOf('health'))
      expect(q(test).style.pointerEvents, test).toBe('none')
    }
  })

  it('the loss toast: a kill of the player shows nothing yet; his spawn event makes ammo-toast read `AK-47 and Glock-18 lost` for 1.2 s; with { ak47, p10 } it reads `AK-47 lost`; with a pistol-only loadout, a spawn of actorId 2 and with no session nothing is shown', () => {
    make()
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'glock18' }
    hud.update(state, [kill({ actorId: 2, targetId: ME })], 16)
    expect(shown('ammo-toast')).toBe(false)
    hud.update(state, [{ type: 'spawn', tick: 200, actorId: 2 }], 16)
    expect(shown('ammo-toast')).toBe(false)
    hud.update(state, [{ type: 'spawn', tick: 200, actorId: ME }], 16)
    expect([shown('ammo-toast'), q('ammo-toast').textContent]).toEqual([true, 'AK-47 and Glock-18 lost'])
    hud.update(state, [], 1200)
    expect(shown('ammo-toast')).toBe(false)
    make()
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'p10' }
    hud.update(state, [kill({ actorId: 2, targetId: ME }), { type: 'spawn', tick: 200, actorId: ME }], 16)
    expect(q('ammo-toast').textContent).toBe('AK-47 lost')
    make()
    state.player.loadout = { primary: 'p10', primary2: null, secondary: null }
    hud.update(state, [kill({ actorId: 2, targetId: ME }), { type: 'spawn', tick: 200, actorId: ME }], 16)
    expect(shown('ammo-toast')).toBe(false)
    document.body.innerHTML = ''
    hud = createHud(document, saltworks)
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'glock18' }
    hud.update(state, [kill({ actorId: 2, targetId: ME }), { type: 'spawn', tick: 200, actorId: ME }], 16)
    expect(shown('ammo-toast')).toBe(false)
  })

  it('a second death with only the P-10 shows no toast at the second respawn, and the end panel still gets the gun of the first death', () => {
    const endPanel = { root: document.createElement('div'), sync: vi.fn() }
    make(0, endPanel)
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'p10' }
    hud.update(state, [kill({ actorId: 2, targetId: ME }), { type: 'spawn', tick: 200, actorId: ME }], 16)
    expect(q('ammo-toast').textContent).toBe('AK-47 lost')
    hud.update(state, [], 1200)
    state.player.loadout = { primary: 'p10', primary2: null, secondary: null }
    hud.update(state, [kill({ actorId: 2, targetId: ME }), { type: 'spawn', tick: 400, actorId: ME }], 16)
    expect(shown('ammo-toast')).toBe(false)
    state.phase = 'ended'
    hud.update(state, [], 16)
    expect(endPanel.sync).toHaveBeenLastCalledWith({ enter: true, lost: ['AK-47'] })
  })

  it('a new match (state.tick goes back) with no end screen empties the lost guns: no toast at a spawn and the end panel gets lost []', () => {
    const endPanel = { root: document.createElement('div'), sync: vi.fn() }
    make(0, endPanel)
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'p10' }
    state.tick = 500
    hud.update(state, [kill({ actorId: 2, targetId: ME })], 16)
    state.tick = 0
    hud.update(state, [{ type: 'spawn', tick: 0, actorId: ME }], 16)
    expect(shown('ammo-toast')).toBe(false)
    state.phase = 'ended'
    hud.update(state, [], 16)
    expect(endPanel.sync).toHaveBeenLastCalledWith({ enter: true, lost: [] })
  })

  it('the end panel gets the lost guns: a death and the match end in one update call sync once with { enter: true, lost: [AK-47, Desert Eagle] }; a match that ends with no death calls it with lost []; the list is empty again after the first ended update and whenever the phase is menu or loadout', () => {
    const endPanel = { root: document.createElement('div'), sync: vi.fn() }
    make(0, endPanel)
    state.player.loadout = { primary: 'ak47', primary2: null, secondary: 'deagle' }
    state.phase = 'ended'
    hud.update(state, [kill({ actorId: 2, targetId: ME })], 16)
    expect(endPanel.sync).toHaveBeenCalledTimes(1)
    expect(endPanel.sync).toHaveBeenLastCalledWith({ enter: true, lost: ['AK-47', 'Desert Eagle'] })
    hud.update(state, [], 16)
    expect(endPanel.sync).toHaveBeenCalledTimes(1)
    state.phase = 'live'
    hud.update(state, [], 16)
    state.phase = 'ended'
    hud.update(state, [], 16)
    expect(endPanel.sync).toHaveBeenCalledTimes(2)
    expect(endPanel.sync).toHaveBeenLastCalledWith({ enter: true, lost: [] }) // emptied by the first ended update
    state.phase = 'live'
    hud.update(state, [kill({ actorId: 2, targetId: ME })], 16)
    state.phase = 'menu'
    hud.update(state, [], 16)
    state.phase = 'ended'
    hud.update(state, [], 16)
    expect(endPanel.sync).toHaveBeenLastCalledWith({ enter: true, lost: [] }) // emptied by the menu phase
  })

  it('the end screen with a buy section uses the 44 px result and 26 px score lines and the panel sits between the score and Continue', () => {
    const endPanel = { root: document.createElement('div'), sync: vi.fn() }
    make(0, endPanel)
    expect([q('end-result').style.fontSize, q('end-result').style.lineHeight, q('end-score').style.fontSize, q('end-score').style.lineHeight]).toEqual(['44px', '44px', '26px', '26px'])
    expect([...q('screen-end').children]).toEqual([q('end-result'), q('end-score'), endPanel.root, q('end-continue')])
  })

  it('with a pistol-only loadout slot-1 reads `1 P-10` and slot-2 and slot-3 are empty; with { ak47, null, glock18 } slot-1 reads `1 AK-47`, slot-2 is empty and slot-3 reads `3 Glock-18`', () => {
    equip(state.player, 'p10', null)
    hud.update(state, [], 16)
    expect([1, 2, 3].map((n) => q(`slot-${n}`).textContent)).toEqual(['1 P-10', '', ''])
    equip(state.player, 'ak47', 'glock18')
    hud.update(state, [], 16)
    expect([1, 2, 3].map((n) => q(`slot-${n}`).textContent)).toEqual(['1 AK-47', '', '3 Glock-18'])
  })
})

describe('gun prompt and the lost line (BL-208 rule 3, BL-207 rule 7)', () => {
  const lying = (z: number) => ({ id: 1, weapon: 'ak47', mag: 1, reserve: 1, pos: [0, 0, z] as [number, number, number], dropTick: 0 })
  const prompt = (): [string, boolean] => {
    hud.update(state, [], 16)
    return [q('gun-prompt').textContent!, q('gun-prompt').style.display !== 'none']
  }
  it('gun-prompt reads "E: take AK-47" for the gun E would take and is hidden with none in reach, in the switch lock, when dead and outside live', () => {
    state.phase = 'live'
    state.player.pos = [0, 0, 0]
    expect(prompt()).toEqual(['', false])
    state.guns = [lying(1)]
    expect(prompt()).toEqual(['E: take AK-47', true])
    state.guns = [lying(1.3)]
    expect(prompt()[1]).toBe(false)
    state.guns = [lying(1)]
    state.player.switchLock = 3
    expect(prompt()[1]).toBe(false)
    state.player.switchLock = 0
    state.player.alive = false
    expect(prompt()[1]).toBe(false)
    state.player.alive = true
    state.phase = 'paused'
    expect(prompt()[1]).toBe(false)
  })
  it('after a take and a death the lost line names the bought gun and not the taken one', () => {
    document.body.innerHTML = ''
    hud = createHud(document, saltworks, document.body, () => {}, { session: createEconomy(memoryStorage()) })
    state.player.ownLoadout = { primary: 'ak47', primary2: null, secondary: 'p10' }
    state.player.loadout = { primary: 'awp', primary2: null, secondary: 'p10' }
    hud.update(state, [{ type: 'kill', tick: 1, actorId: 2, targetId: 1, weapon: 'kestrel' }, { type: 'spawn', tick: 200, actorId: 1 }], 16)
    expect(q('ammo-toast').textContent).toBe('AK-47 lost')
  })
})
