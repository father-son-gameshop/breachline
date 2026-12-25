# tools/smartbots: the measuring harness (BL-172 bodyguards, BL-177 smarter ordinary bots)

Headless, seeded matches on the REAL sim of the checkout this folder sits in (`createState`, `spawnBots`, `thinkAll`, `step`; imports are `../../src`). A scripted player ports the robot's rules. Outside the app build and the main runs: `tsconfig.json` includes only `src`, the root vitest `include` does not match `tools/`, and nothing in `src` reads this folder (`grep -rn smartbots src` prints nothing). Do not add it there. Deterministic: the same seed gives the same figures, there is no tolerance (wall clock, R14, is the one exception).

## Policies

`robot` (the default measuring player), `steady`, `rusher`, `brawler`, `rushgod`, `brawlgod`. **`rusher`, `brawler`, `rushgod` and `brawlgod` are MEASURING DEVICES in god mode, not game rules**: they walk the scripted player along the A* path INTO the nearest enemy (`rushgod` never backs off and fires inside 12 m, `brawlgod` fires inside 30 m) and reset his HP and armour to full at every decision so that he survives the walk (a mortal `rusher` dies before he arrives).

## Commands (from the REPO ROOT of the tree under test; one process at a time; every `<dir>` NEW and EMPTY, because a seed whose result file exists is skipped)

`SB_OUT` is required and lives outside the repo; `SB_MAP` (ridgeline, longshore, saltworks, foundry), `SB_FROM`, `SB_TO`, `SB_POLICY`, `SB_TICKS` (default 18000 = 300 s) and `SB_DIFF` (recruit, regular or veteran; default regular) are optional. Order of work: the harness is commit 1; the before column is run at 78f5781 before the first change of `src`.

```
env SB_MAP=ridgeline SB_FROM=1 SB_TO=15 SB_POLICY=robot SB_OUT=<dir> node_modules/.bin/vitest run --config tools/smartbots/vitest.config.ts   (then 16 to 30)
env SB_MAP=ridgeline SB_FROM=1 SB_TO=20 SB_POLICY=rushgod SB_OUT=<dir2> ...   (then SB_POLICY=brawlgod, seeds 1 to 10, same <dir2>)
env SB_MAP=longshore SB_FROM=1 SB_TO=10 SB_POLICY=robot SB_OUT=<dir3> ...     (and saltworks, <dir4>)
env SB_MAP=ridgeline SB_FROM=1 SB_TO=10 SB_POLICY=rushgod SB_DIFF=recruit SB_OUT=<dir5> ...   (and SB_DIFF=veteran, <dir6>)
node tools/smartbots/aggregate.mjs <dir> ridgeline robot 1 30
node tools/smartbots/ord.mjs ridgeline robot 1 30 before=<dir-before> after=<dir>     (the pooled ordinary table: R1, R2, R5, R6, R8 to R13)
node tools/smartbots/ord.mjs longshore robot 1 10 ...   and   saltworks                (R15)
node tools/smartbots/near.mjs  ...                                                    (the pair tables of the near windows)
node tools/smartbots/near2.mjs <dir2> 1 20 rushgod,brawlgod                           (R3, R4, R17; <dir5> 1 10 rushgod and <dir6>: R16)
node tools/smartbots/compare.mjs ridgeline robot 1 30 before=<dir-before> after=<dir-after>
```

`aggregate.mjs` prints per slot only; the pooled guard rows are `compare.mjs`.

## Metric definitions

