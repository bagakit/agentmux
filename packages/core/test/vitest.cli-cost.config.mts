import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/core/test/{cli-module-graph,cli-remote-semantics,channel-query-cost}.test.ts'],
    setupFiles: ['vitest.setup.ts'],
    passWithNoTests: false
  }
})
