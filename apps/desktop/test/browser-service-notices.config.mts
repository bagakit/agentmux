import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import type { Alias } from 'vite'
import { browserSourceAliases } from '../../../packages/browser/scripts/source-build.mjs'
import base from './workbench-window-presentations.config.mts'

export default defineConfig({ ...base,
  resolve: { ...base.resolve, alias: [
    { find: /^@agentmux\/identity\/runtime-source$/, replacement: resolve(import.meta.dirname, '../../../packages/identity/dist/runtime-source.js') },
    ...Object.entries(browserSourceAliases()).map(([find, replacement]) => ({ find, replacement })),
    ...(base.resolve!.alias as Alias[])
  ] },
  test: { ...base.test, include: [
    'test/browser-operation-incremental.test.ts', 'test/browser-preview-resilience.test.tsx',
    'test/browser-presentation-registration-recovery.test.tsx', 'test/browser-presentation-selection.test.tsx',
    'test/browser-input-history-ipc.test.ts'
  ] }
})
