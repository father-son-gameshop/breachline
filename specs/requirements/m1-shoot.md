# Breachline v1 requirements: M1: shoot

Part of the Breachline requirements. The shared conventions (priority, status words, test names, units) and the index of every id are in [../requirements.md](../requirements.md); the interfaces and tables C1 to C14 are in [../contracts.md](../contracts.md).

## M1 — Shoot

### BL-15 Hitscan ray test
P1 · Proposed · DESIGN.md §7, §13
A shot MUST be one ray against the map boxes and the hit zones (C3); the Breaker-12 shot is 8 such rays, one per pellet, traced one at a time (BL-53, proposed 2026-12-05). There MUST be no bullet physics. The same ray code (slab test) MUST serve bullets and bot sight. A glass box does not stop a bullet or a sight ray (BL-86, Proposed 2026-12-03).
Acceptance:
- `raycast.test.ts › ray hits the nearest box`
- `raycast.test.ts › ray that starts inside a box, parallel to a face, or misses returns the correct result`
- `raycast.test.ts › a wall between shooter and target blocks the hit`
- `raycast.test.ts › a bullet passes through a teammate's box and hits the enemy behind` (bullets pass through teammates; no friendly fire, BL-45)

### BL-16 Fire rate, magazine, reload
P1 · Building (commits c2fa80b, f8fc81c, 165334d, 565eefc, 76f58ad: Extended mag applies to the primary only; the Breaker-12 per-shell reload and interrupt sentence proposed 2026-12-05); the instant-refill paragraph below is Withdrawn 2026-12-17 and replaced by BL-122 (reserve ammo and a reload that keeps the leftover rounds, Building: commits a200432, 138c2ab; amendment Building since 2026-12-18) · DESIGN.md §7
Amended 2026-12-17 (Building, BL-122): a reload takes the gun's reload time also from an empty magazine, tops the magazine up from a reserve of rounds and keeps the rounds left in it; firing the last round no longer refills the magazine; the fire button on an empty magazine starts a reload when the reserve is above 0 (except BL-161: the player's last round of a bolt gun starts it by itself). Where this text says "instant refill" or "refills at once", read it as withdrawn.
Each gun MUST fire at its RPM (interval rounded to whole ticks, C1), hold its magazine size, and reload in its reload time. Firing with an empty magazine fires no shot (BL-122 starts a reload, except BL-161). Reload MUST be cancelled by weapon switch (default; owner may change at PLAYTEST). Firing during a reload does nothing, except a gun with `pellets` (the Breaker-12 and, since 2026-12-17, the XM1014, BL-122 item 4), where fire held with at least 1 shell loaded interrupts the shell reload and shoots in the same tick (exact rules in BL-53; before this task (c6ecd01) this was not built: the Breaker-12 reload was one 0.5 s timer and a fire press did nothing; per-shell reload, one shell every 30 ticks, and the interrupt are proposed 2026-12-05 and built in this branch). A reload MAY be started while ADS; starting it ends ADS, and ADS resumes after the reload if the button is still held (C4: ADS active = `adsHeld && !sprinting && !reloading && !switching`). Reload start also ends sprint.
**Withdrawn 2026-12-17** (owner decision of that day: reserve ammo and "Keep leftover rounds", BL-122; the text is kept as history and no test is asked of it). Instant refill (owner decision 2026-12-03, a playtest rule for the human player only): in the tick a shot takes the human player's magazine to 0, the magazine MUST be refilled to full at once, with no reload time and no `reload` event. "Full" is the effective magazine size, Extended mag included (C11: Kestrel 45, not 30). The rule belongs to an actor flag `instantRefill` (plain data in the C7 state), set true at match setup for the human player only and false for every bot, so the sim bakes in no particular human (R1 to R7). The implementation first used an `a.id === PLAYER_ID` check in `src/sim/weapons.ts` (added by commit c2fa80b on this branch; commit c3a1baa has no such check) and then moved to `a.instantRefill` (f8fc81c); every bot keeps the normal reload. The R key still reloads a part-full magazine as above.
Decided part: the instant refill for the human player (owner 2026-12-03); **Withdrawn 2026-12-17** (see above). The rest of BL-16 keeps the status in the header (Building).
Acceptance:
- `weapons.test.ts › Kestrel fires 750 RPM (5 ticks between shots)`, `› mag 30`, `› reload 2.2 s (132 ticks)` (the reload-time test uses the R key on a part-full magazine with a reserve; BL-122 adds the reserve rules)
- (Withdrawn 2026-12-17, BL-122) `weapons.test.ts › the human player's empty magazine refills in the same tick, to the effective size (45 with Extended mag on the Kestrel); a bot's does not; the rule follows the instantRefill flag: an actor with the flag set refills and one without does not, whatever its id`
- `weapons.test.ts › empty magazine does not fire` (the test sets `mag` to 0 directly; since 2026-12-17 a human's magazine stays empty after the last shot too, and with a reserve the fire button starts a reload, BL-122, so the test sets the reserve to 0)
- `weapons.test.ts › switching weapon cancels reload`
- `weapons.test.ts › reload can be started while ADS and ends ADS`
- `weapons.test.ts › a fire press during a reload does nothing (rifle, SMG, pistol, sniper)`

### BL-17 Kestrel assault rifle
P1 · Proposed · DESIGN.md §7
The KV-9 "Kestrel" MUST do 30 damage up to 25 m falling to 22 at 45 m, 750 RPM, mag 30, reload 2.2 s, ADS 250 ms. Four close body hits MUST kill a target with armour 0 (about 240 ms; 3 shot intervals of 5 ticks = 15 ticks = 250 ms, within ±1 tick). Since 2026-12-17 (BL-119) every actor starts with armour 100 and a helmet, and then it takes 5 body hits; the tests below set armour 0 and helmet false on the target.
Acceptance:
- `weapons.test.ts › Kestrel 4 body hits at 5 m kill in 15 ticks (±1)`
- `weapons.test.ts › Kestrel 3 body hits do not kill`
- `weapons.test.ts › Kestrel ADS time is 250 ms (15 ticks)`

### BL-18 P-10 pistol
P1 · Proposed · DESIGN.md §7
The P-10 MUST be semi-auto with a minimum interval of 150 ms (9 ticks) between shots (default; owner may change at PLAYTEST), 34 → 25 damage over 10 → 20 m, mag 12, reload 1.4 s, ADS 150 ms. Three close body hits MUST kill a target with armour 0 (since 2026-12-17 every actor starts with armour 100 and a helmet, and then it takes 6; the tests set armour 0, BL-119).
Acceptance:
- `weapons.test.ts › P-10 3 body hits at 5 m kill; 2 do not`
- `weapons.test.ts › P-10 holding the trigger fires one shot`
- `weapons.test.ts › P-10 shot presses 8 ticks apart fire once; 9 ticks apart fire twice`
- `weapons.test.ts › P-10 mag 12, reload 1.4 s, ADS 150 ms`

### BL-19 Damage falloff
P1 · Proposed · DESIGN.md §7
Damage MUST be the near value up to the first range and fall to the far value at the second range, and stay at the far value beyond it. The Longwatch has no falloff.
Acceptance:
- `weapons.test.ts › Kestrel damage is 30 at 25 m, 22 at 45 m, 22 at 80 m`
- `weapons.test.ts › falloff is monotonic between near and far`
- `weapons.test.ts › Longwatch damage is 100 at every range`
Falloff is linear between the two ranges, for every gun. (default; owner may change at PLAYTEST)

### BL-20 Hit zones
P1 · Proposed (amended 2026-12-17, Building: commit 44bb4c5) · DESIGN.md §7 · Owner request 2026-12-16 ("headshots should be more fatal", following Counter-Strike's hit-zone rule; an earlier "any headshot kills" decision of the same day was withdrawn for it) and owner decision 2026-12-17 (the numbers below, research.md a1 and a5); BL-119
Damage MUST be multiplied by head ×4.0, body ×1.0, limbs ×0.75, for every gun (amended 2026-12-17; it was head ×1.5, ×2 for the Longwatch, limbs ×0.85; the Longwatch's special head multiplier is gone, `ZONE_MULTIPLIER.headSniper` goes away and `ZONE_MULTIPLIER` is `{ head: 4, body: 1, limb: 0.75 }`). The zones are geometry on the actor's box: head = top 0.25 m, limbs = bottom 0.9 m (standing), body = between (C3). An actor dies when HP ≤ 0. Armour changes the HP loss of a body and a head hit (BL-119); this requirement is the damage before armour.
What the folding loses (research.md a5): Counter-Strike's stomach (x1.25) is part of the body (x1.0) here, and Counter-Strike's arms (x1.0, and covered by Kevlar) are part of the limb zone (x0.75, never covered). A CS 3-shot stomach kill is a 4-shot body kill here, and an arm hit does 25 percent less than in CS. The Desert Eagle's CS head value 3.9 is not kept (4.0 for every gun).
Close-range damage per zone (head / body / limb; before armour): Kestrel 120 / 30 / 22.5; Hornet 100 / 25 / 18.75; Wren 104 / 26 / 19.5; Harrier 192 / 48 / 36; Gannet 112 / 28 / 21; Hailstone 480 / 120 / 90; Longwatch 400 / 100 / 75; AK-47 200 / 50 / 37.5 (at 40 m and beyond 136 / 34 / 25.5, so an AK-47 head hit is a one-hit kill at any range, 34 x 4 = 136); P-10 136 / 34 / 25.5; Breaker-12 per pellet 72 / 18 / 13.5; the new guns are in BL-125 to BL-128. Amended 2026-12-24 (gun balance) (BL-176): Gannet 136 / 34 / 25.5, Wren 120 / 30 / 22.5, Hailstone 332 / 83 / 62.25, Longwatch 412 / 103 / 77.25; the AK-47 is 200 / 50 / 37.5 up to 25 m and 152 / 38 / 28.5 at 50 m and beyond (the head hit still kills at any range); Breaker-12 per pellet 84 / 21 / 15.75.
Consequences for existing lines (each is fixed where it is written): an unarmoured Hornet or Glock-18 head hit at its near damage is exactly 100 and kills; the Hailstone's limb hit is 90, not 102, so it no longer kills in one hit (BL-89); the Longwatch limb hit is 75 (BL-54, still no kill); two head hits no longer needed for the Harrier or the AK-47 (BL-81, BL-118).
Acceptance:
- `damage.test.ts › Kestrel close: head 120, body 30, limb 22.5` (replaces "head 45, body 30, limb 25.5")
- `damage.test.ts › every gun's head multiplier is 4, body 1 and limb 0.75; ZONE_MULTIPLIER has no sniper entry` (replaces "Longwatch head multiplier is 2")
- `damage.test.ts › AK-47 close: head 200, body 50, limb 37.5; at 50 m and beyond head 152, body 38, limb 28.5; one head hit kills an unarmoured actor at 5 m and at 50 m and at 80 m (changed 2026-12-24, gun balance: it said 40 m and beyond, 136, 34, 25.5)`
- `damage.test.ts › a close head hit with the Hornet (100), Wren (120), Harrier (192), Gannet (136), Hailstone (332), P-10 (136) and Longwatch (412) kills an unarmoured 100 HP actor in one hit; with the P90 (96) it does not` (changed 2026-12-24, gun balance: it said Wren 104, Gannet 112, Hailstone 480, Longwatch 400; the numbers are those of line 60)
- `damage.test.ts › zone boundaries: a ray at y 1.56 m is head, 1.0 m body, 0.8 m limb (standing)`
- `damage.test.ts › crouch hitbox changes zone heights`
- `tuning.test.ts › ZONE_MULTIPLIER is head 4, body 1, limb 0.75`
- Kill-count lines elsewhere that count hits are for a target with armour 0 (BL-119).

### BL-21 Health and regeneration
P1 · Proposed · DESIGN.md §7
Amended 2026-12-26 (Ridgeline tuning, owner words 2026-12-19; Proposed): on a map with `playerHealth` (Ridgeline 1,000) the player alone has that maximum and regenerates it in the same times (BL-203).
A player MUST have 100 HP; an actor dies when HP ≤ 0. Health MUST start to come back 4 s after the last hit and be full again within 2 s.
Acceptance:
- `damage.test.ts › no regen at 3.9 s after a hit`
- `damage.test.ts › regen starts at 4.0 s`
- `damage.test.ts › from 1 HP, health is 100 within 2.0 s of regen start`
- `damage.test.ts › a new hit during regen resets the 4 s timer`

### BL-22 Recoil
P1 · Proposed · DESIGN.md §7
Amended 2026-12-17 (Building, BL-121): every automatic gun's pattern is a full-magazine spray (up to 30 shots, vertical first, then swinging right and back left); the other guns keep their one-entry pattern. The 10-shot Kestrel pattern and the line "first 10 shots of the Kestrel follow the pattern" below are replaced by the 30-shot table of BL-121.
Each gun MUST have a fixed recoil pattern (a list of up and sideways kicks) plus a small random wobble from the seeded RNG. Recoil is a sim aim offset added to the InputFrame yaw and pitch; it recovers toward 0 at a tuning rate when the player is not firing, and is exposed as `state().player.recoil {yaw, pitch}` (C4). The camera and the aim ray both use input yaw/pitch plus `player.recoil`: `state().player.yaw` and `pitch` are the input values, and `player.aimYaw` and `aimPitch` include recoil. Camera kick (BL-27) is render-only and is not part of recoil. (default; owner may change at PLAYTEST)
Acceptance:
- `weapons.test.ts › recoil offset recovers toward 0 at the tuning rate when not firing; player.recoil shows it`
- `weapons.test.ts › the same seed and inputs give the same recoil path`
- `weapons.test.ts › first 10 shots of the Kestrel follow the pattern within the wobble limit`
- `weapons.test.ts › Foregrip reduces recoil by 20%` (checked in BL-56)
- Learnability of the pattern: owner check at PLAYTEST.
Owner answer 17: the builder proposes the recoil and wobble numbers, the owner judges the feel at PLAYTEST. All numbers are defaults (default; owner may change at PLAYTEST). The numbers are tightened by BL-80 (Proposed 2026-12-03).

### BL-23 Spread
P1 · Proposed · DESIGN.md §6, §7
Amended 2026-12-26 (Ridgeline tuning, owner words 2026-12-19; Proposed): on a map with `spreadScale` and `adsFactor` (Ridgeline 2.5 and 0.15) every actor's spread is wider and ADS is not under 10 percent of hip (BL-206).
Hip fire MUST use a spread cone. ADS MUST shrink it to almost nothing. Shots fired in the air MUST spread 3× wider.
Acceptance:
- `weapons.test.ts › ADS spread < 10% of hip spread`
- `weapons.test.ts › airborne spread = 3.0 × grounded spread`
- Crosshair opens with spread: see BL-29.
Owner answer 17: the builder proposes the spread angles, the owner judges the feel at PLAYTEST. "Almost nothing" = under 10% of hip spread (default; owner may change at PLAYTEST). The hip angles and the ADS share are tightened by BL-80 (Proposed 2026-12-03).

### BL-24 Weapon switch
P2 · Proposed · DESIGN.md §5
Keys 1, 2 and 3 (`weapon1`, `weapon2`, `weapon3`) MUST switch to slot 1, slot 2 and slot 3 (BL-90: first main gun, second main gun, secondary).
Acceptance:
- `weapons.test.ts › keys 1, 2 and 3 select slot 1, slot 2 and slot 3; the key of the gun in hand does nothing`
- `weapons.test.ts › player.weapon changes at the key press and fire is locked for 24 ticks`
- `__game.state().player.weapon` changes after `act({buttons: {weapon3: true}})` and one `step(1)`.
Weapon switch time is 0.4 s: `player.weapon` changes at the key press and fire is locked for 24 ticks (C4). (default; owner may change at PLAYTEST)

### BL-25 Hitmarker and kill marker
P1 · Proposed · DESIGN.md §7
A hit MUST show a hitmarker. A kill MUST show a different X. Both MUST react to sim events (`hit`, `kill`, C6). The tick and kill sounds arrive with BL-69 in M5; in M1 the markers are visual only.
Acceptance:
- `events.test.ts › a hit emits a hit event, a kill emits a kill event`
- `hud.test.ts › hit event shows the hitmarker class; kill event shows the kill-X class`
- Feel and sound (M5): owner check at PLAYTEST.

### BL-26 Damage direction arcs
P2 · Proposed; the 2026-12-19 amendment (the arc also reads `scratch` events, and one arc is made per tick and animal) Building (build 6c, commit 76d920a) · DESIGN.md §7, §12
The HUD MUST show red arcs pointing toward the source of damage taken. The source is the `hit` event's `actorId` position (C6); a self-hit shows no arc. For an explosion or shell hit the arc points to the blast `pos`. Amended 2026-12-19 (review raker, DEFAULT) (BL-148): the arc also reads the `scratch` event (C6): a `scratch` whose `targetId` is the player shows an arc pointing at the event's `pos` (the Raker's position); the "`hit` event's `actorId`" rule above is for `hit` events only. Test: `hud.test.ts › a scratch on the player shows an arc pointing at the Raker's pos with no hit event`.
Acceptance:
- `hud.test.ts › a hit from behind shows the arc at 180° (±15°) relative to view`
- `hud.test.ts › arcs fade out`
Damage arcs last 1.0 s and fade out. (default; owner may change at PLAYTEST)

### BL-27 Muzzle flash and camera kick
P2 · Decided 2026-12-02; 2026-12-10 amendment Proposed · DESIGN.md §7
Firing MUST show a muzzle flash and a short camera kick. The Suppressor MUST hide the flash (owner answer 11). The kick size and the flash look are defaults (default; owner may change at PLAYTEST). Camera kick is render-only: it never changes the sim aim (recoil, BL-22, does).
- Amended 2026-12-10 (Proposed, BL-113): the flash is a world flash for every shooter and a flash on the first-person gun for the player; the CSS blob is removed while `FX.enabled` is true (with `FX.enabled` false today's CSS flash stays, H6); the Suppressor still hides it; the kick is BL-27's 0.6 degree plus BL-116's position and roll feel. The test line `hud.test.ts › a shot event with suppressed true shows no muzzle flash; with suppressed false it does` stays and runs with `FX.enabled` false (the fallback, H6); its FX-on pair is `fx.test.ts › ...` (BL-113 line 1).
Decided part: the Suppressor hides the flash (owner answer 11).
Acceptance:
- `events.test.ts › a shot event is emitted once per shot`
- `hud.test.ts › a shot event with suppressed true shows no muzzle flash; with suppressed false it does` (the flash is shown from the `shot` event's `suppressed` field) **[amended 2026-12-10, Proposed: this line runs with `FX.enabled` false (the fallback, H6), where the CSS flash is today's; with `FX.enabled` true it fails, because the HUD then has no CSS flash; the FX-on pair lives in `fx.test.ts`, BL-113 line 1]**
- Look and feel of flash and kick: owner check at PLAYTEST.

### BL-28 Bullet holes
P3 · Proposed · DESIGN.md §7
Bullet holes MUST be made from `hit` events on a box (`pos` and `normal`, C6) and MUST be capped at 64. When the cap is reached, the oldest MUST be removed first.
- Amended 2026-12-10 (Proposed, BL-113): unchanged rule (capped at 64, the oldest removed first); the holes are drawn as one `InstancedMesh`, textured per material, with random rotation and size (with `FX.enabled` false today's per-hole meshes stay, H6). The tests `decals.test.ts › the 65th hole removes the 1st` and `never more than 64 holes` stay, now counting instances instead of `group.children`.
Acceptance:
- `decals.test.ts › the 65th hole removes the 1st`
- `decals.test.ts › never more than 64 holes`

### BL-29 Core HUD: crosshair and ammo
P1 · Decided 2026-12-02 (the crosshair part); 2026-12-17 amendment Building (the ammo line reads "mag / reserve", BL-122; the "unlimited reserve" decision, owner answer 14, is Withdrawn 2026-12-17) · DESIGN.md §12
The HUD MUST show a crosshair that opens up with spread, and the ammo count. Amended 2026-12-17 (Building, BL-122): the ammo count reads "mag / reserve", and the reserve is red at 0. Armour is BL-120.
Acceptance:
- `hud.test.ts › crosshair gap grows with the spread value`
- `hud.test.ts › the ammo line (data-test="ammo", with the children ammo-mag and ammo-reserve, round 3) reads "mag / reserve" (for example 30 / 90): the magazine count, data-test="ammo-mag", equals state().player.mag and the reserve part, data-test="ammo-reserve", equals the reserve of the gun in hand` (BL-122's HUD line; replaces "ammo text equals state().player.mag and shows no reserve")
- **Withdrawn 2026-12-17 (owner, BL-122):** `hud.test.ts › ammo text equals state().player.mag and shows no reserve`
- **Withdrawn 2026-12-17 (owner, BL-122):** "Reserve ammo is unlimited; only magazine reloads exist, so the HUD shows only the magazine count and state has no reserve field (owner answer 14)." Replaced by BL-122: every gun has a reserve, `state()` carries `reserve: [n, n, n]` and the ammo line reads "mag / reserve".
- **Withdrawn 2026-12-17 (owner, BL-122):** "Decided part: unlimited reserve, magazine count only (owner answer 14)." The owner took the answer back on 2026-12-17; the Decided status of this id now covers the crosshair part only.
The crosshair gap formula is a default, read from the selector `crosshairGap(state)` (C2) (default; owner may change at PLAYTEST).

### BL-30 Sim tests pass
P1 · Proposed · DESIGN.md §14, §15 (M1 done-when)
`sim/` MUST have Vitest tests for falloff curves, kills per gun, regen timing and slide decay, and `npm test` MUST pass.
Acceptance:
- `npm test` exits 0 and the test files named in BL-6, BL-17, BL-18, BL-19, BL-21 exist.
