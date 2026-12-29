# Breachline v1 — Requirements

Source: [DESIGN.md](../DESIGN.md) (v0.1) and [MULTIPLAYER.md §2](../MULTIPLAYER.md). Index and status legend: [README.md](./README.md). Exact interfaces, tables and defaults (time, body, movement, input frame, events, `__game`, map schema, bots, unlock catalogue, metrics, banned names, files): [contracts.md](./contracts.md), cited as C1 to C14.

Priority: P1 core, P2 important, P3 nice to have.
"Owner check at PLAYTEST" means only a person can judge it. There is no fake test.
Test names use the form `file.test.ts › test name` (the file sits next to its source, C2). They are targets for the build phases, not existing tests.
A time in ms or s is checked within ±1 tick (C1). Tests import expected numbers from `src/sim/tuning.ts`, not from literals; the one exception is `tuning.test.ts`, which pins every DESIGN.md number as a literal (C2). Test titles may keep the human numbers.
Coordinates, axes, yaw and units follow C3; `pos` is the feet.
A value that the owner did not decide is a default and is marked "(default; owner may change at PLAYTEST)"; its requirement stays Proposed.

---

## Where the requirements are

Owner decision 2026-12-11: this file was split. M0 to M5 have one file each; the gameplay pass is split by topic. Ids and wording did not change. Each requirement has exactly one home; to find one, use the id table below.

