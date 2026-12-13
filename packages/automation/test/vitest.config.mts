import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// No Desktop, Host, Core build, filesystem state or live providers required.
const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({
  root,
  resolve: { alias: [
    { find: '@agentmux/cadence', replacement: resolve(root, 'packages/cadence/src/index.ts') },
    { find: '@agentmux/automation/runtime', replacement: resolve(root, 'packages/automation/src/runtime.ts') },
    { find: '@agentmux/automation', replacement: resolve(root, 'packages/automation/src/index.ts') }
  ] },
  test: {
    include: ['packages/automation/test/*.test.ts'],
    exclude: ['packages/automation/test/runtime-cli.test.ts'],
    maxWorkers: 1
  }
})
