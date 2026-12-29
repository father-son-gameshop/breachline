// The Sandgate layout played by the real sim (BL-211 rules 4 to 6): bots walk every route, a full bot match has no stuck bot, and things rest on raised ground.
import { describe, expect, it } from 'vitest'
import { build } from '../../scripts/build-sandgate.mjs'
import type { MapData, Vec3 } from '../map/map'
import { sandgate } from '../map/sandgate'
import { bury, botWorld, sim } from '../testing/helpers'
import { dropGuns } from './drops'
import { SAME_LEVEL, astar, navOf, snap } from './nav'
import { gunInReach } from './selectors'
import { allActors, createActor, equip } from './state'
import { MOVE, ticks } from './tuning'

const { plan } = build()
type Rect = { x0: number; z0: number; x1: number; z1: number }
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2])
const gate = (id: string): Rect => plan.gates.find((g) => g.id === id)!
const inside = (g: Rect, p: Vec3) => p[0] >= g.x0 && p[0] <= g.x1 && p[2] >= g.z0 && p[2] <= g.z1
const quiet: MapData = { ...sandgate, rounds: false, elimination: false }
/** The map with these places shut for the path search. */
const shut = (rects: Rect[]): MapData => {
  const pos = new Map(sandgate.waypoints.map((w) => [w.id, w.pos]))
  const crosses = ([a, b]: [number, number]) => {
    const [p, q] = [pos.get(a)!, pos.get(b)!]
    return Array.from({ length: 51 }, (_, i) => i / 50).some((t) => rects.some((g) => inside(g, [p[0] + (q[0] - p[0]) * t, 0, p[2] + (q[2] - p[2]) * t])))
  }
  return { ...quiet, edges: sandgate.edges.filter((e) => !crosses(e)) }
}
const point = (id: string) => sandgate.capturePoints.find((c) => c.id === id)!.pos
const pad = (team: 'A' | 'B') => sandgate.spawns.filter((s) => s.team === team)[2]!.pos
const yard = plan.stairs.find((s) => s.id === 'start west')!

