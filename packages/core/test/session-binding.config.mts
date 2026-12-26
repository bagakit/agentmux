import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['packages/core/test/session-binding.test.ts', 'packages/core/test/session-binding-import.test.ts'], environment: 'node', maxWorkers: 1, passWithNoTests: false }
})
