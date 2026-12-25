Copied 2026-12-17 from the task's scratch folder; sources are cited inline
# Counter-Strike gun rules reference for Breachline (research A)

Read-only research, written 2026-12-16. Nothing was copied into any repo. Genre conventions and rule numbers only.

## How to read this file

- Every number has a source tag in square brackets. The tag list is at the end (section "Source list").
- **CS2** = Counter-Strike 2. **CS:GO** = Counter-Strike: Global Offensive. Where both exist they are shown side by side.
- "(derived)" = my arithmetic from sourced numbers, not stated by a source. The inputs are named.
- "UNSOURCED" = I could not find a source. Nothing in this file is guessed without that label.
- Several sites I wanted (Counter-Strike Fandom wiki, Liquipedia, Valve developer wiki, the Wayback Machine) refused automated fetching. Liquipedia's CS:GO table values reach me only second-hand through [S2]. No Valve primary patch notes could be fetched; the March 2026 reload patch is quoted from press/aggregator pages [S8].
- Units: 1 game unit = 19 mm [S6], so 500 units = 9.5 m. Range falloff below is converted with that.

---

# SECTION (a) RULES

## a1. Hit-group damage factors

Damage = base damage x hit-group factor x range falloff (x armour factor, a2).

| Hit group | Factor | Source / version |
|---|---|---|
| Head | x4 (most weapons; Desert Eagle file value 3.9) | CS2 game files [S2 per-gun pages], [S1], [S6] |
| Chest / arms | x1.0 | [S1], [S6] (CS2) |
| Stomach / pelvis | x1.25 | [S1], [S6] (CS2) |
| Legs | x0.75 | [S1], [S6] (CS2) |

CS:GO cross-check (not a stated rule, but the numbers fit exactly): the CS:GO table for the M4A4 gives head 131, chest/arms 32, abdomen 41, legs 24 unarmoured [S5 /M4A4]; for the AK-47 head 143, chest 35, stomach 44, legs 26 [S5 /AK-47]. That is x4, x1, x1.25, x0.75 of base (33 resp. 35.75; small differences are rounding/range). So CS:GO uses the same factors.

Disagreements / notes:
- The factor is a per-weapon field in CS2 (`m_flHeadshotMultiplier`): Desert Eagle 3.9, every other gun in the roster 4 [S2].
- A SteamDB patch-note snippet showed legs at 60% [steamdb.info/patchnotes/4604078]. Its game and context are unclear and it conflicts with [S1][S5][S6]. Not used.
- Leg hits are never reduced by armour [S1], [S5 AK-47: legs 26 with and without armour].
- Rounding: [S1] shows AK armoured chest as "27" (36 x 0.775 = 27.9, so truncated); [S4] rounds Glock 14.1 to 14; [S5] AK armoured chest 27 (from base 35). Whether the engine truncates or rounds is not settled by the sources. It does not move any kill breakpoint in the examples below.

## a2. Armour rules

Armour points
- Armour is bought at 100 points [S1]. Kevlar $650, Kevlar+helmet $1000, helmet upgrade alone $350 [S1][S4]. A helmet cannot be bought without Kevlar [S4]. Cost is not needed; listed for context only.
- Kevlar covers chest, stomach and arms; helmet covers the head hitbox [S4]. Legs are never covered [S1].
- Protection is full-strength while armour > 0 ("1 armor point protects the same as 100") [S1].

How armour absorbs damage (armour penetration)
- Each weapon has an armour ratio field (`m_flArmorRatio` in CS2 files, `armor_ratio` in CS:GO scripts). Armour penetration % = armour ratio / 2 (derived: AK 1.55 -> 77.5% [S2 AK-47][S1]; Glock 0.94 -> 47% [S2 Glock][S4]; M4A4 1.4 -> 70% [S2][S6]; AWP 1.95 -> 97.5% [S2][S3]).
- Against an armoured hit group, HP damage = damage x armour penetration %. "The damage is multiplied by the weapon's armor penetration percentage" [S1]. Example from [S1]: 36 x 1.0 (chest) x 0.775 = 27 (truncated from 27.9).
- Helmet: the same penetration factor is applied to head hits when the target has a helmet. Evidence: AK head 143 -> 111 with armour (111/143 = 0.776) [S5 AK-47]; AWP head 459 -> 448 [S5 AWP]; M4A4 head 131 -> 92 [S5 M4A4]. Without a helmet a head hit takes full damage.
- The part not applied to HP is "absorbed" by armour [S4]: Glock hit of 30 with 47% penetration deals 14 to HP and 16 is absorbed [S4].

How armour points wear down
- The HUD armour value drops by half of the absorbed damage. [S4]: the Glock example (30 dmg, 14 to HP, 16 absorbed) takes the HUD armour from 100 to 92 ("leaves you with 86 HP and 92 Armor"). So 100 HUD points can absorb up to 200 damage points [S4].
- [S1] words it as "Armor is typically damaged by approximately 2 points for every 1 point of damage absorbed." That sentence reads the opposite way round to [S4]'s worked example. I treat [S4]'s numeric example (CS:GO, Aug 2022) as authoritative and flag the disagreement. [S1] is a CS2 page.
- What happens at the moment armour runs out within a single hit (partial absorption) is UNSOURCED. (I recall the rule "armour only absorbs what it has left" but could not find a source.)
- Armour does not regenerate; it is rebought (implied by [S1], not stated as a rule).

What the helmet changes
- Head hits only: with helmet the head damage is multiplied by the weapon's armour penetration; without it the head takes full damage [S5 head rows, see above].
- Effect on kills: a helmet stops a one-shot head kill from many guns (M4A4: 132 -> 92.4; Glock 120 -> 56.4). AK-47 and SG 553 still one-shot through a helmet at all ranges; AWP always kills; Desert Eagle at close to medium range [S1][S4].
- A helmet also removes aim-punch from head hits ("fully cancels" [S4]); a vest reduces aim-punch on body hits by 95% [S1]. Not needed for Breachline.

Fatal-range cross-check: [S3] publishes "fatal headshot range" (no helmet / helmet), labelled "m" but these are in game units: AUG helmet 197.21 matches my calculation that 100.8 x 0.98^(d/500) >= 100 holds only to about 196 units (derived). So the column is units, not metres.

### Worked examples at point-blank (no range falloff), 100 HP target, CS2 file values [S2]

AK-47-class rifle: base 36, ratio 1.55, penetration 0.775.

| Hit | No armour | Damage | Shots to kill | With armour (and helmet for head) | Damage | Shots |
|---|---|---|---|---|---|---|
| Head | 36x4 | 144 | 1 | 144x0.775 | 111.6 | 1 |
| Chest/arm | 36x1 | 36 | 3 (108) | 36x0.775 | 27.9 | 4 (111.6) |
| Stomach | 36x1.25 | 45 | 3 (2 shots = 90) | 45x0.775 | 34.9 | 3 (104.6) |
| Leg | 36x0.75 | 27 | 4 (108) | no armour effect | 27 | 4 |

M4A4-class rifle: base 33, ratio 1.4, penetration 0.70.

| Hit | No armour | Damage | Shots | With armour | Damage | Shots |
|---|---|---|---|---|---|---|
| Head | 33x4 | 132 | 1 | 132x0.70 | 92.4 | 2 |
| Chest/arm | 33 | 33 | 4 (3 shots = 99) | 33x0.70 | 23.1 | 5 (4 shots = 92.4) |
| Stomach | 33x1.25 | 41.25 | 3 | x0.70 | 28.9 | 4 (3 = 86.6) |
| Leg | 33x0.75 | 24.75 | 5 (4 = 99) | none | 24.75 | 5 |

Pistol (Glock-18): base 30, ratio 0.94, penetration 0.47.

| Hit | No armour | Damage | Shots | With armour | Damage | Shots |
|---|---|---|---|---|---|---|
| Head | 30x4 | 120 | 1 | 120x0.47 | 56.4 | 2 |
| Chest/arm | 30 | 30 | 4 (3 = 90) | 30x0.47 | 14.1 | 8 (7 = 98.7) |
| Stomach | 37.5 | 37.5 | 3 | x0.47 | 17.6 | 6 (5 = 88) |
| Leg | 22.5 | 22.5 | 5 (4 = 90) | none | 22.5 | 5 |

