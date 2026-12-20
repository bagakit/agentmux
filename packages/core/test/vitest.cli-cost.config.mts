import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['packages/core/test/cli-module-graph.test.ts'], passWithNoTests: false }
})
