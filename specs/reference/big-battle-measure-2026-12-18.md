# Big battle: numbers of the measure phase, 2026-12-18 (trimmed copy)

Reference only, not a requirement. This is a trimmed copy of the numbers section of the measure phase's report, so that the budgets of BL-134 to BL-141 can be checked from the repo. Methods, scratch scripts and raw files stay outside the repo. Build measured: HEAD 11bd040, tree clean. Machine: Apple M2 Max, macOS, Node 22, vitest 5.0.0, three 0.186.0, Chromium with software GL (swiftshader). **No real GPU was measured.** Baseline: `tsc --noEmit` clean; `vitest run` 50 files, 1,323 passed, 5 todo.

## Summary

| # | Question | Result today (measured) | Meaning for 20 v 20 on about 360 x 270 m |
|---|---|---|---|
| a | Sim tick (bots + step), 8 v 8 Longshore | mean 0.89 ms, p99 3.9, max 9.4 (7,200 ticks); full match 0.91 / 4.1 / 10.3 | fine |
| a | Sim tick, 20 v 20 on Longshore with 40 scratch spawns | mean 4.94 ms, p99 8.6, max 21.9; full match 5.38 / 9.4 / 22.4 | 5.5 times the 8 v 8 cost for 2.5 times the actors (about N^1.9) |
| a | Sim tick, 20 v 20 on a 9x map (Longshore tiled 3 x 3, 4,567 boxes, 4,896 waypoints) | mean 68 ms, p99 449, max 620; match start 70 s | not playable as is |
| a | Where the time goes | line-of-sight rays 63 to 82 % of the tick; A* under 4 %; movement 7 to 12 %; GC 5 % | cost = rays x boxes, O(actors squared x boxes) |
| b | Render, software GL, 1280 x 720, vs 15 spread figures (190 ms) | 1 fig 0.70, 8 figs 0.88, 15 figs 1.00, 40 figs 1.43, 15 near 1.58, 40 near 2.43 | linear in figures; near figures dominate |
| b | Draw calls (`renderer.info`, textured world, no holes or effects) | 22 + 8 x figures + 1: 15 = 143, 39 = 335, 40 = 343 | the limit 300 breaks above 23 figures at 8 meshes each |
| c | Longshore data | 511 boxes, 544 waypoints, 1,180 edges, 79 cover, 16 spawns, 6 buildings, 120 x 90 x 14 m; JSON 72.8 KB + 38.6 KB snapshot | 9x at the same density: about 4,600 boxes, 4,900 waypoints; needs a generator |
| c | A* per query | 0.13 ms (p99 0.8) on Longshore; 2.4 ms (p99 14) on 9x | OK; `snap` is 0.59 ms vs 108 ms (p99 371) on 9x |
| e | Robot match wall time | 8 v 8: 309 to 703 s for 36,000 ticks | 40 actors: 15 to 30 min if the sim is fixed, 60+ if not |
| f | 140 m blast over 40 actors | 0.14 ms (Longshore), 0.79 ms (9x) | negligible; the mass respawn 3 s later is not: 43 ms tick on Longshore, about 600 ms on 9x |

## (a) Sim step time, ms per tick (`thinkAll` + `step`)

| Config | actors | ticks | mean | p50 | p90 | p99 | p99.9 | max |
|---|---|---|---|---|---|---|---|---|
| L8 (Longshore, 8 per side) | 16 | 7,200 | 0.891 | 0.718 | 0.937 | 3.886 | 5.561 | 9.363 |
| L12 | 24 | 7,200 | 1.739 | 1.540 | 2.052 | 4.998 | 7.710 | 9.703 |
| L16 | 32 | 7,200 | 2.998 | 2.808 | 3.866 | 6.095 | 8.746 | 10.926 |
| L20 | 40 | 7,200 | 4.939 | 4.694 | 5.929 | 8.559 | 11.312 | 21.880 |
| L8 full match | 16 | 35,400 | 0.907 | 0.721 | 1.022 | 4.085 | 6.156 | 10.331 |
| L20 full match | 40 | 35,400 | 5.379 | 5.161 | 6.642 | 9.442 | 12.351 | 22.437 |
| T8 (9x map) | 16 | 3,600 | 18.39 | 5.63 | 6.39 | 249 | 358 | 433 |
| T20 (9x map) | 40 | 3,600 | 68.43 | 39.24 | 181.4 | 448.9 | 588 | 620 |

Full match at L20: 25,123 shots, 255 kills in 10 game minutes (L8: 6,627 shots, 124 kills); 3 ticks over 16.67 ms. Match start (`spawnBots`, the cover snaps): 56 to 81 ms on Longshore, 70.5 to 75.9 s on the 9x map (711 cover points x 108 ms).

Ray scans per tick in `thinkAll` = 0.376 x N^2 (16 actors 99.5, 24 197, 32 357, 40 602). Formula: `think_ms = 0.376 x N^2 x B x 14.5e-6`, B = boxes.

