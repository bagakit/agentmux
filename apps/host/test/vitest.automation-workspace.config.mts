import { defineConfig } from 'vitest/config'
import source from '../../desktop/scripts/fixtures/agent-schedules/vitest.config.mjs'

export default defineConfig({ ...source, resolve: { alias: [
  { find: '@agentmux/cadence', replacement: source.root + 'packages/cadence/src/index.ts' },
  { find: '@agentmux/automation/runtime', replacement: source.root + 'packages/automation/src/runtime.ts' },
  { find: '@agentmux/automation', replacement: source.root + 'packages/automation/src/index.ts' },
  ...source.resolve.alias
] }, test: { ...source.test, include: [
  'apps/host/test/automation-*.test.ts',
  'apps/host/test/continuous-progress-{manual-check,action-recovery}.test.ts',
  'apps/host/test/manual-automation-cost.test.ts',
  'apps/desktop/test/continuous-progress-loop-{manager,store}.test.ts',
  'packages/core/test/continuous-progress-scheduler.test.ts',
  'packages/cadence/test/automation-queue.test.ts',
  'packages/automation/test/runtime*.test.ts'
] } })
