import { defineConfig } from 'vitest/config'
import shared from './vitest.mote-context.config.mts'

export default defineConfig({
  ...shared,
  test: { ...shared.test, environment: 'happy-dom', include: [
    'apps/desktop/test/agent-focus-context.test.ts',
    'apps/desktop/test/focus-history-retention.test.tsx',
    'apps/desktop/test/focus-history-storage.test.ts'
  ] }
})
