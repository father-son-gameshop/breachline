// The `state` line of the robot's log (C14), apart from agent.js so a test can build one (agent.js starts a run when imported).

const roundPos = (p) => p.map((v) => Math.round(v * 100) / 100)

// BL-122, C14: every actor carries its ammo (slot, the gun in hand's magazine, the stowed magazines and the three reserves) so the report can count dry AI samples
const ammoOf = (a) => ({ slot: a.slot, mag: a.mag, mags: a.mags, reserve: a.reserve })

/** The `state` line of a view `v` (the page's `__game.state()`); `pickups` is the number of ammo crates on the ground (BL-132), 0 for a build without crates. */
export function stateLine(v) {
  const p = v.player
  return {
    type: 'state',
    tick: v.tick,
    player: { id: p.id, pos: roundPos(p.pos), hp: p.hp, armour: p.armour, weapon: p.weapon, mag: p.mag, reserve: p.reserve, refill: p.refill, grenades: p.grenades, score: v.score }, // `refill`: the free-refill timers of BL-133 (ticks left per slot)
    actors: [
      { id: p.id, team: 'A', pos: roundPos(p.pos), alive: p.alive, hp: Math.round(p.hp), armour: Math.round(p.armour), ...ammoOf(p), state: 'PLAYER' },
      ...v.bots.map((b) => ({ id: b.id, team: b.team, pos: roundPos(b.pos), alive: b.alive, hp: Math.round(b.hp), armour: Math.round(b.armour), ...ammoOf(b), state: b.state, guardSlot: b.guardSlot ?? null, hold: (v.brains?.bots?.[b.id]?.holdUntil ?? 0) > v.tick })),
    ],
    points: v.points,
    ...(v.round ? { round: { n: v.round.n, freeze: v.round.freeze > 0, wins: v.round.wins } } : {}), // BL-214, BL-215
    pickups: (v.pickups ?? []).length,
    // BL-140, BL-147, BL-148, C14: the animals the page reports ([] on a map without); the robot's decisions never read them, the log does (`targetId`: the soldier the Raker locked)
    animals: (v.animals ?? []).map((a) => ({ id: a.id, kind: a.kind, pos: roundPos(a.pos), hp: Math.round(a.hp), targetId: a.targetId ?? null })),
  }
}
