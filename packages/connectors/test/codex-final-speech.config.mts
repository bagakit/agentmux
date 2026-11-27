import { defineConfig } from 'vitest/config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import base from './vitest.unified-publication.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const provider = 'packages/providers/dist/codex/saved-history.js'
const mutants = {
  'drop-final-speech': [provider, "return await reader.atClosedWriterEnd() ? finish() : 'waiting';", "return await reader.atClosedWriterEnd() ? undefined : 'waiting';"],
  'advance-past-pending': [provider, "if (projection.pending && !('through' in context))\n                    return undefined;", "if (projection.pending && !('through' in context))\n                    return null;"],
  'drop-paginated-final': [provider, 'const canonical = paginated ? completedFinal(record, nativeSessionId) : undefined;', 'const canonical = undefined;'],
  'drop-legacy-part': [provider, 'body.push(part);', 'void part;'],
  'split-at-empty-legacy-part': [provider, 'isNativeText(payload.message) &&', 'isNativeText(payload.message) && payload.message.length > 0 &&'],
  'read-unrelated-predecessor': [provider, 'structuredFinal(next.value, following) && sameResponse(following)', 'false'],
  'borrow-previous-run': ['packages/core/dist/native-jsonl-history-reader.js', 'return await this.context.confirmNativeWriterEnded();', 'return true;'],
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
