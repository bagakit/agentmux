import { defineConfig } from 'vitest/config'
import source from '../scripts/fixtures/conversation-latest-auto/vitest.owning.config.mts'

export default defineConfig({
  ...source,
  cacheDir: '.cache/message-tool-input',
  plugins: [],
  test: {
    ...source.test,
    include: [
      'apps/desktop/test/agent-input-intake-retry.test.ts',
      'apps/desktop/test/message-tool-ordered-input.test.ts',
      'apps/desktop/test/composer-pending-delivery.integration.test.tsx',
      'apps/desktop/test/session-continuity-launch-consumer.test.ts',
      'apps/desktop/test/queued-message-body.test.tsx',
    ],
  },
})
