// Self-check of the harness's metric code (core.ts runMatch, aggregate.mjs). Plain node, no test framework: `node tools/smartbots/selfcheck.mjs`.
// It runs runMatch on a FAKE sim (hand-made state and a scripted event list, no real sim) and asserts the rules the README's metric definitions state.
// Exit code 1 and a list of failures when a rule does not hold. Not part of the root vitest or tsc (a .mjs outside `src`).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { runMatch } = await import('./core.ts') // core.ts has no imports and only erasable type syntax

const P = 1 // player
const GUARD = 2 // a guard of the player, slot 1
const FOE = 10 // an enemy, always 70 m from the player (out of the scripted player's 60 m reach, so it only roams)
const TICKS = 400

// events by the tick they carry (state.tick after the step)
const shot = (tick) => ({ type: 'shot', actorId: GUARD, tick })
const hit = (tick) => ({ type: 'hit', actorId: GUARD, targetId: FOE, damage: 20, tick })
const script = new Map()
const add = (e) => script.set(e.tick, [...(script.get(e.tick) ?? []), e])
add({ type: 'kill', targetId: P, actorId: FOE, weapon: 'kestrel', zone: 'head', tick: 120 }) // the player dies once
add({ type: 'kill', targetId: GUARD, weapon: 'link', tick: 121 }) // BL-144: the guard dies with him, no actorId
for (const t of [20, 21, 22, 23, 24]) add(shot(t)) // engagement 1: 5 shots, no hit
for (const t of [210, 211, 212, 213]) add(shot(t)) // engagement 2: 4 shots, no hit (too short to count)
for (const t of [260, 261, 262, 263, 264]) { add(shot(t)); add(hit(t)) } // engagement 3: 5 shots, all hit
// the foe sees the player: ticks 1-10 | 150-160 (a gap over 90 closes the first) | 300 and 370 (a gap of 70 stays one episode)
const sees = (now) => (now >= 1 && now <= 10) || (now >= 150 && now <= 160) || now === 300 || now === 370
const engageStart = (now) => (now >= 250 ? 250 : now >= 200 ? 200 : 0)

const body = (id, team, pos, extra = {}) => ({
  id, team, pos, vel: [0, 0, 0], yaw: 0, pitch: 0, alive: true, stance: 'stand', deathTick: -1, protectedUntil: 0, guardOf: null, guardSlot: null,
  recoil: { yaw: 0, pitch: 0 }, adsT: 0, grounded: true, weapon: 'k', damageLog: [], lastDamageTick: 0, ...extra,
})
const state = {
  tick: 0, score: { A: 0, B: 0 }, kills: 0, deaths: 0,
  player: body(P, 'A', [0, 0, 0], { reserve: [100, 100], slot: 0, mag: 10, reloading: false, switchLock: 0, sprinting: false, kills: 0, deaths: 0 }),
  bots: [body(GUARD, 'A', [2, 0, 0], { guardOf: P, guardSlot: 1 }), body(FOE, 'B', [0, 0, -70])],
}
const brains = { bots: { [GUARD]: { state: 'ENGAGE', target: FOE, errAngle: 0, engageStart: 0 }, [FOE]: { state: 'ROAM', target: null, errAngle: 0, engageStart: 0 } } }
const m = {
  createState: () => state, createBotBrains: () => brains, spawnBots: () => {}, fullReserve: () => [100, 100], buttonMask: (k) => (k === 'fire' ? 1 : 2), PLAYER_ID: P,
  thinkAll: () => {
    const now = state.tick + 1
    brains.bots[GUARD].engageStart = engageStart(now)
    return { [GUARD]: { buttons: (script.get(now) ?? []).some((e) => e.type === 'shot') ? 1 : 0, yaw: 0, pitch: 0 }, [FOE]: { buttons: 0, yaw: 0, pitch: 0 } }
  },
  step: () => (state.tick++, script.get(state.tick) ?? []),
  canSee: () => sees(state.tick + 1),
  navOf: () => ({ pos: [] }), astar: () => [], snap: () => 0, segmentClear: () => true, spreadRad: () => 0.01, aimErrorRad: () => 0.01, guardReach: () => 100,
  GUNS: { k: { mag: 10 } }, BOT: { guardLeash: 30, viewCone: 110, aimShrinkTo: 0.3 },
}
const r = runMatch(m, { boxes: [], bodyguards: 5 }, { seed: 1, ticks: TICKS, policy: 'robot', mapName: 'ridgeline' })