| File | Requirements |
|---|---|
| [m0-walk.md](./requirements/m0-walk.md) | M0: grey-box walk: BL-1, BL-2, BL-3, BL-4, BL-5, BL-6, BL-7, BL-8, BL-9, BL-10, BL-11, BL-12, BL-13, BL-14 |
| [m1-shoot.md](./requirements/m1-shoot.md) | M1: shoot: BL-15, BL-16, BL-17, BL-18, BL-19, BL-20, BL-21, BL-22, BL-23, BL-24, BL-25, BL-26, BL-27, BL-28, BL-29, BL-30 |
| [m2-bots.md](./requirements/m2-bots.md) | M2: bots: BL-31, BL-32, BL-33, BL-34, BL-35, BL-36, BL-37, BL-38, BL-39, BL-40, BL-41, and, since 2026-12-18, the spatial index and the bot sight limit for the big battle: BL-135, BL-136 |
| [m3-match.md](./requirements/m3-match.md) | M3: match, and the robot test (BL-75): BL-42, BL-43, BL-44, BL-45, BL-46, BL-47, BL-48, BL-49, BL-50, BL-51, BL-75, and, since 2026-12-18, the big battle's team size, match pace and robot: BL-134, BL-139, BL-141, and, since 2026-12-19, the headcount of 25 against 20: BL-146 |
| [m4-depth.md](./requirements/m4-depth.md) | M4: depth: BL-52, BL-53, BL-54, BL-55, BL-56, BL-57, BL-58, BL-59, BL-60, BL-61, BL-62, BL-63, BL-64, BL-65, BL-66, and, since 2026-12-26, the smoke grenade: BL-201 |
| [m5-polish.md](./requirements/m5-polish.md) | M5: polish: BL-67, BL-68, BL-69, BL-70, BL-71, BL-72, BL-73, BL-74 |
| [guns.md](./requirements/guns.md) | Guns, aim and missiles (gameplay pass): BL-76, BL-78, BL-79, BL-80, BL-81, BL-82, BL-83, BL-84, BL-89, BL-90, BL-118, BL-125, BL-126, BL-127, BL-128, BL-129, BL-130, BL-131, BL-176 |
| [combat-rules.md](./requirements/combat-rules.md) | Armour, spray patterns, reserve ammo and reload, reload animation, ammo pickups (gameplay pass, 2026-12-17): BL-119, BL-120, BL-121, BL-122, BL-123, BL-132, BL-133, and, since 2026-12-27, weapon pickup: BL-207, BL-208 (the hit zones are in m1-shoot.md) |
| [hud.md](./requirements/hud.md) | Health bar, map box, radar and map choice (gameplay pass): BL-77, BL-95, BL-96, BL-97, and, since 2026-12-24, the grenade countdown: BL-183 |
| [maps.md](./requirements/maps.md) | Glass, windows, Longshore, stairs, Ridgeline and the animals (gameplay pass): BL-85, BL-86, BL-87, BL-92, BL-93, BL-138, BL-140, and, since 2026-12-19, the two roaming animals: BL-147, BL-148, and, since 2026-12-25, the Foundry factory map: BL-185, BL-186, BL-187, BL-188, BL-189, and, since 2026-12-26, the Ridgeline tuning: BL-202, BL-203, BL-204, BL-205, BL-206, and, since 2026-12-28, the 5 a side map Sandgate: BL-209, BL-210, BL-211, BL-212, BL-213 |
| [bots.md](./requirements/bots.md) | Bodyguard and bots on several floors (gameplay pass): BL-91, BL-94, BL-101, and, since 2026-12-19, the five bodyguards: BL-142, BL-143, BL-144, BL-145, and, since 2026-12-21, the smarter bodyguards: BL-172, BL-173, BL-174, BL-175, and, since 2026-12-22, the smarter enemy bots: BL-177, BL-178, BL-179, BL-180, BL-181, BL-182 |
| [figures.md](./requirements/figures.md) | People, gun models and their look (gameplay pass): BL-88, BL-98, BL-99, BL-100, BL-103, BL-104, BL-107, BL-115, BL-124, BL-137 (the render budget for 45 actors), and, since 2026-12-26, the look of the first-person guns: BL-196, BL-197, BL-198 |
| [world.md](./requirements/world.md) | World look: daylight, textures, sky, walls and ground (gameplay pass): BL-102, BL-105, BL-106, BL-108, BL-109, BL-110, BL-111, BL-117 |
| [economy.md](./requirements/economy.md) | The gun economy (gameplay pass, since 2026-12-25): buy the guns with the money of your kills: BL-190, BL-191, BL-192, BL-193, BL-194, BL-195 |
| [sound-feel.md](./requirements/sound-feel.md) | Sound, shot visuals, gun motion and camera feel (gameplay pass): BL-112, BL-113, BL-114, BL-116, and, since 2026-12-24, blood on a hit: BL-184 |
| [reload.md](./requirements/reload.md) | The reload pass (first-person reload animation per gun class and reload sounds, gameplay pass, 2026-12-19): BL-149, BL-150, BL-151, BL-152, BL-153, BL-154, BL-155, BL-156, BL-157 (the ids it amends stay in their own files) |
| [bolt-cycle.md](./requirements/bolt-cycle.md) | The bolt cycle (first-person bolt-action snipers after a shot: the scope drops, the bolt is worked, a casing flies, the player re-aims; the last-round auto-reload; gameplay pass, 2026-12-19): BL-158, BL-159, BL-160, BL-161, BL-162, BL-163, BL-164, BL-165 (the ids it amends stay in their own files) |
| [reload-sound.md](./requirements/reload-sound.md) | Reload sounds that sound real (code-made: a modal layer, recorded-layer fields, seeded variation, new recipes, a level table; gameplay pass, 2026-12-20): BL-166, BL-167, BL-168, BL-169, BL-170, BL-171 (the ids it amends stay in their own files); since 2026-12-26 the recorded reload steps: BL-199, BL-200 |
| [multiplayer.md](./requirements/multiplayer.md) | Multiplayer-ready rules: BL-R1, BL-R2, BL-R3, BL-R4, BL-R5, BL-R6, BL-R7 |
| [open-questions.md](./requirements/open-questions.md) | Owner answers of 2026-12-02, review notes and design changes |

---

## Gameplay pass (owner request 2026-12-03)

