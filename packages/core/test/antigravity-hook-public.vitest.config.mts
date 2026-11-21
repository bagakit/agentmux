import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config.ts'

export default defineConfig({
  ...base,
  root: fileURLToPath(new URL('../../../', import.meta.url)),
  test: {
    ...base.test,
    include: ['packages/core/test/providers/antigravity-hook-public.test.ts'],
    passWithNoTests: false,
    fileParallelism: false
  }
})
