import { describe, expect, it } from 'vitest'
import { ECONOMY, NOTES, PRICES, type BuyPhase, type Economy, type Storage, buy, createEconomy, forSale, formatMoney, killsNeeded, loadoutOf, memoryStorage, parseEconomyParam, parseMoneyParam, resetEconomy, rewardOf, saveEconomy, settle } from './economy'
import { falloffDamage } from './sim/damage'
import type { SimEvent } from './sim/state'
import { GUNS, fireInterval } from './sim/tuning'
import { addEnemy, addGuard, arena, botWorld } from './testing/helpers'

const eco = (money: number, main: string | null = null, side: string | null = null, storage: Storage = memoryStorage()): Economy => {
  const e = createEconomy(storage)
  Object.assign(e, { money, main, side })
  return e
}
const copy = (e: Economy) => ({ money: e.money, main: e.main, side: e.side })
const kill = (actorId: number | undefined, targetId: number, weapon = 'kestrel'): SimEvent => ({ type: 'kill', tick: 1, actorId, targetId, weapon })

/** The player (1), a team B bot (3), a bodyguard of team A (2) and a team A bot (4) on the test arena. */
function world() {
  const w = botWorld(arena(), { bots: false })
  addGuard(w, [60, 0, 60], 0, 2)
  addEnemy(w, 10, 3, 'B')
  addEnemy(w, 12, 4, 'B')
  addEnemy(w, 14, 5, 'A')
  return w.state
}

