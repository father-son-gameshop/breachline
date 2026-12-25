// Headless seeded harness core (task 20261220-133221, phase 2 INVESTIGATE). Steps the REAL sim (createState, spawnBots, thinkAll, step):
// no browser, no server. The sim functions come in through `m` so the same code runs on the repo and on a prototype copy of src/sim.
// The player is scripted like the robot (ai-agent/lib/decide.js): see `decide`. Everything measured is read from events and from the
// state BEFORE each step; nothing in the sim is changed.
/* eslint-disable */
type A = any
const DEG = Math.PI / 180
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const flat = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!)
const d3 = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const eyeH = (s: string): number => (s === 'crouch' || s === 'slide' ? 1.05 : 1.65)
const bodyH = (s: string): number => (s === 'crouch' || s === 'slide' ? 1.2 : 1.8)
const yawTo = (f: number[], t: number[]): number => Math.atan2(-(t[0]! - f[0]!), -(t[2]! - f[2]!))

// ---------- the scripted player (a TypeScript port of the robot's decide.js, run on the sim state) ----------
function newMem(seed: number): A {
  return { n: 0, rng: (Math.imul(seed, 2654435761) >>> 0) || 1, strafe: 1, strafeUntil: 0, burstUntil: 0, restUntil: 0, goal: -1, path: [] as number[], lastJump: -100, lastSlide: -100, unstickUntil: 0, trail: [] as number[][], target: -1, acquiredAt: 0, reloadPressed: false, input: null }
}
function rand(mem: A): number {
  mem.rng = (Math.imul(mem.rng, 1664525) + 1013904223) >>> 0
  return mem.rng / 4294967296
}
/** policy 'robot': sprints, strafes, jumps, slides like agent.js. 'steady': walks, stops and stands to shoot (a careful human). */
function decide(m: A, map: A, state: A, mem: A, policy: string): A {
  mem.n += 1
  const p = state.player
  const B: Record<string, boolean> = {}
  const inp = { moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch }
  if (!p.alive) return { inp, B }
  if (policy.endsWith('god')) { p.hp = 100; if (p.armour !== undefined) p.armour = 100 } // harness-only: a god-mode player survives the walk in, so that the bots next to him can be measured
  const full = m.fullReserve(p)
  if (p.reserve[p.slot] < 0.25 * full[p.slot]) p.reserve = full // harness: crates stand in, the player never runs dry
  const nav = m.navOf(map)
  mem.trail.push([...p.pos])
  if (mem.trail.length > 8) mem.trail.shift()
  const speed = Math.hypot(p.vel[0], p.vel[2])
  const stuck = mem.trail.length === 8 && flat(mem.trail[0], p.pos) < 0.4 && mem.n >= mem.unstickUntil + 8
  const eye = [p.pos[0], p.pos[1] + 1.65, p.pos[2]]
  let best: A = null
  let bestD = 60
  for (const b of state.bots) {
    if (!b.alive || b.team === 'A') continue
    const d = Math.hypot(b.pos[0] - eye[0], b.pos[1] - eye[1], b.pos[2] - eye[2])
    if (d >= bestD) continue
    if (!m.segmentClear(map.boxes, eye, [b.pos[0], b.pos[1] + 1.1, b.pos[2]])) continue
    ;[best, bestD] = [b, d]
  }
  const wantsReload = (inView: boolean): boolean => {
    const size = m.GUNS[p.weapon].mag
    const perShell = m.GUNS[p.weapon].pellets !== undefined
    const low = !p.reloading && p.reserve[p.slot] > 0 && (p.mag === 0 || (p.mag <= size / 4 && !(inView && perShell)))
    if (!low || p.switchLock > 0) {
      if (!low) mem.reloadPressed = false
      return false
    }
    if (mem.reloadPressed) {
      mem.reloadPressed = false
      return false
    }
    mem.reloadPressed = true
    return true
  }
  const rush = policy === 'rusher' || policy === 'brawler' || policy === 'rushgod' || policy === 'brawlgod' // 2026-12-22: walks INTO the nearest enemy; 'rusher' fires within 12 m only, 'brawler' within 30 m
  const fireRange = policy === 'rusher' || policy === 'rushgod' ? 12 : 30
  if (best && (!rush || bestD <= fireRange)) {
    const target = [best.pos[0], best.pos[1] + 1.1, best.pos[2]]
    if (mem.target !== best.id) [mem.target, mem.acquiredAt] = [best.id, mem.n]
    const wantYaw = yawTo(eye, target) + (rand(mem) - 0.5) * 4 * DEG
    const wantPitch = Math.atan2(target[1]! - eye[1]!, flat(eye, target)) + (rand(mem) - 0.5) * 3 * DEG
    const dYaw = wrap(wantYaw - p.yaw)
    const dPitch = wantPitch - p.pitch
    const lim = 25 * DEG
    inp.yaw = p.yaw + clamp(dYaw, -lim, lim)
    inp.pitch = p.pitch + clamp(dPitch, -lim, lim)
    const onTarget = Math.abs(dYaw) <= lim && Math.abs(dPitch) <= lim
    const reacted = mem.n - mem.acquiredAt >= 3
    if (wantsReload(true)) B.reload = true
    else if (p.mag === 0) mem.burstUntil = 0
    else if (!reacted || !onTarget) mem.burstUntil = 0
    else if (mem.n < mem.burstUntil) B.fire = true
    else if (mem.n >= mem.restUntil) {
      mem.burstUntil = mem.n + 4 + Math.floor(rand(mem) * 5)
      mem.restUntil = mem.burstUntil + 3
      B.fire = true
    }
    B.ads = !rush && bestD > 15
    B.crouch = !rush && bestD > 25
    if (rush) {
      inp.moveX = 0
      inp.moveZ = bestD > 2.5 ? 1 : 0
      if (p.sprinting) B.sprintToggle = true // a sprinter does not shoot
    }
    if (policy === 'robot') {
      if (mem.n >= mem.strafeUntil) {
        mem.strafe = rand(mem) < 0.5 ? -1 : 1
        mem.strafeUntil = mem.n + 10 + Math.floor(rand(mem) * 10)
      }
      inp.moveX = mem.strafe
      inp.moveZ = bestD > 25 ? 1 : bestD < 8 ? -1 : 0
    }
    return { inp, B }
  }
  mem.target = -1
  if (wantsReload(false)) B.reload = true
  if (rush) {
    // walk toward the nearest enemy (known to the script, seen or not), re-planning every 5 decisions
    let near: A = null
    let nd = 1e9
    for (const b of state.bots) {
      if (!b.alive || b.team === 'A') continue
      const d = d3(b.pos, p.pos)
      if (d < nd) [near, nd] = [b, d]
    }
    if (!near) return { inp, B }
    mem.dbg = [Math.round(nd), mem.path.length, near.id]
    if (mem.n % 20 === 0 || mem.path.length === 0) {
      mem.path = m.astar(nav, m.snap(map, p.pos), m.snap(map, near.pos)) ?? []
      // the first node may lie behind the player: skip it when the next node is nearer to him than it is
      while (mem.path.length > 1 && flat(p.pos, nav.pos[mem.path[1]]) < flat(nav.pos[mem.path[0]], nav.pos[mem.path[1]])) mem.path.shift()
    }
    while (mem.path.length > 0 && flat(nav.pos[mem.path[0]], p.pos) < 1.2 && Math.abs(nav.pos[mem.path[0]][1] - p.pos[1]) < 1.0) mem.path.shift()
    const nxt = mem.path.length > 1 && nd > 4 ? nav.pos[mem.path[0]] : near.pos
    inp.yaw = yawTo(p.pos, nxt)
    inp.pitch = 0
    inp.moveZ = nd > 2.5 ? 1 : 0
    if (nd > 30 && !p.sprinting && !p.reloading && !B.reload) B.sprintToggle = true
    else if (nd <= 30 && p.sprinting) B.sprintToggle = true
    if (stuck || mem.n < mem.unstickUntil) {
      if (stuck) { mem.unstickUntil = mem.n + 8; mem.strafe = rand(mem) < 0.5 ? -1 : 1; mem.path = [] }
      B.jump = true
      inp.moveX = mem.strafe
    }
    return { inp, B }
  }
  if (mem.goal < 0 || mem.path.length === 0) {
    const ids: number[] = []
    for (let i = 0; i < nav.pos.length; i++) if (d3(nav.pos[i], p.pos) > 20) ids.push(i)
    mem.goal = ids.length ? ids[Math.floor(rand(mem) * ids.length)]! : -1
    mem.path = mem.goal < 0 ? [] : m.astar(nav, m.snap(map, p.pos), mem.goal) ?? []
  }
  while (mem.path.length > 0 && flat(nav.pos[mem.path[0]], p.pos) < 1.2 && Math.abs(nav.pos[mem.path[0]][1] - p.pos[1]) < 1.0) mem.path.shift()
  const next = mem.path.length > 0 ? nav.pos[mem.path[0]] : null
  if (next) inp.yaw = yawTo(p.pos, next)
  inp.pitch = 0
  inp.moveZ = 1
  if (policy === 'robot') {
    if (!p.sprinting && !p.reloading && !B.reload) B.sprintToggle = true
    if (p.sprinting && speed >= 6.4 && mem.n - mem.lastSlide > 150) {
      B.crouch = true
      mem.lastSlide = mem.n
    }
    if (mem.n - mem.lastJump > 60 + rand(mem) * 60) {
      B.jump = true
      mem.lastJump = mem.n
    }
  }
  if (stuck || mem.n < mem.unstickUntil) {
    if (stuck) {
      mem.unstickUntil = mem.n + 8
      mem.strafe = rand(mem) < 0.5 ? -1 : 1
      mem.path = []
      mem.goal = -1
    }
    B.jump = true
    inp.moveX = mem.strafe
  }
  return { inp, B }
}

