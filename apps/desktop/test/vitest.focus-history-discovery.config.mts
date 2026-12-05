import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

export default defineConfig({
  ...source,
  define: { ...source.define, __AGENTMUX_WEB_PREVIEW__: 'false' },
  test: { ...source.test, include: ['apps/desktop/test/focus-history-discovery.test.tsx',
    'packages/core/test/retired-session-history.test.ts'] }
})
