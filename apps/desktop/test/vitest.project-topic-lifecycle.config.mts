import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

export default defineConfig({
  ...source,
  test: {
    ...source.test,
    include: [
      'apps/desktop/test/project-topic-lifecycle.test.tsx',
      'apps/desktop/test/project-continuity.test.tsx',
      'apps/desktop/test/project-entry.test.tsx'
    ],
    exclude: [],
    environment: 'happy-dom',
    setupFiles: [],
    globalSetup: [],
    maxWorkers: 1,
    fileParallelism: false,
    passWithNoTests: false,
    testTimeout: 15000
  }
})
