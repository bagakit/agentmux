import { defineConfig, mergeConfig } from 'vitest/config'
import { resolve } from 'node:path'
import base from './hook-postcommit-observation.vitest.config.mts'

export default mergeConfig({ ...base, test: { ...base.test,
  include: ['packages/core/test/session-resumed-interruption.test.ts', 'packages/core/test/session-recovery-interruption.test.ts'],
  passWithNoTests: false, testTimeout: 20_000
} }, defineConfig({
  resolve: { alias: [{ find: '@agentmux/identity/runtime-source', replacement: resolve(import.meta.dirname, '../../identity/dist/runtime-source.js') }] }
}))
