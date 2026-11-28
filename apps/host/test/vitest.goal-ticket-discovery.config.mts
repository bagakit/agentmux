import { defineConfig } from 'vitest/config'
import crossHost from './vitest.goal-cross-host.config.mts'

export default defineConfig({
  ...crossHost,
  test: {
    ...crossHost.test,
    include: ['apps/host/test/goal-ticket-discovery.test.ts', 'packages/core/test/goal-plan-proof.test.ts'],
    testTimeout: 120_000,
  },
})
