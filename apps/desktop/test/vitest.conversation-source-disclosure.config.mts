import { defineConfig } from 'vitest/config'
import base from './vitest.conversation-unified-consumers.config.mts'

export default defineConfig({
  ...base,
  cacheDir: '.cache/conversation-source-disclosure',
  test: { ...base.test, include: ['apps/desktop/test/conversation-source-disclosure.test.tsx'] }
})
