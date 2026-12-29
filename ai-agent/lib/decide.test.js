import { describe, expect, it } from 'vitest'
import { MAG, PER_SHELL, RESERVE, decide, nearestVisibleEnemy, newMemory } from './decide.js'
import { bfsPath, buildNav, nearestWaypoint, segmentClear } from './geom.js'
import { floorOf, loadMap } from './maps.js'
import { GUNS } from '../../src/sim/tuning'

const wall = { min: [-5, 0, -22], max: [5, 5, -20] }
const map = (boxes = []) => ({
  boxes,
  waypoints: [
    { id: 1, pos: [0, 0, 0] },
    { id: 2, pos: [0, 0, -10] },
    { id: 3, pos: [0, 0, -30] },
    { id: 4, pos: [30, 0, 0] },
  ],
  edges: [[1, 2], [2, 3], [1, 4]],
})
const player = (over = {}) => ({ id: 1, team: 'A', pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, hp: 100, alive: true, weapon: 'kestrel', mag: 30, slot: 0, reserve: [90, 96, 36], reloading: false, stance: 'stand', sprinting: false, ads: false, ...over })
const bot = (id, pos, over = {}) => ({ id, team: 'B', pos, alive: true, hp: 100, state: 'ROAM', ...over })
const view = (p, bots) => ({ player: p, bots })
const aimTo = (from, to) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))

describe('geometry', () => {
  it('segmentClear is blocked by a box between the points and clear around it', () => {
    expect(segmentClear([wall], [0, 1, -10], [0, 1, -30])).toBe(false)
    expect(segmentClear([wall], [20, 1, -10], [20, 1, -30])).toBe(true)
    expect(segmentClear([wall], [0, 6, -10], [0, 6, -30])).toBe(true) // over the top
    expect(segmentClear([], [0, 0, 0], [1, 1, 1])).toBe(true)
  })
  it('bfsPath gives the fewest hops, [] when unreachable and one node for from = to', () => {
    const nav = buildNav(map())
    expect(bfsPath(nav, 1, 3)).toEqual([1, 2, 3])
    expect(bfsPath(nav, 4, 3)).toEqual([4, 1, 2, 3])
    expect(bfsPath(nav, 1, 1)).toEqual([1])
    const split = buildNav({ ...map(), edges: [[1, 2]] })
    expect(bfsPath(split, 1, 3)).toEqual([])
  })
  it('nearestWaypoint prefers one in line of sight', () => {
    const nav = buildNav(map([{ min: [-1, 0, -3], max: [1, 5, -2] }]))
    expect(nearestWaypoint(nav, [0, 0, -5])).toBe(2) // 5 m away and clear
    expect(nearestWaypoint(buildNav(map()), [0, 0, -4])).toBe(1)
  })
  it('nearestWaypoint skips a waypoint on another level', () => {
    const upstairs = buildNav({ boxes: [], waypoints: [{ id: 1, pos: [0, 3.4, 0] }, { id: 2, pos: [0, 0, -8] }], edges: [[1, 2]] })
    expect(nearestWaypoint(upstairs, [0, 0, -1])).toBe(2) // waypoint 1 is 1 m away flat but a floor up
    expect(nearestWaypoint(upstairs, [0, 3.4, -1])).toBe(1)
    expect(nearestWaypoint(upstairs, [0, 0.9, -1])).toBe(2) // 0.9 m is still the same level
    const lone = buildNav({ boxes: [], waypoints: [{ id: 1, pos: [0, 3.4, 0] }, { id: 2, pos: [0, 6.8, -2] }], edges: [] })
    expect(nearestWaypoint(lone, [0, 0, -1])).toBe(1) // nothing on the level: the nearest by 3D distance
  })
})

describe('the magazine sizes the robot copies', () => {
  it('MAG equals the mag of every GUNS row of src/sim/tuning.ts (BL-122)', () => {
    expect(MAG).toEqual(Object.fromEntries(Object.entries(GUNS).map(([id, g]) => [id, g.mag])))
    expect(MAG.ak47).toBe(50) // BL-176: 30 before
  })
  it("the robot's action names include the 18 gun ids: the gun in hand is the first name of each decision (BL-129, C14)", () => {
    const ids = Object.keys(GUNS)
    expect(ids).toHaveLength(18)
    expect(Object.keys(MAG).sort()).toEqual([...ids].sort())
    for (const id of ids) {
      const { names } = decide(view(player({ weapon: id, mag: MAG[id], reserve: [GUNS[id].reserve, 0, 0] }), []), newMemory(1), buildNav(map()))
      expect(names[0]).toBe(id)
    }
  })
})

