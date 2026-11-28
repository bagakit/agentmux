import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { defineConfig } from 'vitest/config'
import original from '../../../vitest.config'

const root = resolve(import.meta.dirname, '../../..')
const target = 'packages/providers/src/codex/saved-history.ts'
const physicalSource = 'packages/core/src/native-history-source.ts'
const mutations: Record<string, [string, string]> = {
  'drop-time': ['{ startedAt: timestamp }', '{ timestamp }'],
  'drop-message-turn': [' : directTurnId ?? messageTurnId', ' : directTurnId'],
  'promote-model-context-copy': ['paginated && await retainedModelContext(reader, entry, nativeSessionId)', 'false'],
  'ignore-turn-conflict': ['directTurnId && messageTurnId && directTurnId !== messageTurnId', 'false'],
  'assemble-compaction-arrays': ['NativeJsonlHistoryReader.open({ ...context, recordProjection })', 'NativeJsonlHistoryReader.open(context)'],
  'collect-oversized-page': ['body => reader.acceptHistoryItem(body, { changesCursor, replayCursor })', '() => true'],
  'count-optional-details-as-body': ['if (!admit(body)) return false', 'if (!admit(item)) return false'],
  'reserve-unused-page-bytes': ['reader.acceptHistoryItem(body, { changesCursor, replayCursor })', 'reader.acceptHistoryItem(body)'],
  'freeze-before-complete-tail': ['let entry = await reader.readPrevious()\n      const changesCursor = await reader.historyChangesCursor(), replayCursor = await reader.historyReplayCursor()',
    'const changesCursor = await reader.historyChangesCursor(), replayCursor = await reader.historyReplayCursor()\n      let entry = await reader.readPrevious()']
}
const sourceMutations: Record<string, [string, string]> = {
  'reopen-content-blocks': ['yield await readExactNativeBytes(file, range, offset, Math.min(64 * 1024, size - offset), signal)',
    'yield await nativeRangeBytes(range, offset, Math.min(64 * 1024, size - offset), signal)'],
  'skip-open-stream-path': ['const current = await file.stat(), named = await stat(range.path)',
    'const current = await file.stat(), named = current']
}
export default defineConfig({ ...original, root,
  resolve: { ...original.resolve, alias: [
    { find: '@agentmux/providers/codex/saved-history', replacement: resolve(root, 'packages/providers/src/codex/saved-history.ts') },
    ...(Array.isArray(original.resolve?.alias) ? original.resolve.alias : [])
  ] }, plugins: [...(original.plugins ?? []), {
  name: 'saved-metadata-original-source', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if ((!path.startsWith('packages/core/src/') && path !== target) || !path.endsWith('.ts')) return
    let code = source
    const mutation = process.env.SAVED_METADATA_MUTATION
    if (mutation) {
      const physicalEdit = sourceMutations[mutation]
      const edit = physicalEdit ?? mutations[mutation]; assert.ok(edit, 'Known semantic mutation')
      if (path === (physicalEdit ? physicalSource : target)) {
        assert.equal(source.split(edit[0]).length, 2, 'Unique original implementation anchor')
        code = source.replace(edit[0], edit[1])
      }
    }
    const output = process.env.SAVED_METADATA_LOADED
    if (output) appendFileSync(output, JSON.stringify({ path, sourceSHA256: createHash('sha256').update(source).digest('hex'),
      loadedSHA256: createHash('sha256').update(code).digest('hex'), transformed: source !== code, mutation }) + '\n')
    if (source !== code) return { code, map: null }
  }
}], test: { ...original.test, globalSetup: [], include: [
  'packages/core/test/codex-saved-history-metadata.test.ts',
  'packages/core/test/native-history-source-integrity.test.ts',
  ...(process.env.SAVED_METADATA_ADJACENT === '1' ? ['packages/core/test/codex-saved-question-request.test.ts'] : [])
],
  passWithNoTests: false, fileParallelism: false, maxWorkers: 1 }
})