const failures = []
const check = (name, fn) => {
  try { fn() } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`) }
}

check('a link kill whose victim is a guard is not a player death (one player death, from the one kill of the player)', () => {
  assert.equal(r.playerDeaths.length, 1)
  assert.equal(r.playerDeaths[0].tick, 120)
})
check('a link kill is not a death of the guard or of team A; the kill of the player counts once', () => {
  assert.equal(r.G.g1?.deaths ?? 0, 0)
  assert.equal(r.G.player.deaths, 1)
  assert.equal(r.teamDeaths.A, 1)
})
check('an episode closes after a gap of more than 90 ticks and not after a gap of 70', () => {
  assert.deepEqual(r.episodes.map((e) => [e[1], e[2]]), [[1, 10], [150, 160], [300, 370]])
})
check('engagements: one entry per (guard, engageStart, target) with its shots and hits', () => {
  assert.deepEqual(r.engs.map((e) => [e[1], e[2]]), [[5, 0], [4, 0], [5, 5]])
})

if (!process.env.SB_OUT) throw new Error('selfcheck: set SB_OUT to a scratch folder outside the repo (it writes one small result file there, like the harness)')
const dir = path.join(process.env.SB_OUT, 'selfcheck')
fs.mkdirSync(dir, { recursive: true })
{
  fs.writeFileSync(path.join(dir, 'ridgeline-robot-1.json'), JSON.stringify(r))
  let S = null
  check('aggregate.mjs runs on the result', () => {
    execFileSync('node', [path.join(here, 'aggregate.mjs'), dir, 'ridgeline', 'robot', '1', '1'], { stdio: 'pipe' })
    S = JSON.parse(fs.readFileSync(path.join(dir, 'summary-ridgeline-robot.json'), 'utf8'))
  })
  check('aggregate: a zero-hit engagement needs at least 5 shots (3 engagements, 2 with 5 shots, 1 of those with no hit; the 4-shot one is not counted)', () => {
    assert.deepEqual([S.engagements.all, S.engagements.big, S.engagements.zero], [3, 2, 1])
  })
  check('aggregate: deaths a match is 1', () => assert.equal(S.playerDeaths.perMatch, 1))
}

// ---------- second fake match (BL-177): ordinary bots, a guard, a 30 m edge, near windows, a link kill of the player ----------
// Everything is static except the scripted teleports and deaths. Player P at the origin, team A. Guard G (slot 1) 2 m from him.
// Team B ordinary bots X1 X2 X3 X4 X9 stand within 6 m of P from tick 1 (their windows start at tick 1); X5 and X7 walk in at tick 100 (windows start at 100).
const G2 = 2
const [X1, X2, X3, X4, X5, X6, X7, X9] = [11, 12, 13, 14, 15, 16, 17, 19]
const [O3, T3, O4, T4] = [20, 21, 22, 23] // O3 hits T3 from exactly 30.0 m, O4 hits T4 from 29.99 m (both far from everything else)
const script2 = new Map()
const add2 = (e) => script2.set(e.tick, [...(script2.get(e.tick) ?? []), e])
const shot2 = (actorId, tick) => add2({ type: 'shot', actorId, tick })
shot2(X1, 11) // age 10: fired inside 30 ticks
shot2(X9, 31) // age 30: still inside the 30 ticks
shot2(X2, 32) // age 31: not inside
shot2(X7, 105) // fires at the guard, not at the player (R17), then P dies at 120 (the pair is kept: the bot fired before)
shot2(G2, 20); add2({ type: 'hit', actorId: G2, targetId: X1, damage: 20, tick: 20 })
shot2(O3, 40); add2({ type: 'hit', actorId: O3, targetId: T3, damage: 20, tick: 40 })
shot2(O4, 41); add2({ type: 'hit', actorId: O4, targetId: T4, damage: 20, tick: 41 })
add2({ type: 'kill', targetId: X3, actorId: P, weapon: 'kestrel', tick: 46 }) // dies at age 45 with no shot: R3
add2({ type: 'kill', targetId: X4, actorId: P, weapon: 'kestrel', tick: 76 }) // dies at age 75, after its window closed: not R3
add2({ type: 'kill', targetId: P, actorId: X6, weapon: 'kestrel', tick: 120 }) // X5 never fired: its pair is dropped
add2({ type: 'kill', targetId: G2, weapon: 'link', tick: 121 }) // BL-144: the guard dies with him
add2({ type: 'kill', targetId: P, actorId: X1, weapon: 'link', tick: 140 }) // a link kill is never a player death, even with the player as the victim
const tele2 = new Map([[99, [[X5, [0, 0, 4]], [X7, [-4, 0, 0]]]]])
const mk2 = (id, team, pos, extra = {}) => body(id, team, pos, { mag: 10, reserve: [100, 100], mags: [0, 0], slot: 0, hp: 100, switchLock: 0, reloading: false, ...extra })
const state2 = {
  tick: 0, score: { A: 0, B: 0 }, kills: 0, deaths: 0,
  player: mk2(P, 'A', [0, 0, 0], { sprinting: false, kills: 0, deaths: 0 }),
  bots: [
    mk2(G2, 'A', [2, 0, 0], { guardOf: P, guardSlot: 1 }),
    mk2(X1, 'B', [3, 0, 0]), mk2(X2, 'B', [0, 0, 3]), mk2(X3, 'B', [-3, 0, 0]), mk2(X4, 'B', [0, 0, -3]), mk2(X9, 'B', [4, 0, 1]),
    mk2(X5, 'B', [300, 0, 300]), mk2(X7, 'B', [310, 0, 300]), mk2(X6, 'B', [500, 0, 500]),
    mk2(O3, 'B', [200, 0, 0]), mk2(T3, 'A', [230, 0, 0]), mk2(O4, 'B', [300, 0, 100]), mk2(T4, 'A', [329.99, 0, 100]),
  ],
}
const aim2 = { [G2]: X1, [X1]: P, [X2]: P, [X9]: P, [X7]: G2, [O3]: T3, [O4]: T4 }
const brains2 = { bots: Object.fromEntries(state2.bots.map((b) => [b.id, { state: 'ENGAGE', target: aim2[b.id] ?? null, errAngle: 0, engageStart: 0, role: 'x' }])) }
const byId2 = new Map([state2.player, ...state2.bots].map((b) => [b.id, b]))
const m2 = {
  ...m,
  createState: () => state2, createBotBrains: () => brains2,
  thinkAll: () => {
    const now = state2.tick + 1
    return Object.fromEntries(state2.bots.map((b) => [b.id, { buttons: (script2.get(now) ?? []).some((e) => e.type === 'shot' && e.actorId === b.id) ? 1 : 0, yaw: 0, pitch: 0 }]))
  },
  step: () => {
    state2.tick++
    for (const [id, pos] of tele2.get(state2.tick) ?? []) byId2.get(id).pos = pos
    const evs = script2.get(state2.tick) ?? []
    for (const e of evs) if (e.type === 'kill' && e.weapon !== 'link') { byId2.get(e.targetId).alive = false; byId2.get(e.targetId).deathTick = e.tick }
    return evs
  },
  canSee: () => false,
}
state2.bots.find((b) => b.id === G2).alive = true
const r2 = runMatch(m2, { boxes: [], bodyguards: 5 }, { seed: 1, ticks: 200, policy: 'robot', mapName: 'ridgeline' })

check('a guard is excluded from every ordinary figure (no g1 state share, no guard window, its shots stay in g1, 6 ordinary shots)', () => {
  assert.deepEqual(Object.keys(r2.STATE_G).sort(), ['B', 'ordA'])
  assert.deepEqual(r2.NEAR.windows.filter((w) => w.grp !== 'B' && w.grp !== 'ordA'), [])
  assert.equal(r2.G.g1.shots, 1)
  assert.equal((r2.G.ordA?.shots ?? 0) + r2.G.B.shots, 6)
  assert.equal(r2.HOLDS.concat(r2.SEEKS.long).length, 0)
})
const dir2 = path.join(process.env.SB_OUT, 'selfcheck2')
fs.mkdirSync(dir2, { recursive: true })
fs.writeFileSync(path.join(dir2, 'ridgeline-robot-1.json'), JSON.stringify(r2))
check('a shot (hit) at exactly 30.0 m lands in the 30 m or more bucket, one at 29.99 m in the 20 to 30 m bucket', () => {
  assert.deepEqual([r2.ACC.B[3], r2.ACC.B[2]], [[1, 1], [1, 1]])
})
{
  const { summarize, load } = await import('./ord.mjs')
  check('ord.mjs: far share counts the 30.0 m shot and not the 29.99 m one (1 of 6 ordinary shots)', () => {
    const s = summarize([JSON.parse(fs.readFileSync(path.join(dir2, 'ridgeline-robot-1.json'), 'utf8'))])
    assert.deepEqual([s.shots, s.far, s.farHit], [6, 1, 1])
    assert.equal(typeof load, 'function')
  })
}
{
  let out = ''
  check('near2.mjs runs on the scripted result', () => { out = execFileSync('node', [path.join(here, 'near2.mjs'), dir2, '1', '1', 'robot'], { encoding: 'utf8' }) })
  check('R3 and R4 on the scripted pairs: 7 onsets, 6 kept (X5 dropped), 1 dies unshot (X3, age 45; X4 at age 75 is outside), 5 survivors of which 2 fire by tick 30 (X1 at 10, X9 at 30; X2 at 31 not), R17 3 of 6', () => {
    assert.match(out, /onsets 7, with the enemy not killed first 6\b/)
    assert.match(out, /DIED WITHOUT HAVING FIRED within the window: 1 of 6 pairs = 16\.7%/)
    assert.match(out, /SURVIVORS .*: 5 of 6 pairs; fired within 30 ticks \(0\.5 s\): 2 = 40\.0%/)
    assert.match(out, /R17 .*: 3 of 6 pairs = 50\.0%/)
  })
}
check('a link kill is not a player death, even one whose victim is the dead player (one player death, at tick 120)', () => {
  assert.deepEqual(r2.playerDeaths.map((d) => d.tick), [120])
  assert.equal(r2.G.player.deaths, 1)
  assert.equal(r2.teamDeaths.A, 1)
  assert.equal(r2.G.g1?.deaths ?? 0, 0)
})

if (failures.length) {
  console.error(`selfcheck FAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('selfcheck ok: 6 base rules and 4 ordinary-bot rules hold')