- **Ordinary:** a bot with `guardOf === null`, both teams (groups `ordA` and `B`). A guard is excluded from every ordinary figure.
- **R1 Accuracy:** ordinary shots with at least one hit divided by ordinary shots, pooled.
- **R2, R15 Shot from 30 m or more:** the distance `core.ts` records: for a HIT the 3D distance feet to feet from the shooter to the brain's target; for a MISS the 3D distance from the shooter's eye to the centre of the target's body (`classify`). A shot with no brain target has no distance and is not in the share (it stays in the accuracy). The share is shots at 30 m or more (a shot at exactly 30.0 m is in) over shots that have a distance.
- **R3:** pairs whose bot died inside the window without a shot, divided by all pairs kept. A shot is ANY shot of the bot, at anyone.
- **R4:** of the pairs in which bot and player are both alive 30 ticks after the onset (a pair that ends at age 30 or later is a survivor), the share whose bot fired inside those 30 ticks (age 0 to 30; a first shot at age 31 is not).
- **Pair (R3, R4, R7, R17):** an onset (the first tick an ordinary bot has the PLAYER within 6 m, 3D, with a clear `sight` line) and the 60 ticks after it; the window closes early only at the death of the bot or of the player; a pair whose player died before the bot fired is dropped.
- **R5 Player deaths:** kill events whose victim is the player, divided by matches (a `link` kill, BL-144, counts none).
- **R6 Stand-still:** an ordinary bot, in any state, that stays within 1.0 m (flat) of the spot where it started to stand for 900 ticks (15 s) or more, not upstairs (`pos[1]` above 2).
- **R7:** of the kept pairs whose bot is in RETREAT at the onset, how many fired inside 60 ticks.
- **R8 Dry sample:** an alive ordinary bot sampled every 30 ticks with no round in either gun.
- **R9 SEEK chain:** the SEEK runs of one ordinary bot joined while the gap from the end of one run to the start of the next is 3 ticks or fewer, lasting 10 s (600 ticks) or more from the start of the first run to the end of the last.
- **R10 Kills a minute:** kill events of both teams per minute. **R11 K/D:** team A kills divided by team A deaths. **R12 HP lost:** the sum of the damage of hit events on the player, per minute of match.
- **R13 Kill from 30 m or more:** the 3D distance, feet to feet, from an ordinary killer to its victim at the kill event is at least 30 m, divided by all kills by ordinary bots.
- **R14 Tick time:** the mean of `thinkAll` plus `step` over a match, averaged (median of per-match medians for the target), in one process; wall clock.
- **R16:** the R3, R4 figures of `rushgod` seeds 1 to 10 at `SB_DIFF=recruit` and at `SB_DIFF=veteran`.
- **R17:** of the kept pairs, the share whose bot fired at least one shot with the player as its brain target inside the 60 ticks (`shotsAtE` above 0), printed by `near2.mjs`.
- The guard rows of BL-172 (episodes, hit-share, guard accuracy, zero-hit engagement, guards within 12 m, recoil share) are as in `aggregate.mjs` and `compare.mjs`. The miss classifier floor is `BOT.guard?.aimShrinkTo` for every guard (BL-182), `BOT.aimShrinkTo` for every ordinary bot; the field `inCone` of the onset records only labels the pair tables of `near.mjs` and `near2.mjs`.

## Self-check of the metric code

`env SB_OUT=<scratch folder outside the repo> node tools/smartbots/selfcheck.mjs` (plain node, a second or two, no sim) runs `runMatch` on two fake sims with scripted event lists: the BL-172 rules (a `link` kill is not a player death, an episode closes after a gap over 90 ticks, engagements are keyed by guard, `engageStart` and target, a zero-hit engagement needs 5 shots) and the four BL-177 rules (a guard is excluded from every ordinary figure; a shot at exactly 30.0 m lands in the 30 m or more bucket and one at 29.99 m in the 20 to 30 m bucket; R3, R4 and R17 on scripted pairs; a `link` kill is not a player death). It prints `selfcheck ok` or lists the failed rules and exits 1. Run it after any edit of `core.ts`, `ord.mjs`, `near2.mjs` or `aggregate.mjs`.

`base.test.ts` must stay outside the root vitest `include` and `tsconfig.json`: it reads `SB_OUT` and throws without it, and it is a batch, not a unit test.
