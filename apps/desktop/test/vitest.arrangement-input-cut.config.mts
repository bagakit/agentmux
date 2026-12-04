import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import { transformArrangement } from '../../../packages/core/test/helpers/arrangement-input-cut.mjs'
import isolation from '../scripts/fixtures/agent-schedules/vitest.config.mjs'
import base from '../scripts/fixtures/mote-navigation-footer/vitest.owning.config.mts'

export default defineConfig({
  ...base,
  resolve: { alias: [
    { find: '@agentmux/identity/runtime-source', replacement: fileURLToPath(new URL('../../../packages/identity/dist/runtime-source.js', import.meta.url)) },
    ...base.resolve!.alias as any[]
  ] },
  plugins: [{ name: 'arrangement-loaded-source', enforce: 'pre', transform: transformArrangement }],
  test: {
    ...base.test, setupFiles: [...base.test!.setupFiles as string[], ...isolation.test.setupFiles],
    include: ['test/arrangement-input-cut.test.tsx', 'test/arrangement-ipc-input-cut.test.ts'],
    maxWorkers: 1, passWithNoTests: false, testTimeout: 20_000
  }
})