describe('nearestVisibleEnemy', () => {
  it('returns the nearest enemy in line of sight within range and ignores teammates, the dead and walled-off enemies', () => {
    const p = player()
    const bots = [bot(2, [0, 0, -40]), bot(3, [0, 0, -15], { team: 'A' }), bot(4, [0, 0, -12], { alive: false }), bot(5, [0, 0, -30])]
    expect(nearestVisibleEnemy(p, bots, [])?.bot.id).toBe(5)
    expect(nearestVisibleEnemy(p, bots, [wall])?.bot.id).toBeUndefined() // 30 m and 40 m are behind the wall
    expect(nearestVisibleEnemy(p, [bot(6, [0, 0, -90])], [])).toBeNull() // out of range
  })
})

describe('decide with an enemy in sight', () => {
  const nav = buildNav(map())
  it('aims at the enemy within a few degrees', () => {
    const want = aimTo([0, 1.65, 0], [10, 1.1, -20])
    const { input } = decide(view(player({ yaw: want }), [bot(2, [10, 0, -20])]), newMemory(1), nav)
    expect(Math.abs(input.yaw - want)).toBeLessThan(3 * (Math.PI / 180))
    expect(input.pitch).toBeLessThan(0.05)
  })
  it('turns at a limited rate: a target 90 degrees away takes several decisions, and no shot until it is on target', () => {
    const mem = newMemory(1)
    const foe = bot(2, [-30, 0, 0]) // due west: yaw +90 degrees
    let yaw = 0
    const fired = []
    for (let i = 0; i < 12; i++) {
      const { input } = decide(view(player({ yaw }), [foe]), mem, nav)
      expect(Math.abs(input.yaw - yaw)).toBeLessThanOrEqual(25 * (Math.PI / 180) + 1e-9)
      yaw = input.yaw
      fired.push(input.buttons.fire)
    }
    expect(Math.abs(yaw - Math.PI / 2)).toBeLessThan(5 * (Math.PI / 180))
    expect(fired.slice(0, 3)).toEqual([false, false, false])
    expect(fired.some(Boolean)).toBe(true)
  })
  it('waits about 0.3 s after a new target appears before firing, and again for the next target', () => {
    const mem = newMemory(1)
    const ahead = (id) => [bot(id, [0, 0, -20])]
    const fire = (id) => decide(view(player(), ahead(id)), mem, nav).input.buttons.fire
    expect([fire(2), fire(2), fire(2), fire(2)]).toEqual([false, false, false, true])
    expect(fire(3)).toBe(false) // a different bot: the clock restarts
  })
  it('fires in bursts with pauses, never the whole time', () => {
    const mem = newMemory(2)
    const p = player()
    const fire = Array.from({ length: 60 }, () => decide(view(p, [bot(2, [0, 0, -12])]), mem, nav).input.buttons.fire)
    expect(fire.filter(Boolean).length).toBeGreaterThan(20)
    expect(fire.filter((f) => !f).length).toBeGreaterThan(10)
    const longest = fire.join(',').split(',false').reduce((m, run) => Math.max(m, run.split(',').filter((x) => x === 'true').length), 0)
    expect(longest).toBeLessThanOrEqual(8)
  })
  it('aims down sights beyond 15 m and fires from the hip closer', () => {
    expect(decide(view(player(), [bot(2, [0, 0, -30])]), newMemory(1), nav).input.buttons.ads).toBe(true)
    expect(decide(view(player(), [bot(2, [0, 0, -10])]), newMemory(1), nav).input.buttons.ads).toBe(false)
  })
  it('reloads with an empty magazine instead of firing', () => {
    const { input, names } = decide(view(player({ mag: 0 }), [bot(2, [0, 0, -12])]), newMemory(1), nav)
    expect(input.buttons.reload).toBe(true)
    expect(input.buttons.fire).toBe(false)
    expect(names).toContain('reload')
  })
  it('closes in when far, backs off when near, strafes either way', () => {
    expect(decide(view(player(), [bot(2, [0, 0, -40])]), newMemory(1), nav).input.moveZ).toBe(1)
    expect(decide(view(player(), [bot(2, [0, 0, -5])]), newMemory(1), nav).input.moveZ).toBe(-1)
    const mem = newMemory(3)
    const moves = new Set(Array.from({ length: 80 }, () => decide(view(player(), [bot(2, [0, 0, -15])]), mem, nav).input.moveX))
    expect(moves).toEqual(new Set([-1, 1]))
  })
})

