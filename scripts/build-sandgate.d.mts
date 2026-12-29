type Rect = { x0: number; z0: number; x1: number; z1: number }
/** The layout the tests read (BL-209 rule 2). */
export interface SandgatePlan {
  sites: (Rect & { id: 'A' | 'B'; y: number })[]
  starts: (Rect & { team: 'A' | 'B' })[]
  gates: (Rect & { id: 'long' | 'middle' | 'short' | 'upper tunnel' | 'lower tunnel' | 'defenders to A' | 'defenders to B' })[]
  stairs: (Rect & { id: string; low: number; high: number; up: '+x' | '-x' | '+z' | '-z' })[]
  doors: (Rect & { id: string; y: number })[]
  window: Rect
  tunnels: Rect[]
  corner: Rect
  straight: Rect
  walkway: Rect
}
/** The generated Sandgate map: `json` is maps/sandgate.json and `snapshot` is maps/sandgate.boxes.json, both as exact file text. */
export function build(): { json: string; snapshot: string; plan: SandgatePlan }
