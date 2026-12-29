// Guns dropped by dead soldiers (BL-207): drop, lifetime and cap. The take is in weapons.ts, the reach rule in selectors.ts. No randomness.
import { type SimState, allActors } from './state'
import { GUN_DROPS } from './tuning'

/** Before the actor loop, so a gun cannot be taken in the step of D + 1,800. */
export function expireGuns(state: SimState): void {
  if (state.guns.length > 0) state.guns = state.guns.filter((g) => state.tick - g.dropTick < GUN_DROPS.lifeTicks)
}

/** Adds one gun to the ground; at the cap the oldest goes first. */
export function putGun(state: SimState, gun: Omit<SimState['guns'][number], 'id'>): void {
  if (state.guns.length >= GUN_DROPS.max) state.guns.shift()
  state.guns.push({ id: state.nextGunId++, ...gun })
}

/** Every actor that died in this tick drops the gun in hand at its feet, in ascending actor id. */
export function dropGuns(state: SimState): void {
  for (const a of allActors(state).filter((o) => !o.alive && o.deathTick === state.tick).sort((x, y) => x.id - y.id)) {
    if (a.weapon) putGun(state, { weapon: a.weapon, mag: a.mag, reserve: a.reserve[a.slot]!, pos: [...a.pos], dropTick: state.tick })
  }
}
