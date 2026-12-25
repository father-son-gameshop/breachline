// The sim side of the bolt cycle through the production path: a player holding the Longwatch or the AWP, stepped with `step` (BL-160, BL-161).
import { describe, expect, it } from 'vitest'
import { arena, sim, type Held } from '../testing/helpers'
import { boltWindow, ownBoltShot } from './bolt'
import { adsZoom, scopeShown } from './selectors'
import { PLAYER_ID, buttonMask, emptyFrame, equip, random } from './state'
import { step } from './step'
import { aimLineAngles, spreadRad } from './weapons'
import { ADS_ZOOM, AMMO, GUNS, MATCH, MOVE, SPREAD, SWITCH_TIME, fireInterval, ticks } from './tuning'

type Sim = ReturnType<typeof sim>
const rad = (deg: number): number => (deg * Math.PI) / 180
const GUN_IDS = ['longwatch', 'awp'] as const
const I = (g: string): number => fireInterval(GUNS[g]!)
const A = (g: string): number => ticks(GUNS[g]!.ads)
const W = boltWindow

/** A player holding `gun` with `mag` rounds in the magazine and `reserve` behind it, aimed (the button held until the aim is full) unless `aim` is false. */
function rig(gun: string, o: { mag?: number; reserve?: number; aim?: boolean; secondary?: string; primary2?: string | null; wall?: boolean } = {}): Sim {
  const s = sim(arena(o.wall ? [{ min: [30, 0, 18], max: [70, 12, 20] }] : [])) // the wall 30 m ahead of the player (who faces -z) gives a shot a world impact to measure
  const p = s.state.player
  equip(p, gun, o.secondary ?? 'kestrel', o.primary2 ?? null)
  p.mag = o.mag ?? 5
  p.reserve[0] = o.reserve ?? GUNS[gun]!.reserve!
  if (o.aim !== false) s.tick(A(gun) + 10, { buttons: ['ads'] })
  return s
}
/** Ticks since the player's last shot (the `s` of the specs). */
const since = (s: Sim): number => s.state.tick - s.state.player.lastShotTick
/** Presses fire for one tick (with `held` otherwise) and returns the tick of the shot. */
function shoot(s: Sim, held: Held = { buttons: ['ads'] }): number {
  s.tick(1, { ...held, buttons: [...(held.buttons ?? []), 'fire'] })
  return s.state.player.lastShotTick
}
const reloadStarts = (s: Sim): number[] => s.events.filter((e) => e.type === 'reload' && !e.done).map((e) => e.tick)
const shots = (s: Sim): number[] => s.events.filter((e) => e.type === 'shot').map((e) => e.tick)

/** Steps one tick at a time to s = `to`; `held(s)` gives the input of the tick that ends at `s`; `at(s)` is called after it. */
function walk(s: Sim, to: number, held: (s: number) => Held, at: (s: number) => void): void {
  while (since(s) < to) {
    const next = since(s) + 1
    s.tick(1, held(next))
    at(next)
  }
}

/**
 * Fires one shot and returns the yaw and pitch it really flew (from the origin to the world impact of its `hit` event) beside the two the spec predicts: `aimLineAngles` with the two draws of the
 * rng and the aim the actor had BEFORE the tick (what the shot must read), and with the aim one drop step lower (what a shot that read the dropped aim would fly).
 */
function flown(s: Sim, held: Held): { actual: [number, number]; want: [number, number]; dropped: [number, number] } {
  const p = s.state.player
  const probe = { rng: s.state.rng }
  const draws: [number, number] = [random(probe), random(probe)]
  const at = (adsT: number): [number, number] => {
    const a = aimLineAngles({ ...p, adsT }, draws)
    return [a.yaw, a.pitch]
  }
  const want = at(p.adsT)
  const dropped = at(Math.max(0, p.adsT - 1 / 6))
  const n0 = s.events.length
  s.tick(1, { ...held, buttons: [...(held.buttons ?? []), 'fire'] })
  const fresh = s.events.slice(n0)
  const shot = fresh.find((e) => e.type === 'shot')!
  const hit = fresh.find((e) => e.type === 'hit' && e.targetId === undefined)!
  const d = [hit.pos![0] - shot.pos![0], hit.pos![1] - shot.pos![1], hit.pos![2] - shot.pos![2]] as const
  return { actual: [Math.atan2(-d[0], -d[2]), Math.asin(d[1] / Math.hypot(...d))], want, dropped }
}

