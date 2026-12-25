import { describe, expect, it } from 'vitest'
import { saltworks } from '../map/saltworks'
import { fuseCountdown, scopeShown } from './selectors'
import { createState, equip } from './state'
import { ADS_ZOOM } from './tuning'

describe('scopeShown (BL-79)', () => {
  const aimed = (gun: string, adsT: number, ads = true) => {
    const state = createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
    equip(state.player, gun, 'p10')
    state.player.ads = ads
    state.player.adsT = adsT
    return state
  }
  it('is false at the hip, false with the Kestrel, false below 0.95 x ADS_ZOOM, true at full zoom with the Longwatch', () => {
    expect(scopeShown(aimed('longwatch', 0, false), 1)).toBe(false) // hip
    expect(scopeShown(aimed('longwatch', 1, false), 1)).toBe(false) // adsT not yet fallen but ADS released
    expect(scopeShown(aimed('kestrel', 1), 1)).toBe(false) // not a scoped gun
    expect(scopeShown(aimed('longwatch', 0.9), 1)).toBe(false) // zoom 1 + 5 x 0.9 = 5.5 < 5.7
    expect(scopeShown(aimed('longwatch', 1), 1)).toBe(true)
    // the threshold is on the zoom divisor: 0.95 x 6 = 5.7, reached at adsT 0.94
    expect(scopeShown(aimed('longwatch', 0.94), 1)).toBe(true)
    expect(ADS_ZOOM.longwatch! * 0.95).toBeCloseTo(5.7, 12)
    // the Harrier (zoom 3) is a scoped gun too: threshold 0.95 x 3 = 2.85
    expect(scopeShown(aimed('harrier', 1), 1)).toBe(true)
    expect(scopeShown(aimed('harrier', 0.9), 1)).toBe(false) // zoom 1 + 2 x 0.9 = 2.8 < 2.85
    expect(scopeShown(aimed('longwatch', 1), 99)).toBe(false) // unknown actor
    const dead = aimed('longwatch', 1)
    dead.player.alive = false
    expect(scopeShown(dead, 1)).toBe(false) // a dead actor never shows the scope
  })
})

describe('fuseCountdown (BL-55 rule 11 (a), (c))', () => {
  const live = () => createState(saltworks, { mode: 'tdm', difficulty: 'regular', seed: 1 })
  const frag = (s: ReturnType<typeof live>, ownerId: number, fuseTicks: number) => s.projectiles.push({ id: 1, kind: 'frag', ownerId, pos: [0, 0, 0], vel: [0, 0, 0], fuseTicks })

  it('fuseCountdown on a live state whose alive player has grenadeFuse 150, 144, 120, 90, 60, 59, 54, 30, 6 and 1 gives text 2.5, 2.4, 2.0, 1.5, 1.0, 1.0, 0.9, 0.5, 0.1 and 0.0 (left equal to the ticks), red false for 150 down to 60 and red true for 59, 54, 30, 6 and 1', () => {
    const s = live()
    expect(s.phase).toBe('live')
    const rows: [number, string, boolean][] = [[150, '2.5', false], [144, '2.4', false], [120, '2.0', false], [90, '1.5', false], [60, '1.0', false], [59, '1.0', true], [54, '0.9', true], [30, '0.5', true], [6, '0.1', true], [1, '0.0', true]]
    for (const [left, text, red] of rows) {
      s.player.grenadeFuse = left
      expect(fuseCountdown(s)).toEqual({ left, text, red })
    }
  })

  it('fuseCountdown is null for: grenadeFuse 0 and no frag; a dead player with grenadeFuse 100; a dead player with his frag in the air; a frag with ownerId 2 (a bot) and fuseTicks 100; phase menu, loadout and ended; and it reads a paused state (phase paused) with a frag of ownerId 1 and fuseTicks 100 as left 100, text 1.7, red false; a state holding both an armed grenade of 90 and a frag of 40 gives the armed one (left 90)', () => {
    const s = live()
    expect(fuseCountdown(s)).toBeNull()
    s.player.grenadeFuse = 100
    s.player.alive = false
    expect(fuseCountdown(s)).toBeNull()
    s.player.grenadeFuse = 0
    frag(s, s.player.id, 100)
    expect(fuseCountdown(s)).toBeNull() // dead, his frag still flies
    s.player.alive = true
    expect(fuseCountdown(s)).toEqual({ left: 100, text: '1.7', red: false })
    for (const phase of ['menu', 'loadout', 'ended'] as const) {
      s.phase = phase
      expect(fuseCountdown(s)).toBeNull()
    }
    s.phase = 'paused'
    expect(fuseCountdown(s)).toEqual({ left: 100, text: '1.7', red: false })
    const bot = live()
    frag(bot, 2, 100)
    expect(fuseCountdown(bot)).toBeNull()
    const other = live() // the owner is compared with state.player.id, not with a constant
    other.player.id = 7
    frag(other, 1, 100)
    expect(fuseCountdown(other)).toBeNull()
    frag(other, 7, 80)
    expect(fuseCountdown(other)?.left).toBe(80)
    const both = live()
    frag(both, both.player.id, 40)
    both.player.grenadeFuse = 90
    expect(fuseCountdown(both)?.left).toBe(90)
  })
})