describe('ECONOMY and the price table (BL-190, BL-191)', () => {
  it("ECONOMY is { reward 300, cap 99999, startMoney 0, key 'breachline.economy.v1' }", () => {
    expect(ECONOMY).toEqual({ reward: 300, cap: 99999, startMoney: 0, key: 'breachline.economy.v1' })
  })
  it('PRICES holds the 18 guns of GUNS exactly (no more, no fewer), the P-10 at 0 and no other gun at 0', () => {
    expect(Object.keys(PRICES).sort()).toEqual(Object.keys(GUNS).sort())
    expect(PRICES.p10).toBe(0)
    for (const [id, p] of Object.entries(PRICES)) if (id !== 'p10') expect(p, id).toBeGreaterThan(0)
  })

  const ticks = (s: number) => Math.round(s * 60)
  const power = (id: string): number => {
    const g = GUNS[id]!
    const pellets = g.pellets ?? 1
    const d20 = falloffDamage(id, 20)
    const reloadTicks = g.pellets ? g.mag * ticks(g.reload) : ticks(g.reload)
    const S = (g.mag * d20 * pellets * g.pen!) / ((g.mag * fireInterval(g) + reloadTicks) / 60)
    const reach = 1 + Math.min(80, g.rangeFar === 0 ? 80 : g.rangeFar) / 80
    const shots = Math.ceil(Math.ceil(100 / (d20 * g.pen!) - 1e-9) / pellets)
    return S * reach * (1 + 1 / shots)
  }
  const round50 = (x: number) => Math.round(x / 50) * 50
  const hitscan = Object.keys(GUNS).filter((id) => !GUNS[id]!.missile)

  it('PRICES equals the formula: price == max(1500, round50(149 * P^0.6)) with P recomputed from the real GUNS; the Petrel costs what the Hailstone costs', () => {
    for (const id of hitscan) if (id !== 'p10') expect(PRICES[id], id).toBe(Math.max(1500, round50(149 * power(id) ** 0.6)))
    expect(Math.max(...hitscan.map(power))).toBe(power('hailstone'))
    expect(PRICES.petrel).toBe(PRICES.hailstone)
  })
  it('the literal table: Glock-18 1650 ... Petrel 14500', () => {
    expect(forSale().map((g) => [g.id, g.price])).toEqual([
      ['glock18', 1650], ['breaker12', 1850], ['xm1014', 2050], ['p90', 2400], ['hornet', 2650], ['wren', 2850], ['awp', 3600], ['longwatch', 3650], ['deagle', 3850],
      ['aug', 3950], ['kestrel', 4100], ['harrier', 4250], ['gannet', 4300], ['m249', 4600], ['ak47', 6650], ['hailstone', 14500], ['petrel', 14500],
    ])
  })
  it('prices are monotone by power: sorted by P (the Petrel at the Hailstone P) prices never fall, different P gives a different price except Hailstone and Petrel; multiples of 50, at least 1500; the Glock-18 is cheapest', () => {
    const rows = forSale().map((g) => ({ id: g.id, price: g.price, P: g.id === 'petrel' ? power('hailstone') : power(g.id) })).sort((a, b) => a.P - b.P)
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]!.price, rows[i]!.id).toBeGreaterThanOrEqual(rows[i - 1]!.price)
      if (rows[i]!.P !== rows[i - 1]!.P) expect(rows[i]!.price, rows[i]!.id).not.toBe(rows[i - 1]!.price)
    }
    for (const r of rows) {
      expect(r.price % 50, r.id).toBe(0)
      expect(r.price, r.id).toBeGreaterThanOrEqual(1500)
    }
    expect(forSale()[0]!.id).toBe('glock18')
  })
  it('NOTES holds one note for each of the 17 for-sale guns and none for the P-10; every note is built from falloffDamage, pen, pellets, mag and rangeFar, except the Petrel and the Glock-18; none is longer than 44 characters', () => {
    expect(Object.keys(NOTES).sort()).toEqual(forSale().map((g) => g.id).sort())
    for (const g of forSale()) {
      expect(NOTES[g.id]!.length, g.id).toBeLessThanOrEqual(44)
      if (g.id === 'petrel') expect(NOTES.petrel).toBe('2 rockets · 7 m blast')
      else if (g.id === 'glock18') expect(NOTES.glock18).toBe('a sidegrade: weaker than the P-10, mag 20')
      else {
        const s = GUNS[g.id]!
        const shots = Math.ceil(Math.ceil(100 / (falloffDamage(g.id, 20) * s.pen!) - 1e-9) / (s.pellets ?? 1))
        expect(NOTES[g.id], g.id).toBe(`${shots} shot${shots === 1 ? '' : 's'} to kill · mag ${s.mag} · reach ${s.rangeFar === 0 ? 80 : s.rangeFar} m`)
      }
    }
  })
  it('formatMoney: 0 is $0, 300 is $300, 1650 is $1,650, 99999 is $99,999', () => {
    expect([0, 300, 1650, 99999].map(formatMoney)).toEqual(['$0', '$300', '$1,650', '$99,999'])
  })
  it('killsNeeded(price) is ceil(price / 300)', () => {
    expect([1650, 4100, 6650, 14500, 0].map(killsNeeded)).toEqual([6, 14, 23, 49, 0])
  })
  it('forSale lists 17 guns: 15 main and 2 side, sorted by price then id, each { id, slot, price }', () => {
    const list = forSale()
    expect(list).toHaveLength(17)
    expect(list.filter((g) => g.slot === 'main')).toHaveLength(15)
    expect(list.filter((g) => g.slot === 'pistol').map((g) => g.id).sort()).toEqual(['deagle', 'glock18'])
    expect(list.some((g) => g.id === 'p10')).toBe(false)
    expect(list[0]!.id).toBe('glock18')
    expect(list.slice(-2).map((g) => g.id)).toEqual(['hailstone', 'petrel'])
    for (const g of list) expect(g.price).toBe(PRICES[g.id])
  })
})

