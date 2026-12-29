import { describe, expect, it } from 'vitest'
import { parseArgs } from './args.js'
import { endFields, runLine } from './endfields.js'
import { MATCH_SECONDS, TEAM_SIZES } from './maps.js'
import { runMetrics, summarize } from './metrics.js'

describe('the robot command line', () => {
  it('--secondary picks the secondary on the loadout screen like --primary and --primary2 do, and is null when absent (BL-125, BL-129)', () => {
    expect(parseArgs([]).secondary).toBeNull()
    const a = parseArgs(['--primary', 'awp', '--primary2', 'p90', '--secondary', 'deagle', '--seed', '3'])
    expect([a.primary, a.primary2, a.secondary, a.seed]).toEqual(['awp', 'p90', 'deagle', 3])
    expect(parseArgs(['--secondary', 'glock18']).secondary).toBe('glock18')
  })
  it('an unknown secondary, or --secondary with no value, throws a clear error instead of a 30 s click timeout (review C6)', () => {
    expect(() => parseArgs(['--secondary', 'ak47'])).toThrow('unknown secondary "ak47" (known: p10, glock18, deagle)')
    expect(() => parseArgs(['--secondary'])).toThrow('unknown secondary')
    for (const id of ['p10', 'glock18', 'deagle']) expect(parseArgs(['--secondary', id]).secondary).toBe(id)
  })
  it('--per-side and --seconds are parsed, a --per-side outside 1 to teamSize(map) or an unknown value stops the agent with an error, --map ridgeline --mode control is refused, --map ridgeline --matrix gives tdm runs only (BL-141)', () => {
    const a = parseArgs(['--map', 'ridgeline', '--per-side', '8', '--seconds', '120'])
    expect([a.map, a.perSide, a.seconds]).toEqual(['ridgeline', 8, 120])
    expect(parseArgs([]).perSide).toBeNull() // absent: the map's own size
    expect(parseArgs(['--map', 'ridgeline']).seconds).toBe(300)
    expect(parseArgs(['--map', 'longshore']).seconds).toBe(600)
    expect(parseArgs(['--map', 'saltworks', '--per-side', '6']).perSide).toBe(6)
    expect(parseArgs(['--map', 'ridgeline', '--per-side', '20']).perSide).toBe(20)
    for (const bad of ['0', '21', '-1', '2.5', 'many', '']) expect(() => parseArgs(['--map', 'ridgeline', '--per-side', bad]), bad).toThrow('--per-side must be a whole number from 1 to 20 on ridgeline')
    expect(() => parseArgs(['--map', 'longshore', '--per-side', '9'])).toThrow('from 1 to 8 on longshore')
    expect(() => parseArgs(['--map', 'saltworks', '--per-side', '7'])).toThrow('from 1 to 6 on saltworks')
    expect(() => parseArgs(['--per-side'])).toThrow('--per-side must be')
    for (const bad of ['0', '-5', 'x', 'Infinity', '-Infinity', '1e400']) expect(() => parseArgs(['--seconds', bad]), bad).toThrow('--seconds must be')
    expect(() => parseArgs(['--map', 'ridgeline', '--mode', 'control'])).toThrow('cannot play control')
    expect(() => parseArgs(['--map', 'ridgeline', '--matrix', '--modes', 'tdm,control'])).toThrow('cannot play control')
    expect(parseArgs(['--map', 'ridgeline', '--matrix']).modes).toEqual(['tdm'])
    expect(() => parseArgs(['--map', 'foundry', '--mode', 'control'])).toThrow('--map foundry cannot play control') // BL-187 rule 9
    expect(() => parseArgs(['--map', 'foundry', '--matrix', '--modes', 'tdm,control'])).toThrow('cannot play control')
    expect(parseArgs(['--map', 'foundry', '--matrix']).modes).toEqual(['tdm'])
    expect(parseArgs(['--map', 'foundry']).seconds).toBe(300)
    expect(() => parseArgs(['--map', 'foundry', '--per-side', '21'])).toThrow('from 1 to 20 on foundry')
    expect(parseArgs(['--map', 'longshore', '--mode', 'control']).mode).toBe('control') // other maps are unchanged
    expect(parseArgs(['--matrix']).modes).toEqual(['tdm', 'control'])
  })
  it('--map sandgate takes --per-side 1 to 5, 600 seconds by default, and --mode control and --matrix as on Longshore (BL-212, C14)', () => {
    expect(parseArgs(['--map', 'sandgate']).seconds).toBe(600)
    expect(parseArgs(['--map', 'sandgate', '--mode', 'control']).mode).toBe('control')
    expect(parseArgs(['--map', 'sandgate', '--matrix']).modes).toEqual(['tdm', 'control'])
    expect(() => parseArgs(['--map', 'sandgate', '--per-side', '6'])).toThrow('from 1 to 5 on sandgate')
  })
  it('--per-side 8 with --map ridgeline is accepted and the run line carries perSide 8 and seconds; without --per-side the line carries the map size (fix-2, review 2 robot SHOULD 2)', () => {
    const a = parseArgs(['--map', 'ridgeline', '--per-side', '8', '--seconds', '120'])
    expect(a.perSide).toBe(8)
    expect(runLine(a, a.perSide ?? TEAM_SIZES[a.map])).toMatchObject({ type: 'run', tick: 0, mapId: 'ridgeline', perSide: 8, seconds: 120, seed: 1, mode: 'tdm', difficulty: 'regular' })
    const d = parseArgs(['--map', 'ridgeline'])
    expect(runLine(d, d.perSide ?? TEAM_SIZES[d.map])).toMatchObject({ perSide: 20, seconds: 300 })
  })
  it('a hex or exponent number after --per-side or --seconds is refused: only a plain decimal counts (fix-2)', () => {
    for (const bad of ['0x10', '1e1', ' 8', '8 ']) expect(() => parseArgs(['--map', 'ridgeline', '--per-side', bad]), bad).toThrow('--per-side must be')
    for (const bad of ['0x10', '1e2']) expect(() => parseArgs(['--seconds', bad]), bad).toThrow('--seconds must be')
    expect(parseArgs(['--seconds', '90.5']).seconds).toBe(90.5)
  })
  it('--seconds 600 is a full run: no partial mark, and the run is pooled with the full runs (BL-141, review 2, S7)', () => {
    const end = (seconds) => endFields({ decisionMs: [], tick: seconds * 60, score: { A: 1, B: 0 }, matchEnd: seconds >= MATCH_SECONDS ? { winner: 'A' } : undefined, seconds, perSide: 20 })
    expect(end(parseArgs(['--map', 'ridgeline', '--seconds', '600']).seconds).partial).toBe(false)
    expect(end(parseArgs(['--map', 'ridgeline']).seconds).partial).toBe(true)
    expect(end(parseArgs(['--map', 'longshore']).seconds).partial).toBe(false)
    const lines = (seconds) => [{ type: 'run', mapId: 'ridgeline', seconds }, { type: 'state', tick: 0, actors: [{ id: 1, team: 'A', pos: [0, 0, 0], alive: true }] }, end(seconds)]
    const m = [runMetrics(lines(600), { bounds: { min: [-9, -9, -9], max: [9, 9, 9] } }), runMetrics(lines(300), { bounds: { min: [-9, -9, -9], max: [9, 9, 9] } })]
    expect(m.map((r) => r.partial)).toEqual([false, true])
    expect(Object.keys(summarize(m).pooledByMap.ridgeline.pace)).toEqual(['full', 'partial (300 s)'])
  })
  it('an unknown argument and an unknown map still throw', () => {
    expect(() => parseArgs(['--nope'])).toThrow('unknown argument --nope')
    expect(() => parseArgs(['--map', 'nowhere'])).toThrow('unknown map')
  })
})

