// Runs the harness batch with the vitest of the checkout it sits in: `vitest run --config tools/smartbots/vitest.config.ts` from the repo root.
// Root is derived from this file's place (tools/smartbots/ -> repo root), so the same copy works in any worktree. Kept out of the app build and the main runs (BL-172).
import { fileURLToPath } from 'node:url'

export default {
  root: fileURLToPath(new URL('../..', import.meta.url)),
  test: { include: ['tools/smartbots/base.test.ts'], environment: 'node' },
}
