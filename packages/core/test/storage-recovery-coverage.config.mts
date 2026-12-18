import { defineConfig } from 'vitest/config'
import base from './storage-recovery-capture.config.mts'

export default defineConfig({
  ...base,
  test: { ...base.test, include: ['packages/core/test/storage-recovery-coverage.test.ts', 'packages/core/test/storage-recovery-session-witness.test.ts',
    'packages/core/test/storage-recovery-compaction-lifecycle.test.ts'] }
})
