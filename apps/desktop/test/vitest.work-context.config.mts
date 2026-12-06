import { resolve } from 'node:path'
import base from './vitest.mote-context.config.mts'

export default {
  ...base,
  cacheDir: resolve(import.meta.dirname, '../../../.tmp/work-context-vitest'),
  test: {
    ...base.test,
    include: ['apps/desktop/test/work-context.test.tsx'],
    passWithNoTests: false,
    testTimeout: 15000
  }
}
