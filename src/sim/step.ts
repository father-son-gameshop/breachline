// One sim tick (BL-1, BL-R1): step(state, frames, map) -> events. Pure: no clock, no keyboard, no Math.random.
import type { MapData } from '../map/map'
import { EVENT_LOG_CAP, type InputFrame, PLAYER_ID, type SimEvent, type SimState, allActors, buttonMask } from './state'
import { moveAnimals, reviveAnimals, scratchAll } from './animals'
import { linkDeath, regenerate } from './damage'
import { dropGuns, expireGuns } from './drops'
import { stepGrenades } from './grenades'
import { checkMatchEnd, respawnAll, roundTick } from './match'
import { stepMissiles } from './missiles'
import { stepMovement } from './movement'
import { stepPickups, stepRefill } from './pickups'
import { resupplyDryAi, tickTimers, weaponControls, weaponFire } from './weapons'

/**
 * Advances the state by one tick (1/60 s) and returns the events of that tick. Does nothing unless phase is `live`.
 * `frames` holds one InputFrame per actor id; a missing frame repeats that actor's previous frame (C5).
 * The map is static data passed in, not part of the world state.
 */
export function step(state: SimState, frames: Record<number, InputFrame>, map: MapData): SimEvent[] {
  const events: SimEvent[] = []
  if (state.phase !== 'live') {
    const f = frames[PLAYER_ID]
    if (f) {
      state.player.grenadeHeld = (f.buttons & buttonMask('grenade')) !== 0 // a G held outside live is no press edge when the match goes live (BL-55 rule 3)
      state.player.smokeHeld = (f.buttons & buttonMask('smoke')) !== 0
    }
    return events
  }
  state.tick += 1
  if (state.round) frames = roundTick(state, frames, map, events) // BL-214, BL-215
  else if (state.timeLeft > 0) state.timeLeft -= 1
  respawnAll(state, map, events)
  const actors = allActors(state)
  reviveAnimals(state, actors, map, events) // BL-147 rule 4: animal revive, animal movement, the grenade phase (timers, press or release, flight; BL-55), then the missiles
  moveAnimals(state, actors, map)
  stepGrenades(state, frames, actors, map, events)
  stepMissiles(state, actors, map, events) // before the actor loop: a missile launched in tick L first moves in L + 1 (BL-83)
  expireGuns(state) // BL-207 rule 3
  for (const a of actors) {
    if (!a.alive) continue
    const frame = frames[a.id] ?? a.input
    const prev = a.input.buttons
    tickTimers(a)
    weaponControls(state, a, frame, prev, events)
    stepMovement(a, frame, actors, map)
    weaponFire(state, a, frame, prev, actors, map, events)
  }
  for (const a of state.bots) if (a.alive) resupplyDryAi(state, a) // BL-122 item 8b
  scratchAll(state, actors, map, events) // BL-148 rule 4: after the actor loop, before linkDeath, so a scratched player takes his bodyguards with him
  linkDeath(state, events) // BL-91
  dropGuns(state) // BL-207 rule 3: after linkDeath, so every death of the tick is seen
  for (const a of actors) regenerate(state, a)
  stepPickups(state, events, map) // BL-132: expiry, then the player's pickup, then the new drops
  stepRefill(state, events) // BL-133: after the pickup, so a crate taken in this tick cancels the timer
  checkMatchEnd(state, events, map)
  if (events.length > 0) state.events.push(...events)
  if (state.events.length > EVENT_LOG_CAP) state.events.splice(0, state.events.length - EVENT_LOG_CAP)
  return events
}
