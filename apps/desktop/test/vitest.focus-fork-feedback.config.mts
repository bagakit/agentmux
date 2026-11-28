import { defineConfig } from 'vitest/config'
import operationFeedback from './vitest.agent-operation-feedback.config.mts'

export default defineConfig({
  ...operationFeedback,
  cacheDir: '.tmp/focus-fork-feedback-vitest',
  test: {
    ...operationFeedback.test,
    include: [
      'apps/desktop/test/agent-operation-feedback.test.tsx',
      'apps/desktop/test/current-agent-fork-ui.test.tsx',
    ],
  },
})
