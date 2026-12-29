import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { filesUnder, isTest, read, rel, root, stripComments } from './testing/files'

const simFiles = filesUnder('src/sim', /\.ts$/).filter((f) => !isTest(f))
const code = (f: string) => stripComments(read(f))

/** Every import in a file: the specifier and whether it is a type-only import. */
function imports(src: string): { spec: string; typeOnly: boolean }[] {
  return [...src.matchAll(/import\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map((m) => ({ spec: m[2]!, typeOnly: Boolean(m[1]) }))
}

describe('sim/ is pure (BL-3, BL-R1 to BL-R3)', () => {
  it('no file under src/sim imports three, or uses document or window', () => {
    for (const f of simFiles) {
      const src = code(f)
      expect(imports(src).filter((i) => i.spec === 'three' || i.spec.startsWith('three/')), rel(f)).toEqual([])
      expect(src, rel(f)).not.toMatch(/\b(document|window)\b/)
    }
  })
  it('no file under src/sim imports from src/render, src/ui or src/audio.ts (H1, code review 2 F3)', () => {
    const own = path.join(root, 'src')
    for (const f of simFiles) {
      for (const { spec } of imports(code(f))) {
        if (!spec.startsWith('.')) continue
        const target = path.relative(own, path.resolve(path.dirname(f), spec))
        expect(/^(render|ui)(\/|$)|^audio(\.ts)?$/.test(target), `${rel(f)} imports ${spec}`).toBe(false)
      }
    }
  })
  it('no file under src/sim references KeyboardEvent, MouseEvent, document or navigator', () => {
    for (const f of simFiles) expect(code(f), rel(f)).not.toMatch(/\b(KeyboardEvent|MouseEvent|document|navigator)\b/)
  })
  it('no Math.random under src/sim', () => {
    for (const f of simFiles) expect(code(f), rel(f)).not.toMatch(/Math\.random/)
  })
  it('no Date.now or performance.now under src/sim', () => {
    for (const f of simFiles) expect(code(f), rel(f)).not.toMatch(/Date\.now|performance\.now|new Date\b/)
  })
  it('sim step signature takes a Record of InputFrame by id', () => {
    expect(code(path.join(root, 'src/sim/step.ts'))).toMatch(/export function step\(state: SimState, frames: Record<number, InputFrame>,/)
  })
})

describe('loop.ts has no DOM (BL-1)', () => {
  it('src/loop.ts imports no DOM types and uses no DOM globals', () => {
    const src = code(path.join(root, 'src/loop.ts'))
    expect(src).not.toMatch(/\b(document|window|HTMLElement|requestAnimationFrame|performance|navigator|addEventListener|localStorage)\b/)
    expect(imports(src).every((i) => i.spec.startsWith('./'))).toBe(true)
  })
})

describe('what render, ui and audio may import from sim (BL-R4, C2)', () => {
  const allowedValueModules = new Set(['tuning', 'selectors', 'progression', 'raycast', 'bolt']) // raycast: the pure read-only ray test (sound occlusion, BL-112; the gun's wall lowering, BL-114); bolt: the pure timeline of the shot cycle (BL-159)
  const consumers = [...filesUnder('src/render', /\.ts$/), ...filesUnder('src/ui', /\.ts$/), ...filesUnder('src', /audio\.ts$/)].filter((f) => !isTest(f))
  it('they exist to check', () => {
    expect(consumers.length).toBeGreaterThan(0)
  })
  it('the render files import no sim mutation: they import from src/sim only sim types, tuning, selectors and the pure read functions of progression; never step', () => {
    for (const f of consumers) {
      for (const { spec, typeOnly } of imports(code(f))) {
        if (!spec.startsWith('.')) continue
        const target = path.relative(path.join(root, 'src'), path.resolve(path.dirname(f), spec))
        if (!target.startsWith('sim')) continue
        const name = path.basename(target)
        expect(typeOnly || allowedValueModules.has(name), `${rel(f)} imports ${spec}`).toBe(true)
        expect(name, `${rel(f)} imports ${spec}`).not.toMatch(/^(step|movement|weapons|damage|match|bots|streaks|save)$/)
      }
    }
  })
})

describe('economy.ts is pure session logic (BL-190)', () => {
  it('src/economy.ts imports nothing from src/render, src/ui or src/audio.ts, no DOM global and no word localStorage; it imports only sim/tuning and types from sim/state', () => {
    const src = code(path.join(root, 'src/economy.ts'))
    for (const { spec, typeOnly } of imports(src)) expect(spec === './sim/tuning' || (spec === './sim/state' && typeOnly), `economy.ts imports ${spec}`).toBe(true)
    expect(src).not.toMatch(/\b(document|window|navigator|localStorage|sessionStorage|HTMLElement|requestAnimationFrame)\b/)
  })
  it('no file under src/sim imports ../economy', () => {
    for (const f of simFiles) for (const { spec } of imports(code(f))) expect(spec, rel(f)).not.toMatch(/economy/)
  })
})

describe('src/main.ts wires the economy in a safe way (BL-190 rule 9, BL-193 rules 6 and 9, BL-195 rule 3)', () => {
  const main = code(path.join(root, 'src/main.ts'))
  it('reads localStorage only inside a try block (the text before each `localStorage` ends in `try {` with no closing brace between) and passes import.meta.env.DEV to parseEconomyParam and parseMoneyParam', () => {
    const at = [...main.matchAll(/localStorage/g)].map((m) => m.index!)
    expect(at.length).toBeGreaterThan(0)
    for (const i of at) expect(main.lastIndexOf('try {', i), `localStorage at ${i}`).toBeGreaterThan(main.lastIndexOf('}', i))
    expect(main).toMatch(/parseEconomyParam\(\s*location\.search,\s*import\.meta\.env\.DEV\s*\)/)
    expect(main).toMatch(/parseMoneyParam\(\s*location\.search,\s*import\.meta\.env\.DEV\s*\)/)
  })
  it('assigns `game.economy =` before it calls `createUi(`, `createHud(` and `createBuyPanel(`, and the third argument of attachScoreboardKey( (canOpen) is the live-or-paused phase test', () => {
    expect(main.indexOf('game.economy =')).toBeGreaterThanOrEqual(0)
    for (const call of ['createUi(', 'createHud(', 'createBuyPanel(']) expect(main.indexOf('game.economy ='), call).toBeLessThan(main.indexOf(call))
    expect(main).toMatch(/attachScoreboardKey\(\s*[^,()]+,\s*[^,()]+,\s*\(\)\s*=>\s*game\.state\.phase === 'live' \|\| game\.state\.phase === 'paused'\s*\)/) // no parenthesis inside the first two arguments, so the match cannot run on into the next statement
  })
})