Added 2026-12-03 from the owner's requests: more realistic people, more guns, windows in some walls, a health display that shows loss and regeneration, more accurate guns, a scope, more zoom, and missiles. Every requirement here was written as **Proposed**; the status line under each heading says where it stands now (Building once built on feature/gameplay-pass, Built only after the merge), and every number stays a proposal for the owner to confirm at PLAYTEST (the owner's own request is the reason for the requirement, not for its numbers). R1–R7 stay true: sim rules (zoom, spread, recoil, guns, missiles, glass) live in `src/sim/` as plain data with seeded RNG and no clock; the health bar, scope, figure and blast picture are drawing and HUD that read state and events and never write them (BL-R4, BL-70). Original look and names only (BL-13); no gore (DESIGN.md §2). Milestone: "Gameplay pass" (after M4). All tuning numbers live in `src/sim/tuning.ts` and are pinned in `tuning.test.ts` (BL-4).


## Id table

| Id | Title | File |
|---|---|---|
| BL-1 | Fixed 60 Hz simulation step | [m0-walk.md](./requirements/m0-walk.md) |
| BL-2 | Frame accumulator clamp | [m0-walk.md](./requirements/m0-walk.md) |
| BL-3 | sim/ has no Three.js | [m0-walk.md](./requirements/m0-walk.md) |
| BL-4 | Tunable numbers in one file | [m0-walk.md](./requirements/m0-walk.md) |
| BL-5 | Ground movement speeds | [m0-walk.md](./requirements/m0-walk.md) |
| BL-6 | Slide | [m0-walk.md](./requirements/m0-walk.md) |
| BL-7 | Jump | [m0-walk.md](./requirements/m0-walk.md) |
| BL-8 | AABB collision | [m0-walk.md](./requirements/m0-walk.md) |
| BL-9 | Map JSON format | [m0-walk.md](./requirements/m0-walk.md) |
| BL-10 | Saltworks map | [m0-walk.md](./requirements/m0-walk.md) |
| BL-11 | Input and controls | [m0-walk.md](./requirements/m0-walk.md) |
| BL-12 | Debug hook for the test agent | [m0-walk.md](./requirements/m0-walk.md) |
| BL-13 | Original content | [m0-walk.md](./requirements/m0-walk.md) |
| BL-14 | v1 is single-player vs bots | [m0-walk.md](./requirements/m0-walk.md) |
| BL-15 | Hitscan ray test | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-16 | Fire rate, magazine, reload | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-17 | Kestrel assault rifle | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-18 | P-10 pistol | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-19 | Damage falloff | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-20 | Hit zones | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-21 | Health and regeneration | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-22 | Recoil | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-23 | Spread | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-24 | Weapon switch | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-25 | Hitmarker and kill marker | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-26 | Damage direction arcs | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-27 | Muzzle flash and camera kick | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-28 | Bullet holes | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-29 | Core HUD: crosshair and ammo | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-30 | Sim tests pass | [m1-shoot.md](./requirements/m1-shoot.md) |
| BL-31 | Eleven bots, respawn | [m2-bots.md](./requirements/m2-bots.md) |
| BL-32 | Bot state machine | [m2-bots.md](./requirements/m2-bots.md) |
| BL-33 | Navigation: waypoints and A* | [m2-bots.md](./requirements/m2-bots.md) |
| BL-34 | Sight | [m2-bots.md](./requirements/m2-bots.md) |
| BL-35 | Hearing | [m2-bots.md](./requirements/m2-bots.md) |
| BL-36 | Aim model | [m2-bots.md](./requirements/m2-bots.md) |
| BL-37 | Difficulty table | [m2-bots.md](./requirements/m2-bots.md) |
| BL-38 | Retreat to cover | [m2-bots.md](./requirements/m2-bots.md) |
| BL-39 | Bots act like people | [m2-bots.md](./requirements/m2-bots.md) |
| BL-40 | Death presentation, no gore | [m2-bots.md](./requirements/m2-bots.md) |
| BL-41 | Performance target | [m2-bots.md](./requirements/m2-bots.md) |
| BL-42 | Team Deathmatch | [m3-match.md](./requirements/m3-match.md) |
| BL-43 | Respawn delay | [m3-match.md](./requirements/m3-match.md) |
| BL-44 | Spawn rule | [m3-match.md](./requirements/m3-match.md) |
| BL-45 | Kill credit and assists | [m3-match.md](./requirements/m3-match.md) |
| BL-46 | Match HUD | [m3-match.md](./requirements/m3-match.md) |
| BL-47 | Scoreboard | [m3-match.md](./requirements/m3-match.md) |
| BL-48 | End-of-match screen | [m3-match.md](./requirements/m3-match.md) |
| BL-49 | AI playtest agent | [m3-match.md](./requirements/m3-match.md) |
| BL-50 | Spawn deaths under 2% | [m3-match.md](./requirements/m3-match.md) |
| BL-51 | Balance report | [m3-match.md](./requirements/m3-match.md) |
| BL-52 | Hornet SMG | [m4-depth.md](./requirements/m4-depth.md) |
| BL-53 | Breaker-12 shotgun | [m4-depth.md](./requirements/m4-depth.md) |
| BL-54 | Longwatch sniper | [m4-depth.md](./requirements/m4-depth.md) |
| BL-55 | Frag grenade | [m4-depth.md](./requirements/m4-depth.md) |
| BL-56 | Attachments | [m4-depth.md](./requirements/m4-depth.md) |
| BL-57 | Loadout | [m4-depth.md](./requirements/m4-depth.md) |
| BL-58 | Streak counting | [m4-depth.md](./requirements/m4-depth.md) |
| BL-59 | Echo Ping | [m4-depth.md](./requirements/m4-depth.md) |
| BL-60 | Saltline Barrage | [m4-depth.md](./requirements/m4-depth.md) |
| BL-61 | Wasp Drone | [m4-depth.md](./requirements/m4-depth.md) |
| BL-62 | Minimap | [m4-depth.md](./requirements/m4-depth.md) |
| BL-63 | Grenade count and streak progress | [m4-depth.md](./requirements/m4-depth.md) |
| BL-64 | XP awards | [m4-depth.md](./requirements/m4-depth.md) |
| BL-65 | Levels and unlocks | [m4-depth.md](./requirements/m4-depth.md) |
| BL-66 | Save in localStorage, with validation | [m4-depth.md](./requirements/m4-depth.md) |
| BL-67 | CC0 assets only, recorded | [m5-polish.md](./requirements/m5-polish.md) |
| BL-68 | Low-poly models | [m5-polish.md](./requirements/m5-polish.md) |
| BL-69 | Sound | [m5-polish.md](./requirements/m5-polish.md) |
| BL-70 | HUD as HTML/CSS overlay | [m5-polish.md](./requirements/m5-polish.md) |
| BL-71 | Screens and menus | [m5-polish.md](./requirements/m5-polish.md) |
| BL-72 | Settings | [m5-polish.md](./requirements/m5-polish.md) |
| BL-73 | Accessibility | [m5-polish.md](./requirements/m5-polish.md) |
| BL-74 | Control mode | [m5-polish.md](./requirements/m5-polish.md) |
| BL-75 | Robot test agent plays the finished game | [m3-match.md](./requirements/m3-match.md) |
| BL-76 | Aim down sights and field of view | [guns.md](./requirements/guns.md) |
| BL-77 | Health bar | [hud.md](./requirements/hud.md) |
| BL-78 | Aim zoom | [guns.md](./requirements/guns.md) |
| BL-79 | Scope overlay | [guns.md](./requirements/guns.md) |
| BL-80 | Aim accuracy | [guns.md](./requirements/guns.md) |
| BL-81 | New guns: Harrier, Gannet, Wren | [guns.md](./requirements/guns.md) |
| BL-82 | Loadout for the new guns | [guns.md](./requirements/guns.md) |
| BL-83 | Petrel missile launcher | [guns.md](./requirements/guns.md) |
| BL-84 | Missile blast | [guns.md](./requirements/guns.md) |
| BL-85 | Glass boxes in the map | [maps.md](./requirements/maps.md) |
| BL-86 | Glass: sight, bullets, missiles, blast, hearing, navigation | [maps.md](./requirements/maps.md) |
| BL-87 | Windows in Saltworks | [maps.md](./requirements/maps.md) |
| BL-88 | Humanoid people | [figures.md](./requirements/figures.md) |
| BL-89 | Hailstone: the strongest machine gun, no longer a one-hit kill on an unarmoured body | [guns.md](./requirements/guns.md) |
| BL-90 | Three guns: two main guns and a secondary | [guns.md](./requirements/guns.md) |
| BL-91 | Bodyguard: a teammate who follows the player and dies with them | [bots.md](./requirements/bots.md) |
| BL-92 | Longshore map | [maps.md](./requirements/maps.md) |
| BL-93 | Stairs: stepping down | [maps.md](./requirements/maps.md) |
| BL-94 | Bots on several floors | [bots.md](./requirements/bots.md) |
| BL-95 | Map box (top view of the whole battlefield) | [hud.md](./requirements/hud.md) |
| BL-96 | Radar (everything in gun range, deliberately rough) | [hud.md](./requirements/hud.md) |
| BL-97 | Choosing the map | [hud.md](./requirements/hud.md) |
| BL-98 | Figure v3: real soldiers | [figures.md](./requirements/figures.md) |
| BL-99 | Gun models v3 (8 classes, rounded and detailed) | [figures.md](./requirements/figures.md) |
| BL-100 | First-person gun per class (finer detail) | [figures.md](./requirements/figures.md) |
| BL-101 | Bodyguard: fights what he can see, answers a shot at the player, watches the back | [bots.md](./requirements/bots.md) |
| BL-102 | World look: bright daylight | [world.md](./requirements/world.md) |
| BL-103 | Far figure version | [figures.md](./requirements/figures.md) |
| BL-104 | Figure and gun surface look | [figures.md](./requirements/figures.md) |
| BL-105 | World textures: concrete, container, metal, wood and ground from CC0 scans | [world.md](./requirements/world.md) |
| BL-106 | Building detail: neighbour-aware edge wear, ground contact shade and flush trims | [world.md](./requirements/world.md) |
| BL-107 | Figure and gun detail normals, `bao` and frame cost | [figures.md](./requirements/figures.md) |
| BL-108 | Sky, sun, light and haze | [world.md](./requirements/world.md) |
| BL-109 | Horizon backdrop, outside apron and perimeter wall skins | [world.md](./requirements/world.md) |
| BL-110 | Wall kinds, wear and grime, flush wall details | [world.md](./requirements/world.md) |
| BL-111 | Ground zones, water, decals and flat dressing | [world.md](./requirements/world.md) |
| BL-112 | Sound | [sound-feel.md](./requirements/sound-feel.md) |
| BL-113 | Shot visuals | [sound-feel.md](./requirements/sound-feel.md) |
| BL-114 | First-person gun motion | [sound-feel.md](./requirements/sound-feel.md) |
| BL-115 | Soldier aim pose and gait | [figures.md](./requirements/figures.md) |
| BL-116 | Camera feel | [sound-feel.md](./requirements/sound-feel.md) |
| BL-117 | Windows: sky reflection, tint and dirt | [world.md](./requirements/world.md) |
| BL-118 | AK-47: a stamped rifle with wooden furniture and its real look (the Jackdaw until 2026-12-17) | [guns.md](./requirements/guns.md) |
| BL-119 | Armour and helmet | [combat-rules.md](./requirements/combat-rules.md) |
| BL-120 | Armour on the HUD | [combat-rules.md](./requirements/combat-rules.md) |
| BL-121 | Spray patterns | [combat-rules.md](./requirements/combat-rules.md) |
| BL-122 | Reserve ammo and reload | [combat-rules.md](./requirements/combat-rules.md) |
| BL-123 | Reload animation (first person, drawn only) | [combat-rules.md](./requirements/combat-rules.md) |
| BL-124 | Wood: a material kind and one CC0 wood scan for the AK-47 | [figures.md](./requirements/figures.md) |
| BL-125 | New pistols: Glock-18 and Desert Eagle | [guns.md](./requirements/guns.md) |
| BL-126 | AWP | [guns.md](./requirements/guns.md) |
| BL-127 | New rifle and SMG: AUG and P90 | [guns.md](./requirements/guns.md) |
| BL-128 | New shotgun and machine gun: XM1014 and M249 | [guns.md](./requirements/guns.md) |
| BL-129 | Real gun names and the shared rules of the new guns | [guns.md](./requirements/guns.md) |
| BL-130 | Desert Eagle: the `heavypistol` model class | [guns.md](./requirements/guns.md) |
| BL-131 | AWP: the `boltsniper` model class | [guns.md](./requirements/guns.md) |
| BL-132 | Ammo pickups dropped by enemy bots | [combat-rules.md](./requirements/combat-rules.md) |
| BL-133 | Free refill of a dry gun | [combat-rules.md](./requirements/combat-rules.md) |
| BL-134 | Twenty a side: team size, spawn pads, scoreboard, crates and the other caps | [m3-match.md](./requirements/m3-match.md) |
| BL-135 | A spatial index for rays, snap and movement, and the sim budgets at 45 actors | [m2-bots.md](./requirements/m2-bots.md) |
| BL-136 | Bot sight limit: `botSight` per map | [m2-bots.md](./requirements/m2-bots.md) |
| BL-137 | The render budget for 45 actors and 5 animals | [figures.md](./requirements/figures.md) |
| BL-138 | Ridgeline map | [maps.md](./requirements/maps.md) |
| BL-139 | Match pace on Ridgeline | [m3-match.md](./requirements/m3-match.md) |
| BL-140 | Brindle: the animals in the middle of Ridgeline | [maps.md](./requirements/maps.md) |
| BL-141 | The robot at 45 actors: Ridgeline, per-side option, thresholds and metrics | [m3-match.md](./requirements/m3-match.md) |
| BL-142 | Five bodyguards on Ridgeline: the `bodyguards` map field, ids, names, formation and respawn | [bots.md](./requirements/bots.md) |
| BL-143 | Bodyguard 5: he circles the player, stops and shoots what he sees | [bots.md](./requirements/bots.md) |
| BL-144 | The five die with the player; one bodyguard's death does not kill the player | [bots.md](./requirements/bots.md) |
| BL-145 | The player chooses the five bodyguards' guns: the loadout screen, `Loadout.guards` and the start options | [bots.md](./requirements/bots.md) |
| BL-146 | Twenty-five against twenty: the headcount with the five bodyguards | [m3-match.md](./requirements/m3-match.md) |
| BL-147 | Rover: the animal that walks across the whole battlefield | [maps.md](./requirements/maps.md) |
| BL-148 | Raker: the animal that hunts | [maps.md](./requirements/maps.md) |
| BL-149 | The reload pass: what the owner asked for, what it lifts and what it leaves | [reload.md](./requirements/reload.md) |
| BL-150 | The reload step tables, per class, as pure data | [reload.md](./requirements/reload.md) |
| BL-151 | The poses: part and hand motions as pure functions of the reload progress | [reload.md](./requirements/reload.md) |
| BL-152 | The machine guns: the belt-fed reload in ten steps | [reload.md](./requirements/reload.md) |
| BL-153 | The cue lists: one list per class, shared by the picture and the sound | [reload.md](./requirements/reload.md) |
| BL-154 | The classes that differ: shotgun shell loop, Longwatch clip, AWP bolt, launcher muzzle load, pistols | [reload.md](./requirements/reload.md) |
| BL-155 | The first-person meshes and the triangle and draw-call budget per class | [reload.md](./requirements/reload.md) |
| BL-156 | The reload sounds: synthesized cue recipes as pure data | [reload.md](./requirements/reload.md) |
| BL-157 | The audio engine for reload cues: one cue one voice, lazy scheduling, loud cues for other actors | [reload.md](./requirements/reload.md) |
| BL-158 | The bolt cycle: what the owner asked for, the defaults and the list of tests | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-159 | The cycle timeline: a pure function of the ticks since the shot, per gun | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-160 | The aim rule of the sim, for the player only, and the drawn-only fallback | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-161 | The last round: the reload starts by itself when the cycle ends | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-162 | The first-person pose of the shot cycle, its visibility and its interruptions | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-163 | The casing: a drawn-only brass shell thrown from the ejection port | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-164 | The sounds of the cycle: five cues in the reload pass's format | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-165 | The tests that join the parts: determinism, budget, flags and the pictures | [bolt-cycle.md](./requirements/bolt-cycle.md) |
| BL-166 | Reload sounds that sound real: what the owner asked for, the defaults, what does not change, the list of tests | [reload-sound.md](./requirements/reload-sound.md) |
| BL-167 | The modal layer and the soft attack | [reload-sound.md](./requirements/reload-sound.md) |
| BL-168 | The recorded layer's fields: re-aligned click, no ghost clack | [reload-sound.md](./requirements/reload-sound.md) |
| BL-169 | Seeded variation, and the contact arithmetic | [reload-sound.md](./requirements/reload-sound.md) |
| BL-170 | The recipes (the magazine change first) and the level table | [reload-sound.md](./requirements/reload-sound.md) |
| BL-171 | Measuring the sounds, the listening files, and the tests that join the parts | [reload-sound.md](./requirements/reload-sound.md) |
| BL-172 | Smarter bodyguards: the owner's words, the scope gate, the three non-negotiables and the measurable targets | [bots.md](./requirements/bots.md) |
| BL-173 | Guard aim: a lower error floor and a new error direction every burst | [bots.md](./requirements/bots.md) |
| BL-174 | Guard recoil compensation | [bots.md](./requirements/bots.md) |
| BL-175 | The forward formation on Ridgeline, and the old one kept as a named constant | [bots.md](./requirements/bots.md) |
| BL-176 | The approved gun table (owner approval 2026-12-22, specs 2026-12-24): changed numbers, role bands, guard rules, pins and the hash re-record | [guns.md](./requirements/guns.md) |
| BL-177 | Smarter enemy bots: the owner's words, the scope (every map), the levers, the hash re-record, the non-negotiables and the measurable targets | [bots.md](./requirements/bots.md) |
| BL-178 | Range-gated fire and closing in (ordinary bots, every map) | [bots.md](./requirements/bots.md) |
| BL-179 | The near reflex: a 360 degree view, a short reaction, a fast turn, the nearest enemy first, RETREAT fights, a gun swap (ordinary bots, every map) | [bots.md](./requirements/bots.md) |
| BL-180 | The ENGAGE hold cap: a bot that has stood still for 10 s advances (ordinary bots, every map) | [bots.md](./requirements/bots.md) |
| BL-181 | The SEEK stall fix: SEEK ends 2 s after arrival, and a bot is deaf to far shots for 3 s after a SEEK (ordinary bots, every map) | [bots.md](./requirements/bots.md) |
| BL-182 | The guard aim levers on every map (the one-guard maps' bodyguard), the formation stays on Ridgeline | [bots.md](./requirements/bots.md) |
| BL-183 | The grenade countdown on the HUD | [hud.md](./requirements/hud.md) |
| BL-184 | Blood on a hit | [sound-feel.md](./requirements/sound-feel.md) |
| BL-185 | Foundry map: a factory of rooms and corridors (140 x 100 m, `?map=foundry`) | [maps.md](./requirements/maps.md) |
| BL-186 | Foundry sightlines: no long shot, as numbers and a test on the real map data | [maps.md](./requirements/maps.md) |
| BL-187 | Foundry spawns, capture points, waypoints and the bots | [maps.md](./requirements/maps.md) |
| BL-188 | Foundry in the code: `?map=foundry`, the lists, the files and tests that change, the hash claim | [maps.md](./requirements/maps.md) |
| BL-189 | Foundry budgets, pictures, frame cost, owner questions | [maps.md](./requirements/maps.md) |
| BL-190 | The economy session: money, the $300 reward, the death rule and the save in the browser (`src/economy.ts`) | [economy.md](./requirements/economy.md) |
| BL-191 | The price table: one formula over the built gun table, 18 guns, monotone by power, the pace check | [economy.md](./requirements/economy.md) |
| BL-192 | Buying: the two windows, the refusals, the slots, and the pistol on a respawn (the one small sim change) | [economy.md](./requirements/economy.md) |
| BL-193 | The buy screen before a match and the buy section of the end-of-match screen | [economy.md](./requirements/economy.md) |
| BL-194 | The money on the HUD during a match: a readout and a `+$300` popup | [economy.md](./requirements/economy.md) |
| BL-195 | The economy in the code: files, the robot, the `?economy=off` test hook, the hash claim and the owner questions | [economy.md](./requirements/economy.md) |
| BL-196 | Guns: richer wood on the AK-47, the shotguns and the Longwatch (first person) | [figures.md](./requirements/figures.md) |
| BL-197 | Guns: gun metal that shines, wears and shows its grain (first person) | [figures.md](./requirements/figures.md) |
| BL-198 | Guns: shape detail on the first-person gun, its triangle limits and its frame cost | [figures.md](./requirements/figures.md) |
| BL-199 | Ten more gun-handling recordings: files, conversion, pins | [reload-sound.md](./requirements/reload-sound.md) |
| BL-200 | Which recording plays at which reload step, per gun class | [reload-sound.md](./requirements/reload-sound.md) |
| BL-201 | Smoke grenade | [m4-depth.md](./requirements/m4-depth.md) |
| BL-202 | Ridgeline: the animals come back after 3 seconds | [maps.md](./requirements/maps.md) |
| BL-203 | Ridgeline: the player alone has 1,000 health | [maps.md](./requirements/maps.md) |
| BL-204 | Ridgeline: the player's vest comes back | [maps.md](./requirements/maps.md) |
| BL-205 | Ridgeline: the player's bullets never end | [maps.md](./requirements/maps.md) |
| BL-206 | Ridgeline: every gun is less accurate | [maps.md](./requirements/maps.md) |
| BL-207 | Weapon pickup: a dead soldier's gun drops and others take it | [combat-rules.md](./requirements/combat-rules.md) |
| BL-208 | Weapon pickup: the gun on the ground, the prompt, the sound and the robot | [combat-rules.md](./requirements/combat-rules.md) |
| BL-209 | Sandgate map: a 5 a side desert town with two sites, a long lane, a middle, a short lane and tunnels | [maps.md](./requirements/maps.md) |
| BL-210 | Sandgate: 5 a side and starts that cannot see each other | [maps.md](./requirements/maps.md) |
| BL-211 | Sandgate: objective points, cover, run times and bot paths | [maps.md](./requirements/maps.md) |
| BL-212 | Sandgate is the map the game opens | [maps.md](./requirements/maps.md) |
| BL-213 | Sandgate: no revive, the match ends when one side is all dead | [maps.md](./requirements/maps.md) |
| BL-214 | Sandgate: a match is rounds, first to 8 | [maps.md](./requirements/maps.md) |
| BL-215 | Sandgate: freeze time and buying each round | [maps.md](./requirements/maps.md) |
| BL-216 | Sandgate: round money | [maps.md](./requirements/maps.md) |
| BL-217 | Watch a living teammate after death | [maps.md](./requirements/maps.md) |
| BL-R1 | Input frames | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R2 | Seeded RNG | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R3 | No clock | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R4 | Events | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R5 | Numeric ids | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R6 | Plain-data state | [multiplayer.md](./requirements/multiplayer.md) |
| BL-R7 | Bots use InputFrame | [multiplayer.md](./requirements/multiplayer.md) |
