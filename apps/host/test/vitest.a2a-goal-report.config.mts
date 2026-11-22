import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

export default defineConfig({ ...original, test: { ...original.test, passWithNoTests: false,
  include: ['apps/host/test/a2a-goal-report.test.ts', 'packages/core/test/goal-delegation-source.test.ts'] } })