describe('the aim rule of the player after a bolt-gun shot (BL-160)', () => {
  it.each([['longwatch', 1], ['awp', 1], ['longwatch', 20 / 27], ['awp', 28 / 30]] as const)('the shot itself flies with the aim it had before its tick: %s at adsT %s (the line it flew is the spec\'s aimLineAngles, not the one after the drop)', (g, aim) => {
    const s = rig(g, { mag: 2, wall: true })
    if (aim < 1) {
      shoot(s)
      walk(s, I(g) - 1, (k) => (k >= 60 ? { buttons: ['ads'] } : {}), () => {})
      expect(Math.abs(s.state.player.adsT - aim)).toBeLessThan(1e-9)
    }
    const r = flown(s, { buttons: ['ads'] })
    const err = (a: [number, number], b: [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1])
    expect(err(r.actual, r.want), 'the line flown is the one of the aim before the tick').toBeLessThan(1e-6)
    expect(err(r.dropped, r.want), 'the check can tell the aims apart').toBeGreaterThan(1e-5)
  })

  it.each(GUN_IDS)('a %s shot fired at full aim uses the aimed spread, then adsT falls by 1/6 a tick, is 0 within 1e-12 at s = 5 and exactly 0 from s = 6, and zoom and scope follow', (g) => {
    const s = rig(g)
    const p = s.state.player
    expect(1 - p.adsT).toBeLessThan(1e-9)
    expect(spreadRad(p)).toBeCloseTo(rad(SPREAD.hipDeg[g]!) * SPREAD.adsFactor, 12)
    expect(scopeShown(s.state, PLAYER_ID)).toBe(true)
    const before = p.adsT
    shoot(s)
    const seen: number[] = [p.adsT]
    const shown: boolean[] = [scopeShown(s.state, PLAYER_ID)]
    const zoom: number[] = [adsZoom(s.state, PLAYER_ID)]
    walk(s, 12, () => ({ buttons: ['ads'] }), () => {
      seen.push(p.adsT)
      shown.push(scopeShown(s.state, PLAYER_ID))
      zoom.push(adsZoom(s.state, PLAYER_ID))
    })
    expect(seen.length).toBe(13)
    expect(Math.abs(seen[0]! - (before - 1 / 6))).toBeLessThan(1e-12)
    for (let k = 0; k < 5; k++) expect(seen[k]!).toBeGreaterThan(seen[k + 1]!)
    expect(seen[5]!).toBeLessThan(1e-12)
    for (let k = 6; k <= 12; k++) expect(seen[k]!).toBe(0)
    expect(shown.every((x) => !x)).toBe(true) // the overlay is off from the tick of the shot
    expect(zoom.length).toBe(13)
    zoom.forEach((z, k) => expect(z).toBeCloseTo(1 + (ADS_ZOOM[g]! - 1) * seen[k]!, 12)) // the field of view follows the fall
    expect(zoom[6]).toBe(1)
  })

  it.each(GUN_IDS)('the aim button held through the window: adsT is exactly 0 for s 6 to W - 1, rises by 1 / A a tick from s = W, is full at s = W + A - 1, and scopeShown is true first at s = 69 (Longwatch) and 76 (AWP)', (g) => {
    const s = rig(g)
    const p = s.state.player
    shoot(s)
    const ads: number[] = [p.adsT]
    const shown: boolean[] = [scopeShown(s.state, PLAYER_ID)]
    walk(s, W(g) + A(g) + 4, () => ({ buttons: ['ads'] }), () => {
      ads.push(p.adsT)
      shown.push(scopeShown(s.state, PLAYER_ID))
    })
    expect(ads.length).toBe(W(g) + A(g) + 5)
    for (let k = 6; k < W(g); k++) expect(ads[k], `s=${k}`).toBe(0)
    for (let n = 1; n <= A(g); n++) expect(Math.abs(ads[W(g) + n - 1]! - n / A(g)), `n=${n}`).toBeLessThan(1e-9)
    expect(Math.abs(1 - ads[W(g) + A(g) - 1]!)).toBeLessThan(1e-9)
    expect(shown.indexOf(true)).toBe(g === 'longwatch' ? 69 : 76)
    expect(shown.slice(shown.indexOf(true)).every((x) => x)).toBe(true)
  })

  it.each([['longwatch', 20 / 27], ['awp', 28 / 30]] as const)('the aim button released in the window and held again at s = 60 gives adsT 20/27 (Longwatch) and 28/30 (AWP) read at the next shot (%s), and that shot has the matching spread and restarts the drop', (g, want) => {
    const s = rig(g, { mag: 2 })
    const p = s.state.player
    const t0 = shoot(s)
    walk(s, I(g) - 1, (k) => (k >= 60 ? { buttons: ['ads'] } : {}), () => {})
    expect(Math.abs(p.adsT - want)).toBeLessThan(1e-9)
    expect(Math.abs(spreadRad(p) - rad(SPREAD.hipDeg[g]!) * (1 + (SPREAD.adsFactor - 1) * want))).toBeLessThan(1e-12)
    const t1 = shoot(s)
    expect(t1 - t0).toBe(I(g))
    expect(ownBoltShot(s.state.tick, p)).toBe(0)
    expect(Math.abs(p.adsT - (want - 1 / 6))).toBeLessThan(1e-9) // the drop runs again from the aim it had
  })

  it('the aim button released at the shot and not pressed again leaves adsT 0 and the scope off until the next press', () => {
    const s = rig('longwatch')
    const p = s.state.player
    shoot(s, {}) // fired aimed, but the button is not held on the tick of the shot
    const seen: number[] = []
    const shown: boolean[] = []
    walk(s, 110, () => ({}), () => {
      seen.push(p.adsT)
      shown.push(scopeShown(s.state, PLAYER_ID))
    })
    expect(seen.length).toBe(110)
    expect(seen.slice(5).every((v) => v === 0)).toBe(true)
    expect(shown.every((x) => !x)).toBe(true)
    s.tick(5, { buttons: ['ads'] })
    expect(p.adsT).toBeCloseTo(5 / 27, 12)
  })

  it('a bot and a bodyguard with the Longwatch keep adsT as the old ease gave it over 200 ticks of a recorded input, shots included', () => {
    const s = sim(arena())
    // two AI actors: id 2 a bot, id 3 a bodyguard of the player; both carry the Longwatch
    const mk = (id: number, x: number, guard: boolean) => {
      const a = structuredClone(s.state.player)
      a.id = id
      a.team = guard ? 'A' : 'B'
      a.pos = [x, 0, 20]
      a.guardOf = guard ? PLAYER_ID : null
      equip(a, 'longwatch', 'kestrel')
      a.mag = 5
      a.reserve[0] = 15
      s.state.bots.push(a)
      return a
    }
    const bots = [mk(2, 30, false), mk(3, 70, true)]
    let ref = [0, 0]
    let shotsSeen = 0
    for (let t = 1; t <= 200; t++) {
      const frames = { [PLAYER_ID]: { ...emptyFrame(PLAYER_ID), seq: t } } as Record<number, ReturnType<typeof emptyFrame>>
      for (const b of bots) frames[b.id] = { ...emptyFrame(b.id), seq: t, buttons: buttonMask('ads') | ((t - 1) % 85 === 0 ? buttonMask('fire') : 0) }
      shotsSeen += step(s.state, frames, s.map).filter((e) => e.type === 'shot' && e.actorId !== PLAYER_ID).length
      bots.forEach((b, i) => {
        ref[i] = Math.min(1, Math.max(0, ref[i]! + (b.ads ? 1 : -1) / A('longwatch')))
        expect(b.adsT, `bot ${b.id} tick ${t}`).toBe(ref[i])
      })
    }
    expect(shotsSeen).toBe(6) // 3 shots each at ticks 1, 86, 171, all fired while aimed
    expect(ref[0]).toBe(1)
  })

  it('ownBoltShot is null at a match start, after a Kestrel shot and a quick or a late switch to the Longwatch, and after a Longwatch shot and a switch to the AWP; it is s for the shooting gun, through a sprint inside the window and a switch away and back; it is null once s reaches fireInterval', () => {
    const s = rig('longwatch', { mag: 3, aim: false, primary2: 'awp', secondary: 'kestrel' })
    const p = s.state.player
    expect(ownBoltShot(s.state.tick, p)).toBeNull() // a match start
    const t0 = shoot(s, {})
    expect(ownBoltShot(s.state.tick, p)).toBe(0)
    // a sprint that starts at s = 1 and ends at s = 5 assigns fireLock 9 and does not disturb s
    s.tick(1, { moveZ: 1, buttons: ['sprintToggle'] })
    expect(p.sprinting).toBe(true)
    s.tick(3, { moveZ: 1 })
    s.tick(1, {})
    expect(p.sprinting).toBe(false)
    expect(p.fireLock).toBe(9)
    expect(ownBoltShot(s.state.tick, p)).toBe(5)
    // away to the Kestrel and back to the Longwatch inside the window: s keeps counting
    s.tick(1, { buttons: ['weapon3'] })
    expect(p.weapon).toBe('kestrel')
    expect(ownBoltShot(s.state.tick, p)).toBeNull()
    s.tick(1, { buttons: ['weapon1'] })
    expect(p.weapon).toBe('longwatch')
    expect(ownBoltShot(s.state.tick, p)).toBe(since(s))
    expect(since(s)).toBe(7)
    s.tick(I('longwatch') - 1 - 7, {})
    expect(ownBoltShot(s.state.tick, p)).toBe(I('longwatch') - 1)
    s.tick(1, {})
    expect(ownBoltShot(s.state.tick, p)).toBeNull()
    expect(s.state.tick - t0).toBe(I('longwatch'))
    // a shot of the Longwatch, then the AWP in slot 2: null
    const w = rig('longwatch', { mag: 3, aim: false, primary2: 'awp' })
    shoot(w, {})
    w.tick(1, { buttons: ['weapon2'] })
    expect(w.state.player.weapon).toBe('awp')
    expect(ownBoltShot(w.state.tick, w.state.player)).toBeNull()
    // a Kestrel shot, then a quick (s = 1) and a late (s = 100) switch to the Longwatch
    for (const wait of [0, 99]) {
      const k = rig('kestrel', { mag: 30, aim: false, secondary: 'longwatch' })
      shoot(k, {})
      k.tick(wait, {})
      k.tick(1, { buttons: ['weapon3'] })
      expect(k.state.player.weapon).toBe('longwatch')
      expect(ownBoltShot(k.state.tick, k.state.player), `wait ${wait}`).toBeNull()
    }
  })

  it('a second Longwatch shot at s = 20 (after a sprint that ended at s = 10) restarts the cycle: ownBoltShot is 0 at that tick, the drop runs again, and the auto-reload clock counts from the new shot', () => {
    const s = rig('longwatch', { mag: 2, reserve: 15, aim: false })
    const p = s.state.player
    const t0 = shoot(s, {})
    s.tick(1, { moveZ: 1, buttons: ['sprintToggle'] })
    expect(p.sprinting).toBe(true)
    walk(s, 9, () => ({ moveZ: 1 }), () => {})
    s.tick(1, {}) // s = 10: no move input ends the sprint, fireLock 9
    expect(p.sprinting).toBe(false)
    walk(s, 19, () => ({}), () => {})
    p.adsT = 0.6 // white box: an aim in hand, so the restart of the drop is visible
    const t1 = shoot(s, {})
    expect(t1 - t0).toBe(20)
    expect(ownBoltShot(s.state.tick, p)).toBe(0)
    expect(p.adsT).toBeCloseTo(0.6 - 1 / 6, 12) // the drop (the ease would give 0.6 - 1/27)
    expect(p.mag).toBe(0)
    walk(s, W('longwatch') - 1, () => ({}), () => expect(p.reloading).toBe(false))
    s.tick(1, {})
    expect(reloadStarts(s)).toEqual([t1 + W('longwatch')])
  })

  it('a switch inside the window sets adsT 0 and blocks the aim for the switch lock; a reload started inside it (R at s = 20) leaves adsT 0', () => {
    const s = rig('longwatch', { mag: 3 })
    const p = s.state.player
    shoot(s)
    walk(s, 20, () => ({ buttons: ['ads'] }), () => {})
    s.tick(1, { buttons: ['ads', 'weapon3'] })
    expect(p.adsT).toBe(0)
    let blocked = 0
    while (p.switchLock > 0) {
      expect(p.ads).toBe(false)
      expect(p.adsT).toBe(0)
      blocked++
      s.tick(1, { buttons: ['ads'] })
    }
    expect(blocked).toBe(ticks(SWITCH_TIME))
    s.tick(3, { buttons: ['ads'] })
    expect(p.ads).toBe(true)
    expect(p.adsT).toBeGreaterThan(0)

    const r = rig('longwatch', { mag: 3 })
    shoot(r)
    walk(r, 19, () => ({ buttons: ['ads'] }), () => {})
    r.tick(1, { buttons: ['ads', 'reload'] }) // R at s = 20
    expect(r.state.player.reloading).toBe(true)
    walk(r, 60, () => ({ buttons: ['ads'] }), () => expect(r.state.player.adsT).toBe(0))
  })

  it('a death inside the window ends the life: adsZoom is 1 and scopeShown false while dead, and after the respawn adsT is 0 and ownBoltShot is null; the auto reload starts none', () => {
    const s = rig('longwatch', { mag: 1 })
    const p = s.state.player
    shoot(s)
    walk(s, 3, () => ({ buttons: ['ads'] }), () => {})
    const frozen = p.adsT
    expect(frozen).toBeGreaterThan(0)
    p.hp = 0
    p.alive = false
    p.deathTick = s.state.tick
    s.tick(5, { buttons: ['ads'] })
    expect(p.adsT).toBe(frozen)
    expect(adsZoom(s.state, PLAYER_ID)).toBe(1)
    expect(scopeShown(s.state, PLAYER_ID)).toBe(false)
    s.tick(ticks(MATCH.respawn), {})
    expect(p.alive).toBe(true)
    expect(p.adsT).toBe(0)
    expect(p.lastShotWeapon).toBeNull()
    expect(ownBoltShot(s.state.tick, p)).toBeNull()
    expect(reloadStarts(s)).toEqual([])
  })

  it('the walk speed during the window is the hip speed (adsT 0) and returns to MOVE.adsWalk as the aim is full', () => {
    const s = rig('longwatch')
    const t0 = shoot(s, { buttons: ['ads'], moveZ: 1 })
    expect(t0).toBe(s.state.tick)
    const speed: number[] = [s.speed()]
    walk(s, W('longwatch') + A('longwatch') + 20, () => ({ buttons: ['ads'], moveZ: 1 }), () => speed.push(s.speed()))
    expect(speed.length).toBe(W('longwatch') + A('longwatch') + 21)
    for (let k = 30; k < W('longwatch'); k++) expect(speed[k], `s=${k}`).toBeCloseTo(MOVE.walk, 9)
    expect(speed[speed.length - 1]).toBeCloseTo(MOVE.adsWalk, 9)
  })
})

