import { defineConfig } from 'vitest/config'
import base from './vitest.conversation-process-detail.config.mts'

export default defineConfig({ ...base, cacheDir: '.cache/conversation-tiered-reading', test: { ...base.test,
  include: ['packages/core/test/conversation-tiered-reading.test.ts', 'packages/core/test/conversation-outline-window.test.ts'], passWithNoTests: false } })