Armour wear in the same examples (derived from the half-of-absorbed rule [S4]): one AK chest hit absorbs 8.1 -> armour -4; one M4A4 chest hit absorbs 9.9 -> -5; one Glock chest hit absorbs 15.9 -> -8 (matches [S4]'s "8 HUD armour per hit"). The Glock example [S4] "14 HP and 8 armour per hit, eighth hit lethal" agrees with the 8-shot count above.

CS:GO cross-check of the same cases: M4A4 numbers 131/92, 32/23, 41/28, 24/24 [S5 /M4A4]; AK-47 143/111, 35/27, 44/34, 26/26 [S5 /AK-47]. The CS:GO AK base damage is 35 in [S5] versus 36 in CS2 files [S2][S3][S6].

## a3. Recoil and spray

Concept (sourced, qualitative)
- Recoil is a fixed, deterministic path per gun; spread is a random offset added on top, growing with each shot [S7 turbosmurfs][S7 refrag]. The same bullet index lands in the same place relative to bullet 1 every time.
- First shot: unaffected by recoil, affected only by inaccuracy [S7 gamertagmythras]. No numeric first-shot spread found (UNSOURCED).
- Pattern length: the AK spray is the full 30-round magazine [S7 gamertagmythras]; M4A4 30 rounds, 666 RPM; M4A1-S 20 rounds [S7 turbosmurfs]. Numeric per-bullet offsets: UNSOURCED (op.gg and csdb.gg publish them; I did not fetch them).
- Shape of the AK pattern: climbs nearly straight up for about the first 9-10 bullets (slightly left near the top), then swings hard right and comes back left near the end of the magazine [S7 turbosmurfs]. Other sources give a shorter vertical climb:
  - "In the first 5 bullets of the pattern, there is a big rise in recoil" [S7 refrag].
  - "first 10 rounds ... predictable vertical pattern" [S2 AK-47][S2 spray page].
  - A Fandom CS:GO wiki snippet seen in search results said the first 8-9 bullets have little side-to-side recoil (not fetched; Fandom blocked).
  These do not contradict much (big climb early, straight up for ~8-10, then sideways) but I show all of them.
- Measured sizes (CS2, August 2023): AK-47 11.06 degrees vertical climb and 7.14 degrees sideways; M4A4 9.06 degrees and 6.29 degrees [S7 turbosmurfs]. CS2 patterns had about 8-9% less total area than CS:GO for AK/M4 [S7 turbosmurfs]; another article says "nearly 6% reduction in recoil height" for the AK, noticeable after the 6th-7th bullet [S7 strafe]. Bullet paths were not changed; Valve changed camera kick in April 2026 (21 April) and capped aim punch at 90 degrees on 30 April 2026 [S7 turbosmurfs].
- Reset time between bursts: UNSOURCED. One search-result summary mentioned about 0.4 s for the AK to fully reset, another mentioned 0.13 s tied to tap-fire rate; I could not open either page, so neither is cited. In the game files the fields are `RecoveryTimeStand` / `RecoveryTimeCrouch` (crouch is smaller, so the crouched recoil recovers faster) [Steam forum snippet, user post, not verified]; numeric values UNSOURCED.
- Crouching: cuts AK inaccuracy by about 25% and M4A4 by about 16% [S7 turbosmurfs]; does not change the recoil pattern itself [S7 turbosmurfs]. [S7 gamertagmythras] says crouching does not reduce recoil and usually makes first-shot accuracy slightly worse (no percentage). These two are about different things (spread vs recoil vs first shot), shown as-is, not resolved.
- Moving: any movement widens spread, rifles more than SMGs, "so inaccurate that they are essentially unusable" for rifles [S2 M4A4][S7 turbosmurfs]. No numbers: UNSOURCED.
- Scoping: spread drops significantly when scoped on AUG [S7 refrag]. AWP needs about 0.3 s standing still for perfect scoped accuracy [S2 AWP].
- Burst advice: 3-5 round bursts at mid range [S7 turbosmurfs]; AK: "first two bullets go straight" [PC Gamer search snippet, not fetched].

## a4. Ammo and reload

Rule change that matters most (two CS2 eras)
- **Before 2026-03-18 (CS:GO and early CS2):** leftover rounds in the magazine were returned to reserve on reload ("Previously, unused rounds went back to reserve") [S8 tentonhammer]. So nothing was lost. (The pre-patch rule for CS:GO itself is not stated by any page I could open; the phrase "previously" refers to CS2 up to the patch. CS:GO-specific statement: UNSOURCED.)
- **Since 2026-03-18 (CS2 update, aggregators date it 18 or 19 March 2026):** "When you reload a magazine-fed weapon, all remaining ammo in the magazine is discarded and a new, full magazine is taken from the reserves" [S8 hotspawn quoting patch notes]. Verbatim in another article: "When you reload, you'll drop the used magazine and discard all of its remaining ammo" [S8 gamingonlinux]. Example: "If you reload with 29 bullets in your AK, you throw all of that ammo away" [S8 hotspawn]. Interrupting the reload (switching weapon) before the new magazine is seated keeps the current rounds [S8 tentonhammer]. Reserve is shown as magazines, shells, or bullets depending on the weapon; "Tuned reserve magazine counts per-weapon" [S8 hotspawn]; "Most have gotten a three clips fill-up", a few less ("to reward efficiency and precision"), a few more [S8 gamingonlinux]. Valve's stated reason: "the decision to reload should have higher stakes" [S8 search result, gamesradar title].
- So the premise "leftover rounds are not lost in CS2" is true only up to March 2026; it is no longer true in current CS2.
- Reload with reserve 0, reload with reserve smaller than a magazine, and reload on an empty magazine: not addressed by any source I could open. UNSOURCED. (By inference an empty magazine has nothing to discard, so it costs only the reload time; a tentonhammer article says the same by inference, not as a stated rule.)
- Is an empty-magazine reload slower? Every source gives one reload time per gun, with no empty/non-empty split. UNSOURCED for CS2/CS:GO. Shotguns are the exception below: XM1014 first shell 1.0 s then 0.65 s per shell [S3].
- Silent reload (added 2026-09-22, hold the reload key): slower, quieter reload; "roughly twice as long" in community tests; Valve published no table [S8 tentonhammer]. Not needed for Breachline.

Magazine, reserve and reload per gun (the guns in section d)

| Gun | Magazine | Reserve CS2 (current, after 2026-03-18) [S3] | Reserve CS:GO / older [S2 via Liquipedia] | Reload CS2 [S3] | Reload CS:GO [S2][S5] |
|---|---|---|---|---|---|
| AK-47 | 30 | 90 (30 + 3 mags, 120 total) | 90 [S5] | 2.4 s | 2.43 s [S5] |
| M4A4 | 30 | 120 (30 + 4 mags, 150 total) | 120 [S2] vs **90 [S5]** (disagree) | 3.1 s | 3.1 s [S2][S5] |
| Glock-18 | 20 | 60 (80 total) | 60 [S2] | 2.3 s | 2.2 s [S2] |
| Desert Eagle | 7 | 21 (28 total) | 21 [S2] | 2.2 s | 2.2 s [S2] |
| AWP | 5 | 10 (15 total) | 10 [S2] vs **mag 10, reserve 20 [S5]** (disagree) | 3.7 s | 3.67 s [S2]; 3.7 s [S5] |
| FAMAS | 25 | 100 (125 total) | **90 [S2]** (disagrees with CS2) | 3.3 s | 3.3 s [S2] |
| AUG | 30 | 90 (120 total) | 90 [S2] | 3.8 s | 3.8 s [S2] |
| P90 | 50 | 100 (150 total) | 100 [S2] | 3.3 s | 3.4 s [S2] |
| MP9 | 30 | 60 (90 total) | 60 [S2] | 2.1 s | 2.1 s [S2] |
| XM1014 | 7 | 32 shells (39 total) | 32 [S2] | 1.0 s first shell, 0.65 s each next | 4.2 s [S2] (full reload; basis not stated) |
| M249 | 100 | 200 (300 total) | 200 [S2] | 5.7 s | 5.7 s [S2] |

Notes: [S3] states "ammo (loaded + reserve)" as "mags"; I converted "30 + 3 mags (120 total)" to a 90 reserve. The AWP in [S3] is "5 + 2 mags (15 total)", i.e. reserve 10, and an article says AWP reserve went from 30 to 10 in the March 2026 patch [S8 esports.gg search snippet, not fetched]. So older (pre-patch) values for several guns are higher than [S2] shows; [S2] appears to mix eras. Treat the "CS:GO / older" column as unreliable. The CS2 post-patch column rests on one aggregator [S3] (dated 2026-06-03, updated 2026-10-11) cross-checked by [S2] for most guns.

## a5. Mapping proposal for Breachline (3 zones, 100 HP, health regenerates)

Hit zones

| Breachline zone | Factor | Reasoning |
|---|---|---|
| Head | x4.0 | exact CS value (Deagle 3.9 is a detail to skip) |
| Body | x1.0 | CS chest and arms (x1.0). Stomach (x1.25) is merged away. |
| Limb | x0.75 | CS legs (x0.75). Arms become x0.75 instead of x1.0. |

(Option the owner can pick: body x1.1 as a blend of chest 1.0 and stomach 1.25. It slightly changes shots-to-kill; I recommend x1.0 for simplicity and chest-fidelity.)

Armour model (single pool, matches CS)
- Armour points: 100 (the HUD number).
- Absorption: if the zone is protected, HP damage = damage x gun's `armourPen`, where `armourPen` = CS armour ratio / 2: pistol-class 0.47 to 0.5, SMG 0.6 to 0.69, rifle 0.70 to 0.775, LMG 0.80, shotgun 0.80, Deagle-class 0.93, sniper 0.975. The rest is absorbed.
- Wear: armour points lose 0.5 x absorbed damage (CS rule per [S4]), so 100 points absorb up to 200 damage. At 0 points the zone takes full damage. In-between-hit rule: UNSOURCED; propose "armour absorbs only what it has left".
- Helmet: a boolean. Head hits use armourPen only if the helmet is on and armour > 0 (CS ties it to Kevlar being worn [S4]); body hits use armourPen if armour > 0; limb never uses armour.
- Because health regenerates in Breachline but CS has no regeneration, armour should NOT regenerate (otherwise armour stops being a consumable); this is a Breachline decision (D2 below).

What this reproduces
- Breakpoints: M4A4/Kestrel (30 -> 33): head one-shot unarmoured, two shots with helmet, 4 body shots unarmoured, 5 with armour, 5 to the limb. Same shape as the CS M4A4 table in a2 [derived].
- Cost of merging: stomach x1.25 is the main loss. In CS the stomach lowers an M4A4 from 4 shots to 3 and an AK-47 armoured kill from 4 to 3. With stomach folded into body at x1.0 those 3-shot cases become 4-shot cases. Arms (x1.0 in CS) are x0.75 in a limb zone, so arm hits are 25% weaker than in CS. Legs are unchanged. Kevlar covering the arms in CS becomes "limb ignores armour", so arm hits stay unprotected in Breachline. Aim-punch rules are dropped.
- Head x4 against Breachline's far damage (kestrel 22, AK 34): 22 x 4 = 88 (not a one-shot), 34 x 4 = 136 (one-shot). CS has the same effect through falloff, but far less strongly (see range table).

---

# SECTION (d) ROSTER

All "CS2 file" numbers are `weapons.vdata` fields as quoted on the Counter-Strike Wiki [S2]. RPM = 60 / cycle time (derived). Pen = armour ratio / 2 (derived). Range modifier = damage multiplier per 500 units (500 units = 9.5 m, [S6]).

## d1. Base stats

| Gun | Dmg | Head x | Armour ratio -> pen | Range mod | RPM (CS2) | Mag / reserve (CS2 now) | Reload s | Move speed u/s | Source |
|---|---|---|---|---|---|---|---|---|---|
| AK-47 | 36 (CS:GO table 35 [S5]) | 4 | 1.55 -> 77.5% | 0.98 | 600 | 30 / 90 | 2.4 | 215 | [S2 AK-47][S3][S5] |
| M4A4 | 33 | 4 | 1.4 -> 70% | 0.97 | 666.7 | 30 / 120 | 3.1 | 225 | [S2 M4A4][S3] |
| Glock-18 | 30 (Liquipedia CS:GO table implies ~32, see below) | 4 | 0.94 -> 47% | 0.85 | 400 (burst 1200) | 20 / 60 | 2.3 | 240 | [S2 Glock][S3] |
| Desert Eagle | 53 | 3.9 | 1.864 -> 93.2% | 0.85 | 266.7 | 7 / 21 | 2.2 | 230 | [S2 DE][S3] |
| AWP | 115 | 4 | 1.95 -> 97.5% | 0.99 | 41.2 | 5 / 10 | 3.7 | 200 unscoped, 100 scoped | [S2 AWP][S3] |
| FAMAS | 30 | 4 | 1.4 -> 70% | 0.96 | 666.7 (burst 800) | 25 / 100 (CS:GO 90) | 3.3 | 220 | [S2 FAMAS][S3] |
| AUG | 28 | 4 | 1.8 -> 90% | 0.98 | 600 | 30 / 90 | 3.8 | 220 (file lists "220, 150": second is unlabelled, likely scoped) | [S2 AUG][S3] |
| P90 | 26 | 4 | 1.38 -> 69% | 0.86 | 857.1 | 50 / 100 | 3.3 | 230 | [S2 P90][S3] |
| MP9 | 26 | 4 | 1.2 -> 60% | 0.87 | 857.1 | 30 / 60 | 2.1 | 240 | [S2 MP9][S3] |
| XM1014 | 20 x 6 pellets | 4 | 1.6 -> 80% | 0.70 | 171.4 | 7 / 32 shells | 1.0 first, 0.65 next | 215 | [S2 XM1014][S3] |
| M249 | 32 | 4 | 1.6 -> 80% | 0.97 | 750 | 100 / 200 | 5.7 | 195 | [S2 M249][S3] |

Disagreements in d1:
- AK-47 base damage: 36 in CS2 files and [S3]/[S6]; 35 on a CS:GO page [S5]. Probably an older CS:GO value; not resolved.
- Glock: CS2 file damage 30, headshot 4x = 120. A Liquipedia CS:GO damage table quoted in [S2 Glock] lists head 130 / 61 armoured, chest 32 / 15, stomach 40 / 19, legs 24. Not the same as 30-based numbers. Shown side by side, not resolved.
- XM1014 fire mode: Liquipedia says semi-automatic, CS2 file `m_bIsFullAuto` = true [S2 XM1014].
- P90 price $2350 vs $2300 inside the same page [S2 P90] (price not needed).
- Reserve and reload differences between eras: see a4.
- Movement speed: values identical in [S2] (CS2 file) and the Liquipedia CS:GO table for every gun in the roster.

## d2. Range falloff (damage multiplier = rangeMod ^ (distance units / 500)) [S6][S2], derived at three distances

| Gun | rangeMod | x at 10 m | x at 20 m | x at 40 m | Max range field (units) |
|---|---|---|---|---|---|
| AK-47 | 0.98 | 0.98 | 0.96 | 0.92 | 8192 |
| M4A4 | 0.97 | 0.97 | 0.94 | 0.88 | 8192 |
| Glock-18 | 0.85 | 0.84 | 0.71 | 0.50 | 4096 |
| Desert Eagle | 0.85 | 0.84 | 0.71 | 0.50 | 4096 |
| AWP | 0.99 | 0.99 | 0.98 | 0.96 | 8192 |
| FAMAS | 0.96 | 0.96 | 0.92 | 0.84 | 8192 |
| AUG | 0.98 | 0.98 | 0.96 | 0.92 | 8192 |
| P90 | 0.86 | 0.85 | 0.73 | 0.53 | 3700 |
| MP9 | 0.87 | 0.86 | 0.75 | 0.56 | 3600 |
| XM1014 | 0.70 | 0.69 | 0.47 | 0.22 | 3000 |
| M249 | 0.97 | 0.97 | 0.94 | 0.88 | 8192 |

Ranges come from [S2] per-gun pages. Takeaway: CS rifles lose under 10% at 40 m; pistols, SMGs and shotguns lose half or more. Breachline's existing rifles lose about 27% across their range (30 -> 22), far steeper than CS.

## d3. Shots to kill 100 HP, point-blank (derived from d1 and a1/a2; no falloff)

Format: unarmoured / armoured (helmet for head). Body = chest/arm. "1+" means a one-shot only at close range.

| Gun | Head | Chest/arm | Stomach | Leg (armour irrelevant) |
|---|---|---|---|---|
| AK-47 | 1 / 1 | 3 / 4 | 3 / 3 | 4 |
| M4A4 | 1 / 2 | 4 / 5 | 3 / 4 | 5 |
| Glock-18 | 1 / 2 | 4 / 8 | 3 / 6 | 5 |
| Desert Eagle | 1 / 1 | 2 / 3 | 2 / 2 | 3 |
| AWP | 1 / 1 | 1 / 1 | 1 / 1 | 2 |
| FAMAS | 1 / 2 | 4 / 5 | 3 / 4 | 5 |
| AUG | 1 / 1 (100.8 only to about 196 units; 2 beyond) | 4 / 4 | 3 / 4 | 5 |
| P90 | 1 / 2 | 4 / 6 | 4 / 5 | 6 |
| MP9 | 1 / 2 | 4 / 7 | 4 / 6 | 6 |
| XM1014 (per full 6-pellet hit) | 1 / 1 | 1 / 2 (armoured: 6 x 16 = 96) | 1 / 1 | 2 (6 x 15 = 90) |
| M249 | 1 / 1 (102.4, ranged limited to about 390 units) | 4 / 4 | 3 / 4 | 5 |

XM1014 row: only point-blank with all 6 pellets landing is counted; shotgun falloff (x0.69 at 10 m) means a full-pellet hit at 10 m deals 6 x 20 x 0.69 = 83. [S3] lists the shotgun's fatal-headshot range as N/A, i.e. it cannot reach 100 on a single headshot pellet.

Cross-checks: AK, M4A4, Glock rows match the worked examples in a2 and the CS:GO tables [S5 /AK-47, /M4A4]. [S1] states the helmet blocks one-shot headshots from the M4A4 and Glock but not the AK-47, SG 553, AWP, and (close range) Desert Eagle, which agrees. FAMAS "5-6 body shots vs 4-5 for the M4" appears in [S2 FAMAS] (CS:GO text); my derived 4 unarmoured does not match 5-6 exactly (their count may include range falloff or armour). Shown as a disagreement, not resolved.

## d4. Scope / zoom

- **AWP:** two zoom levels (right-click cycles) [PC Gamer guide, search snippet; S5 AWP "two"]. FOV values 40 degrees then 10 degrees come from one blog only [gamertagmythras.com/blog/counter-strike-2/cs2-scar-20-vs-g3sg1-guide, search snippet, not fetched]; the same source says SSG 08 is 40 then 15. Single source, so treat as weakly sourced. Scoped movement speed 100 (200 unscoped) [S2 AWP file field "200, 100"], with GameHub claiming about 200 scoped (conflict, the file field is more credible). Perfect scoped accuracy needs about 0.3 s standing still [S2 AWP].
- **AUG:** one scope level, 3x zoom, reduces movement speed [Counter-Strike Fandom wiki and Strafe AUG guide, both seen only in search-result snippets]. FOV number: UNSOURCED. Scoped speed: the file field second number is 150 ("220, 150"); the label is not on the page, so treat as probable but unconfirmed.

## d5. Comparison to Breachline's existing guns and proposals

Breachline column format: damage near -> far, range near -> far m, RPM, magazine, reload s. All "proposed" rows are my design suggestions, scaled from CS numbers and tuned to the existing rows of the same class. They are not sourced facts.

Scaling note: Breachline kestrel 30 vs CS M4A4 33 gives x0.91, so I use about x0.9 on CS damage for rifles and SMGs. Breachline range columns have no CS equivalent (CS falloff is a per-500-unit decay); ranges are by analogy with the existing rows of the same class.

| CS gun | Closest existing Breachline gun | Duplicate? | Reuse model class | Proposed Breachline row (dmg near->far, range m, RPM, mag, reload) | Notes |
|---|---|---|---|---|---|
| AK-47 (comparison) | the new AK-47-style rifle 50->34, 15->40, 600, 30, 2.5 | It is the AK. But 50 is x1.39 of CS 36 and gives a 2-shot body kill at 100 HP (CS: 3 shots) | rifle | CS-faithful: 33->24, 20->45, 600, 30, 2.4. Keep owner's 50->34 if heavy-hitter is wanted | AK:M4 damage ratio in CS is 36:33 = 1.09; in Breachline it is 50:30 = 1.67. Owner decision D1 |
| Glock-18 | p10 (pistol 34->25, semi, 12, 1.4) | **Yes**, a weaker pistol with a bigger magazine | pistol | skip, or 27->18, 10->20, 400 semi/burst, 20, 2.3 if burst/auto pistol wanted | Distinct only by mag 20 and burst mode; otherwise redundant |
| Desert Eagle | p10 | Partly: both are pistols, but it is a heavy pistol (2-shot body kill) | pistol | 52->38, 12->28, 265, 7, 2.2 | Keeps a real role: 2 body shots, head one-shot through helmet; slow fire |
| AWP | longwatch (sniper 100 flat, 45 RPM, 5, 3.0) | **Yes**, near-identical (115 vs 100, 41 vs 45 RPM, mag 5, reload 3.7 vs 3.0) | sniper | 115 flat, 41 RPM, 5, 3.7, two zoom levels; or just replace longwatch | At 100 HP the two give the same kills (body one-shot, leg not) |
| M4A4 | kestrel (30->22, 25->45, 750, 30, 2.2) | **Yes**, flagged duplicate | rifle | skip; if kept 31->23, 25->45, 666, 30, 3.1 | Only the slower fire and 3.1 s reload differ |
| FAMAS | kestrel | Mostly; unique feature is the 3-round burst | rifle | 28->20, 22->42, 666 auto / 800 burst, 25, 3.3 | Needs burst fire mode; if engine lacks burst, skip |
| AUG | harrier (marksman, scoped, 48->40, 300 RPM) and kestrel | Not a duplicate: scoped automatic rifle (3x) between the two | rifle (with scope flag) or marksman | 26->19, 25->50, 600, 30, 3.8, scope 3x | Fills the "scoped auto rifle" gap; check it does not make harrier redundant |
| P90 | hornet (25->16, 12->25, 900, 32, 1.9), wren | Partly: its feature is the 50-round mag | smg | 24->15, 10->22, 855, 50, 3.3 | Distinct only through 50-round magazine and slow reload |
| MP9 | hornet / wren | **Yes**, flagged duplicate (26 dmg, 857 RPM, 30, 2.1 vs hornet 25, 900, 32, 1.9) | smg | skip | No reason to add |
| XM1014 | breaker12 (8 x 18, 70 RPM, 6, 0.5/shell) | Partly: it is a fast (171 RPM), automatic shotgun with 6 x 20 pellets | shotgun | 6 x 19 pellets, 6->13 m, 170 RPM, 7, 0.5 per shell | Distinct: auto fire. Note CS falloff x0.22 at 40 m |
| M249 | gannet (LMG 28->21, 20->40, 500, 60, 4.2) and hailstone | Partly: a bigger gannet; hailstone is the one-hit MG, a different thing | lmg | 29->22, 20->42, 750, 100, 5.7 | Overlaps gannet, differs by mag 100 and 750 RPM |

Existing Breachline guns not covered by a CS roster gun: harrier (marksman; CS has no marksman in this roster), hailstone, petrel (launcher), wren (compact SMG).

Kill-count check of the proposed numbers at 100 HP, head x4 / body x1 / limb x0.75 (derived): proposed Deagle 52 -> head 208, body 2 shots, limb 3 shots (39 x 2 = 78); proposed AK 33 -> head 132, body 4 shots (3 x 33 = 99), limb 5; proposed AUG 26 -> head 104, body 4, limb 6 (19.5 x 5 = 97.5); proposed XM1014 with 6 x 19 -> body 114 at point-blank (1 shot), falloff makes it 2 shots at the edge.

The class "stamped" in your list is not defined in anything I read; I did not use it.

---

# Decisions the owner must make

1. D1: keep the AK-47 at 50->34 (2-shot body kill, x1.39 of CS) or rescale to CS-like 33->24 (3-shot kill) so it differs from the Kestrel by about 10% like in CS.
2. D2: does armour regenerate like health? (Recommended no: armour stays a consumable; pick 100 points, wear = 0.5 x absorbed.)
3. D3: use stomach x1.25 as a separate zone, or fold into body at x1.0 (recommended), and treat arms as limb x0.75.
4. D4: which duplicates to skip: M4A4 and MP9 (clear duplicates), Glock-18 (p10 duplicate), AWP (replace or skip vs longwatch).
5. D5: does the engine support a 3-round burst mode (FAMAS) and a 3x scoped rifle (AUG)? If not, those two lose their reason to exist.
6. D6: reload rule: keep leftover rounds (CS before 2026-03-18, friendlier) or discard them (current CS2, more tense). Pick one and state it in the rules.

# UNSOURCED / uncertain

- Recoil reset time between bursts (seconds), first-shot accuracy values, standing/crouch/moving inaccuracy numbers, per-bullet recoil offsets: UNSOURCED.
- Behaviour when armour runs out mid-hit (partial absorption): UNSOURCED.
- Reload with reserve 0, reserve below one magazine, empty-magazine reload and whether it is slower: UNSOURCED for CS2 and CS:GO.
- CS:GO's own leftover-rounds rule: no page I opened states it; only "previously, unused rounds went back to reserve" about CS2 before the patch [S8 tentonhammer].
- Per-gun reserve ammo before the March 2026 patch (eras are mixed in [S2]); M4A4 90 vs 120, AWP 20 vs 10, FAMAS 90 vs 100 disagree between sources.
- AWP zoom FOV values 40 and 10 (one blog, snippet only); AUG FOV and scoped speed (the "150" is unlabelled).
- AK-47 base damage 35 (CS:GO page) vs 36 (CS2); Glock Liquipedia CS:GO table vs the file value 30.
- [S1] versus [S4] on which way the 2:1 armour wear runs (resolved here in favour of [S4]'s worked example, flagged).
- The "fatal range" column in [S3] is labelled "m" but behaves like game units (verified on the AUG only).
- Official Valve patch notes for 2026-03-18 were not retrievable; the reload rule is quoted from press pages.
- No reload time or ammo number was checked against the live game; all come from wikis and an aggregator.

# Source list

- [S1] Counter-Strike Wiki, "Armor and Damage System" https://counterstrikewiki.com/Armor_and_Damage_System (CS2)
- [S2] Counter-Strike Wiki per-gun pages (CS2 game-file fields `weapons.vdata`, plus a Liquipedia CS:GO table quoted on each page): https://counterstrikewiki.com/AK-47 , /Glock-18 , /Desert_Eagle , /AWP , /M4A4 , /FAMAS , /AUG , /P90 , /MP9 , /XM1014 , /M249 ; /Spray_Control (only the "spray page" statements)
- [S3] TradeIt, "CS2 Weapon Stats", published 2026-06-03, updated 2026-10-11 (post-March-2026 baseline): https://tradeit.gg/blog/cs2-weapon-stats/
- [S4] Dignitas, "Armor penetration and the utility of helmets" (CS:GO, 2022-08-04): https://dignitas.gg/articles/armor-penetration-and-the-utility-of-helmets-how-does-csgo-s-armor-system-work
- [S5] CSGO Wiki (biligame), CS:GO tables: https://wiki.biligame.com/csgo/AK-47 , https://wiki.biligame.com/csgo/M4A4 , https://wiki.biligame.com/csgo/AWP
- [S6] DMarket, "Damage in CS2: Advanced Guide": http://dmarket.com/blog/cs2-damage/index.html (CS2; includes 19 mm per unit, falloff formula)
- [S7] Recoil: https://turbosmurfs.gg/article/cs2-spray-patterns ; https://refrag.gg/blog/spray-science-how-does-weapon-recoil-function-in-cs2 ; https://gamertagmythras.com/blog/counter-strike-2/cs2-spray-control-guide ; https://www.strafe.com/news/read/comparing-recoil-pattern-cs2-vs-csgo/
- [S8] Reload patch of 2026-03-18: https://www.tentonhammer.com/articles/cs2-silent-reload-and-ammo-discard-how-reloading-works-now ; https://www.hotspawn.com/counter-strike/news/new-cs2-update-makes-huge-change-to-reload-mechanics ; https://www.gamingonlinux.com/2026/03/counter-strike-2-gets-a-major-update-with-reload-changes-custom-game-modes ; headline-only: https://www.pcgamer.com/games/fps/counter-strike-2-introduces-the-games-biggest-shake-up-in-years-now-when-reloading-you-lose-all-the-mags-remaining-ammo ; search snippet only: https://esports.gg/news/counter-strike-2/reload-update-cs2-massive-change
# Research B: real AK-47 / AKM measurements (section b) and CC0 wood textures (section c)

Date: 2026-12-16. Read-only research. Nothing was added to any repo. Scratch files (a photo extracted from a PDF, grid overlays, two helper scripts) are only under `<scratch>/` and `<scratch>/work/`.

Reading guide
- "SOURCED" = a number quoted from a page I opened (URL next to it).
- "DERIVED" = I measured it myself from a photograph, scaled so the rifle is 880 mm long (method in b.8). Treat as +-3 to 5 %, not as a drawing.
- "UNSOURCED" = I found nothing; do not use as fact.
- Variant: unless stated, numbers are for the AKM (stamped receiver, wood furniture, slant compensator). AK-47 Type 3 is named where a source says so.

Important finding up front: I found NO dimensioned factory drawing on the open web. The only lead is a 2017 forum post of a 2.5 GB PDF set said to come from the Izhevsk arsenal (https://www.milsurps.com/threads/59371/, links are a Dropbox folder, not opened, provenance not verified, the poster's own sample is called "closer to a General Layout drawing than a blueprint"). So the silhouette below is measured from a photograph and checked against the official overall length, barrel length and sight radius. The check passed (b.8).

---------------------------------------------------------------------

## b.1 Headline dimensions

| Quantity | Value | Variant | Source URL |
|---|---|---|---|
| Overall length, fixed wooden stock | 880 mm | AKM (and AK-47 Type 3) | https://en.wikipedia.org/wiki/AKM ; https://en.wikipedia.org/wiki/AK-47 (Type 3, fixed wooden stock 880 mm) |
| Overall length, fixed wooden stock | 890 mm (1020 mm with bayonet) | AKM | https://ru.wikipedia.org/wiki/АКМ |
| Overall length, fixed stock | 896 mm | AKM and close derivatives | https://www.smallarmssurvey.org/sites/default/files/SAS-weapons-assault-rifles-Kalashnikov-AKM.pdf |
| Barrel length | 415 mm | AKM; AK-47 Type 3 (rifled bore 369 mm) | https://en.wikipedia.org/wiki/AKM ; https://en.wikipedia.org/wiki/AK-47 ; https://ru.wikipedia.org/wiki/АКМ |
| Barrel length, "muzzle to bolt face" | 436 mm | AKM | Small Arms Survey PDF above |
| Sight radius | 378 mm | AKM and AK-47 Type 3 | https://en.wikipedia.org/wiki/AKM ; https://en.wikipedia.org/wiki/AK-47 |
| Weight, unloaded, no magazine stated | 3.06 kg (AKMS 3.53 kg) | AKM | Small Arms Survey PDF above |
| Weight | 3.3 kg (AKMS 3.5 kg) | AKM | https://en.wikipedia.org/wiki/AKM |
| Weight, empty / loaded | 3.1 / 3.6 kg | AKM | https://ru.wikipedia.org/wiki/АКМ |
| Weight, without bayonet, with loaded light-alloy magazine | 3.6 kg (AKMS 3.8 kg) | AKM | Soviet manual 1970, p. 4: https://fs.guap.ru/uvc/meth/3_2_4.pdf |
| Weight without magazine | 3.47 kg | AK-47 Type 3 | https://en.wikipedia.org/wiki/AK-47 |
| Overall length, folding stock | AKMS 920 mm extended / 655 mm folded (EN Wikipedia); 907 / 657 mm (Small Arms Survey); 640 mm folded (RU Wikipedia). Not wanted here, shown only because sources disagree. | AKMS | same three pages |
| Width of the rifle (left-right) | UNSOURCED | | I found only the AK-74M (70 mm wide, 195 mm high) in a search summary, a different rifle; not used |
| Height with magazine | DERIVED 242 mm = top of front sight post to lowest point of magazine foot (227 mm from receiver top to magazine foot). No official figure found: UNSOURCED | AKM look | b.8 |

Disagreements, side by side (not resolved):
- Length: 880 (EN Wikipedia) vs 890 (RU Wikipedia) vs 896 (Small Arms Survey). The spread is 16 mm, 1.8 %. Probably different muzzle device / butt plate conventions, but no source says so.
- Barrel: 415 (Wikipedia, both languages) vs 436 (Small Arms Survey, "muzzle to bolt face"). Likely 415 is to the chamber end and 436 to the bolt face, but that is my guess.
- Weight: 3.06 / 3.1 / 3.3 / 3.6 kg. These differ in what is included (magazine empty/loaded/none). Only the Soviet manual says what it includes (loaded alloy magazine, no bayonet).

Recommendation for the model: use 880 mm length, 415 mm barrel, 378 mm sight radius (the three numbers that two or more independent pages agree on), and the photograph-derived shape.

---------------------------------------------------------------------

## b.2 Positions along the length, measured from the rear of the butt plate

All DERIVED from the photograph (b.8), x in mm from the rearmost point of the butt plate, fraction = x / 880. Bore axis = y 0.

| Part | x start .. end (mm) | fraction of length | Notes |
|---|---|---|---|
| Buttstock | 0 .. 236 | 0 .. 0.27 | butt plate to receiver rear |
| Receiver rear (stock joint) | 236 .. 242 | 0.27 | stock neck meets the stamped receiver |
| Receiver (stamped body + dust cover) | 242 .. 535 | 0.27 .. 0.61 | top at +37 mm above bore axis |
| Pistol grip, top | 249 .. 305 | 0.28 .. 0.35 | top at y -32 |
| Pistol grip, bottom | 237 .. 290 | 0.27 .. 0.33 | bottom at y -128 |
| Trigger blade | about 323 .. 331 | 0.37 | y -34 .. -55 |
| Trigger guard | 306 .. 360 | 0.35 .. 0.41 | lowest point y -62 |
| Magazine well, rear edge .. front edge at the receiver | 390 .. 445 | 0.44 .. 0.51 | y -32 at the top |
| Rear sight base + leaf | 458 .. 526 | 0.52 .. 0.60 | top +51 at the base, leaf slopes down to +40 at its front end |
| Lower handguard | 482 .. 644 | 0.55 .. 0.73 | top y +18, bottom y -32 (rear) to -21 (front) |
| Upper handguard (heat shield) | 535 .. 644 | 0.61 .. 0.73 | top y +40 |
| Gas tube, in front of the handguards | 644 .. 722 | 0.73 .. 0.82 | top y +35 |
| Gas block (front end of the tube, slopes down to the barrel) | 722 .. 751 | 0.82 .. 0.85 | |
| Cleaning rod (under the barrel) | visible 644 .. 843, y -7 .. -12 | 0.73 .. 0.96 | its retaining swivel at about x 741 .. 756 |
| Front sight base | 807 .. 855 | 0.92 .. 0.97 | |
| Front sight post | 822 .. 838 (the post and its ears) | 0.934 .. 0.952 | top at +52 mm |
| Muzzle nut / device | 843 .. 880 (photo shows the plain early nut, about 35 mm long) | 0.96 .. 1.0 | see b.6 for the slant compensator |

Checks that pass: front post x 830 minus rear sight notch x about 452 = about 378 mm = the published sight radius (Wikipedia). Muzzle 880 minus 415 = 465, which falls at the rear end of the barrel, under the rear sight block (the chamber), which is where the barrel is in a real AK. Both are inside the tolerance of my reading, so the scale of 880 mm per muzzle-to-butt is consistent.

---------------------------------------------------------------------

## b.3 Magazine (AKM-era 30 round, ribbed steel)

| Quantity | Value | Source / status |
|---|---|---|
| Length, early steel AK-47 type | 248 mm (9.75 in) | https://en.wikipedia.org/wiki/AK-47 |
| Length, later ribbed steel AKM and plastic | about 25 mm shorter, about 223 mm | same page (the 223 is my subtraction) |
| Magpul PMAG 30 AK/AKM (modern plastic, comparison only) max length | 9.1 in = 231 mm | https://magpul.com/pmag-30-ak-akm-gen-m3.html |
| UTG replica, length x depth x width | 231.9 x 63.5 x 32 mm | search-result summary of https://militaria.pl/en/p/utg-30-round-magazine-cal-7-62-x-39-mm-for-ak-akm-carbines-black-2635650 ; page not opened; which number is which axis is my reading |
| Sheet thickness, early / ribbed | 1 mm / 0.75 mm | search-result summary of https://en.wikipedia.org/wiki/AK-47 |
| Weight, empty | 0.43 / 0.33 / 0.25 / 0.17 kg for early steel / later steel / plastic / light alloy | https://en.wikipedia.org/wiki/AK-47 |
| Curve | "pronounced", no radius or angle given | https://en.wikipedia.org/wiki/AK-47 |
| Visible length along the back edge (below the receiver) | 195 mm DERIVED | b.8 |
| Drop from the receiver bottom to the lowest point of the foot | 155 mm DERIVED; foot bottom is y -190 below the bore axis | b.8 |
| Forward offset, top front edge to foot front corner | about 77 mm DERIVED (x 445 -> 522) | b.8 |
| Depth in side view (front to back) | horizontal 60-63 mm, perpendicular to the body about 52-54 mm DERIVED. The UTG figure 63.5 agrees with the horizontal one. | b.8 |
| Width (left-right) | 32 mm only from the UTG listing above; Magpul's page gives none. Otherwise UNSOURCED | |
| Centre-line radius | about 215 mm DERIVED (+-15 %), turning about 44 degrees from the top (8 degrees forward lean) to the foot (52 degrees from vertical) | b.8 |

Magazine outline in the key-point list (b.7): back edge x 390 y -32, 393 / -72, 412 / -109, 445 / -161, 487 / -190 (foot rear corner); front edge x 445 y -35, 456 / -72, 482 / -117, 522 / -146 (foot front corner). Floor plate runs from the front corner to the rear corner, about 54 mm long, tilted about 51 degrees.

---------------------------------------------------------------------

## b.4 Stock, pistol grip, butt plate

| Quantity | Value | Status |
|---|---|---|
| Length of pull to trigger | DERIVED 321-327 mm (butt to trigger blade). Magpul MOE AK replacement stock: about 12.8 in = 325 mm, https://magpul.com/moeakstock-ak47-ak74.html . A guide says a "Warsaw length" stock is about 12.5 in = 318 mm and NATO length about 1 in longer (search-result summary of https://wooxstore.com/blogs/woox-journal/what-to-look-for-before-buying-an-ak-stock, page not opened). | DERIVED + 2 supporting sources, they agree within 2 % |
| Comb line | almost level with the bore axis: y -1 at the butt, y -3 at x 165, rising to +9 at the neck (x 236). Straight in-line stock. | DERIVED |
| Drop at comb (from the sight line, which is at about y +51) | about 42 mm at the neck, 52 mm at the heel end | DERIVED (my definition: sight line minus comb height) |
| Heel / toe | butt plate bottom is y -94 to -96; so toe line is about 95 mm below the bore axis | DERIVED |
| Stock height (top to bottom) | 95 mm at the butt, 78 mm at x 76, 44 mm at the neck | DERIVED |
| Butt plate height | about 93-95 mm (back face is almost vertical, leaning back about 3 degrees at the top) | DERIVED |
| Butt plate width (left-right), stock thickness, any official "drop at comb / heel" figure | UNSOURCED | |
| Pistol grip | top x 249-305 at y -32; bottom x 237-290 at y -128 (length about 96 mm); grip front-to-back about 52-56 mm; leans with its bottom to the REAR, left edge about 11 degrees from vertical, right edge about 16.5 degrees, mean about 14 degrees | DERIVED |
| Material / look | Type 3 AK-47: stock, lower handguard and upper heat guard in birch plywood laminate (https://en.wikipedia.org/wiki/AK-47); the original AK-47 used solid wood (same page) | SOURCED |

---------------------------------------------------------------------

## b.5 Receiver and controls (what I could and could not see)

- Receiver is a stamped body with an unribbed flat top and a dust cover whose lengthwise rib/stiffening can be seen only faintly in the photo (rib near y +33, x 500-690). The Small Arms Survey sheet says the AKM is distinguished from the AK-47 by a pressed, not forged, receiver "visible in the number of rivets on the sides" (https://www.smallarmssurvey.org/sites/default/files/SAS-weapons-assault-rifles-Kalashnikov-AKM.pdf). Exact rib profile: UNSOURCED.
- Rear sight: sliding tangent leaf, notch, graduated 100 to 1,000 m, sight radius 378 mm (https://en.wikipedia.org/wiki/AKM). Small Arms Survey calls it "U-notch tangent" and the front sight a "Post, adjustable". The leaf stands on a base block at x 458-490 (top +51 mm) and lies forward to about x 526; notch width and leaf height: UNSOURCED.
- Right side of the receiver in the photo shows the long selector lever (rivet/pivot at about x 290 mm, y -2) sloping up and forward across the side, and the charging handle knob on the bolt carrier on the right (roughly x 390-480, just under the dust cover). The photo is low resolution here, so these two positions are DERIVED and low confidence (+-15 mm).
- Receiver top is +37 mm above the bore axis; the receiver bottom is -35 mm (so the receiver is about 72 mm tall in side view).
- AKM compensator: see b.6.

---------------------------------------------------------------------

## b.6 Muzzle device, gas parts, cleaning rod

- AKM compensator: slanted cut so gas is pushed up and to the right; threaded left-hand (https://en.wikipedia.org/wiki/AKM). Thread is M14x1 left-hand on traditional 7.62x39 AK-pattern rifles (search-result summary of https://palmettostatearmory.com/blog/ak-thread-pitch-guide.html ; page not opened). Used on the AKM from the mid 1960s (https://ru.wikipedia.org/wiki/АКМ, "с середины 1960-х гг.").
- Slant angle: no source gives one. DERIVED from the Small Arms Survey photo of an AKM-pattern muzzle (the "With compensator" inset on https://www.smallarmssurvey.org/sites/default/files/SAS-weapons-assault-rifles-Kalashnikov-AKM.pdf): the cut face descends forward at about 43 degrees (+-5) from the bore axis, starts about 55 % of the way along the device and ends in a small, narrow nose. The device is about 1.8 times as long as its body is tall.
- Length: no source. The plain muzzle nut in the photo of b.8 is about 35 mm long (DERIVED); a slant compensator should be of similar length, about 35-40 mm (ESTIMATE, UNSOURCED).
- Muzzle nut / compensator outer diameter, gas block size, cleaning rod diameter, barrel diameter: UNSOURCED. (The barrel looks about 10 mm thick in my photo, but the edge is blurred, so do not use it.)
- Gas tube and the two handguards positions: b.2.

---------------------------------------------------------------------

## b.7 Side silhouette key points for a 3D builder

Axes: x = mm along the bore axis from the rear of the butt plate (muzzle at x 880); y = mm above (+) or below (-) the bore axis. DERIVED from a photograph scaled to 880 mm (b.8). Accuracy +-3 to 5 mm; the 880 mm scale itself is SOURCED (Wikipedia). All lists run in the order a polygon would be drawn.

STOCK (closed polygon, clockwise from the butt top)
```
( 4,  -1)  butt top, back face
( 76, -1)
(150, -1)
(165, -3)  slight dip behind the wrist
(187, +1)
(224, +7)
(236, +9)  top of the neck, meets the receiver
(237, -35) bottom of the neck (receiver bottom line)
(224, -39)
(187, -48)
(150, -59)
(113, -70)
( 76, -78)
( 39, -89)
( 13, -94) toe, bottom of butt plate
(  0, -93) butt plate bottom back corner
(  4,  -1) back to start (butt plate back face, almost vertical)
```

RECEIVER (stamped body, side silhouette)
```
top:      (242,+20) (260,+32) (268,+37) ... (445,+37)   flat top
sight:    (458,+52) (490,+50) (515,+46) (526,+40) (535,+40)  rear sight base, leaf slopes forward and down
bottom:   (240,-35) ... (445,-35)   flat underside, mag well opens here
```

PISTOL GRIP (polygon)
```
(249,-30) (305,-32) (303,-34) (294,-94) (283,-128) (249,-130) (237,-113) (249,-30)
```
Grip leans so the bottom is about 14 degrees to the rear of vertical.

TRIGGER GUARD (wire/sheet loop under the receiver)
```
(306,-40) (314,-58) (336,-62) (360,-55) (363,-40)   lowest point y -62
```
Trigger blade at x 323-331, from y -34 to y -55.

MAGAZINE (curved, closed polygon, going down the back edge then up the front edge)
```
back edge : (390,-32) (393,-72) (412,-109) (445,-161) (487,-190)
foot      : (487,-190) -> (522,-146)   floor plate, about 54 mm long
front edge: (522,-146) (482,-117) (456,-72) (445,-35)
```

LOWER HANDGUARD (polygon)
```
(482,+18) (644,+18) (644,-21) (593,-23) (534,-27) (511,-34) (493,-32) rear end rounded back up to (482,+18)
```

UPPER HANDGUARD (heat shield, polygon above the barrel)
```
(535,+40) (644,+40) (644,+20) (535,+20)
```

GAS TUBE AND GAS BLOCK
```
tube top  : (644,+35) ... (722,+35)
block slope: (722,+35) (737,+16) (751,+5)  down to the barrel top
```

BARREL AND FRONT END
```
barrel centre line y 0 from x 535 to 880 (diameter UNSOURCED)
front sight base: x 807..855, y from about -9 up to +45; post x 822..838 to y +52
cleaning rod: y -7..-12, x 644..843, retainer swivel at x 741..756
muzzle device: x 843..880 (35-40 mm), slant cut at about 43 degrees (b.6)
```

Silhouette extremes: top +52 (sight tops), bottom -190 (magazine foot). Height of the whole side view: 242 mm.

### Scaling to a 0.70 m model

- Ratio = 700 / 880 = 0.7955 (0.7865 if you take 890 mm, 0.781 if you take 896 mm). So 1 mm real = 0.795 mm in the model, that is 1 model unit (metre) = 1257 real mm.
- Examples: receiver top +37 -> +29 mm; magazine foot -190 -> -151 mm; sight radius 378 -> 301 mm; barrel 415 -> 330 mm; stock length 236 -> 188 mm; pistol grip length 96 -> 76 mm; compensator 35-40 -> 28-32 mm; magazine curve radius 215 -> 171 mm.
- Parts that become too small to draw as geometry (use a normal map or a flat colour instead): selector lever thickness (a few mm real, so under 3 mm), front sight post width (a few mm, so about 2 mm), rear sight notch, rivet heads (about 3-4 mm), dust cover rib and magazine ribs (1-2 mm), compensator slits and the thread rings, cleaning rod (about 5-8 mm real, so 4-6 mm: keep as a thin box), trigger blade (about 5 mm: keep as a thin box). The real values of these small features are UNSOURCED; the sizes written here are my estimates only to rank what to skip.

---------------------------------------------------------------------

## b.8 Method for the DERIVED numbers (so the owner can redo it)

1. Photograph: a left-to-right side view of an AKM-pattern rifle, wooden furniture, stamped receiver, ribbed steel magazine, 1280 x 720 px. It is the file `AKM-Modernized Kalashnikov assault rifl-6P1.pdf` listed in the Commons category https://commons.wikimedia.org/wiki/Category:AKM (direct file: https://upload.wikimedia.org/wikipedia/commons/4/4d/AKM-Modernized_Kalashnikov_assault_rifl-6P1.pdf). I did not check its provenance or licence, so I used it only to measure; do not copy the image into the game.
2. Muzzle tip to butt = 1192 px. Set 880 mm (https://en.wikipedia.org/wiki/AKM) -> 0.738 mm per pixel. If the rifle was really 890 mm, every number grows by 1.1 %.
3. Bore axis = pixel row 102 (centre of the barrel at the muzzle). y mm = (102 - row) x 0.738; x mm = (column - 47) x 0.738. Points were read off 2x-zoomed grid overlays (grid every 25 px, about 18 mm).
4. Cross-check: sight radius 378 mm (published) gave a rear-notch column of 658 and I saw the rear sight base starting at 668; muzzle - 415 mm falls under the rear sight block. Both agree to about 10 px, about 7 mm.
5. Limits: the photograph is a perspective view, not an orthographic drawing; the rifle's right side is nearer to the camera than its barrel; the photo has JPEG blur, so edges are +-4 px (about +-3 mm); the muzzle in the photo is the plain early nut (not the slant compensator), so for the muzzle look use the Small Arms Survey photo.
6. The photo does not show the near-side silhouette of the compensator; that came from the Small Arms Survey inset (b.6).

Other things I looked at that did not help: the Soviet 1970 manual (https://fs.guap.ru/uvc/meth/3_2_4.pdf, scanned, only weights and two non-dimensioned side drawings on pp. 4 and 6 in the first 13 pages I read), the Firearm Blog page that was said to carry armourer's-manual drawings (https://www.thefirearmblog.com/blog/?p=637730 -- the page that loaded had no drawings), Wikimedia "AKM diagram.png" (https://commons.wikimedia.org/wiki/File:AKM_diagram.png, 836 x 351 labelled parts diagram, no dimensions), the-blueprints.com AKM (https://the-blueprints.com/vectordrawings/show/22999/akm, 1:5 vector drawing, paid, no stated dimensions), https://bigenc.ru/c/7-62-mm-avtomat-kalashnikova-akm-9453ab (HTTP 401), https://arsenalinc.com compensator page (HTTP 403), modernfirearms.net (host not found).

---------------------------------------------------------------------

## c. CC0 wood texture sets (Poly Haven only; nothing downloaded)

Licence confirmed on every page below as "CC0" (labelled "License" with a link) and on https://polyhaven.com/license : "Our assets are all licensed as CC0, which is effectively Public Domain" ... "You do not need to give credit or attribution when using them (although it is appreciated)." All four sets below are by the same author, Jenelle van Heerden, 1 m wide tile (10.2 px/cm at 1K, so 1024 px = about 1 m), 1K JPG, 1024 x 1024 (the game's own CREDITS.md describes the same Poly Haven 1K naming as 1024 x 1024 JPEG). Poly Haven's API lists dimensions as 1000 x 1000 (mm) for these. ambientCG was not needed and not consulted.

Note on look: these are veneer scans (straight, fine natural grain, flat, no planks or floor boards). I did NOT view the images (no downloading allowed); colour is taken from each page's own text description. Grain runs along the sheet; align the UV so the grain follows the rifle's long axis.

File pattern for each asset NAME (all JPG 1K, host `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/NAME/`): `NAME_diff_1k.jpg` (colour), `NAME_nor_gl_1k.jpg` (normal, OpenGL), `NAME_rough_1k.jpg` (roughness), `NAME_arm_1k.jpg` (ambient occlusion / roughness / metal packed; the game's existing sets use `arm`). PNG and EXR also exist (PNG 1K diffuse about 5.2 MB each, so JPG is the right choice). Sizes in bytes were read from the Poly Haven files API (https://api.polyhaven.com/files/NAME) and are the same kind of numbers the game's CREDITS.md lists (for blue_metal_plate they match the game's file sizes exactly: 395923 / 238025 / 419910).

### c.1 black_walnut_veneer_01 (first choice)
- Page: https://polyhaven.com/a/black_walnut_veneer_01 ; licence CC0 ; page text: "fine natural grain, smooth matte surface and warm brown tones"; tags include "fine grain", "walnut", "brown".
- Diffuse: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/black_walnut_veneer_01/black_walnut_veneer_01_diff_1k.jpg (592,588 bytes JPG)
- Normal GL: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/black_walnut_veneer_01/black_walnut_veneer_01_nor_gl_1k.jpg (403,301 bytes)
- Roughness: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/black_walnut_veneer_01/black_walnut_veneer_01_rough_1k.jpg (724,300 bytes)
- ARM: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/black_walnut_veneer_01/black_walnut_veneer_01_arm_1k.jpg (809,966 bytes)
- Tile: 1 m wide.
- Recommendation: best match for an AKM look, warm brown, fine straight grain, matte (an AKM stock is a satin lacquer, so keep roughness high); use the pack's rough or arm map as is.

### c.2 walnut_veneer_02 (second choice)
- Page: https://polyhaven.com/a/walnut_veneer_02 ; licence CC0 ; page text: "natural grain and a subtle satin sheen", "warm hardwood tones".
- Diffuse: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/walnut_veneer_02/walnut_veneer_02_diff_1k.jpg (592,833 bytes JPG)
- Normal GL: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/walnut_veneer_02/walnut_veneer_02_nor_gl_1k.jpg (362,888 bytes)
- Roughness: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/walnut_veneer_02/walnut_veneer_02_rough_1k.jpg (743,210 bytes)
- ARM: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/walnut_veneer_02/walnut_veneer_02_arm_1k.jpg (768,285 bytes)
- Tile: 1 m wide.
- Recommendation: very close to c.1; use it as the second wood (for the handguard) so stock and handguard do not look cloned, and tint both towards the orange-brown of Soviet birch/beech laminate.

### c.3 european_walnut_veneer_04 (third choice)
- Page: https://polyhaven.com/a/european_walnut_veneer_04 ; licence CC0 ; page text: "fine natural grain and subtle satin sheen"; tags include "fine grain", "european walnut". Colour: the page gives none, so I cannot say warm or cool.
- Diffuse: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/european_walnut_veneer_04/european_walnut_veneer_04_diff_1k.jpg (534,251 bytes JPG)
- Normal GL: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/european_walnut_veneer_04/european_walnut_veneer_04_nor_gl_1k.jpg (379,600 bytes)
- Roughness: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/european_walnut_veneer_04/european_walnut_veneer_04_rough_1k.jpg (722,433 bytes)
- ARM: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/european_walnut_veneer_04/european_walnut_veneer_04_arm_1k.jpg (738,056 bytes)
- Tile: 1 m wide.
- Recommendation: only if you want a variation; check the colour by eye before using it.

### Also checked, not recommended
- cherry_veneer (https://polyhaven.com/a/cherry_veneer): CC0, same author, 1 m, but the page says "warm blonde tones" and tags it "light wood", so too pale for an AK stock unless tinted. Files: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/cherry_veneer/cherry_veneer_diff_1k.jpg (485,750), `..._nor_gl_1k.jpg` (288,037), `..._rough_1k.jpg` (522,104), `..._arm_1k.jpg` (559,339).
- Beech and birch: Poly Haven's wood list (https://api.polyhaven.com/assets?t=textures&c=wood , first 105 of the entries read) has no beech or birch asset; "ash_veneer", "oak_veneer_*", "okoume_veneer" and "teak_veneer" exist but I did not check them (UNSOURCED whether any beats the walnuts). The list was cut off at the entry "weathered_brown_planks", so about 30 later entries were not read.

### Game's existing texture credit format (reuse it)
- blue_metal_plate is on Poly Haven: https://polyhaven.com/a/blue_metal_plate , licence "CC0", author Rob Tuytel (page).
- The game already credits it in `public/textures/world/CREDITS.md` (file `world/blue_metal_plate/blue_metal_plate_{diff,nor_gl,arm}_1k.jpg`, 395923 / 238025 / 419910 bytes) and in `public/textures/figures/CREDITS.md` (which says it is the world's file, one copy on disk). The main checkout (`<scratch>` is the research's scratch folder, not a repo path) had no copy of these files; they were in the `breachline-gameplay-pass` worktree.
- Format to reuse: an intro line "photo-scan texture maps from Poly Haven, released under CC0 (public domain dedication): https://polyhaven.com/license . No attribution is required; the credit is given anyway.", then a table with columns `File | Source page | Direct URL | Bytes | sha256` (sha256 computed after download, as in the existing files), and a "Total:" line. Poly Haven pages for the wood sets all show a named author (Jenelle van Heerden), the same way the existing file credits Rob Tuytel for red_brick_03.
- Also the existing world credits use the same direct-URL pattern `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/NAME/NAME_diff_1k.jpg`, so the URLs above fit the existing manifest style.

---------------------------------------------------------------------

## UNSOURCED / uncertain

1. No dimensioned factory drawing was found; the whole side silhouette (b.7) is measured from one photograph of an unidentified AKM-pattern rifle (Commons file, provenance and licence unchecked), scale set to 880 mm. Real accuracy +-3 to 5 mm; perspective not removed.
2. Overall length: 880 vs 890 vs 896 mm; barrel 415 vs 436 mm; weight 3.06 / 3.1 / 3.3 / 3.6 kg. Not resolved.
3. Width of the rifle (left-right): UNSOURCED. Butt plate width, stock thickness, grip width left-right, magazine width (only a replica listing's 32 mm), barrel/gas block/muzzle diameters: UNSOURCED.
4. Height with magazine: DERIVED 242 mm only (no official figure).
5. Slant compensator: angle (about 43 degrees) and length (35-40 mm) are DERIVED / ESTIMATE from photos, no source gives them.
6. Drop at comb and heel: no source; my values depend on my definition (sight line to comb) and the photo.
7. Magazine curve radius about 215 mm: DERIVED from three points, +-15 %.
8. Selector lever and charging handle positions (b.5): low-resolution photo, +-15 mm.
9. Sizes of the small parts (sight notch, post width, rivets, ribs, lever thickness, trigger): UNSOURCED, only guessed to rank what to skip.
10. The magazine UTG 231.9 x 63.5 x 32, the PSA thread guide (M14x1 LH) and the Woox 12.5 in "Warsaw length" figure come from search-result summaries, I did not open those pages.
11. I did not view the wood textures; colour and look are taken from each Poly Haven page's text only. No beech or birch asset found on Poly Haven; the wood list read was incomplete.
12. The Soviet manual PDF was read only up to page 13; its table of main data (if any) was not found. The statement that the photo rifle is an AKM comes from its look (stamped receiver, wood furniture, ribbed steel magazine); the file name says "AKM-Modernized Kalashnikov".
