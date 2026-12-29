// Command-line arguments of agent.js (BL-49, C14), apart from it so a test can import them (agent.js starts a run when imported).
import { DEFAULT_MAP_ID, DEFAULT_SECONDS, MAP_IDS, TEAM_SIZES } from './maps.js'

const SECONDARIES = ['p10', 'glock18', 'deagle'] // the loadout screen's secondary ids (BL-125, BL-129)

/** A plain decimal number, else NaN: `Number('0x10')` reads 16 and `Number('1e3')` 1000, neither is a thing to type after `--per-side` or `--seconds` (fix-2, review 2 robot NIT). */
const decimal = (s) => (/^\d+(\.\d+)?$/.test(s ?? '') ? Number(s) : NaN)

export function parseArgs(argv) {
  const a = { map: DEFAULT_MAP_ID, mode: 'tdm', difficulty: 'regular', seed: 1, log: null, matrix: false, modes: ['tdm', 'control'], primary: null, primary2: null, secondary: null, shots: null, glass: false, headed: false, pace: null, perSide: null, seconds: null, economy: false, money: 20000, economyBuyAfter: false }
  let explicitModes = false
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--primary') a.primary = argv[++i] // a gun id picked on the loadout screen before the match
    else if (k === '--primary2') a.primary2 = argv[++i] // the second main gun (slot 2, BL-90); --primary picks slot 1
    else if (k === '--secondary') a.secondary = argv[++i] // the secondary (slot 3): p10, glock18 or deagle (BL-125, BL-129)
    else if (k === '--shots') a.shots = argv[++i] // folder for 1280x720 screenshots of the new features (also logs `feature` lines)
    else if (k === '--headed') a.headed = true // a visible browser window you can watch (real GPU, paced to real time)
    else if (k === '--pace') a.pace = Number(argv[++i]) // ms to wait after each 6-tick decision; --headed defaults to 100 (real time)
    else if (k === '--through-glass') a.glass = true // the robot sees and shoots through windows (sight rule, BL-86)
    else if (k === '--map') a.map = argv[++i] // the map to play on, passed to the page as ?map= (BL-97)
    else if (k === '--mode') a.mode = argv[++i]
    else if (k === '--difficulty') a.difficulty = argv[++i]
    else if (k === '--seed') a.seed = Number(argv[++i])
    else if (k === '--log') a.log = argv[++i]
    else if (k === '--modes') [a.modes, explicitModes] = [argv[++i].split(','), true]
    else if (k === '--per-side') a.perSide = decimal(argv[++i]) // ordinary fighters a side, passed in __game.start({ perSide }) (BL-141, BL-146); the bodyguards are not counted
    else if (k === '--seconds') a.seconds = decimal(argv[++i]) // sim seconds to play; below the full match the run is partial (BL-141)
    else if (k === '--matrix') a.matrix = true
    else if (k === '--economy') a.economy = true // play the gun economy: buy a gun on the buy screen before the match (BL-195 rule 4); --primary then names the gun to buy
    else if (k === '--money') a.money = decimal(argv[++i]) // the seeded save's money for --economy (default 20000)
    else if (k === '--economy-buy-after') a.economyBuyAfter = true // also buy on the end screen (default off)
    else throw new Error(`unknown argument ${k}`)
  }
  if (!MAP_IDS.includes(a.map)) throw new Error(`unknown map "${a.map}" (known: ${MAP_IDS.join(', ')})`)
  if (a.secondary !== null && !SECONDARIES.includes(a.secondary)) throw new Error(`unknown secondary "${a.secondary}" (known: ${SECONDARIES.join(', ')})`) // a bad id would make page.click wait 30 s
  if (a.economy && (a.primary2 !== null || a.secondary !== null)) throw new Error('--primary2 and --secondary pick free guns and cannot be used with --economy (use --primary for the gun to buy)')
  if (!(Number.isInteger(a.money) && a.money <= 99999)) throw new Error('--money must be a whole number from 0 to 99999')
  if (a.perSide !== null && !(Number.isInteger(a.perSide) && a.perSide >= 1 && a.perSide <= TEAM_SIZES[a.map])) throw new Error(`--per-side must be a whole number from 1 to ${TEAM_SIZES[a.map]} on ${a.map}`)
  if (a.seconds !== null && !(Number.isFinite(a.seconds) && a.seconds > 0)) throw new Error('--seconds must be a finite number above 0')
  a.seconds ??= DEFAULT_SECONDS[a.map]
  if (a.map === 'ridgeline' || a.map === 'foundry') {
    // BL-141 rule 1, BL-187 rule 9: Ridgeline and Foundry have no Control mode yet (their capture points are data only), so they play Team Deathmatch only
    if (a.mode === 'control' || (explicitModes && a.modes.includes('control'))) throw new Error(`--map ${a.map} cannot play control: it has no capture points yet (BL-138, BL-187); use --mode tdm`)
    a.modes = ['tdm']
  }
  return a
}