describe('rewardOf, settle and the death rule (BL-190 rules 4 to 7)', () => {
  it('rewardOf pays 300 for a kill by actorId 1 on a team B bot, with weapon frag and with petrel too', () => {
    const s = world()
    for (const weapon of ['kestrel', 'frag', 'petrel']) expect(rewardOf(kill(1, 3, weapon), s), weapon).toBe(300)
  })
  it('rewardOf pays 0 for a bodyguard kill, a bot kill, his own blast, link, scratch, a teammate victim, an unknown target and every non-kill event', () => {
    const s = world()
    expect(rewardOf(kill(2, 3), s)).toBe(0)
    expect(rewardOf(kill(4, 3), s)).toBe(0)
    expect(rewardOf(kill(1, 1, 'frag'), s)).toBe(0)
    expect(rewardOf(kill(undefined, 2, 'link'), s)).toBe(0)
    expect(rewardOf(kill(undefined, 1, 'scratch'), s)).toBe(0)
    expect(rewardOf(kill(1, 2), s)).toBe(0) // a bodyguard
    expect(rewardOf(kill(1, 5), s)).toBe(0) // team A bot
    expect(rewardOf(kill(1, 99), s)).toBe(0)
    for (const type of ['animal_down', 'hit', 'shot', 'spawn', 'streak', 'match_end'] as const) expect(rewardOf({ type, tick: 1, actorId: 1, targetId: 3 }, s), type).toBe(0)
  })
  it('settle counts every kill event once: ten kills pay 3,000, an empty array pays nothing; the money never goes above 99,999', () => {
    const s = world()
    const e = eco(0)
    expect(settle(e, s, Array.from({ length: 10 }, () => kill(1, 3)))).toEqual({ earned: 3000, died: false })
    expect(e.money).toBe(3000)
    expect(settle(e, s, [])).toEqual({ earned: 0, died: false })
    expect(e.money).toBe(3000)
    e.money = 99800
    settle(e, s, [kill(1, 3)])
    expect(e.money).toBe(99999)
    settle(e, s, [kill(1, 3)])
    expect(e.money).toBe(99999)
  })
  it('a kill with targetId 1 clears main and side and keeps the money (kestrel, own frag, scratch); a link kill of the bodyguard changes nothing; a second death changes nothing more', () => {
    const s = world()
    for (const ev of [kill(5, 1), kill(1, 1, 'frag'), kill(undefined, 1, 'scratch')]) {
      const e = eco(700, 'ak47', 'deagle')
      expect(settle(e, s, [ev]).died).toBe(true)
      expect(copy(e), ev.weapon).toEqual({ money: 700, main: null, side: null })
      settle(e, s, [ev])
      expect(copy(e)).toEqual({ money: 700, main: null, side: null })
    }
    const e = eco(700, 'ak47', 'deagle')
    expect(settle(e, s, [kill(undefined, 2, 'link')])).toEqual({ earned: 0, died: false })
    expect(copy(e)).toEqual({ money: 700, main: 'ak47', side: 'deagle' })
  })
  it('settle writes through: a fresh createEconomy on the same storage reads the money after a kill and the lost guns after a death', () => {
    const s = world()
    const st = memoryStorage()
    const e = createEconomy(st)
    e.main = 'ak47'
    settle(e, s, [kill(1, 3)])
    expect(copy(createEconomy(st))).toEqual({ money: 300, main: 'ak47', side: null })
    settle(e, s, [kill(5, 1)])
    expect(copy(createEconomy(st))).toEqual({ money: 300, main: null, side: null })
  })
})

