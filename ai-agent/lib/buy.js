// What the robot buys on the buy screen (BL-195 rule 4). Pure, so a test can import it.
// PRICES and FOR_SALE are COPIES of src/economy.ts (the BL-75 pattern of decide.js: the agent runs in plain node and cannot import the TypeScript); buy.test.js pins both against the real ones.

/** The gun ids and their prices (BL-191); the P-10 is the free start gun. */
export const PRICES = {
  p10: 0, glock18: 1650, breaker12: 1850, xm1014: 2050, p90: 2400, hornet: 2650, wren: 2850, awp: 3600, longwatch: 3650, deagle: 3850,
  aug: 3950, kestrel: 4100, harrier: 4250, gannet: 4300, m249: 4600, ak47: 6650, hailstone: 14500, petrel: 14500,
}

/** The 17 guns for sale and the slot of each, cheapest first, ties by id (forSale() of src/economy.ts). */
export const FOR_SALE = [
  ['glock18', 'pistol'], ['breaker12', 'main'], ['xm1014', 'main'], ['p90', 'main'], ['hornet', 'main'], ['wren', 'main'], ['awp', 'main'], ['longwatch', 'main'], ['deagle', 'pistol'],
  ['aug', 'main'], ['kestrel', 'main'], ['harrier', 'main'], ['gannet', 'main'], ['m249', 'main'], ['ak47', 'main'], ['hailstone', 'main'], ['petrel', 'main'],
].map(([id, slot]) => ({ id, slot }))

/**
 * The gun id to buy, or null: the dearest main gun the money affords that is dearer than the one owned (the Hailstone before the Petrel at a tie);
 * when no main gun is affordable, the dearest pistol it affords while none is owned.
 */
export function chooseBuy(money, owned, prices = PRICES) {
  const dearest = (slot, floor) => {
    let best = null
    for (const g of FOR_SALE) if (g.slot === slot && prices[g.id] <= money && prices[g.id] > floor && (best === null || prices[g.id] > prices[best])) best = g.id
    return best
  }
  const main = dearest('main', owned.main ? prices[owned.main] : -1)
  if (main) return main
  return owned.side ? null : dearest('pistol', -1)
}

/** After the match: is the bought gun still in its own slot of the session (a pistol sits in `side`), or did a death clear it (BL-195 rule 4 c). */
export function boughtOutcome(bought, eco) {
  const slot = FOR_SALE.find((g) => g.id === bought)?.slot
  const kept = slot !== undefined && eco[slot === 'main' ? 'main' : 'side'] === bought
  return { kept, lost: bought !== null && !kept }
}
