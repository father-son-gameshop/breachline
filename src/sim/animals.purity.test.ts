// The animal code is part of the replayable sim (BL-R2, BL-R3): no Math.random, no clock, no Three.js.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('src/sim/animals.ts purity (BL-R3, BL-3)', () => {
  it('uses no Math.random, no Date.now, no performance.now and imports no Three.js', () => {
    const src = readFileSync(new URL('./animals.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/Math\.random|Date\.now|performance\.now|from 'three'/)
  })
})
