import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'
import { relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({ ...base,
  cacheDir: resolve(root, '.tmp/workbench-close-cache'),
  plugins: [...base.plugins ?? [], { name: 'native-workbench-close-consumer', enforce: 'pre', transform(source, id) {
    const file = relative(root, id.split('?')[0]!)
    const mutant = process.env.AGENTMUX_AGENT_OPERATION_MUTANT
    if (file === 'apps/desktop/src/renderer/src/hooks/useSourceWorkbenchClose.tsx' && mutant === 'modal-waits-for-source-close') {
      const before = '    if (value.background && apply) {'
      assert.equal(source.split(before).length - 1, 1, 'The real Source close submit path has one mutation anchor')
      const code = source.replace(before, '    if (false && value.background && apply) {')
      const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
      if (process.env.AGENTMUX_AGENT_OPERATION_LOADED) appendFileSync(process.env.AGENTMUX_AGENT_OPERATION_LOADED,
        JSON.stringify({ mutant, file, source: hash(source), loaded: hash(code) }) + '\n')
      process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
      return { code, map: null }
    }
    // Select the shipping persistence consumers. Only the IPC adapter remains
    // the private test port; the Store and both original durable owners are real.
    if (['apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/lib/desktop-user-state.ts',
      'apps/desktop/src/renderer/src/lib/launcher-state.ts'].includes(file)) return { code: source.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false'), map: null }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/workbench-close-cli.test.ts'], testTimeout: 30_000, passWithNoTests: false }
})
