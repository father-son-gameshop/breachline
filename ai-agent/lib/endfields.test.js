import { describe, expect, it } from 'vitest'
import { MATCH } from '../../src/sim/tuning'
import { endFields, isPartial } from './endfields.js'
import { MATCH_SECONDS } from './maps.js'

describe('endFields (BL-141 rule 1, rule 2 (d))', () => {
  const base = { tick: 18000, score: { A: 30, B: 25 }, seconds: 300, perSide: 20 }
  it('counts maxDecisionMs from the 11th decision and warmupMaxMs holds the first 10', () => {
    const decisionMs = [900, 2400, 80, 80, 80, 80, 80, 80, 80, 80, 300, 700, 90]
    const end = endFields({ ...base, decisionMs })
    expect(end.warmupMaxMs).toBe(2400)
    expect(end.maxDecisionMs).toBe(700)
    expect(endFields({ ...base, decisionMs: [5, 9] })).toMatchObject({ warmupMaxMs: 9, maxDecisionMs: 0 }) // fewer than 11 decisions: no slowest step after the warm-up
    expect(endFields({ ...base, decisionMs: [] })).toMatchObject({ warmupMaxMs: 0, maxDecisionMs: 0 })
  })
  it('reads result and tick 60 * S from the score for a --seconds run with no matchEnd event, and marks a run below the full match partial', () => {
    expect(endFields({ ...base, decisionMs: [] })).toEqual({ type: 'end', tick: 18000, result: 'win', score: { A: 30, B: 25 }, maxDecisionMs: 0, warmupMaxMs: 0, perSide: 20, seconds: 300, partial: true })
    expect(endFields({ ...base, score: { A: 10, B: 12 }, decisionMs: [] }).result).toBe('loss')
    expect(endFields({ ...base, score: { A: 12, B: 12 }, decisionMs: [] }).result).toBe('draw')
  })
  it('a full run reads the winner of the match_end event and is not partial, and --seconds 600 is a full run (review 2, S7)', () => {
    expect(MATCH_SECONDS).toBe(MATCH.duration)
    const full = endFields({ ...base, tick: 36000, seconds: 600, matchEnd: { type: 'match_end', winner: 'B' }, decisionMs: [] })
    expect(full).toMatchObject({ result: 'loss', partial: false, tick: 36000 })
    expect(endFields({ ...base, seconds: 900, matchEnd: { winner: 'A' }, decisionMs: [] }).partial).toBe(false)
    expect(endFields({ ...base, seconds: 599, decisionMs: [] }).partial).toBe(true)
  })
  it('isPartial is the one rule: below the full match is partial, 600 and above is not (agent.js and endFields both use it; fix-1, review 1 robot SHOULD 6)', () => {
    expect([isPartial(300), isPartial(599.5), isPartial(600), isPartial(900)]).toEqual([true, true, false, false])
  })
  it('a --seconds 300 run whose match ends first is a finished run: partial false and the winner of the match_end event, not of the score (fix-1, review 1 robot SHOULD 8)', () => {
    const end = endFields({ ...base, tick: 14000, score: { A: 30, B: 25 }, matchEnd: { type: 'match_end', winner: 'B' }, decisionMs: [] })
    expect(end).toMatchObject({ partial: false, result: 'loss', tick: 14000, seconds: 300 })
  })
})
