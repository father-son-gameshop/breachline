import { describe, expect, it } from 'vitest'
import { stateLine } from './stateline.js'

describe('stateLine (C14)', () => {
  it('carries guardSlot and the brain state ORBIT in the actor entries (BL-142, BL-143): 1 to 5 for a bodyguard, null for the others', () => {
    const bot = (id, state, guardSlot) => ({ id, team: 'A', pos: [id, 0, 0], alive: true, hp: 100, armour: 0, slot: 0, mag: 30, mags: [0, 0, 0], reserve: [0, 0, 0], state, guardSlot })
    const v = { tick: 60, player: { id: 1, pos: [0, 0, 0], hp: 100, armour: 0, weapon: 'kestrel', mag: 30, reserve: [0, 0, 0], refill: [0, 0, 0], alive: true, slot: 0, mags: [0, 0, 0] }, score: { A: 0, B: 0 }, bots: [bot(2, 'GUARD', 1), bot(6, 'ORBIT', 5), bot(7, 'ROAM', null)], points: [], pickups: [] }
    const actors = stateLine(v).actors
    expect(actors.slice(1).map((a) => [a.id, a.state, a.guardSlot])).toEqual([[2, 'GUARD', 1], [6, 'ORBIT', 5], [7, 'ROAM', null]])
  })

  it("carries the player's grenades (BL-55)", () => {
    const v = { tick: 60, player: { id: 1, pos: [0, 0, 0], hp: 100, armour: 0, weapon: 'kestrel', mag: 30, reserve: [0, 0, 0], refill: [0, 0, 0], grenades: 19, alive: true, slot: 0, mags: [0, 0, 0] }, score: { A: 0, B: 0 }, bots: [], points: [], pickups: [] }
    expect(stateLine(v).player.grenades).toBe(19)
  })

  it('carries the animals with id, kind, rounded pos, hp and the Raker\'s targetId (BL-140, BL-147, BL-148), and [] for a page that reports none', () => {
    const v = { tick: 60, player: { id: 1, pos: [0, 0, 0], hp: 100, armour: 0, weapon: 'kestrel', mag: 30, reserve: [0, 0, 0], refill: [0, 0, 0], alive: true, slot: 0, mags: [0, 0, 0] }, score: { A: 0, B: 0 }, bots: [], points: [], pickups: [] }
    expect(stateLine(v).animals).toEqual([])
    const animals = [{ id: 1, kind: 'brindle', pos: [170.004, 0, 135], hp: 100, targetId: null }, { id: 5, kind: 'raker', pos: [180, 0, 229.996], hp: 299.6, targetId: 7, path: [1, 2] }]
    expect(stateLine({ ...v, animals }).animals).toEqual([{ id: 1, kind: 'brindle', pos: [170, 0, 135], hp: 100, targetId: null }, { id: 5, kind: 'raker', pos: [180, 0, 230], hp: 300, targetId: 7 }])
  })
})