describe('decide with no enemy in sight', () => {
  const nav = buildNav(map())
  it('walks forward toward a waypoint and pulses sprint when not sprinting', () => {
    const { input } = decide(view(player(), []), newMemory(1), nav)
    expect(input.moveZ).toBe(1)
    expect(input.buttons.sprintToggle).toBe(true)
    expect(input.buttons.fire).toBe(false)
    const sprinting = decide(view(player({ sprinting: true, vel: [0, 0, -6.5] }), []), newMemory(1), nav)
    expect(sprinting.input.buttons.sprintToggle).toBe(false)
    expect(sprinting.names).toContain('sprint')
  })
  it('turns toward the next waypoint of its path', () => {
    const mem = newMemory(1)
    mem.goal = 3
    mem.path = [2, 3]
    const { input } = decide(view(player({ pos: [0, 0, -3], yaw: 1 }), []), mem, nav)
    expect(input.yaw).toBeCloseTo(0, 5) // waypoint 2 is due north
  })
  it('reloads when the magazine is low', () => {
    const { input } = decide(view(player({ mag: 5 }), []), newMemory(1), nav)
    expect(input.buttons.reload).toBe(true)
    expect(input.buttons.sprintToggle).toBe(false)
  })
  it('presses reload when the magazine is 0 or at most 25 percent of its effective size and the reserve is above 0, and does not when the reserve is 0 or a reload is under way (BL-122)', () => {
    const reload = (over, enemies = []) => decide(view(player(over), enemies), newMemory(1), nav).input.buttons.reload
    const full = (mem, gun, mag) => decide(view(player({ weapon: gun, mag }), []), mem, nav) // the first look at a full magazine fixes its size
    for (const enemies of [[], [bot(2, [0, 0, -12])]]) expect(reload({ mag: 0 }, enemies), 'empty').toBe(true)
    expect(reload({ mag: 7 })).toBe(true) // 7 of 30 is at most a quarter (7.5)
    expect(reload({ mag: 8 })).toBe(false)
    expect(reload({ weapon: 'p10', mag: 3 })).toBe(true) // a quarter of the P-10's 12
    expect(reload({ weapon: 'p10', mag: 4 })).toBe(false)
    expect(reload({ mag: 11, attachment: 'extmag' })).toBe(true) // an Extended mag on slot 1: a quarter of 45 is 11.25
    expect(reload({ mag: 11, attachment: 'extmag', slot: 2 })).toBe(false) // it belongs to the primary only
    const own = { primary: 'kestrel', primary2: 'hornet', secondary: 'p10' }
    expect(reload({ mag: 11, attachment: 'extmag', ownLoadout: own }), 'the own primary after a take elsewhere').toBe(true)
    expect(reload({ mag: 11, attachment: 'extmag', ownLoadout: { ...own, primary: 'harrier' } }), 'a taken gun in slot 1 has no Extended mag (BL-207 rule 6)').toBe(false)
    expect(reload({ mag: 0, reserve: [0, 96, 36] }), 'reserve 0').toBe(false)
    expect(reload({ mag: 0, reserve: [0, 96, 36] }, [bot(2, [0, 0, -12])]), 'reserve 0 in a fight').toBe(false)
    expect(reload({ mag: 5, reloading: true }), 'reloading').toBe(false)
    expect(reload({ mag: 0, slot: 2, reserve: [0, 0, 36] }), 'the reserve of the slot in hand').toBe(true)
    expect(reload({ mag: 0, slot: 0, reserve: [0, 96, 36] }), 'not the reserve of another slot').toBe(false)
  })
  it('a per-shell gun is reloaded at 1 shell only out of sight; with an enemy in view only when empty (BL-122, BL-75)', () => {
    const reload = (over, enemies = []) => decide(view(player({ reserve: [32, 0, 0], slot: 0, ...over }), enemies), newMemory(1), nav).input.buttons.reload
    for (const weapon of ['xm1014', 'breaker12']) {
      expect(reload({ weapon, mag: 1 }), `${weapon} out of sight`).toBe(true)
      expect(reload({ weapon, mag: 1 }, [bot(2, [0, 0, -12])]), `${weapon} in a fight`).toBe(false)
      expect(reload({ weapon, mag: 0 }, [bot(2, [0, 0, -12])]), `${weapon} empty in a fight`).toBe(true)
    }
    expect(reload({ weapon: 'kestrel', mag: 7 }, [bot(2, [0, 0, -12])]), 'a magazine gun is unchanged').toBe(true)
  })
  it('PER_SHELL lists exactly the guns with pellets in GUNS', () => {
    expect([...PER_SHELL].sort()).toEqual(Object.keys(GUNS).filter((id) => GUNS[id].pellets).sort())
  })
  it('jumps and slides now and then while sprinting', () => {
    const mem = newMemory(4)
    const fast = player({ sprinting: true, vel: [0, 0, -6.5] })
    const out = Array.from({ length: 400 }, () => decide(view(fast, []), mem, nav).input.buttons)
    expect(out.filter((b) => b.jump).length).toBeGreaterThan(2)
    expect(out.filter((b) => b.crouch).length).toBeGreaterThan(1)
  })
  it('gets unstuck: after standing still it jumps and strafes', () => {
    const mem = newMemory(5)
    let last
    for (let i = 0; i < 12; i++) last = decide(view(player(), []), mem, nav)
    expect(last.input.buttons.jump).toBe(true)
    expect(Math.abs(last.input.moveX)).toBe(1)
  })
})