// ---------- miss classification ----------
/** Why did a shot that hit nothing miss? Uses the pre-step snapshot of the shooter and the target (see `runMatch`). */
function classify(m: A, map: A, s: A, now: number): A {
  if (!s) return { cls: 'NO_SNAP' }
  const t = s.tgt
  if (!t) return { cls: 'NO_TARGET' }
  const a = s.a
  const eye = [a.pos[0], a.pos[1] + eyeH(a.stance), a.pos[2]]
  const H = bodyH(t.stance)
  const c = [t.pos[0], t.pos[1] + H / 2, t.pos[2]]
  const dist = d3(eye, c)
  if (now < t.prot) return { cls: 'PROTECTED', dist }
  if (!m.segmentClear(map.boxes, eye, c, 'sight')) return { cls: 'NO_LOS', dist }
  const dx = c[0]! - eye[0]!
  const dz = c[2]! - eye[2]!
  const hd = Math.hypot(dx, dz)
  const yawT = Math.atan2(-dx, -dz)
  const pitT = Math.atan2(c[1]! - eye[1]!, hd)
  const Ey = wrap(s.fy - yawT)
  const Ep = s.fp - pitT
  const err = m.aimErrorRad('regular', s.t - s.br.eng, s.a.slot ? (m.BOT.guard?.aimShrinkTo ?? m.BOT.aimShrinkTo) : undefined)
  const Dy = err * Math.cos(s.br.err)
  const Dp = err * Math.sin(s.br.err)
  const Ly = Ey - Dy
  const Lp = Ep - Dp
  const Ry = a.recoil.yaw
  const Rp = a.recoil.pitch
  const My = Ey + Ry
  const Mp = Ep + Rp
  const tolY = Math.atan2(0.3, hd)
  const tolP = Math.atan2(H / 2, dist)
  const hit = (y: number, p: number): boolean => Math.abs(y) <= tolY && Math.abs(p) <= tolP
  const Sp = m.spreadRad(a)
  const mag = { AIM_ERROR: Math.hypot(Dy, Dp), LAG: Math.hypot(Ly, Lp), RECOIL: Math.hypot(Ry, Rp) }
  const base = { dist, hd, Edeg: [Ey / DEG, Ep / DEG], Ddeg: mag.AIM_ERROR / DEG, Ldeg: mag.LAG / DEG, Rdeg: mag.RECOIL / DEG, Sdeg: Sp / DEG, tolYdeg: tolY / DEG, tolPdeg: tolP / DEG, ads: a.adsT }
  if (hit(My, Mp)) return { cls: 'SPREAD', ...base }
  const fixes: [string, number][] = []
  if (hit(My - Dy, Mp - Dp)) fixes.push(['AIM_ERROR', mag.AIM_ERROR])
  if (hit(My - Ly, Mp - Lp)) fixes.push(['LAG', mag.LAG])
  if (hit(My - Ry, Mp - Rp)) fixes.push(['RECOIL', mag.RECOIL])
  let cls: string
  if (fixes.length) cls = fixes.sort((x, y) => y[1] - x[1])[0]![0]
  else cls = 'MULTI_' + Object.entries(mag).sort((x, y) => y[1] - x[1])[0]![0]
  if ((cls === 'LAG' || cls === 'MULTI_LAG') && mag.LAG > 3 * DEG) cls = cls.replace('LAG', 'TURNING')
  return { cls, ...base }
}