describe('the economy flags (BL-195 rules 4 and 7)', () => {
  it('--economy, --money 5000 and --economy-buy-after parse; money defaults to 20000 and the two flags to false', () => {
    const d = parseArgs([])
    expect([d.economy, d.money, d.economyBuyAfter]).toEqual([false, 20000, false])
    const a = parseArgs(['--economy', '--money', '5000', '--economy-buy-after'])
    expect([a.economy, a.money, a.economyBuyAfter]).toEqual([true, 5000, true])
    expect(parseArgs(['--economy', '--primary', 'ak47']).primary).toBe('ak47')
    expect(() => parseArgs(['--money', '100000'])).toThrow('--money must be')
    expect(() => parseArgs(['--money', '-1'])).toThrow('--money must be')
  })
  it('--economy with --primary2 or --secondary throws the explained error; without --economy --primary2 still parses; an unknown flag still throws', () => {
    const msg = '--primary2 and --secondary pick free guns and cannot be used with --economy (use --primary for the gun to buy)'
    expect(() => parseArgs(['--economy', '--primary2', 'hornet'])).toThrow(msg)
    expect(() => parseArgs(['--economy', '--secondary', 'deagle'])).toThrow(msg)
    expect(parseArgs(['--primary2', 'hornet']).primary2).toBe('hornet')
    expect(() => parseArgs(['--nonsense'])).toThrow('unknown argument --nonsense')
  })
})
