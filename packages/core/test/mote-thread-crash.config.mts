import { defineConfig } from 'vitest/config'
import base from './a2a-resumed-inbox.config.mts'

export default defineConfig({ ...base, test: { ...base.test, maxWorkers: 1, fileParallelism: false,
  include: ['packages/core/test/mote-thread-crash.test.ts'], testTimeout: 60_000 } })