| Part (one call, ms unless noted) | Longshore (511 boxes) | 9x (4,567 boxes) |
|---|---|---|
| `astar` random pair | mean 0.131, p99 0.80 | mean 2.36, p99 14.4 |
| `snap(point)` | mean 0.585, p99 3.17 | mean 108, p99 371 |
| `distancesFrom` | 0.626 | 35.8 |
| `segmentClear` 'sight' | 7.2 us | 50.7 us |
| `canSee` | 3.2 us | 18.0 us |
| `stepMovement` per actor | 13 us | 62 us |
| `traceShot` per bullet, 40 actors | 15 us | 108 us |
| `chooseSpawn`, 40 actors | 2.95 ms | 30.0 ms |

A uniform 10 m grid over the boxes gave the same answers as `segmentClear` on 20,000 random lines (0 differ) and cost 1.85 us instead of 9.45 us on Longshore (5.1 times) and 2.95 us instead of 50.7 us on the 9x map (17.2 times).

## (b) Render cost (software GL; ratios only)

| Figures | median ms | ratio vs 15 spread | draw calls | triangles |
|---|---|---|---|---|
| 0 (world only) | 133.3 | 0.70 | 22 | 39,038 |
| 1 | 133.9 | 0.70 | 31 | 41,124 |
| 8 | 167.8 | 0.88 | 87 | 78,928 |
| 15 (the reference) | 189.9 | 1.00 | 143 | 115,464 |
| 39 (40 actors, the player has no body) | 268.4 | 1.41 | 335 | 230,134 |
| 40 | 271.8 | 1.43 | 343 | 231,922 |
| 15 near | 301.0 | 1.58 | 143 | 239,094 |
| 39 near | 456.9 | 2.41 | 335 | 460,660 |
| 40 near | 461.4 | 2.43 | 343 | 462,448 |

Calls = 22 + 8 x figures + 1. About 3.5 ms per spread figure and 8.7 ms per near figure in software GL. A near figure is about 13,300 triangles, a far one 2,000 to 3,000.

**The real game page** (one headless page, software GL): `requestAnimationFrame` interval median 150 ms with 16 actors and 167 ms with 40; `__game.state()` 55.2 KiB / 0.61 ms (16) and 93.3 KiB / 0.95 ms (40). **The first frames are slow: the largest interval in 16 frames was 4.9 s (16 actors) and 21.9 s (40 actors)**, the first frames after figures appear (a first-use cost that grows with the figure count; the cause is not isolated: shader build, figure creation and texture upload are the suspects). This is the number BL-137 rule 8 (target 2,000 ms) and decision D12 rest on.

The tally the tests use (`tally()` in `src/testing/scenes.ts`, `EFFECTS_BUDGET` 12 + 8 + 10 = 30): ground 1 + 3 capture discs + 6 box meshes + sky 1 + 8 x figures + 64 bullet holes + 3 first-person gun = 78 + 8 x figures, plus the 30 effects reserve, plus 4 shadow casters = 112 + 8 x figures (Longshore with 15 figures: 232). With it the limit breaks above 23 figures.

## (c) Map data

| | Longshore | Saltworks |
|---|---|---|
| bounds | 120 x 90 m (10,800 m2) | 80 x 60 m (4,800 m2) |
| `maps/*.json` size | 72,797 bytes | 13,622 bytes |
| golden snapshot | 38,621 bytes, 511 boxes | 6,517 bytes, 93 boxes |
| waypoints / edges | 544 / 1,180 | 108 / 224 |
| cover points / capture points | 79 / 3 | 18 / 3 |
| spawns | 16 (8 per team) | 12 (6 per team) |
| density per 100 m2 | boxes 4.73, waypoints 5.04, cover 0.73 | 1.94, 2.25, 0.38 |

## (e) Robot match wall time

One 10-minute 8 v 8 match took 5 to 12 minutes wall (703 s for 36,000 ticks in the longest log: 51 sim ticks a second). The sim itself is 32 s of that; the rest is the decision loop (6,000 decisions, each with browser round trips) and software-GL rendering on the same page thread. Estimate for 40 actors (not measured): 15 to 30 minutes wall for 10 game minutes with a fixed sim. The `state` line grows from 55 KiB to 93 KiB; the log from 4.0 MB to about 10 MB.

## (f) Grenade and animals

A 140 m blast at 40 actors scattered at random: 0.144 ms mean on Longshore, 0.788 ms on the 9x map. The mass respawn 3 s after a team kill: the tick at +181 costs 43 to 44 ms on Longshore (20 `chooseSpawn` at 2.2 ms each), about 600 ms computed on the 9x map. `traceShot` tests all map boxes, then living enemy actors, nearest wins, no range cap. `grenades` exists in `Actor` and is always 0; `respawn` rebuilds the actor and does not keep it.
