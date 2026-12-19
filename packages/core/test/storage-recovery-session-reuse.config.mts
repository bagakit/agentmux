import { defineConfig } from 'vitest/config'
import base from './storage-recovery-capture.config.mjs'

export default defineConfig({
  ...base,
  test: { ...base.test, include: ['packages/core/test/storage-recovery-session-reuse.test.ts'] }
})
