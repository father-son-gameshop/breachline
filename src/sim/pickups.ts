// Ammo crates dropped by enemy bots and taken by the player (BL-132). No randomness: a pure function of the state.
import type { MapData } from '../map/map'
import { type SimEvent, type SimState, magFor, slotGun } from './state'
import { AMMO, GUNS, PICKUPS, ticks } from './tuning'

/**
 * The player's free refill (BL-133), after the pickup of the same tick. A gun with magazine 0 and reserve 0 gets a timer of `AMMO.refillSeconds`
 * (set in the tick it is first seen dry, so the gun is full exactly 1,200 ticks later); any round cancels it. Per gun, held or stowed. Bots have none.
 */
export function stepRefill(state: SimState, events: SimEvent[]): void {
  const p = state.player
  if (!p.alive) return
  for (let s = 0; s < 3; s++) {
    const gun = slotGun(p, s)
    if (!gun) continue
    if ((s === p.slot ? p.mag : p.mags[s]!) > 0 || p.reserve[s]! > 0) p.refill[s] = 0
    else if (p.refill[s] === 0) p.refill[s] = ticks(AMMO.refillSeconds)
    else if (--p.refill[s] === 0) {
      if (s === p.slot) p.mag = magFor(p, gun, s)
      else p.mags[s] = magFor(p, gun, s)
      p.reserve[s] = GUNS[gun]!.reserve
      events.push({ type: 'refill', tick: state.tick, actorId: p.id, weapon: gun })
    }
  }
}

/**
 * The pickup part of one tick, after the rest of the step: old crates expire, the living player takes the crates in reach
 * (oldest first), then the enemy bots that died in this tick drop theirs (ascending actor id). `events` holds this tick's events.
 */
export function stepPickups(state: SimState, events: SimEvent[], map?: Pick<MapData, 'crateMax'>): void {
  if (state.pickups.length === 0 && !state.bots.some((b) => !b.alive && b.deathTick === state.tick)) return // no crate and no death: nothing to do (no allocation at 60 Hz)
  state.pickups = state.pickups.filter((c) => state.tick - c.dropTick < PICKUPS.lifeTicks)
  const p = state.player
  if (p.alive) {
    for (const crate of [...state.pickups]) {
      if (Math.hypot(p.pos[0] - crate.pos[0], p.pos[1] - crate.pos[1], p.pos[2] - crate.pos[2]) > PICKUPS.radius + 1e-9) continue // "at most 1.2 m" (BL-132): the epsilon keeps a crate at exactly 1.2 m in reach despite float error
      const gained = [0, 1, 2].map((s) => {
        const gun = slotGun(p, s)
        return gun ? Math.max(0, Math.min(AMMO.crateRounds, AMMO.reserveCeiling - p.reserve[s]!)) : 0 // BL-132 (amended 2026-12-18): 500 rounds for every gun, up to the ceiling
      })
      if (gained.every((g) => g === 0)) continue // nothing to add: the crate stays
      for (let s = 0; s < 3; s++) p.reserve[s] += gained[s]!
      state.pickups = state.pickups.filter((c) => c.id !== crate.id)
      events.push({ type: 'pickup', tick: state.tick, actorId: p.id, pos: [...crate.pos], gained })
    }
  }
  const selfKilled = new Set(events.filter((e) => e.type === 'kill' && e.actorId === e.targetId).map((e) => e.targetId))
  for (const b of [...state.bots].sort((x, y) => x.id - y.id)) {
    if (b.alive || b.deathTick !== state.tick || b.team === p.team || b.guardOf !== null || selfKilled.has(b.id)) continue
    if (state.pickups.length >= (map?.crateMax ?? PICKUPS.max)) state.pickups.shift() // the oldest goes first; the cap is the map's `crateMax` (16 on Ridgeline), else 8 (BL-134 rule 6)
    state.pickups.push({ id: state.nextPickupId++, pos: [...b.pos], dropTick: state.tick })
  }
}
