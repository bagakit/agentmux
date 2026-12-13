import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

export default defineConfig({
  ...base,
  resolve: { ...base.resolve, alias: [
    { find: '@agentmux/automation/runtime', replacement: base.root + '/packages/automation/src/runtime.ts' },
    { find: '@agentmux/automation', replacement: base.root + '/packages/automation/src/index.ts' },
    { find: '@agentmux/cadence', replacement: base.root + '/packages/cadence/src/index.ts' },
    ...base.resolve.alias
  ] },
  test: { ...base.test, include: [
    'apps/desktop/test/automation-workspace*.test.ts*',
    'apps/desktop/test/automation-schedule-review*.test.tsx',
    'apps/desktop/test/arrangement-ipc-input-cut.test.ts',
    'apps/desktop/test/calendar-schedule-control.test.tsx',
    'apps/desktop/test/continuous-progress-panel.test.tsx',
    'apps/desktop/test/surface-nav-density.test.ts',
    'apps/desktop/test/agent-session-composer.test.tsx'
  ] }
})
