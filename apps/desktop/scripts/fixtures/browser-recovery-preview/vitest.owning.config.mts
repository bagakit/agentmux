import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import currentSources from '../../../test/vitest.mote-context.config.mts'

export default defineConfig({
  ...currentSources,
  cacheDir: resolve(import.meta.dirname, '../../../../../.tmp/browser-recovery-preview-cache'),
  test: {
    ...currentSources.test,
    include: ['apps/desktop/test/browser-recovery-preview-ipc.test.ts']
  }
})
