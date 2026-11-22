import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const core = resolve(import.meta.dirname, '../../core/src')
export default defineConfig({
  resolve: { alias: [
    { find: /^@agentmux\/core$/, replacement: resolve(core, 'index.ts') },
    { find: /^@agentmux\/core\/browser-sdk$/, replacement: resolve(core, 'browser-sdk.ts') }
  ] },
  test: { include: ['packages/browser/test/browser-engine-spawn.test.ts'], passWithNoTests: false }
})