describe('the last round reloads by itself when the bolt window ends (BL-161)', () => {
  it.each([['longwatch', 3.0, 5, 10], ['awp', 3.7, 5, 5]] as const)('the player last %s round starts the reload at s = W with one reload event, reloadTicks ticks(%s), mag %s and reserve %s after the reload, with no key pressed', (g, reload, mag, reserve) => {
    const s = rig(g, { mag: 1, reserve: g === 'longwatch' ? 15 : 10 })
    const p = s.state.player
    const t0 = shoot(s)
    walk(s, W(g) - 1, () => ({}), () => expect(p.reloading).toBe(false))
    expect(reloadStarts(s)).toEqual([])
    s.tick(1, {})
    expect(since(s)).toBe(W(g))
    expect(reloadStarts(s)).toEqual([t0 + W(g)])
    expect(s.events.filter((e) => e.type === 'reload').length).toBe(1)
    expect(p.reloading).toBe(true)
    expect(p.reloadTicks).toBe(ticks(reload))
    expect(p.ads).toBe(false)
    s.tick(ticks(reload), {})
    expect(p.reloading).toBe(false)
    expect(p.mag).toBe(mag)
    expect(p.reserve[0]).toBe(reserve)
    expect(s.events.filter((e) => e.type === 'reload').map((e) => (e as { done: boolean }).done)).toEqual([false, true])
  })

  it('with reserve 0 the last round starts no reload and 20 s later BL-133 fills the gun', () => {
    const s = rig('longwatch', { mag: 1, reserve: 0 })
    const p = s.state.player
    shoot(s)
    s.tick(I('longwatch') + 20, {})
    expect(p.reloading).toBe(false)
    expect(s.events.filter((e) => e.type === 'reload')).toEqual([])
    s.tick(ticks(AMMO.refillSeconds) + 5, {})
    expect(s.events.some((e) => e.type === 'refill')).toBe(true)
    expect(p.mag).toBe(GUNS.longwatch!.mag)
    expect(reloadStarts(s)).toEqual([])
  })

  it('a Longwatch shot that is not the last round (mag 4 left) starts no reload; a Kestrel last round starts none; a bot Longwatch last round starts none', () => {
    const a = rig('longwatch', { mag: 5 })
    shoot(a)
    a.tick(I('longwatch') + 10, {})
    expect(reloadStarts(a)).toEqual([])
    expect(a.state.player.mag).toBe(4)

    const k = rig('kestrel', { mag: 1, aim: false })
    shoot(k, {})
    k.tick(100, {})
    expect(reloadStarts(k)).toEqual([])

    const b = sim(arena())
    const bot = structuredClone(b.state.player)
    bot.id = 2
    bot.team = 'B'
    bot.pos = [30, 0, 20]
    equip(bot, 'longwatch', 'kestrel')
    bot.mag = 1
    bot.reserve[0] = 15
    b.state.bots.push(bot)
    const evs: string[] = []
    for (let t = 1; t <= 150; t++) {
      const frames = { [PLAYER_ID]: { ...emptyFrame(PLAYER_ID), seq: t }, 2: { ...emptyFrame(2), seq: t, buttons: t === 1 ? buttonMask('fire') : 0 } }
      for (const e of step(b.state, frames, b.map)) if (e.type === 'shot' || e.type === 'reload') evs.push(`${e.type}${e.actorId}`)
    }
    expect(evs).toEqual(['shot2'])
    expect(bot.reloading).toBe(false)
  })

  it('the fire button held through the window and the end of the cycle starts exactly one reload and the gun fires no round during it; the aim button held through it leaves ads false and adsT 0 until the reload ends', () => {
    const s = rig('longwatch', { mag: 1 })
    const p = s.state.player
    const t0 = shoot(s, { buttons: ['ads'] })
    let n = 0
    walk(s, W('longwatch') + ticks(GUNS.longwatch!.reload) - 1, () => ({ buttons: ['ads', 'fire'] }), (k) => {
      n++
      if (k >= W('longwatch')) {
        expect(p.ads, `s=${k}`).toBe(false)
        expect(p.adsT, `s=${k}`).toBe(0)
      }
    })
    expect(n).toBe(W('longwatch') + ticks(GUNS.longwatch!.reload) - 1)
    expect(reloadStarts(s)).toEqual([t0 + W('longwatch')])
    expect(shots(s)).toEqual([t0])
    expect(p.reloading).toBe(true)
  })

  it('R pressed at s = 20 of the last round starts the reload then, and the auto start at s = W adds no second event', () => {
    const s = rig('longwatch', { mag: 1 })
    const t0 = shoot(s)
    walk(s, 19, () => ({}), () => {})
    s.tick(1, { buttons: ['reload'] })
    walk(s, W('longwatch') + 10, () => ({}), () => {})
    expect(reloadStarts(s)).toEqual([t0 + 20])
  })

  it('a crate taken at s = 100 (after I) does not start a reload by itself and a fire press does; a crate at s = 30 starts the reload at s = W with the new reserve; a crate at s = 50 starts it at s = 51', () => {
    const drop = (s: Sim): void => {
      s.state.pickups.push({ id: s.state.nextPickupId++, pos: [...s.state.player.pos], dropTick: s.state.tick })
    }
    for (const [at, expectAt] of [[30, 44], [50, 51]] as const) {
      const s = rig('longwatch', { mag: 1, reserve: 0 })
      const t0 = shoot(s)
      walk(s, at - 1, () => ({}), () => {})
      drop(s)
      s.tick(1, {})
      expect(s.state.player.reserve[0]).toBeGreaterThan(0)
      s.tick(70, {})
      expect(reloadStarts(s), `crate at ${at}`).toEqual([t0 + expectAt])
    }
    const late = rig('longwatch', { mag: 1, reserve: 0 })
    shoot(late)
    walk(late, 99, () => ({}), () => {})
    drop(late)
    late.tick(1, {})
    expect(late.state.player.reserve[0]).toBeGreaterThan(0)
    late.tick(30, {})
    expect(reloadStarts(late)).toEqual([])
    late.tick(1, { buttons: ['fire'] })
    expect(reloadStarts(late).length).toBe(1)
  })

  it('a switch to the Kestrel inside the window starts no reload for the Kestrel; a switch back to the Longwatch at s = 15 starts the reload at s = 44, at s = 30 at s = 54, at s = 60 starts none and a fire press then does; a death inside the window starts none', () => {
    for (const [back, expectAt] of [[15, 44], [30, 54], [60, null]] as const) {
      const s = rig('longwatch', { mag: 1, reserve: 15 })
      const t0 = shoot(s)
      s.tick(1, { buttons: ['weapon3'] })
      expect(s.state.player.weapon).toBe('kestrel')
      walk(s, back - 1, () => ({}), () => expect(reloadStarts(s)).toEqual([]))
      s.tick(1, { buttons: ['weapon1'] })
      expect(s.state.player.weapon).toBe('longwatch')
      walk(s, I('longwatch') + 5, () => ({}), () => {})
      expect(reloadStarts(s), `back at ${back}`).toEqual(expectAt === null ? [] : [t0 + expectAt])
      if (expectAt === null) {
        s.tick(1, { buttons: ['fire'] })
        expect(reloadStarts(s).length).toBe(1)
      }
    }
    const d = rig('longwatch', { mag: 1 })
    shoot(d)
    walk(d, 10, () => ({}), () => {})
    d.state.player.hp = 0
    d.state.player.alive = false
    d.state.player.deathTick = d.state.tick
    d.tick(100, {})
    expect(reloadStarts(d)).toEqual([])
  })

  it('a last round fired while not aimed (the aim button never pressed) starts the reload at s = 44 as an aimed one does', () => {
    const s = rig('longwatch', { mag: 1, aim: false })
    const t0 = shoot(s, {})
    s.tick(W('longwatch') + 2, {})
    expect(reloadStarts(s)).toEqual([t0 + W('longwatch')])
  })

  it.each([['longwatch', [[15, 44], [20, 44], [21, 45], [55, 79], [56, null]]], ['awp', [[15, 48], [24, 48], [25, 49], [63, 87], [64, null]]]] as const)('%s: a switch back to the gun at s_back starts the reload at s = W up to the lock-free limit, at s_back + 24 after it, and none once that is I or later (the ranges of the spec)', (g, rows) => {
    let n = 0
    for (const [back, expectAt] of rows) {
      const s = rig(g, { mag: 1, reserve: 10, aim: false })
      const t0 = shoot(s, {})
      s.tick(1, { buttons: ['weapon3'] })
      expect(s.state.player.weapon).toBe('kestrel')
      walk(s, back - 1, () => ({}), () => {})
      s.tick(1, { buttons: ['weapon1'] })
      expect(s.state.player.weapon).toBe(g)
      expect(since(s), `back ${back}`).toBe(back)
      walk(s, I(g) + 5, () => ({}), () => {})
      expect(reloadStarts(s), `${g} back at ${back}`).toEqual(expectAt === null ? [] : [t0 + expectAt])
      n++
    }
    expect(n).toBe(5)
  })

  it.each(GUN_IDS)('%s: a sprint that ends inside the window (fireLock assigned 9) still holds the aim at 0 until W, rebuilds from W, and (last round) starts the reload at W, through the production path', (g) => {
    const sprintAndEnd = (s: Sim): void => {
      s.tick(1, { moveZ: 1, buttons: ['sprintToggle'] }) // s = 1: the sprint starts (with the aim button held it would not)
      s.tick(3, { moveZ: 1 })
      s.tick(1, {}) // s = 5: no move input ends it and assigns fireLock 9
      expect(s.state.player.sprinting).toBe(false)
      expect(s.state.player.fireLock).toBe(9)
    }
    // the hold and the rebuild (3 rounds)
    const a = rig(g, { mag: 3 })
    const pa = a.state.player
    shoot(a)
    sprintAndEnd(a)
    let n = 0
    walk(a, W(g) - 1, () => ({ buttons: ['ads'] }), (k) => {
      n++
      expect(pa.adsT, `${g} s=${k}`).toBe(0) // exactly 0 from s = 6 to W - 1: the lock (9 after the sprint) is not the clock
    })
    expect(n).toBe(W(g) - 6)
    expect(pa.adsT).toBe(0)
    a.tick(1, { buttons: ['ads'] })
    expect(since(a)).toBe(W(g))
    expect(Math.abs(pa.adsT - 1 / A(g))).toBeLessThan(1e-9) // the rebuild starts at W
    // the auto reload at W (last round)
    const b = rig(g, { mag: 1, reserve: 10 })
    const t0 = shoot(b)
    sprintAndEnd(b)
    walk(b, W(g) - 1, () => ({ buttons: ['ads'] }), () => expect(b.state.player.reloading).toBe(false))
    expect(reloadStarts(b)).toEqual([])
    b.tick(1, { buttons: ['ads'] })
    expect(reloadStarts(b)).toEqual([t0 + W(g)])
  })

  it('the same seed and the same script give the same events and the same actors, with a bolt gun in the player\'s hand (aim, shot, sprint, second shot, last-round reload)', () => {
    const run = (): { json: string; shotCount: number; reloads: number } => {
      const s = rig('awp', { mag: 2 })
      shoot(s)
      s.tick(1, { moveZ: 1, buttons: ['sprintToggle'] })
      s.tick(3, { moveZ: 1 })
      s.tick(1, {})
      while (s.state.player.fireLock > 0) s.tick(1, { buttons: ['ads'] })
      shoot(s) // the last round, fired before the window of the first shot ended
      s.tick(450, { buttons: ['ads'], moveX: 0.5 })
      return { json: JSON.stringify({ events: s.events, actors: [s.state.player, ...s.state.bots], rng: s.state.rng }), shotCount: shots(s).length, reloads: reloadStarts(s).length }
    }
    const first = run()
    expect(first.shotCount).toBe(2)
    expect(first.reloads).toBe(1)
    expect(run().json).toBe(first.json)
  })
})
