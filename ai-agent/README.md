# Breachline playtest agent

A heuristic player that plays one match headless through `window.__game` and writes a JSONL log (BL-49, C14).
No model and no paid calls: decisions come from `lib/decide.js`, so the same seed repeats.

## Run

```
npm run dev                      # in the game folder; serves http://localhost:5180
npm --prefix ai-agent install    # once
npx --prefix ai-agent playwright install chromium   # once, about 150 MB

node ai-agent/agent.js --mode tdm --difficulty regular --seed 1 --log ai-agent/logs/run1.jsonl
node ai-agent/agent.js --matrix --modes tdm --log ai-agent/logs     # seeds 1..N over mode x difficulty
node ai-agent/report.js --out reports/robot-test.md ai-agent/logs/*.jsonl
```

`--map sandgate` (5 a side, the game's default map; the robot's own default stays Longshore) plays like Longshore: both modes, `--matrix` runs both.

Ridgeline, Foundry and size options (BL-141, BL-187): `--map ridgeline` and `--map foundry` play Team Deathmatch only (`--mode control` and `--modes ...control` are refused; `--matrix` runs TDM, seeds 1 to 3).
`--per-side N` (1 to 5, 6, 8 or 20 by map, `TEAM_SIZES` in `lib/maps.js`) is the number of ordinary fighters a side; the five Ridgeline bodyguards are not counted in N. An N
outside the range stops the agent with an error. `--seconds S` stops the run at tick 60 * S (default 600 on Saltworks, Longshore and Sandgate, 300 on Ridgeline and Foundry); below 600 the
run is partial when it is stopped by S before the match ends: no `match_end`, no `screen-end` (exempt from the six-screen coverage), and its `end` line says
`partial: true`. A run whose match ends before S (a Control match that reaches the score limit) is a finished one: it has a `match_end`, writes `partial: false` and is
pooled with the full runs. S of 600 or more is a full run.
Example: `node ai-agent/agent.js --map ridgeline --mode tdm --difficulty regular --seed 2 --seconds 300 --log <file>`. `--per-side` and `--seconds` take a plain decimal
number (no `0x10`, no `1e3`). One run at a time. Operator rule, not enforced by the agent (it has no deadline of its own): plan about 30 minutes of wall time for a
10-minute match and 15 for a 5-minute one, and stop a run that takes twice that.

Loadout picks, clicked on the loadout screen before the match: `--primary <id>` (slot 1), `--primary2 <id>` (the second main gun, slot 2) and
`--secondary <p10|glock18|deagle>` (slot 3). An unknown `--secondary` id, or the flag with no value, stops the run with a clear message. With `--shots <folder>`
the screenshot names carry the primary and the secondary, so runs that differ in either do not overwrite each other.

The gun economy (BL-190 to BL-195): by default the robot opens the page with `&economy=off` (a dev-only test hook), so the loadout flags above keep their free guns and every
older run is unchanged. `--economy` plays the economy instead: it seeds the browser save (`breachline.economy.v1`) with `--money N` (default 20000, 0 to 99999), clicks the start
overlay, reads `buy-money`, buys the dearest main gun the money affords (`lib/buy.js`, `chooseBuy`) or the gun named by `--primary <id>` when affordable, checks that `buy-message`
starts with `Bought`, logs a `feature` line `buy` (gun, price, money before and after) and clicks `loadout-start`; the `__game.start` that follows is a second start, which equips the
session's guns. After the match a `feature` line `economy-end` gives the money and whether the bought gun was kept or lost (a death clears it). `--economy-buy-after` also buys on the end
screen (`endbuy-<gunId>`, line `buy-after`); `--shots` takes the pictures `buy-screen`, `buy-<gun>` and `end-buy`. `--primary2` and `--secondary` pick free guns and are refused with `--economy`.
`?economy=off` and `?money=N` (and `window.__game`) work only on a dev server (`vite`), not on `vite preview` or a build.

The agent exits non-zero with a clear message when nothing answers at port 5180; it never starts the server.
It starts the match with `__game.start`, calls `setRealtime(false)`, then repeats `act(decision)` and `step(6)`
until the phase is `ended`. Logs go to `ai-agent/logs/` (git-ignored).

## Start smoke test

`smoke.js` checks the Start path in a real browser (BL-112, BL-12; the "Start does nothing, no gun sound, the page reloads" regression): load, click the
start overlay, click the loadout Start (the game runs with the economy on: a fresh browser must show `$0` and `Your gun: P-10` on the buy screen, and the shooting page starts on a seeded save with the Kestrel owned, because the P-10 is semi-auto and a held fire gives one shot), the phase is `live` within 5 s, no uncaught page error and no console error (a refused pointer lock is a warning from the game, not an error), 10 shots through `__game.act` make at least 10 started gun-shot voices (read from the dev-only `window.__audio.voices`: a casing or a bot sound does not count), and 10 s later the page was not reloaded (navigation entry of type `navigate`, one document load, the marker intact). Two dry runs must FAIL: `SMOKE_DRYRUN_RELOAD=1` reloads the page on purpose, and `SMOKE_DRYRUN_BLOCK_SHOT=1` blocks `shot_rifle.ogg`.

```
npm run dev                                       # or set BREACHLINE_URL to the dev server you use
BREACHLINE_URL=http://localhost:5180 npm --prefix ai-agent run smoke
```

It exits 0 on a pass, 1 when a check fails (every line is printed) and 2 when nothing answers. It is not part of `npm test`.

## Log lines

One JSON object per line, each with `tick` and `type`: `run` (header: seed, mode, difficulty, mapId, perSide, seconds, commit), `state` (every
60 ticks: the player and every actor with id, team, pos, alive, hp, brain state, `guardSlot` (1 to 5 for a bodyguard, else null), plus the capture points), `event`
(the sim event under `event`), `action` (first use of a gun id, `ads`, `sprint`, `slide`, `jump`, `crouch`, `reload`, `switch` (a dry gun put away for another slot, BL-75)),
`screen` (`screen-scoreboard`, `screen-end`), `console` (errors and warnings) and `end` (`result`, `score`, `tick`, `maxDecisionMs` counted from the 11th decision, `warmupMaxMs` the slowest of the first 10, `perSide`, `seconds`, `partial`).

## Report

`report.js` computes the C12 metrics per run (result, score, kills per side, average TTK per gun, bot K/D, spawn
deaths, stuck actors, out-of-map positions, console errors), one K/D row per difficulty, and the pooled spawn-death
rate with a PASS or FAIL against the 2% limit of BL-50. It also prints an upper-floor table (the share of samples above the
ground floor, per run and map), a Pace table (BL-139, report only: first contact tick and kills a minute per run, pooled per map and run kind with the targets 45 s
and 22 a minute) and a Bodyguards table (BL-101, BL-141: one row per `guardSlot` with ENGAGE share, kills, share within 12 m of the player with both alive, slowest
decision step; pooled per slot against the 90 % target, report only). The run table shows the run kind (`full` or `partial (300 s)`) and the stuck count with its limit (2 for
a run with more than 24 actors, else 1). Partial runs of the same S are pooled together, never with full runs or another S.

## Tests

The pure parts (`lib/decide.js`, `lib/geom.js`, `lib/metrics.js`) are tested by the game's Vitest run
(`npm test`); Playwright is never imported there.