/** Why a guard could or could not engage an enemy, in the order the brain tests it (leash, sight range, view cone, line, reach). */
function reasonOf(m: A, map: A, g: A, e: A, player: A): string {
  if (d3(g.pos, player.pos) > m.BOT.guardLeash) return 'beyondLeash'
  const eye = [g.pos[0], g.pos[1] + eyeH(g.stance), g.pos[2]]
  const c = [e.pos[0], e.pos[1] + bodyH(e.stance) / 2, e.pos[2]]
  if (map.botSight !== undefined && d3(eye, c) > map.botSight) return 'beyondSight'
  if (Math.abs(wrap(yawTo(g.pos, e.pos) - g.yaw)) > (m.BOT.viewCone / 2) * DEG) return 'outsideCone'
  if (!m.segmentClear(map.boxes, eye, c, 'sight')) return 'noLOS'
  if (d3(g.pos, e.pos) > m.guardReach(g.weapon)) return 'beyondReach'
  return 'canEngage'
}

const bump = (o: A, k: string, n = 1): void => {
  o[k] = (o[k] ?? 0) + n
}
const BUCKETS = [0, 10, 20, 30, 45, 60, 1e9]
const bucketOf = (d: number): number => BUCKETS.findIndex((hi, i) => i > 0 && d < hi) - 1

