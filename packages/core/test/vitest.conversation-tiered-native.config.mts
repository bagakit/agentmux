import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { candidateAlias } from '../../../apps/desktop/scripts/candidate-package-resolve.mjs'

const root = resolve(import.meta.dirname, '../../..')
const mutations = {
  reread: ['const cached = this.cachedRecord(start, end)', 'const cached = undefined'],
  stale: ['if (!this.snapshotLease && observedDataGeneration(this.file) !== this.delimiterGeneration)', 'if (false)'],
  unknown: ['if (!this.snapshotLease && this.delimiterGeneration === undefined) return', 'if (false) return']
} as const
const name = process.env.AGENTMUX_NATIVE_TIER_MUTATION
if (name && !Object.hasOwn(mutations, name)) throw Error('Unknown native reads mutation')
export default defineConfig({ root, resolve: { alias: [{ ...candidateAlias(root, { source: true }), find: /^@agentmux\/(?=(?:providers|conversation|core)(?:\/|$))/u }] },
  cacheDir: resolve(root, '.cache/conversation-tiered-native', name ?? 'positive'),
  plugins: [{ name: 'native-tier-source', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if (path !== 'packages/core/src/native-jsonl-history-reader.ts') return
    let loaded = source
    if (name) {
      const [before, after] = mutations[name as keyof typeof mutations]
      if (source.split(before).length !== 2) throw Error('Native reads mutation must select its single source expression')
      loaded = source.replace(before, after)
    }
    if (process.env.AGENTMUX_NATIVE_TIER_RECEIPT) {
      const hash = (text: string) => createHash('sha256').update(text).digest('hex')
      appendFileSync(process.env.AGENTMUX_NATIVE_TIER_RECEIPT, JSON.stringify({ path, mutation: name ?? null,
        original: hash(source), loaded: hash(loaded) }) + '\n')
    }
    if (loaded !== source) return { code: loaded, map: null }
  } }],
  test: { setupFiles: [resolve(root, 'vitest.setup.ts')], fileParallelism: false, maxWorkers: 1, passWithNoTests: false,
    include: ['packages/core/test/conversation-tiered-native.test.ts', 'packages/core/test/native-jsonl-history-reader.test.ts'], testTimeout: 30_000 }
})