describe('the save (BL-190 rules 1, 9, 10)', () => {
  it('memoryStorage: set then get, unset gives null; the new session, a corrupt save and resetEconomy all start at ECONOMY.startMoney', () => {
    const st = memoryStorage()
    expect(st.getItem('k')).toBeNull()
    st.setItem('k', 'v')
    expect(st.getItem('k')).toBe('v')
    expect(createEconomy(memoryStorage())).toEqual({ money: ECONOMY.startMoney, main: null, side: null })
  })
  it('save and load: the text is read into exactly three fields and written back in the order v, money, main, side', () => {
    const st = memoryStorage()
    st.setItem(ECONOMY.key, '{"v":1,"money":4300,"main":"gannet","side":"deagle"}')
    const e = createEconomy(st)
    expect(e).toEqual({ money: 4300, main: 'gannet', side: 'deagle' })
    e.money = 4200
    saveEconomy(e)
    expect(st.getItem(ECONOMY.key)).toBe('{"v":1,"money":4200,"main":"gannet","side":"deagle"}')
    expect(createEconomy(st)).toEqual({ money: 4200, main: 'gannet', side: 'deagle' })
  })
  const corrupt: [string, string | null][] = [
    ['no item', null], ['empty', ''], ['{', '{'], ['[]', '[]'], ['null', 'null'], ['7', '7'], ['v 2', '{"v":2,"money":0,"main":null,"side":null}'],
    ['v missing', '{"money":0,"main":null,"side":null}'], ['money -1', '{"v":1,"money":-1,"main":null,"side":null}'], ['money 1.5', '{"v":1,"money":1.5,"main":null,"side":null}'],
    ['money 100000', '{"v":1,"money":100000,"main":null,"side":null}'], ['money "5"', '{"v":1,"money":"5","main":null,"side":null}'], ['money NaN', '{"v":1,"money":NaN,"main":null,"side":null}'],
    ['main p10', '{"v":1,"money":5,"main":"p10","side":null}'], ['main nonsense', '{"v":1,"money":5,"main":"nonsense","side":null}'], ['main constructor', '{"v":1,"money":5,"main":"constructor","side":null}'],
    ['main glock18', '{"v":1,"money":5,"main":"glock18","side":null}'], ['side kestrel', '{"v":1,"money":5,"main":null,"side":"kestrel"}'], ['side p10', '{"v":1,"money":5,"main":null,"side":"p10"}'],
    ['side 5', '{"v":1,"money":5,"main":null,"side":5}'], ['main missing', '{"v":1,"money":5,"side":null}'], ['side missing', '{"v":1,"money":0,"main":null}'],
    ['money missing', '{"v":1,"main":null,"side":null}'], ['extra key', '{"v":1,"money":0,"main":null,"side":null,"x":1}'],
  ]
  it.each(corrupt)('a corrupt save is the pistol and $0: %s', (_name, text) => {
    const st = memoryStorage()
    if (text !== null) st.setItem(ECONOMY.key, text)
    expect(createEconomy(st)).toEqual({ money: 0, main: null, side: null })
  })
  it('getItem throwing gives the new session; setItem throwing does not throw and the session keeps its values', () => {
    const e = createEconomy({ getItem: () => { throw new Error('blocked') }, setItem: () => {} })
    expect(e).toEqual({ money: 0, main: null, side: null })
    const full = createEconomy({ getItem: () => null, setItem: () => { throw new Error('full') } })
    full.money = 2000
    expect(() => saveEconomy(full)).not.toThrow()
    expect(buy(full, 'glock18', 'loadout')).toEqual({ ok: true })
    expect(copy(full)).toEqual({ money: 350, main: null, side: 'glock18' })
  })
  it('resetEconomy changes the SAME object to { 0, null, null } and saves it', () => {
    const st = memoryStorage()
    const e = eco(700, 'ak47', 'deagle', st)
    const ref = e
    resetEconomy(e)
    expect(ref).toEqual({ money: 0, main: null, side: null })
    expect(createEconomy(st)).toEqual({ money: 0, main: null, side: null })
  })
  it('saveEconomy does nothing for an object that is not from createEconomy', () => {
    expect(() => saveEconomy({ money: 1, main: null, side: null })).not.toThrow()
  })
})

