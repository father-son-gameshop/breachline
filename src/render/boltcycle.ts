// The switch, the predicate and the ejection port of the shot cycle of the bolt snipers (BL-162, BL-165). The pose is `boltPose` in reload.ts (it shares the reload's bolt
// tracks); the timeline is src/sim/bolt.ts. No three.js here: the audio file reads the predicate too.
import type { Vec3 } from '../map/map'
import { FX } from './fxflag'
import { MOTION } from './motion'

/** The switch of the shot cycle (BL-165): false draws no cycle pose, no new casing and plays no cycle cue; the recorded casing clip and the generic casing come back. */
export const BOLT_FX = { enabled: true as boolean }

/** One predicate decides everything the cycle draws and plays: `BOLT_FX`, the motion layer (H6) and the shot visuals (BL-113) all on. The sim rules have no flag. */
export const boltFxActive = (): boolean => BOLT_FX.enabled && MOTION.enabled && FX.enabled

/** The ejection port in group-local metres per class: the right face of the receiver, beside the knob (BL-162, starting values). */
export const EJECT_PORT: Record<'sniper' | 'boltsniper', Vec3> = {
  sniper: [0.022, 0.014, -0.23],
  boltsniper: [0.018, 0.01, -0.21], // x 0.018 (the first draft had 0.022): the AWP's receiver face is at 0.016 there and the port test allows 6 mm
}