// ---------- one match ----------
export function runMatch(m: A, map: A, o: { seed: number; ticks: number; policy: string; mapName: string; diff?: 'recruit' | 'regular' | 'veteran' }): A {
  const picks = Array.from({ length: 5 }, () => ({ primary: 'kestrel', secondary: 'p10' }))
  const state = m.createState(map, { mode: 'tdm', difficulty: o.diff ?? 'regular', seed: o.seed, bodyguards: picks })
  const brains = m.createBotBrains(o.seed)
  m.spawnBots(state, brains, map)
  const P = m.PLAYER_ID
  const fireMask = m.buttonMask('fire')
  const mem = newMem(o.seed)
  const all: A[] = [state.player, ...state.bots]
  const byId = new Map<number, A>(all.map((a) => [a.id, a]))
  const groupOf = new Map<number, string>(all.map((a) => [a.id, a.id === P ? 'player' : a.guardOf !== null ? 'g' + a.guardSlot : a.team === 'A' ? 'ordA' : 'B']))
  const guards = state.bots.filter((b: A) => b.guardOf === P)

  const G: A = {} // per group: shots, shotsHit, hits, dmg, kills, deaths
  const MISS: A = {}
  const ACC: A = {} // per group: [shots, shotsHit] by distance bucket
  const MISSD: A = {} // misses by class by distance bucket, guards only
  const EXAMPLES: A[] = []
  const grp = (g: string): A => (G[g] ??= { shots: 0, shotsHit: 0, hits: 0, dmg: 0, kills: 0, deaths: 0, hitOther: 0 })
  const episodes: A[] = []
  const live = new Map<number, A>()
  const lastGuardShotAt = new Map<number, number>()
  const playerHits: A[] = []
  const playerDeaths: A[] = []
  const guardShotLog: A[] = []
  const contact: A = { n: 0, byReason: {}, nGuardsAlive: 0, anyEngage: 0, dists: [] as number[][] } // dists: [enemy to player, nearest living guard to the enemy, guards alive]
  const engs = new Map<string, A>() // one guard against one acquired target: [slot, shots, shots with a hit, sum of distance, first tick]
  let playerDmg = 0
  const firstShotDelay: number[] = []
  const firstShotSeen = new Set<string>()
  const stateTicks: A = {}
  const engageTargets: A = { calm: {}, fire: {} }
  const stateUnderFire: A = { calm: {}, fire: {} }
  const gd: A = {} // guard distance stats per slot
  const teamKills = { A: 0, B: 0 }
  const teamDeaths = { A: 0, B: 0 }
  const snaps = new Map<number, A>()
  const errPre = new Map<number, number>() // errAngle each brain held BEFORE thinkAll of the tick: the angle USED at a shot of that tick (BL-172, BL-173)
  // ---- smartbots2 additions (ordinary bots, complaint (b)) ----
  const NEAR_R = Number(process.env.SB_NEAR ?? 6)
  const nearViewR: number | undefined = JSON.parse(process.env.SB_PROTO ?? '{}').nearCone // the prototype's 360 degree radius, so that inCone says what the bot sees
  const NEAR_STREAK = 20
  const nearStreak = new Map<number, number>()
  const nearOpen: A[] = []
  const winByBot = new Map<number, A[]>()
  const NEAR: A = { onsets: 0, qualified: 0, windows: [] as A[], nearTicks: 0, nearLosTicks: 0, minD: 1e9 }
  const KILLD: A = {} // kills by the killer's group, by distance bucket
  const FSD: A = {} // time from a new target to the first shot, ticks, by group
  const FSDP: A = {} // the same when the target is the player
  const fsdSeen = new Set<string>()
  const stillMap = new Map<number, A>()
  const HOLDS: A[] = [] // ordinary bots that stood within 1 m for at least 15 s
  const seekRun = new Map<number, A>()
  const SEEKS: A = { runs: 0, durs: [] as number[], long: [] as A[] }
  const STATE_G: A = {}
  const DRY: A = { n: 0, dry: 0 }
  const reactionTicks = Math.round(0.35 * 60)
  const isOrd = (b: A): boolean => b.guardOf === null
  const closeStill = (id: number, sm: A, now: number, died: boolean): void => {
    const dur = now - sm.since
    if (dur >= 900) HOLDS.push({ seed: o.seed, bot: id, grp: sm.g, dur, states: sm.states, pos: sm.pos, start: sm.since, upper: sm.pos[1] > 2, role: sm.role, died })
  }
  const closeSeek = (id: number, r: A, now: number): void => {
    const dur = now - r.since
    SEEKS.runs++
    SEEKS.durs.push(dur)
    ;(SEEKS.list ??= []).push([id, r.since, now, +r.moved.toFixed(1), r.pos[1] > 2 ? 1 : 0])
    if (dur >= 600) SEEKS.long.push({ seed: o.seed, bot: id, dur, start: r.since, moved: +r.moved.toFixed(1), pos: r.pos, upper: r.pos[1] > 2, role: r.role })
  }
  const closeWin = (w: A, why: string): void => {
    w.ended = why
    w.endAge = state.tick + 1 - w.start
    nearOpen.splice(nearOpen.indexOf(w), 1)
    const l = winByBot.get(w.bot)
    if (l) l.splice(l.indexOf(w), 1)
    if (w.kind === 'q20') NEAR.qualified++
    if (NEAR.windows.length < 4000) NEAR.windows.push(w)
  }
  const PT: A[] = [] // player track every 300 ticks: x, y, z, alive, hp
  let thinkMs = 0
  let stepMs = 0
  let heard: A[] = []
  let alivePre: A[] = []
  let playerSnapPre: A = null

  const closeEp = (e: A): void => {
    live.delete(e.id)
    episodes.push([e.id, e.start, e.last, e.hit, e.nHits, e.gShot, e.gHit, e.dead, e.killer])
  }

  for (let i = 0; i < o.ticks; i++) {
    if (i % 300 === 0) PT.push([...state.player.pos.map((x: number) => +x.toFixed(1)), state.player.alive, Math.round(state.player.hp), mem.dbg ?? null, mem.path.length])
    errPre.clear()
    for (const b of state.bots) if (b.alive) errPre.set(b.id, brains.bots[b.id]?.errAngle ?? 0)
    const t0 = performance.now()
    const frames = m.thinkAll(state, brains, map, heard)
    const t1 = performance.now()
    thinkMs += t1 - t0
    if (i % 6 === 0) {
      const d = decide(m, map, state, mem, o.policy)
      let mask = 0
      for (const [k, v] of Object.entries(d.B)) if (v) mask |= m.buttonMask(k)
      mem.input = { id: P, seq: i, buttons: mask, moveX: d.inp.moveX, moveZ: d.inp.moveZ, yaw: d.inp.yaw, pitch: d.inp.pitch }
    }
    frames[P] = { ...mem.input, seq: i }

    // ----- instrumentation on the state before the step -----
    const now = state.tick + 1
    const player = state.player
    snaps.clear()
    for (const b of state.bots) {
      if (!b.alive) continue
      const f = frames[b.id]
      if (!f || !(f.buttons & fireMask)) continue
      const br = brains.bots[b.id]
      const tg = br.target !== null ? byId.get(br.target) : null
      snaps.set(b.id, {
        a: { id: b.id, pos: [...b.pos], stance: b.stance, recoil: { ...b.recoil }, adsT: b.adsT, grounded: b.grounded, weapon: b.weapon, slot: b.guardSlot },
        fy: f.yaw, fp: f.pitch, t: state.tick, br: { target: br.target, state: br.state, err: errPre.get(b.id) ?? br.errAngle, eng: br.engageStart },
        tgt: tg && tg.alive ? { id: tg.id, pos: [...tg.pos], stance: tg.stance, prot: tg.protectedUntil } : null,
      })
    }
    // enemies that see the player (the same rule the brain uses for a bot seeing an enemy)
    const seers = new Set<number>()
    if (player.alive) {
      for (const e of state.bots) {
        if (e.team !== 'B' || !e.alive) continue
        const see = m.canSee(e, player, map)
        let ep = live.get(e.id)
        if (see) {
          seers.add(e.id)
          if (ep && now - ep.last > 90) { closeEp(ep); ep = undefined }
          if (!ep) {
            ep = { id: e.id, start: now, last: now, hit: -1, nHits: 0, gShot: -1, gHit: -1, dead: -1, killer: -1 }
            const lg = lastGuardShotAt.get(e.id)
            if (lg !== undefined && now - lg <= 120) ep.gShot = now
            live.set(e.id, ep)
          } else ep.last = now
        } else if (ep && now - ep.last > 90) closeEp(ep)
      }
    }
    // the shooter of the newest hit on the player inside 4 s (the brain's `threat`)
    let threatId = -1
    if (player.alive) {
      let newest: A = null
      for (const d of player.damageLog) if (state.tick - d.tick < 240 && (!newest || d.tick >= newest.tick)) newest = d
      const sh = newest && state.bots.find((e: A) => e.id === newest.from && e.team === 'B' && e.alive)
      if (newest && sh && sh.deathTick < newest.tick) threatId = sh.id
    }
    const underFire = player.alive && player.lastDamageTick > 0 && state.tick - player.lastDamageTick < 60 ? 'fire' : 'calm'
    alivePre = []
    for (const g of guards) {
      if (!g.alive) continue
      const br = brains.bots[g.id]
      alivePre.push({ id: g.id, slot: g.guardSlot, pos: [...g.pos], yaw: g.yaw, state: br.state, target: br.target, stance: g.stance, weapon: g.weapon })
      bump((stateTicks[g.guardSlot] ??= {}), br.state)
      bump(stateUnderFire[underFire], br.state)
      if (br.state === 'ENGAGE' && br.target !== null) bump(engageTargets[underFire], br.target === threatId ? 'threat' : seers.has(br.target) ? 'seer' : 'other')
      else if (br.state === 'ENGAGE') bump(engageTargets[underFire], 'blind')
      if (player.alive && now % 30 === 0) {
        const s = (gd[g.guardSlot] ??= { n: 0, sum: 0, in12: 0, hist: [0, 0, 0, 0, 0, 0], rel: [0, 0, 0, 0, 0, 0, 0, 0] })
        const dd = d3(g.pos, player.pos)
        s.n++
        s.sum += dd
        if (dd <= 12) s.in12++
        s.hist[dd < 3 ? 0 : dd < 6 ? 1 : dd < 9 ? 2 : dd < 12 ? 3 : dd < 20 ? 4 : 5]++
        const fx = -Math.sin(player.yaw)
        const fz = -Math.cos(player.yaw)
        const rx = Math.cos(player.yaw)
        const rz = -Math.sin(player.yaw)
        const vx = g.pos[0] - player.pos[0]
        const vz = g.pos[2] - player.pos[2]
        const relA = Math.atan2(vx * rx + vz * rz, vx * fx + vz * fz) / DEG // 0 front, +90 right, 180 back
        s.rel[Math.floor((relA + 360 + 22.5) % 360 / 45)]++
      }
    }
    playerSnapPre = player.alive ? { pos: [...player.pos], yaw: player.yaw } : null
    const posPre = new Map<number, number[]>()
    for (const e of state.bots) if (e.team === 'B' && e.alive) posPre.set(e.id, [...e.pos])

    // ----- smartbots2: per-tick tracking of ordinary bots (state shares, stand-stills, SEEK runs, near-enemy windows) -----
    {
      const nowT = state.tick + 1
      for (const b of state.bots) {
        const gb = groupOf.get(b.id)!
        if (!b.alive || !isOrd(b)) {
          const sm = stillMap.get(b.id)
          if (sm) { closeStill(b.id, sm, nowT, true); stillMap.delete(b.id) }
          const sr = seekRun.get(b.id)
          if (sr) { closeSeek(b.id, sr, nowT); seekRun.delete(b.id) }
          continue
        }
        const br = brains.bots[b.id]!
        bump((STATE_G[gb] ??= {}), br.state)
        let sm = stillMap.get(b.id)
        if (sm && flat(sm.pos, b.pos) > 1.0) { closeStill(b.id, sm, nowT, false); sm = undefined }
        if (!sm) stillMap.set(b.id, (sm = { g: gb, since: nowT, pos: [...b.pos], states: {}, role: br.role }))
        bump(sm.states, br.state)
        const sr = seekRun.get(b.id)
        if (br.state === 'SEEK') {
          if (!sr) seekRun.set(b.id, { since: nowT, pos: [...b.pos], moved: 0, last: [...b.pos], role: br.role })
          else { sr.moved += flat(sr.last, b.pos); sr.last = [...b.pos] }
        } else if (sr) { closeSeek(b.id, sr, nowT); seekRun.delete(b.id) }
        if (nowT % 30 === 0) {
          const other = b.slot === 0 ? 2 : 0
          DRY.n++
          if (b.mag === 0 && b.reserve[b.slot] === 0 && b.mags[other] === 0 && b.reserve[other] === 0) DRY.dry++
        }
      }
      // near-enemy windows: an ordinary bot with an enemy (the player, a guard, any bot) within NEAR_R metres (3D) and a clear sight line for NEAR_STREAK ticks in a row
      const seenNow = new Set<number>()
      for (const b of state.bots) {
        if (!b.alive || !isOrd(b)) continue
        for (const e of all) {
          if (!e.alive || e.team === b.team) continue
          const dx = b.pos[0] - e.pos[0]
          if (dx > NEAR_R || dx < -NEAR_R) continue
          const dz = b.pos[2] - e.pos[2]
          if (dz > NEAR_R || dz < -NEAR_R) continue
          const dd = Math.hypot(dx, b.pos[1] - e.pos[1], dz)
          if (dd > NEAR_R) continue
          if (e.id === P) { NEAR.nearTicks++; NEAR.minD = Math.min(NEAR.minD, dd) }
          if (!m.segmentClear(map.boxes, [b.pos[0], b.pos[1] + eyeH(b.stance), b.pos[2]], [e.pos[0], e.pos[1] + bodyH(e.stance) / 2, e.pos[2]], 'sight')) continue
          if (e.id === P) NEAR.nearLosTicks++
          const key = b.id * 1000 + e.id
          seenNow.add(key)
          const n = (nearStreak.get(key) ?? 0) + 1
          nearStreak.set(key, n)
          if (n === 1) NEAR.onsets++
          if (n === 1 || n === NEAR_STREAK) {
            const br = brains.bots[b.id]!
            const tgt = br.target !== null ? byId.get(br.target) : null
            const w = {
              kind: n === 1 ? 'onset' : 'q20', seed: o.seed, start: nowT, bot: b.id, grp: groupOf.get(b.id), enemy: e.id, enemyIsPlayer: e.id === P, enemyIsGuard: e.guardOf !== null, dist: +dd.toFixed(1),
              botPos: b.pos.map((x: number) => +x.toFixed(1)), enemyPos: e.pos.map((x: number) => +x.toFixed(1)), st: br.state, target: br.target, targetAlive: !!(tgt && tgt.alive),
              bearing: +(Math.abs(wrap(yawTo(b.pos, e.pos) - b.yaw)) / DEG).toFixed(0), inCone: m.canSee(b, e, map, nearViewR), reloading: !!b.reloading, switchLock: b.switchLock ?? 0, mag: b.mag,
              engageAgo: nowT - br.engageStart, hp: b.hp, role: br.role, weapon: b.weapon, playerStance: e.stance, enemySpeed: +Math.hypot(e.vel[0], e.vel[2]).toFixed(1),
              shots: 0, shots30: 0, shotsAtE: 0, firstShotAge: -1, ended: '', stateEnd: '',
            }
            nearOpen.push(w)
            const l = winByBot.get(b.id)
            if (l) l.push(w)
            else winByBot.set(b.id, [w])
          }
        }
      }
      for (const k of [...nearStreak.keys()]) if (!seenNow.has(k)) nearStreak.delete(k)
      for (const w of [...nearOpen]) {
        const b = byId.get(w.bot)!
        const e = byId.get(w.enemy)!
        if (nowT - w.start > 60) { w.stateEnd = brains.bots[w.bot]?.state ?? ''; closeWin(w, 'full') }
        else if (!b.alive) closeWin(w, 'botDied')
        else if (!e.alive) closeWin(w, 'enemyDied')
      }
    }

    // ----- the step -----
    const t2 = performance.now()
    heard = m.step(state, frames, map)
    stepMs += performance.now() - t2

    // ----- events -----
    let hitBy: Map<number, A[]> | null = null
    for (const e of heard) if (e.type === 'hit' && e.targetId !== undefined) {
      if (!hitBy) hitBy = new Map()
      const l = hitBy.get(e.actorId)
      if (l) l.push(e)
      else hitBy.set(e.actorId, [e])
    }
    for (const e of heard) {
      if (e.type === 'shot') {
        const g = groupOf.get(e.actorId)
        if (!g) continue
        const r = grp(g)
        r.shots++
        const hs = hitBy?.get(e.actorId)
        const sn = snaps.get(e.actorId)
        const intended = sn?.tgt
        if (sn && g !== 'player') {
          const fk = sn.a.id + ':' + sn.br.eng + ':' + sn.br.target
          if (!fsdSeen.has(fk)) {
            fsdSeen.add(fk)
            ;(FSD[g] ??= []).push(sn.t - sn.br.eng)
            if (sn.br.target === P) (FSDP[g] ??= []).push(sn.t - sn.br.eng)
          }
          const ws = winByBot.get(e.actorId)
          if (ws) for (const w of ws) {
            const age = e.tick - w.start
            if (age < 0 || age > 60) continue
            w.shots++
            if (age <= 30) w.shots30++
            if (w.firstShotAge < 0) w.firstShotAge = age
            if (sn.br.target === w.enemy) w.shotsAtE++
          }
        }
        let cls = 'HIT'
        let det: A = null
        if (hs && hs.length > 0) {
          r.shotsHit++
          r.hits += hs.length
          for (const h of hs) r.dmg += h.damage ?? 0
          if (intended && !hs.some((h: A) => h.targetId === intended.id)) { r.hitOther++; cls = 'HIT_OTHER' }
        } else {
          det = classify(m, map, sn, e.tick)
          cls = det.cls
          bump((MISS[g] ??= {}), cls)
        }
        const dist = det?.dist ?? (intended ? d3(sn.a.pos, intended.pos) : -1)
        if (dist >= 0) {
          const b = bucketOf(dist)
          const ac = ((ACC[g] ??= {})[b] ??= [0, 0])
          ac[0]++
          if (hs && hs.length > 0) ac[1]++
          if (g[0] === 'g' && cls !== 'HIT' && cls !== 'HIT_OTHER') bump((MISSD[b] ??= {}), cls)
        }
        if (g[0] === 'g' && sn) {
          const ek = sn.a.id + ':' + sn.br.eng + ':' + sn.br.target
          const en = engs.get(ek) ?? [sn.a.slot, 0, 0, 0, e.tick]
          en[1]++
          if (hs && hs.length) en[2]++
          en[3] += dist >= 0 ? dist : 0
          engs.set(ek, en)
          guardShotLog.push({ tick: e.tick, slot: sn.a.slot, target: sn.br.target, hit: !!(hs && hs.length) })
          while (guardShotLog.length > 400) guardShotLog.shift()
          const key = sn.a.id + ':' + sn.br.eng
          if (!firstShotSeen.has(key)) {
            firstShotSeen.add(key)
            firstShotDelay.push(sn.t - sn.br.eng)
          }
          if (sn.br.target !== null) {
            lastGuardShotAt.set(sn.br.target, e.tick)
            const ep = live.get(sn.br.target)
            if (ep && ep.gShot < 0) ep.gShot = e.tick
          }
        }
        if (det && EXAMPLES.length < 40 && g[0] === 'g') EXAMPLES.push({ tick: e.tick, shooter: e.actorId, slot: sn?.a.slot, target: intended?.id, ...det })
      } else if (e.type === 'hit' && e.targetId !== undefined) {
        const sh = e.actorId
        if (e.targetId === P) {
          playerHits.push({ tick: e.tick, from: sh, dmg: e.damage, weapon: e.weapon, zone: e.zone })
          playerDmg += e.damage ?? 0
          while (playerHits.length > 200) playerHits.shift()
          const ep = live.get(sh)
          if (ep) {
            ep.nHits++
            if (ep.hit < 0) {
              ep.hit = e.tick
              // contact snapshot: could each living guard have engaged this shooter?
              const E = byId.get(sh)
              contact.n++
              const ep0 = posPre.get(sh) ?? E.pos
              contact.dists.push([+d3(ep0, playerSnapPre?.pos ?? state.player.pos).toFixed(1), alivePre.length ? +Math.min(...alivePre.map((g: A) => d3(g.pos, ep0))).toFixed(1) : -1, alivePre.length])
              let any = false
              contact.nGuardsAlive += alivePre.length
              for (const g of alivePre) {
                const gg = byId.get(g.id)!
                const snapG = { ...gg, pos: g.pos, yaw: g.yaw, stance: g.stance }
                const why = reasonOf(m, map, snapG, { ...E, pos: posPre.get(sh) ?? E.pos }, { pos: playerSnapPre?.pos ?? state.player.pos })
                bump(contact.byReason, why)
                if (why === 'canEngage') any = true
              }
              if (any) contact.anyEngage++
            }
          }
        } else if (groupOf.get(e.actorId)?.[0] === 'g') {
          const ep = live.get(e.targetId)
          if (ep && ep.gHit < 0) ep.gHit = e.tick
        }
      } else if (e.type === 'kill') {
        const vid = e.targetId
        const victimTeam = byId.get(vid)?.team
        if (vid === P && e.actorId !== undefined && e.weapon !== 'link') {
          const k = byId.get(e.actorId)!
          const pp = playerSnapPre?.pos ?? state.player.pos
          const kp = posPre.get(e.actorId) ?? k.pos
          const v = [kp[0]! - pp[0]!, kp[2]! - pp[2]!]
          const yaw = playerSnapPre?.yaw ?? state.player.yaw
          const rel = Math.atan2(v[0]! * Math.cos(yaw) + v[1]! * -Math.sin(yaw), v[0]! * -Math.sin(yaw) + v[1]! * -Math.cos(yaw)) / DEG
          const recent = playerHits.filter((h) => e.tick - h.tick <= 180)
          const mine = playerHits.filter((h) => h.from === e.actorId && e.tick - h.tick <= 600)
          const ep = live.get(e.actorId)
          const gl = alivePre.map((g) => {
            const why = reasonOf(m, map, { ...byId.get(g.id)!, pos: g.pos, yaw: g.yaw, stance: g.stance }, { ...k, pos: kp }, { pos: pp })
            const shots = guardShotLog.filter((s) => s.slot === g.slot && s.target === e.actorId && e.tick - s.tick <= 300)
            return { slot: g.slot, state: g.state, target: g.target, dPlayer: +d3(g.pos, pp).toFixed(1), why, shotsAtKiller: shots.length, hitsOnKiller: shots.filter((s) => s.hit).length }
          })
          // the nearest guard to the line killer -> player (2D): is anybody standing in the line of fire?
          const segD = (g: A): number => {
            const ax = kp[0]!, az = kp[2]!, bx = pp[0]!, bz = pp[2]!
            const dx = bx - ax, dz = bz - az
            const L2 = dx * dx + dz * dz || 1
            const tt = clamp(((g.pos[0] - ax) * dx + (g.pos[2] - az) * dz) / L2, 0, 1)
            return Math.hypot(g.pos[0] - (ax + tt * dx), g.pos[2] - (az + tt * dz))
          }
          playerDeaths.push({
            tick: e.tick, killer: e.actorId, weapon: e.weapon, zone: e.zone, dist: +d3(kp, pp).toFixed(1), rel: +rel.toFixed(0), guardsAlive: alivePre.length,
            shooters180: new Set(recent.map((h) => h.from)).size, dmg180: recent.reduce((s, h) => s + (h.dmg ?? 0), 0), hitsByKiller: mine.length,
            firstHitAgo: mine.length ? e.tick - mine[0]!.tick : -1, epStart: ep ? ep.start : -1, epGShot: ep ? ep.gShot : -1, minGuardLine: alivePre.length ? +Math.min(...alivePre.map(segD)).toFixed(1) : -1,
            guards: gl, playerPos: pp.map((x) => +x.toFixed(1)), killerPos: kp.map((x) => +x.toFixed(1)), seed: o.seed,
          })
        }
        if (e.weapon !== 'link' && e.actorId !== undefined && e.actorId !== vid) {
          const kg = groupOf.get(e.actorId)
          const ka = byId.get(e.actorId)
          const va = byId.get(vid)
          if (kg && ka && va) ((KILLD[kg] ??= {})[bucketOf(d3(ka.pos, va.pos))] ??= [0])[0]++
          if (kg) grp(kg).kills++
          const kt = byId.get(e.actorId)?.team
          if (kt) teamKills[kt as 'A' | 'B']++
        }
        const vg = groupOf.get(vid)
        if (vg && e.weapon !== 'link') grp(vg).deaths++
        if (victimTeam && e.weapon !== 'link') teamDeaths[victimTeam as 'A' | 'B']++
        const ep = live.get(vid)
        if (ep) {
          ep.dead = e.tick
          ep.killer = e.actorId ?? -1
          closeEp(ep)
        }
      }
    }
  }
  for (const ep of [...live.values()]) closeEp(ep)
  for (const [id, sm] of stillMap) closeStill(id, sm, o.ticks, false)
  for (const [id, sr] of seekRun) closeSeek(id, sr, o.ticks)
  for (const w of [...nearOpen]) closeWin(w, 'matchEnd')
  const gdOut: A = {}
  for (const [k, s] of Object.entries(gd) as A) gdOut[k] = { ...s, mean: s.sum / Math.max(1, s.n) }
  return {
    map: o.mapName, seed: o.seed, policy: o.policy, ticks: o.ticks, ms: { think: thinkMs, step: stepMs, perTick: (thinkMs + stepMs) / o.ticks },
    score: state.score, teamKills, teamDeaths, G, MISS, ACC, MISSD, EXAMPLES, episodes, playerDeaths, contact, firstShotDelay, stateTicks, engageTargets, stateUnderFire, gd: gdOut, engs: [...engs.values()], playerDmg,
    player: { kills: state.player.kills, deaths: state.player.deaths }, nPlayerHits: playerHits.length,
    PT, NEAR, KILLD, FSD, FSDP, HOLDS, SEEKS, STATE_G, DRY,
  }
}
