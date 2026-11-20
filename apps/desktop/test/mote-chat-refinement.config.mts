import { defineConfig } from 'vitest/config'
import base from './mote-discussion-threads.config.mts'

export default defineConfig({ ...base, test: { ...base.test,
  include: ['apps/desktop/test/mote-discussion-threads.test.tsx', 'apps/desktop/test/mote-threads-source.test.tsx'],
  passWithNoTests: false
} })