describe('sandgate in play (BL-209 to BL-211)', () => {
  // [route, team, site, the gates it goes through, what is shut to leave only this route]
  const ROUTES: [string, 'A' | 'B', 'A' | 'B', string[], Rect[]][] = [
    ['long', 'A', 'A', ['long'], [gate('middle'), gate('short'), gate('upper tunnel')]],
    ['short', 'A', 'A', ['short'], [gate('long'), gate('middle'), gate('upper tunnel')]],
    ['middle to A', 'A', 'A', ['middle', 'defenders to A'], [gate('long'), gate('short'), gate('upper tunnel')]],
    ['upper tunnel', 'A', 'B', ['upper tunnel'], [gate('long'), gate('middle'), gate('short')]],
    ['lower tunnel', 'A', 'B', ['lower tunnel', 'upper tunnel'], [gate('long'), gate('middle'), gate('short'), yard]],
    ['middle to B', 'A', 'B', ['middle', 'defenders to B'], [gate('long'), gate('short'), gate('upper tunnel')]],
    ['defenders to A', 'B', 'A', ['defenders to A'], [gate('middle'), gate('short'), gate('long')]],
    ['defenders to B', 'B', 'B', ['defenders to B'], [gate('middle'), gate('upper tunnel')]],
  ]
  it.each(ROUTES)('a bot walks %s to the site and back without a jump or a stop', (route, team, site, gates, closed) => {
    const nav = navOf(shut(closed))
    const w = sim(quiet)
    const body = w.state.player
    const [from, to] = [pad(team), point(site)]
    body.pos = [...from]
    for (const [a, b] of [[from, to], [to, from]] as const) {
      // the bots' own path search, arrival rule and walking speed
      const path = astar(nav, snap(quiet, body.pos), snap(quiet, b))
      expect(path, `${route}: a path from ${a}`).not.toBeNull()
      const length = path!.slice(1).reduce((s, n, i) => s + flat(nav.pos[path![i]!]!, nav.pos[n]!), 0)
      const seen = new Set<string>()
      let t = 0
      for (const n of path!) {
        const at = nav.pos[n]!
        for (let i = 0; !(flat(body.pos, at) < 0.7 && Math.abs(body.pos[1] - at[1]) < SAME_LEVEL); i++, t++) {
          expect(i, `${route}: stopped at ${body.pos} on the way to ${at}`).toBeLessThan(ticks(4))
          w.tick(1, { moveZ: 1, yaw: Math.atan2(body.pos[0] - at[0], body.pos[2] - at[2]) })
          expect(body.grounded, `${route}: left the ground at ${body.pos}`).toBe(true)
          for (const g of plan.gates) if (inside(g, body.pos)) seen.add(g.id)
        }
      }
      expect([...seen]).toEqual(expect.arrayContaining(gates))
      expect(t / 60, `${route}: slower than 1.25 times its length at a walk`).toBeLessThan((1.25 * length) / MOVE.walk + 1)
    }
  })

  // seeds 3, 6, 7, 10, 13, 15 and 24 had a stuck bot before 2026-12-28: teammates in the upper tunnel bend, a bot to and fro above the middle steps and in the middle gates
  const MATCHES: [number, 'buried' | 'idle'][] = [[1, 'buried'], [2, 'buried'], [6, 'buried'], [10, 'buried'], [15, 'buried'], [24, 'buried'], [3, 'idle'], [6, 'idle'], [7, 'idle'], [13, 'idle']]
  it.each(MATCHES)('a full bot match runs to 8 round wins and no bot is stuck (seed %i, player %s)', (seed, player) => {
    const w = botWorld(sandgate, { seed })
    const actors = allActors(w.state)
    expect(actors).toHaveLength(10)
    if (player === 'buried') bury(w.state.player)
    const SAMPLE = 30
    const WIN = ticks(10) / SAMPLE
    const last = new Map<number, Vec3[]>()
    const stuck: string[] = []
    let n = 0
    for (; w.state.phase === 'live' && n < ticks(105 + 13) * 30; n += SAMPLE) {
      w.tick(SAMPLE)
      for (const a of w.state.bots) {
        const b = w.brains.bots[a.id]!
        const held = (b.state === 'ENGAGE' || b.state === 'RETREAT') && sandgate.coverPoints.some((c) => Math.hypot(flat(c.pos, a.pos), c.pos[1] - a.pos[1]) <= 1.5)
        // C12: alive, not looking round in SEEK, not in the freeze, not at cover, within 0.5 m for 10 s; flat, so a bot that hops on the spot is stuck
        if (!a.alive || (b.state === 'SEEK' && !b.moving) || w.state.round!.freeze > 0 || held) last.set(a.id, [])
        const h = [...(last.get(a.id) ?? []), [...a.pos] as Vec3].slice(-WIN - 1)
        last.set(a.id, h)
        if (h.length > WIN && h.every((p) => h.every((q) => flat(p, q) < 0.5))) stuck.push(`bot ${a.id} ${b.state} at ${a.pos.map((v) => v.toFixed(1))}, tick ${w.state.tick}`)
      }
    }
    expect(stuck).toEqual([])
    expect(w.state.phase).toBe('ended')
    expect(Math.max(...Object.values(w.state.round!.wins))).toBe(8)
  }, 120_000)

  it('a gun dropped, a frag and a smoke rest on the raised floor', () => {
    const [x, y, z] = point('A')
    expect(y).toBe(2.4)
    const w = sim(quiet)
    const dead = createActor(50, 'B', [x, y, z], 0)
    equip(dead, 'kestrel', 'p10')
    Object.assign(dead, { alive: false, deathTick: w.state.tick })
    w.state.bots.push(dead)
    dropGuns(w.state)
    w.state.bots.pop()
    expect(w.state.guns.map((g) => g.pos)).toEqual([[x, y, z]])
    w.state.player.pos = [x + 1, y, z]
    expect(gunInReach(w.state, w.state.player)?.weapon).toBe('kestrel')
    w.state.player.pos = [...pad('A')]
    for (const [id, kind] of [[900, 'frag'], [901, 'smoke']] as const) w.state.projectiles.push({ id, kind, ownerId: 1, pos: [x, y + 1.5, z], vel: [1, 0, 0], fuseTicks: 600 })
    w.tick(240)
    const lying = w.state.projectiles
    expect(lying.map((p) => p.kind)).toEqual(['frag', 'smoke'])
    for (const p of lying) {
      expect(p.pos[1]).toBeGreaterThanOrEqual(y)
      expect(p.pos[1]).toBeLessThan(y + 0.3)
    }
  })
})