describe('buying (BL-192 rules 1 to 3)', () => {
  it('refusals leave the session unchanged: p10 and nonsense not_for_sale; menu, live, paused not_in_window; owned main and owned side; 1649 and 1650; money 0', () => {
    const st = memoryStorage()
    const check = (e: Economy, id: string, phase: BuyPhase, reason: string) => {
      const before = copy(e)
      expect(buy(e, id, phase), `${id} ${phase}`).toEqual({ ok: false, reason })
      expect(copy(e)).toEqual(before)
    }
    const rich = eco(99999, null, null, st)
    check(rich, 'p10', 'loadout', 'not_for_sale')
    check(rich, 'nonsense', 'loadout', 'not_for_sale')
    check(rich, 'constructor', 'loadout', 'not_for_sale')
    for (const phase of ['menu', 'live', 'paused'] as const) check(rich, 'kestrel', phase, 'not_in_window')
    check(eco(5000, 'kestrel'), 'kestrel', 'loadout', 'owned')
    check(eco(5000, null, 'glock18'), 'glock18', 'loadout', 'owned')
    check(eco(1649), 'glock18', 'loadout', 'not_enough_money')
    check(eco(0), 'kestrel', 'loadout', 'not_enough_money')
  })
  it('buy succeeds: 1650 buys the Glock-18 in loadout and in ended; 5000 buys the Kestrel (900 left); the saved text is read back', () => {
    for (const phase of ['loadout', 'ended'] as const) {
      const e = eco(1650)
      expect(buy(e, 'glock18', phase)).toEqual({ ok: true })
      expect(copy(e)).toEqual({ money: 0, main: null, side: 'glock18' })
    }
    const st = memoryStorage()
    const e = eco(5000, null, null, st)
    expect(buy(e, 'kestrel', 'loadout')).toEqual({ ok: true })
    expect(copy(e)).toEqual({ money: 900, main: 'kestrel', side: null })
    expect(createEconomy(st)).toEqual({ money: 900, main: 'kestrel', side: null })
  })
  it('the check order: p10 in live is not_for_sale; the Kestrel in live with money 0 is not_in_window; the owned Kestrel with money 0 is owned', () => {
    expect(buy(eco(0), 'p10', 'live')).toEqual({ ok: false, reason: 'not_for_sale' })
    expect(buy(eco(0), 'kestrel', 'live')).toEqual({ ok: false, reason: 'not_in_window' })
    expect(buy(eco(0, 'kestrel'), 'kestrel', 'loadout')).toEqual({ ok: false, reason: 'owned' })
  })
  it('slots: the AK-47 replaces the Kestrel with no refund; the Desert Eagle keeps the main gun; the Hornet replaces the AK-47', () => {
    const e = eco(10000, 'kestrel')
    buy(e, 'ak47', 'loadout')
    expect(copy(e)).toEqual({ money: 3350, main: 'ak47', side: null })
    const f = eco(10000, 'ak47')
    buy(f, 'deagle', 'loadout')
    expect(copy(f)).toEqual({ money: 6150, main: 'ak47', side: 'deagle' })
    buy(f, 'hornet', 'loadout')
    expect(copy(f)).toEqual({ money: 3500, main: 'hornet', side: 'deagle' })
  })
  it('loadoutOf: nothing owned is the pistol alone; a main gun adds the P-10; a pistol alone is slot 1; both is { main, null, side }', () => {
    expect(loadoutOf(eco(0))).toEqual({ primary: 'p10', primary2: null, secondary: null })
    expect(loadoutOf(eco(0, 'ak47'))).toEqual({ primary: 'ak47', primary2: null, secondary: 'p10' })
    expect(loadoutOf(eco(0, null, 'deagle'))).toEqual({ primary: 'deagle', primary2: null, secondary: null })
    expect(loadoutOf(eco(0, 'ak47', 'deagle'))).toEqual({ primary: 'ak47', primary2: null, secondary: 'deagle' })
  })
})

describe('the address parameters (BL-195 rules 3 and 7)', () => {
  it('parseEconomyParam: off only for economy=off with dev true', () => {
    expect(parseEconomyParam('?economy=off', true)).toBe(false)
    expect(parseEconomyParam('?economy=off', false)).toBe(true)
    expect(parseEconomyParam('', true)).toBe(true)
    expect(parseEconomyParam('?economy=on', true)).toBe(true)
    expect(parseEconomyParam('?x=1&economy=off', true)).toBe(false)
  })
  it('parseMoneyParam: a whole number 0 to 99,999 with dev true, else null', () => {
    expect(parseMoneyParam('?money=5000', true)).toBe(5000)
    expect(parseMoneyParam('?money=0', true)).toBe(0)
    expect(parseMoneyParam('?money=5000', false)).toBeNull()
    for (const bad of ['?money=-1', '?money=100000', '?money=1.5', '?money=x', '']) expect(parseMoneyParam(bad, true), bad).toBeNull()
  })
})
