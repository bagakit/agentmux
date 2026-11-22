import { defineConfig } from 'vitest/config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import base from './vitest.unified-publication.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const provider = 'packages/providers/dist/codex/saved-history.js'
const mutants = {
  'drop-final-speech': [provider, "if (savedFinal)\n                kind = 'assistant-message';", 'void savedFinal;'],
  'advance-past-pending': [provider, "if (frame === 'waiting' && !('through' in context))\n                    return undefined;", "if (frame === 'waiting' && !('through' in context))\n                    return null;"],
  'drop-sealed-writer-end': ['packages/core/dist/native-source-snapshot.js', '...(writerEnded ? { writerEnded: true } : {})', '...(void writerEnded, {})']
} as const
const mutation = process.env.AMUX_NATIVE_FINAL_MUTATION as keyof typeof mutants | undefined
if (mutation && !Object.hasOwn(mutants, mutation)) throw new Error('Unknown native final mutation.')
export default defineConfig({ ...base, plugins: [...(base.plugins ?? []), {
  name: 'codex-final-original-representation-mutation', enforce: 'pre', load(id) {
    if (!mutation) return
    const [path, anchor, replace] = mutants[mutation]
    const compiled = resolve(root, path)
    if (id.split('?')[0] !== compiled) return
    const source = readFileSync(compiled, 'utf8')
    if (source.split(anchor).length !== 2) throw new Error('The loaded source no longer matches the declared mutant.')
    return source.replace(anchor, replace)
  }
}], test: { ...base.test, testTimeout: 30_000, include: ['packages/connectors/test/codex-final-speech.test.ts'] } })
