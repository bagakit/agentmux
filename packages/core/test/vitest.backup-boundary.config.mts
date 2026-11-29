import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'packages/core/test/headless-runtime-backup-boundary.integration.test.ts',
      'packages/core/test/headless-runtime-continuity.integration.test.ts'
    ],
    env: { AGENTMUX_TEST_HEADLESS_SOURCE: '1' },
    environment: 'node',
    maxWorkers: 1,
    passWithNoTests: false
  }
})
