import { beforeAll, describe, expect, it } from 'vitest'
import { type JamResult, jamRun, jamSummary } from '../testing/jam'
import { foundry } from './foundry'
import { ridgeline } from './ridgeline'

// Gated (BREACHLINE_JAM=1, `npm run test:jam`): the robot-policy jam harness of BL-185 rule 14.3. Not part of `npm test`; about 100 s of CPU for the ten Foundry matches.
const gated = describe.skipIf(!process.env.BREACHLINE_JAM)
gated('jam: soldiers keep moving in the hallways (BL-185 rule 14, gated: BREACHLINE_JAM=1, npm run test:jam)', () => {
  let foundryRuns: JamResult[]
  beforeAll(() => {
    foundryRuns = jamRun(foundry, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    console.log('foundry jam', JSON.stringify(jamSummary(foundryRuns)))
  }, 600_000)

  it('foundry jam: on seeds 1 to 10 at most 2.0 % of the eligible bot-samples are jammed', { timeout: 600_000 }, () => {
    expect(jamSummary(foundryRuns).sharePct).toBeLessThanOrEqual(2.0)
  })
  it('foundry jam: the longest jam episode on seeds 1 to 10 is at most 90 s', { timeout: 600_000 }, () => {
    expect(jamSummary(foundryRuns).longestS).toBeLessThanOrEqual(90)
  })
  it('ridgeline control: on seeds 1 to 3 at most 0.5 % of the eligible bot-samples are jammed', { timeout: 600_000 }, () => {
    const s = jamSummary(jamRun(ridgeline, [1, 2, 3]))
    console.log('ridgeline jam', JSON.stringify(s))
    expect(s.sharePct).toBeLessThanOrEqual(0.5)
  })
})
