import { describe, expect, it } from 'vitest'
import { PRICES as REAL_PRICES, forSale } from '../../src/economy'
import { FOR_SALE, PRICES, boughtOutcome, chooseBuy } from './buy.js'

const none = { main: null, side: null }

describe('the robot copy of the economy tables (BL-195 rule 4 d)', () => {
  it('the copy of the prices equals PRICES of src/economy.ts', () => {
    expect(PRICES).toEqual(REAL_PRICES)
  })
  it('the copy of the for-sale list (id and slot of each of the 17) equals forSale()', () => {
    expect(FOR_SALE).toEqual(forSale().map(({ id, slot }) => ({ id, slot })))
  })
})

describe('chooseBuy (BL-195 rule 4 b)', () => {
  it('money 0 and 1649 buy nothing', () => {
    expect(chooseBuy(0, none, PRICES)).toBeNull()
    expect(chooseBuy(1649, none, PRICES)).toBeNull()
  })
  it('1650 buys the Glock-18 because no main gun is affordable; 1849 too', () => {
    expect(chooseBuy(1650, none, PRICES)).toBe('glock18')
    expect(chooseBuy(1849, none, PRICES)).toBe('glock18')
  })
  it('4300 buys the Gannet, the dearest main gun it affords; 3849 the Longwatch, not a pistol', () => {
    expect(chooseBuy(4300, none, PRICES)).toBe('gannet')
    expect(chooseBuy(3849, none, PRICES)).toBe('longwatch')
  })
  it('14500 and 99999 buy the Hailstone (the tie with the Petrel goes to the Hailstone)', () => {
    expect(chooseBuy(14500, none, PRICES)).toBe('hailstone')
    expect(chooseBuy(99999, none, PRICES)).toBe('hailstone')
  })
  it('a main gun already owned is not bought again nor replaced by a cheaper one; the pistol is bought when nothing dearer is affordable and none is owned', () => {
    expect(chooseBuy(4200, { main: 'kestrel', side: null }, PRICES)).toBe('deagle')
    expect(chooseBuy(4200, { main: 'kestrel', side: 'glock18' }, PRICES)).toBeNull()
    expect(chooseBuy(99999, { main: 'hailstone', side: 'deagle' }, PRICES)).toBeNull()
  })
})

describe('boughtOutcome (BL-195 rule 4 c)', () => {
  it('looks for the bought gun in its own slot: a kept pistol is kept, not lost', () => {
    expect(boughtOutcome('glock18', { main: null, side: 'glock18' })).toEqual({ kept: true, lost: false })
    expect(boughtOutcome('deagle', { main: 'ak47', side: 'deagle' })).toEqual({ kept: true, lost: false })
    expect(boughtOutcome('ak47', { main: 'ak47', side: null })).toEqual({ kept: true, lost: false })
  })
  it('a cleared slot is lost; nothing bought is neither', () => {
    expect(boughtOutcome('glock18', none)).toEqual({ kept: false, lost: true })
    expect(boughtOutcome('ak47', none)).toEqual({ kept: false, lost: true })
    expect(boughtOutcome(null, none)).toEqual({ kept: false, lost: false })
  })
})
