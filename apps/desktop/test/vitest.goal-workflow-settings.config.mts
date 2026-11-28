import base from './vitest.goals-workflow.config.mts'
import { resolve } from 'node:path'

export default {
  ...base,
  // The published headless entry loads the xterm bundle from its own directory.
  resolve: { ...base.resolve, alias: [
    { find: /^@agentmux\/terminal-semantics\/headless$/, replacement: resolve(import.meta.dirname, '../../../packages/terminal-semantics/dist/headless.js') },
    ...base.resolve.alias
  ] },
  test: {
    ...base.test,
    include: ['apps/desktop/test/goal-workflow-settings.test.tsx', 'apps/desktop/test/settings-work-preferences-control.test.ts']
  }
}
