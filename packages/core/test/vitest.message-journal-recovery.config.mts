import { defineConfig } from 'vitest/config'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const mutations: Record<string, [string, string, string]> = {
  'write-inline-stack': ['packages/core/src/agent-global-message-queue.ts', 'encodeAppendedWaitingControl(this.db, record)', 'JSON.stringify(record)'],
  'skip-stack-read': ['packages/core/src/agent-message-journal-wait-stacks.ts', 'const stack = readOriginalStack(db, record, source, depth)', 'const stack = undefined'],
}
export default defineConfig({
  cacheDir: resolve(import.meta.dirname, '../../../.local/cache/message-journal-recovery-vite'),
  plugins: [{ name: 'message-journal-source-binding', enforce: 'pre', load(id) {
    const path = id.split('?')[0]!, output = process.env.AGENTMUX_RECEIPT_SOURCE_LOADS
    if (!output || !path.includes('/packages/core/src/') || !path.endsWith('.ts')) return null
    const overlay = relative(root, path) === process.env.AGENTMUX_TEST_JOURNAL_TARGET && process.env.AGENTMUX_TEST_JOURNAL_SOURCE
    const changed = overlay ? readFileSync(overlay, 'utf8') : null
    appendFileSync(output, JSON.stringify({ path: resolve(path), sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
      ...(changed ? { mutation: createHash('sha256').update(changed).digest('hex') } : {}) }) + '\n', { mode: 0o600 })
    return changed
  }, transform(code, id) {
    const name = process.env.AGENTMUX_TEST_JOURNAL_PAYLOAD_MUTATION, mutation = name && mutations[name]
    if (name && !mutation) throw Error('Unknown message journal payload mutation')
    if (mutation && relative(root, id.split('?')[0]!) === mutation[0]) {
      if (code.split(mutation[1]).length !== 2) throw Error('Message journal payload mutation anchor must be unique')
      return { code: code.replace(mutation[1], mutation[2]), map: null }
    }
  } }],
  test: { include: ['packages/core/test/message-journal-namespace.test.ts','packages/core/test/message-journal-recovery.test.ts', 'packages/core/test/agent-global-message-queue.test.ts',
    'packages/core/test/message-journal-payload.test.ts'],
    maxWorkers: 1, fileParallelism: false, passWithNoTests: false, testTimeout: 20_000 }
})