describe('decide on Longshore (BL-97)', () => {
  it("the robot's route on Longshore reaches a waypoint on floor 3", () => {
    const longshore = loadMap('longshore')
    const nav = buildNav(longshore)
    const start = nearestWaypoint(nav, longshore.spawns.find((s) => s.team === 'A').pos)
    const goal = [...nav.pos].find(([id, pos]) => floorOf(pos[1]) === 3 && bfsPath(nav, start, id).length > 0)?.[0]
    expect(goal, 'a floor-3 waypoint reachable over the edges').toBeDefined()
    const path = bfsPath(nav, start, goal)
    // walk it as the robot would: standing on each waypoint of the path, decide() drops that waypoint and heads for the next
    const mem = newMemory(1)
    mem.goal = goal
    mem.path = [...path]
    for (const id of path) {
      if (mem.path.length === 0) break // the whole rest was within 1.2 m and on the level: arrived
      const { input } = decide(view(player({ pos: nav.pos.get(id) }), []), mem, nav)
      // waypoints closer than 1.2 m on the same level are dropped together, so the rest is a suffix of the path that starts after this one
      expect(path.slice(path.length - mem.path.length)).toEqual(mem.path)
      expect(mem.path.includes(id), `after reaching waypoint ${id}`).toBe(false)
      if (mem.path.length > 0) expect(Number.isFinite(input.yaw)).toBe(true)
    }
    expect(mem.path, 'the whole route was walked').toEqual([])
    expect(Math.max(...path.map((id) => nav.pos.get(id)[1]))).toBeGreaterThanOrEqual(2 * 3.4)
  })
  it('a waypoint on the floor above the player is not reached by standing under it', () => {
    const nav = buildNav({ boxes: [], waypoints: [{ id: 1, pos: [0, 3.4, 0] }, { id: 2, pos: [0, 3.4, -10] }], edges: [[1, 2]] })
    const mem = newMemory(1)
    mem.goal = 2
    mem.path = [1, 2]
    decide(view(player({ pos: [0, 0, 0] }), []), mem, nav)
    expect(mem.path).toEqual([1, 2])
  })
})

