import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['packages/core/test/session-archive.test.ts', 'packages/core/test/session-native-recovery.test.ts'], environment: 'node', maxWorkers: 1, testTimeout: 30000, passWithNoTests: false }
})
