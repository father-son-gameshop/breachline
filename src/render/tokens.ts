// Colour tokens and the per-class gun mounts of the figures (BL-98, BL-99, BL-100, BL-102), in a file of their own so that the soldier, the
// gun and the hand builders can all import them without an import cycle. `actors.ts` and `guns.ts` re-export what their tests and callers read.
import type { Team } from '../sim/state'

export type GunClass = 'rifle' | 'smg' | 'shotgun' | 'marksman' | 'sniper' | 'lmg' | 'launcher' | 'pistol' | 'stamped' | 'heavypistol' | 'boltsniper'

/**
 * Colour tokens of the guns (BL-102 lifted; owner decision D3 of 2026-12-09 lightened body and dark; the owner may change them at PLAYTEST).
 * `buttPad`, `black`, `cheekPad` and `brass` are the small-part tokens BL-99 draws with; they are held to BL-102's colour rules here.
 */
export const GUN_TOKENS = { body: 0x4e555a, dark: 0x3b3f3c, tube: 0x7a6a50, buttPad: 0x2f322f, black: 0x2e3233, cheekPad: 0x4b4638, brass: 0x968032, wood: 0x6b4429 } as const
/** The lighter steel of the rack's moving part (the charging handle, the pistols' slide): a handle-class colour, 0.38 brighter than `GUN_TOKENS.body`, so the eye finds the part that is pulled (BL-151 rule (f4)). */
export const HANDLE_STEEL = 0xaeb6bc
/** Colour token of the first-person gloves: the glove token of BL-98 (BL-102). The sleeves are camo (white vertices, kind camo, BL-104). */
export const VIEW_TOKENS = { glove: 0x4b4638 } as const
/** The lens colour of BL-98; `NEUTRAL_TOKENS.lens` is this value. Kept out of GUN_TOKENS (BL-99). */
export const LENS = 0x0d1418

/** Team colour tokens (BL-73): Meridian blue-grey, Ashfall orange. On two armbands, a chest patch and a back panel only (BL-98). */
export const TEAM_TOKENS: Record<Team, number> = { A: 0x5b8db8, B: 0xd9822b }
/** Neutral colour tokens (BL-98, BL-102 lifted; the owner may change them at PLAYTEST). Nothing but the four team marks carries a team colour. */
export const NEUTRAL_TOKENS = { coyote: 0x7d6c52, ranger: 0x585c48, black: 0x2f322f, gloves: 0x4b4638, boots: 0x6a5841, sole: 0x34312d, balaclava: 0x55574a, lens: LENS, gun: GUN_TOKENS.body, rim: 0x2e322e } as const

/** Where each gun class is carried, hip-local: `pos` is the gun frame's origin (the rear end on the bore line), `pitch` and `yaw` are Euler angles of the order YXZ (BL-99). */
export const GUN_MOUNT: Record<GunClass, { pos: [number, number, number]; pitch: number; yaw: number }> = {
  rifle: { pos: [0.0837, 0.5125, -0.1108], pitch: -0.45, yaw: 0.12 }, // the prototype's carbine: the arms are baked for it
  // The other classes keep the rifle's pitch and yaw and move by a gun-frame shift (rifle -> class, y and z in metres) so that the grip
  // and the handguard meet the two baked gloves: smg (0, -0.07, forward: its stock stops short of the pocket), shotgun (-0.015, +0.02),
  // marksman (-0.022, -0.002), sniper (-0.027, +0.005), lmg (-0.008, +0.01), launcher (-0.013, +0.015: its muzzle stays within z -0.80 in the sprint lean).
  smg: { pos: [0.0761, 0.482, -0.1734], pitch: -0.45, yaw: 0.12 },
  shotgun: { pos: [0.0866, 0.5077, -0.0865], pitch: -0.45, yaw: 0.12 },
  marksman: { pos: [0.0846, 0.4918, -0.1031], pitch: -0.45, yaw: 0.12 },
  sniper: { pos: [0.0856, 0.4904, -0.0947], pitch: -0.45, yaw: 0.12 },
  lmg: { pos: [0.0852, 0.5096, -0.0984], pitch: -0.45, yaw: 0.12 },
  launcher: { pos: [0.086, 0.5073, -0.0918], pitch: -0.45, yaw: 0.12 },
  pistol: { pos: [0.0559, 0.4017, -0.35], pitch: -0.45, yaw: 0.12 }, // the short gun sits between the two hands
  heavypistol: { pos: [0.0559, 0.4117, -0.32], pitch: -0.45, yaw: 0.12 }, // BL-130: the pistol's mount moved (dy +0.01, dz +0.03) so the deeper, forward grip is held at the baked glove points
  boltsniper: { pos: [0.0856, 0.4817, -0.1126], pitch: -0.45, yaw: 0.12 }, // BL-131: the sniper's mount moved 0.02 m forward along the gun frame (world dy -0.0087, dz -0.0179) so that the thumbhole grip (z -0.19) is at the right glove point and the chassis forend (z -0.32 to -0.48) at the left
  stamped: { pos: [0.0837, 0.5125, -0.1108], pitch: -0.45, yaw: 0.12 }, // the rifle's mount: its grip and handguard sit at the rifle's glove points (BL-118)
}

/**
 * Colour tokens of the ammo crate (BL-132): olive body and yellow strap. Proposals of the spec (olive 0x6a7340, yellow 0xd8b830); held to BL-102's
 * brightness and colour-distance lines in `look.test.ts`.
 */
export const PICKUP_TOKENS = { crate: 0x6a7340, stripe: 0xd8b830 } as const

/** The Raker's dot on the map box (BL-148 rule 11): red, apart from both team colours; the white ring and the larger radius are drawn by the HUD. The body tokens `RAKER_TOKENS` come with the drawing. */
export const RAKER_DOT = 0xd02020

/** The white ring round each living bodyguard of the player on the map box and the radar (BL-95 guard ring, BL-96): radius = the dot's radius + offset. */
export const GUARD_RING = { color: 0xffffff, width: 1.5, offset: 2 }

/**
 * Colour tokens of the animals (BL-140 rule 11, BL-147 rule 9, BL-148 rule 11; build 7b defaults, the owner judges the look at the look gate): the Brindle is a
 * brown-grey with a dark stripe pattern, the Rover a sandy grey with a pale belly, the Raker a near-black brown with a pale rake of claws. Held to BL-102's
 * brightness and colour-distance lines in `look.test.ts`.
 */
export const BRINDLE_TOKENS = { coat: 0x7a6a58, stripe: 0x453a2f, leg: 0x5f5244, face: 0x6c5e4d } as const
export const ROVER_TOKENS = { coat: 0xa39a85, belly: 0xd2c9b2, leg: 0x8a8068, face: 0x948b76 } as const
export const RAKER_TOKENS = { coat: 0x42352c, leg: 0x3a312a, claw: 0xd8d0bc, face: 0x40352d } as const