describe('decide in general', () => {
  const nav = buildNav(map())
  it('a dead player gets an idle input and no action names', () => {
    const { input, names } = decide(view(player({ alive: false }), [bot(2, [0, 0, -10])]), newMemory(1), nav)
    expect(Object.values(input.buttons).some(Boolean)).toBe(false)
    expect(input.moveX).toBe(0)
    expect(input.moveZ).toBe(0)
    expect(names).toEqual([])
  })
  it('the same seed gives the same decisions', () => {
    const run = (seed) => {
      const mem = newMemory(seed)
      return Array.from({ length: 50 }, (_, i) => JSON.stringify(decide(view(player({ pos: [i * 0.3, 0, 0] }), [bot(2, [0, 0, -20])]), mem, nav).input))
    }
    expect(run(7)).toEqual(run(7))
    expect(run(7)).not.toEqual(run(8))
  })
  it('every input sets every button it uses, so act() never leaves one held by accident', () => {
    const { input } = decide(view(player(), []), newMemory(1), nav)
    expect(Object.keys(input.buttons).sort()).toEqual(['ads', 'crouch', 'fire', 'interact', 'jump', 'reload', 'sprintToggle', 'weapon1', 'weapon2', 'weapon3'])
  })
  it('the robot never presses the grenade key (BL-141): no `grenade` button in any input, whatever it sees', () => {
    // This passes today because decide.js never names a grenade button (the button name `grenade` is the one of state.ts BUTTONS); it guards a future edit, not the present code.
    const mem = newMemory(1)
    const views = [view(player(), []), view(player(), [bot(2, [0, 0, -10])]), view(player({ grenades: 20 }), [bot(2, [0, 0, -30]), bot(3, [5, 0, -8])])]
    for (let i = 0; i < 50; i++) for (const v of views) expect(decide(v, mem, nav).input.buttons.grenade).toBeUndefined()
    // and on the real Ridgeline map, with its graph of about 1,450 waypoints and an enemy in sight and out of it (fix-1, review 1 robot SHOULD 7)
    const ridge = loadMap('ridgeline')
    const rnav = buildNav(ridge)
    const at = ridge.spawns.find((s) => s.team === 'A').pos
    const ridgeViews = [view(player({ pos: at, grenades: 20 }), []), view(player({ pos: at, grenades: 20 }), [bot(2, [at[0] + 5, at[1], at[2]])])]
    const rmem = newMemory(1)
    for (let i = 0; i < 20; i++) for (const v of ridgeViews) expect(decide(v, rmem, rnav).input.buttons.grenade).toBeUndefined()
  })
  it('the robot never reads state().animals: a view with an `animals` array that would change a decision (a Raker beside the robot) gives the same decisions as one without (BL-141: decisions never read it, the log does)', () => {
    const animals = [{ id: 5, kind: 'raker', pos: [0.5, 0, -0.5], hp: 300, targetId: 1 }, { id: 4, kind: 'rover', pos: [0, 0, -3], hp: 100 }]
    const base = [view(player(), []), view(player(), [bot(2, [0, 0, -10])]), view(player({ pos: [3, 0, 0] }), [bot(2, [0, 0, -30])])]
    const a = newMemory(3)
    const b = newMemory(3)
    for (let i = 0; i < 60; i++) for (const v of base) expect(decide({ ...v, animals }, a, nav)).toEqual(decide(v, b, nav))
  })
})

describe('decide on the real Ridgeline navigation (BL-141 rule 5)', () => {
  const ridge = loadMap('ridgeline')
  const rnav = buildNav(ridge)
  const start = ridge.spawns.find((s) => s.team === 'A').pos
  /** Walks the waypoint path decision by decision (the player is put on the next waypoint, so each decision pops one and the goal ends and is redrawn); returns the wall time of every decision. */
  const walk = (decisions) => {
    const mem = newMemory(1)
    let pos = start
    const times = []
    for (let i = 0; i < decisions; i++) {
      const t0 = performance.now()
      decide(view(player({ pos }), []), mem, rnav)
      times.push(performance.now() - t0)
      pos = mem.path.length > 0 ? rnav.pos.get(mem.path[0]) : pos
    }
    return { mem, times }
  }
  it('plans a roam goal on the real Ridgeline graph (about 1,450 waypoints, under the 3,000 cap) and pops waypoints as the robot reaches them, without throwing (the timing is the next line)', () => {
    expect(rnav.pos.size).toBe(ridge.waypoints.length)
    const { mem } = walk(300)
    expect(mem.goal === null || rnav.pos.has(mem.goal)).toBe(true)
  })
  it.skipIf(!process.env.BREACHLINE_PERF)('the roam goal and the waypoint pop take under 5 ms a decision on Ridgeline (BL-141 rule 5; wall time, so tagged BREACHLINE_PERF)', () => {
    const { times } = walk(400)
    expect(Math.max(...times)).toBeLessThan(5)
  })
})

