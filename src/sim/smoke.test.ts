import { describe, expect, it } from 'vitest'
import { canSee } from './bots'
import { smokeBlocks } from './smoke'
import { allActors, buttonMask, createState, emptyFrame, PLAYER_ID } from './state'
import { step } from './step'
import { SMOKE, ticks } from './tuning'
import { arena } from '../testing/helpers'

const map = arena()
const start = () => createState(map, { mode: 'tdm', difficulty: 'regular', seed: 1 })
const hold = (s: ReturnType<typeof start>, buttons: number, n = 1) => {
  for (let i = 0; i < n; i++) step(s, { [PLAYER_ID]: { ...emptyFrame(PLAYER_ID), buttons } }, map)
}
const H = buttonMask('smoke')

describe('smoke grenade (BL-201)', () => {
  it('H throws one smoke, the count drops from 30 to 29 and holding H throws no more', () => {
    const s = start()
    expect(s.player.smokes).toBe(30)
    hold(s, H, 30)
    expect(s.player.smokes).toBe(29)
    expect(s.projectiles.filter((p) => p.kind === 'smoke')).toHaveLength(1)
  })

  it('after 1.5 s a cloud opens, hurts nobody and is gone 18 s later', () => {
    const s = start()
    s.player.pitch = -Math.PI / 2 // at his own feet
    const hp = allActors(s).map((a) => a.hp)
    hold(s, H)
    hold(s, 0, ticks(SMOKE.fuse) + 120) // the fuse, then the bounces die down
    expect(s.clouds).toHaveLength(1)
    expect(allActors(s).map((a) => a.hp)).toEqual(hp)
    hold(s, 0, ticks(SMOKE.duration))
    expect(s.clouds).toHaveLength(0)
  })

  it('a smoke thrown into the sky opens no cloud in the air and one once it has come to rest on the ground', () => {
    const s = start()
    const look = (buttons: number) => step(s, { [PLAYER_ID]: { ...emptyFrame(PLAYER_ID), buttons, pitch: 1.3 } }, map) // steeply up
    look(0) // the throw takes the previous tick's aim
    look(H)
    for (let i = 0; i < ticks(SMOKE.fuse); i++) look(0)
    expect(s.clouds).toHaveLength(0) // still flying
    expect(s.projectiles[0]!.pos[1]).toBeGreaterThan(map.bounds.min[1]! + 1)
    for (let i = 0; i < 1200 && s.clouds.length === 0; i++) hold(s, 0)
    expect(s.clouds).toHaveLength(1)
    expect(s.clouds[0]!.pos[1]).toBeLessThan(map.bounds.min[1]! + SMOKE.lift + 0.5)
  })

  it('a bot does not see an enemy through, into or out of a cloud', () => {
    const s = start()
    const a = { ...s.player, pos: [50, 0, 50] as [number, number, number], yaw: 0 }
    const b = { ...s.player, pos: [50, 0, 30] as [number, number, number] }
    expect(canSee(a, b, map)).toBe(true)
    for (const z of [40, 30, 50]) expect(canSee(a, b, map, undefined, [{ id: 1, pos: [50, 1.5, z], ticksLeft: 1 }])).toBe(false)
    expect(smokeBlocks([{ id: 1, pos: [60, 1.5, 40], ticksLeft: 1 }], [50, 1.5, 50], [50, 1.5, 30])).toBe(false)
  })
})
