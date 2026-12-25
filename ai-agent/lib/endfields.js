// The `end` line of the robot's log (C14, BL-141 rule 1), apart from agent.js so a test can build one (agent.js starts a run when imported).
import { MATCH_SECONDS } from './maps.js'

/** The first decisions of a page are slow (JIT, shader compile): the 10 of them are reported apart as `warmupMaxMs` (BL-141 rule 2 (d)). */
export const WARMUP_DECISIONS = 10

const slowest = (xs) => xs.reduce((m, x) => Math.max(m, x), 0)

/** A `--seconds` value below the full match: the one place the rule lives (agent.js and `endFields` both use it; fix-1, review 1 robot SHOULD 6). */
export const isPartial = (seconds) => seconds < MATCH_SECONDS

/** The `run` header line (C14) without the commit id: the map, `perSide` (the ordinary fighters a side actually used) and `seconds` ride in it (BL-141 rule 1; fix-2, review 2 robot SHOULD 2). */
export const runLine = (opts, perSide) => ({ type: 'run', tick: 0, seed: opts.seed, mode: opts.mode, difficulty: opts.difficulty, mapId: opts.map, perSide, seconds: opts.seconds })

/**
 * The `end` line. `decisionMs` is the wall time of each decision step in order; `matchEnd` the `match_end` event or undefined when the run was stopped
 * by `--seconds`; `seconds` the `--seconds` value and `perSide` the ordinary fighters a side actually used. A run is `partial` when it was stopped before
 * the full match: `seconds` is below the full match and there is no match_end event (a match that ends before S seconds is a finished one: `partial` false and
 * the winner of the match_end event; amended fix-1, review 1 robot SHOULD 8). A partial run's result is read from the score at `tick` (a draw on equal scores).
 */
export function endFields({ decisionMs, tick, score, matchEnd, seconds, perSide }) {
  const winner = matchEnd ? matchEnd.winner : score.A > score.B ? 'A' : score.B > score.A ? 'B' : null
  return {
    type: 'end',
    tick,
    result: winner === 'A' ? 'win' : winner === 'B' ? 'loss' : 'draw',
    score,
    maxDecisionMs: slowest(decisionMs.slice(WARMUP_DECISIONS)),
    warmupMaxMs: slowest(decisionMs.slice(0, WARMUP_DECISIONS)),
    perSide,
    seconds,
    partial: !matchEnd && isPartial(seconds),
  }
}