describe('the robot keeps its reload press honest (BL-122, BL-132 rule 11, BL-75)', () => {
  const nav = buildNav(map())
  const foe = [bot(2, [0, 0, -12])]
  const press = (over, mem = newMemory(1), enemies = []) => decide(view(player(over), enemies), mem, nav).input.buttons

  it('reloads at a quarter magazine with an enemy in view, and does not fire that decision', () => {
    const b = press({ mag: 5 }, newMemory(1), foe) // 5 of 30
    expect(b.reload).toBe(true)
    expect(b.fire).toBe(false)
    expect(press({ mag: 8 }, newMemory(1), foe).reload).toBe(false) // above a quarter: it fights on
  })
  it('lets go of reload for one decision after a press that started no reload, then presses again', () => {
    const mem = newMemory(1)
    const seq = [1, 2, 3, 4].map(() => press({ mag: 5, reloading: false }, mem).reload) // the gun never reports reloading: every press was lost
    expect(seq).toEqual([true, false, true, false])
    const ok = newMemory(1)
    expect(press({ mag: 5 }, ok).reload).toBe(true)
    expect(press({ mag: 5, reloading: true }, ok).reload).toBe(false) // under way: nothing to press
    expect(press({ mag: 5 }, ok).reload).toBe(true) // a later low magazine presses at once, no spare release
  })
  it('does not press reload while the 24-tick switch lock runs', () => {
    expect(press({ mag: 5, switchLock: 10 }).reload).toBe(false)
    expect(press({ mag: 0, switchLock: 1 }, newMemory(1), foe).reload).toBe(false)
    expect(press({ mag: 5, switchLock: 0 }).reload).toBe(true)
  })
  it('does not pulse sprint while reloading and does pulse it again after the reload', () => {
    expect(press({ mag: 5, reloading: true }).sprintToggle).toBe(false)
    expect(press({ mag: 30, reloading: false }).sprintToggle).toBe(true)
  })
  it('a dry gun is put away for another slot that has rounds, before anything else (a loaded magazine first), even with an enemy in view', () => {
    const dry = { mag: 0, reserve: [0, 96, 36] }
    for (const enemies of [[], foe]) {
      const b = press({ ...dry, mags: [0, 0, 0] }, newMemory(1), enemies)
      expect([b.weapon1, b.weapon2, b.weapon3], 'reserve only: the first slot with rounds').toEqual([false, true, false])
      expect(b.reload).toBe(false)
    }
    const loaded = press({ mag: 0, reserve: [0, 96, 0], mags: [0, 0, 12] })
    expect([loaded.weapon1, loaded.weapon2, loaded.weapon3], 'a loaded magazine first').toEqual([false, false, true])
    const none = press({ mag: 0, reserve: [0, 0, 0], mags: [0, 0, 0] }, newMemory(1), foe)
    expect([none.weapon1, none.weapon2, none.weapon3], 'every slot dry: no key').toEqual([false, false, false])
    expect(press({ ...dry, mags: [0, 0, 0], switchLock: 5 }).weapon2, 'not during the switch lock').toBe(false)
    expect(press({ mag: 0, reserve: [20, 96, 36], mags: [0, 0, 0] }).weapon2, 'reserve left in hand: it reloads instead').toBe(false)
  })
})

