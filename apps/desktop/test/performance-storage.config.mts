import { defineConfig } from 'vitest/config'
import base from './performance-reclaim.config.mts'

export default defineConfig({
  ...base,
  cacheDir: '.tmp/performance-storage/cache',
  test: { ...base.test, include: ['apps/desktop/test/performance-storage.test.tsx', 'apps/desktop/test/performance-storage-bridge.test.ts'] }
})
