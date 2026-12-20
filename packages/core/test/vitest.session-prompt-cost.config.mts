import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/core/test/session-admission-write-cost.test.ts'],
    setupFiles: ['vitest.setup.ts'],
    passWithNoTests: false,
    testTimeout: 60_000
  }
})
