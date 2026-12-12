import base from './vitest.mote-context.config.mts'

export default {
  ...base,
  test: {
    ...base.test,
    // Pass the transformed Desktop graph in memory instead of staging it on disk for forks.
    pool: 'threads' as const,
    include: [
      'apps/desktop/test/terminal-batch-ipc.test.ts',
      'apps/desktop/test/terminal-live-queue-cost.test.tsx',
      'apps/desktop/test/terminal-replay.test.ts',
      'apps/desktop/test/terminal-task-yield.test.ts',
      'apps/desktop/test/terminal-native-history-retention.test.tsx',
      'apps/desktop/test/terminal-passive-autofocus.test.tsx',
      'apps/desktop/test/terminal-search-visibility.test.tsx',
      'apps/desktop/test/terminal-search*.test.ts'
    ]
  }
}
