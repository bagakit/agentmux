import { defineConfig } from 'vitest/config'
import { transformArrangement } from '../../../packages/core/test/helpers/arrangement-input-cut.mjs'
import source from '../../desktop/scripts/fixtures/agent-schedules/vitest.config.mjs'

export default defineConfig({
  ...source,
  plugins: [{ name: 'arrangement-loaded-source', enforce: 'pre', transform: transformArrangement }],
  test: {
    ...source.test,
    include: ['apps/host/test/arrangement-input-cut.test.ts', 'apps/host/test/continuous-progress-manual-check.test.ts', 'apps/host/test/agent-automation-boundaries.test.ts'],
    fileParallelism: false, passWithNoTests: false, testTimeout: 30_000
  }
})
