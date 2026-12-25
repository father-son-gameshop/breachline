// Runs the measurement tests of tmp/foundry against the worktree's REAL sim code (read only); no repo file is changed.
export default {
  root: new URL('./', import.meta.url).pathname,
  server: { fs: { strict: false } },
  test: { environment: 'node', include: ['*.test.ts'], testTimeout: 900000, pool: 'forks' },
}
