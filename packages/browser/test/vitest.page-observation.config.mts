import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { browserSourceAliases } from '../scripts/source-build.mjs'

const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({
  root,
  resolve: { alias: {
    ...browserSourceAliases(),
    '@agentmux/core/browser-page-capability': resolve(root, 'packages/core/src/browser-page-capability.ts')
  } },
  cacheDir: resolve(root, '.tmp/browser-page-observation-vitest'),
  test: {
    include: [
      'packages/browser/test/browser-{snapshot-changes,ref-ledger-recovery,observation-lifecycle,snapshot-after,observation-evidence,page-waits,program-owner}.test.ts',
      'packages/browser-mcp/test/discovery.test.ts',
      'apps/desktop/test/browser-{page-dispatch,snapshot-engine,scoped-snapshot,frame-snapshot,ref-ledger,script-runner,drive-doc-consistency}.test.ts'
    ],
    fileParallelism: false,
    passWithNoTests: false,
    testTimeout: 30000
  }
})