describe('the robot and the ammo crates (BL-132 rule 11)', () => {
  const nav = buildNav(map())
  const low = (over = {}) => player({ reserve: [22, 96, 36], ...over }) // a quarter of the Kestrel's 90 is 22.5
  const crateAt = (id, pos) => ({ id, pos, dropTick: 1 })
  const withCrates = (p, pickups, bots = []) => ({ player: p, bots, pickups })
  const moving = (i, base = {}) => low({ pos: [Math.cos(0.5 * i), 0, Math.sin(0.5 * i)], ...base }) // never "stuck": the circle covers more than 0.4 m in 8 decisions
  const toCrate = (p, c) => aimTo(p.pos, c.pos)
  it('RESERVE equals GUNS[gun].reserve for every gun id (as MAG equals the magazine sizes)', () => {
    expect(RESERVE).toEqual(Object.fromEntries(Object.entries(GUNS).map(([id, g]) => [id, g.reserve])))
    expect(RESERVE.ak47).toBe(150) // BL-176: 90 before
  })
  it('walks to a crate within 15 m when the reserve of the gun in hand is at most a quarter of its starting reserve and no enemy is in view, and does not otherwise', () => {
    const c = crateAt(1, [8, 0, 0])
    const yawAt = (p, pickups = [c], bots = []) => decide(withCrates(p, pickups, bots), newMemory(1), nav).input.yaw
    expect(yawAt(low())).toBeCloseTo(toCrate(low(), c), 5)
    expect(yawAt(player({ reserve: [22.5, 96, 36] }))).toBeCloseTo(toCrate(low(), c), 5) // exactly a quarter
    expect(yawAt(player({ reserve: [23, 96, 36] }))).not.toBeCloseTo(toCrate(low(), c), 3) // above a quarter
    expect(yawAt(low(), [crateAt(2, [0, 0, 15.5])])).not.toBeCloseTo(aimTo([0, 0, 0], [0, 0, 15.5]), 3) // 15.5 m
    expect(yawAt(low(), [crateAt(2, [15, 0, 0])])).toBeCloseTo(aimTo([0, 0, 0], [15, 0, 0]), 5) // 15 m
    expect(yawAt(low(), [crateAt(2, [0, 12, 12])])).not.toBeCloseTo(aimTo([0, 0, 0], [0, 12, 12]), 3) // 17 m in 3D
    expect(yawAt(low({ weapon: 'p10', slot: 2, reserve: [90, 96, 9] }))).toBeCloseTo(toCrate(low(), c), 5) // the gun in hand: a quarter of 36
    expect(yawAt(low({ weapon: 'p10', slot: 2, reserve: [0, 0, 36] }))).not.toBeCloseTo(toCrate(low(), c), 3) // slot 2 full: its reserve counts, not slot 1's
    const north = bot(2, [0, 0, -12])
    expect(Math.abs(yawAt(low(), [c], [north]))).toBeLessThan(26 * (Math.PI / 180)) // an enemy in view: it fights, turning toward it
  })
  it('the nearest crate is the goal', () => {
    const far = crateAt(1, [12, 0, 0])
    const near = crateAt(2, [-5, 0, 0])
    expect(decide(withCrates(low(), [far, near]), newMemory(1), nav).input.yaw).toBeCloseTo(toCrate(low(), near), 5)
  })
  it('the order is reload (magazine low, reserve above 0), then fight, then walk to a crate, then the waypoint walk', () => {
    const c = crateAt(1, [8, 0, 0])
    const a = decide(withCrates(low({ mag: 5 }), [c]), newMemory(1), nav).input
    expect(a.buttons.reload).toBe(true)
    expect(a.yaw).toBeCloseTo(toCrate(low(), c), 5) // the reload is pressed and the walk to the crate goes on
    const b = decide(withCrates(low({ mag: 0 }), [c], [bot(2, [0, 0, -12])]), newMemory(1), nav).input
    expect(b.buttons.reload).toBe(true)
    expect(b.buttons.fire).toBe(false)
    expect(b.yaw).not.toBeCloseTo(toCrate(low(), c), 3)
    const mem = newMemory(1)
    mem.skipCrates.push(1)
    expect(decide(withCrates(low(), [c]), mem, nav).input.yaw).not.toBeCloseTo(toCrate(low(), c), 3) // given up: the waypoint walk
  })
  it('the 12 s counter is cumulative: 5 s of walking, an enemy in view for 3 s, then 7 s more of walking gives up the crate', () => {
    const c = crateAt(1, [8, 0, 0])
    const mem = newMemory(1)
    let i = 0
    const walk = (k) => {
      for (let j = 0; j < k; j++) {
        const p = moving(i++)
        expect(decide(withCrates(p, [c]), mem, nav).input.yaw, `decision ${i}`).toBeCloseTo(toCrate(p, c), 5)
      }
    }
    walk(50) // 5 s
    for (let j = 0; j < 30; j++) decide(withCrates(moving(i++), [c], [bot(2, [0, 0, -12])]), mem, nav) // 3 s of fighting: not counted, not reset
    expect(mem.crateTicks).toBe(50)
    walk(70) // 7 s: 12 s in all
    const p = moving(i++)
    expect(decide(withCrates(p, [c]), mem, nav).input.yaw).not.toBeCloseTo(toCrate(p, c), 3)
    expect(mem.skipCrates).toEqual([1])
  })
  it('gives up on a crate after 12 s of walking to it, or after its route fails twice, does not choose that crate again and goes on with its waypoint walk', () => {
    const c = crateAt(1, [8, 0, 0])
    const mem = newMemory(1)
    for (let i = 0; i < 120; i++) decide(withCrates(moving(i), [c]), mem, nav)
    expect(mem.skipCrates).toEqual([])
    const p = moving(120)
    expect(decide(withCrates(p, [c]), mem, nav).input.yaw).not.toBeCloseTo(toCrate(p, c), 3)
    expect(mem.skipCrates).toEqual([1])
    for (let i = 121; i < 130; i++) expect(decide(withCrates(moving(i), [c]), mem, nav).input.yaw).not.toBeCloseTo(toCrate(moving(i), c), 3)
    // a player that never moves is stuck twice (decisions 8 and 24) and then gives up
    const still = newMemory(2)
    let last
    for (let i = 0; i < 30; i++) last = decide(withCrates(low(), [c]), still, nav)
    expect(still.crateStuck).toBe(2)
    expect(still.skipCrates).toEqual([1])
    expect(last.input.yaw).not.toBeCloseTo(toCrate(low(), c), 3)
    // a different crate gets its own counter
    const d = crateAt(2, [-8, 0, 0])
    decide(withCrates(low(), [c, d]), still, nav)
    expect(still.crateId).toBe(2)
    expect(still.crateTicks).toBe(1)
  })
  it('without pickups in the view the robot behaves as before', () => {
    expect(decide(view(low(), []), newMemory(1), nav).input.moveZ).toBe(1)
  })
})

