// The gun economy (BL-190 to BL-192): session money and the bought guns of the PLAYER, outside the sim.
// Pure: no DOM, no browser global; the save goes through an injected { getItem, setItem }. Imports values only from sim/tuning and types from sim/state.
import type { SimEvent, SimState } from './sim/state'
import { PRICES } from './sim/tuning'

export const ECONOMY = { reward: 300, cap: 99999, startMoney: 0, key: 'breachline.economy.v1' } as const

export interface Economy {
  money: number
  main: string | null
  side: string | null
}

export interface Storage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export type BuyPhase = 'menu' | 'loadout' | 'live' | 'paused' | 'ended'
export type BuyResult = { ok: true } | { ok: false; reason: 'not_for_sale' | 'not_in_window' | 'owned' | 'not_enough_money' }

export { PRICES }

/** The row notes of the buy screen (BL-191): literal, so src/ui needs no damage code; a test recomputes them from falloffDamage and GUNS. */
export const NOTES: Record<string, string> = {
  glock18: 'a sidegrade: weaker than the P-10, mag 20',
  breaker12: '2 shots to kill · mag 6 · reach 14 m',
  xm1014: '3 shots to kill · mag 7 · reach 13 m',
  p90: '11 shots to kill · mag 50 · reach 22 m',
  hornet: '10 shots to kill · mag 32 · reach 25 m',
  wren: '7 shots to kill · mag 20 · reach 30 m',
  awp: '1 shot to kill · mag 5 · reach 80 m',
  longwatch: '1 shot to kill · mag 5 · reach 80 m',
  deagle: '2 shots to kill · mag 7 · reach 28 m',
  aug: '5 shots to kill · mag 30 · reach 50 m',
  kestrel: '5 shots to kill · mag 30 · reach 45 m',
  harrier: '3 shots to kill · mag 15 · reach 60 m',
  gannet: '4 shots to kill · mag 60 · reach 40 m',
  m249: '5 shots to kill · mag 100 · reach 42 m',
  ak47: '3 shots to kill · mag 50 · reach 50 m',
  hailstone: '2 shots to kill · mag 100 · reach 80 m',
  petrel: '2 rockets · 7 m blast',
}

const PISTOLS = ['glock18', 'deagle']
const slotOf = (id: string): 'main' | 'pistol' => (PISTOLS.includes(id) ? 'pistol' : 'main')

/** The 17 guns for sale, cheapest first, ties by id (BL-191). */
export function forSale(): { id: string; slot: 'main' | 'pistol'; price: number }[] {
  return Object.entries(PRICES)
    .filter(([id]) => id !== 'p10')
    .map(([id, price]) => ({ id, slot: slotOf(id), price }))
    .sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export const killsNeeded = (price: number): number => Math.ceil(price / ECONOMY.reward)

export const formatMoney = (n: number): string => `$${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

export function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

const storages = new WeakMap<Economy, Storage>()
const fresh = (): Economy => ({ money: ECONOMY.startMoney, main: null, side: null })
const isMain = (id: unknown): boolean => typeof id === 'string' && id !== 'p10' && Object.hasOwn(PRICES, id) && slotOf(id) === 'main'

/** The save of BL-190 rule 9, or null when anything about it is wrong (the whole save then falls back; nothing is repaired). */
function parseSave(text: string | null): Economy | null {
  if (text === null) return null
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return null
  const r = o as Record<string, unknown>
  if (Object.keys(r).sort().join() !== 'main,money,side,v' || r.v !== 1) return null
  const { money, main, side } = r
  if (typeof money !== 'number' || !Number.isInteger(money) || money < 0 || money > ECONOMY.cap) return null
  if (main !== null && !isMain(main)) return null
  if (side !== null && !PISTOLS.includes(side as string)) return null
  return { money, main: main as string | null, side: side as string | null }
}

export function createEconomy(storage: Storage): Economy {
  let text: string | null = null
  try {
    text = storage.getItem(ECONOMY.key)
  } catch {
    // blocked storage: the new session
  }
  const eco = parseSave(text) ?? fresh()
  storages.set(eco, storage)
  return eco
}

export function saveEconomy(eco: Economy): void {
  try {
    storages.get(eco)?.setItem(ECONOMY.key, JSON.stringify({ v: 1, money: eco.money, main: eco.main, side: eco.side }))
  } catch {
    // a full or blocked storage: the session goes on in memory
  }
}

export function resetEconomy(eco: Economy): void {
  Object.assign(eco, fresh())
  saveEconomy(eco)
}

export function loadoutOf(eco: Economy): { primary: string; primary2: null; secondary: string | null } {
  return eco.main ? { primary: eco.main, primary2: null, secondary: eco.side ?? 'p10' } : { primary: eco.side ?? 'p10', primary2: null, secondary: null }
}

/** 300 for a kill of the player's on an enemy bot, else 0 (BL-190 rule 4). */
export function rewardOf(ev: SimEvent, state: SimState): number {
  if (ev.type !== 'kill' || ev.actorId !== state.player.id || ev.targetId === state.player.id) return 0
  const victim = state.bots.find((b) => b.id === ev.targetId)
  return victim && victim.team !== state.player.team ? ECONOMY.reward : 0
}

/** Counts the events of one tick: pays kills, applies the death rule, saves when something changed (BL-190 rules 5 to 7). */
export function settle(eco: Economy, state: SimState, events: SimEvent[]): { earned: number; died: boolean } {
  const before = { ...eco }
  let died = false
  for (const ev of events) {
    eco.money = Math.min(ECONOMY.cap, eco.money + rewardOf(ev, state))
    if (ev.type === 'kill' && ev.targetId === state.player.id) {
      died = true
      eco.main = null
      eco.side = null
    }
  }
  if (eco.money !== before.money || eco.main !== before.main || eco.side !== before.side) saveEconomy(eco)
  return { earned: eco.money - before.money, died }
}

export function buy(eco: Economy, gunId: string, phase: BuyPhase): BuyResult {
  if (gunId === 'p10' || !Object.hasOwn(PRICES, gunId)) return { ok: false, reason: 'not_for_sale' }
  if (phase !== 'loadout' && phase !== 'ended') return { ok: false, reason: 'not_in_window' }
  const slot = slotOf(gunId) === 'main' ? 'main' : 'side'
  if (eco[slot] === gunId) return { ok: false, reason: 'owned' }
  const price = PRICES[gunId]!
  if (eco.money < price) return { ok: false, reason: 'not_enough_money' }
  eco.money -= price
  eco[slot] = gunId
  saveEconomy(eco)
  return { ok: true }
}

/** True = the economy is on; off only for `economy=off` in a dev build (BL-195 rule 3). */
export const parseEconomyParam = (search: string, dev: boolean): boolean => !(dev && new URLSearchParams(search).get('economy') === 'off')

/** `?money=N`, N a whole number 0 to 99,999, dev builds only; else null. */
export function parseMoneyParam(search: string, dev: boolean): number | null {
  const v = new URLSearchParams(search).get('money')
  if (!dev || v === null || !/^\d+$/.test(v)) return null
  const n = Number(v)
  return n <= ECONOMY.cap ? n : null
}