describe('the robot and the dropped guns (BL-208 rule 5)', () => {
  const nav = buildNav(map())
  const foe = [bot(2, [0, 0, -12])]
  const gun = (over = {}) => ({ id: 1, weapon: 'ak47', mag: 30, reserve: 90, pos: [1, 0, 0], dropTick: 1, ...over })
  const press = (p, guns, bots = [], mem = newMemory(1)) => decide({ player: p, bots, guns }, mem, nav).input.buttons
  const keys = (b) => [b.weapon1, b.weapon2, b.weapon3, b.reload]
  it('the robot presses interact for a gun with more rounds when its reserve is at most a quarter, and not otherwise; with a dry gun too it presses interact and no weapon key and no reload, in a fight as out of one', () => {
    const low = (over = {}) => player({ mag: 5, reserve: [22, 96, 36], ...over })
    expect(press(low(), [gun()]).interact).toBe(true)
    expect(press(low(), [gun()]).reload).toBe(false)
    expect(press(low({ reserve: [23, 96, 36] }), [gun()]).interact).toBe(false)
    expect(press(low(), [gun({ mag: 5, reserve: 22 })]).interact).toBe(false) // no more rounds than in hand
    expect(press(low(), [gun({ pos: [1.3, 0, 0] })]).interact).toBe(false)
    expect(press(low({ switchLock: 4 }), [gun()]).interact).toBe(false)
    expect(press(low(), [gun({ mag: 1, reserve: 0 }), gun({ id: 2, pos: [1.1, 0, 0] })]).interact).toBe(false) // E would take the nearest, which has less
    for (const bots of [[], foe]) {
      const dry = player({ mag: 0, reserve: [0, 96, 36], mags: [0, 30, 12] })
      const b = press(dry, [gun()], bots)
      expect([b.interact, ...keys(b)]).toEqual([true, false, false, false, false])
    }
    const mem = newMemory(1)
    expect([press(low(), [gun()], [], mem).interact, press(low(), [gun()], [], mem).interact]).toEqual([true, false]) // never two in a row
  })
})

it('in a round freeze the robot presses nothing and keeps no stuck trail (BL-215)', () => {
  const mem = newMemory(1)
  const { input } = decide({ player: { alive: true, yaw: 1, pitch: 0 }, round: { freeze: 5 } }, mem, {})
  expect([input.moveX, input.moveZ, Object.values(input.buttons).some(Boolean), mem.trail.length]).toEqual([0, 0, false, 0])
})
