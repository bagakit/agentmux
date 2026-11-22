import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import original, { conversationSourceAliases } from '../../../vitest.config.ts'
const root = resolve(import.meta.dirname, '../../..')
const changes: Record<string, [string, string, string]> = {
  'invert-tail-clock': ['packages/conversation/src/conversation-stream.ts', 'at > bt', 'at < bt'],
  'inline-derived-gaps-in-source-receipt': ['packages/core/src/conversation-reader.ts',
    'coverage: timeline.coverage as ConversationSourceCoverage[]',
    "coverage: timeline.coverage.map(source => source.source.kind === 'captured' && units.flatMap(unit => unit.event.diagnostics ?? []).length > 100 ? { ...source, gaps: [...source.gaps, ...units.flatMap(unit => (unit.event.diagnostics ?? []).map(({ recordId: _recordId, ...gap }) => gap))] } : source)"],
  'accept-future-captured-cut': ['packages/core/src/conversation-reader.ts', 'cut.sequence > stream.sequence || ', ''],
  'repeat-captured-changes-probe': ['packages/core/src/conversation-reader.ts', '        const page = await port.captured({ epoch: cut.epoch, afterSequence: cut.sequence, limit,',
    '        await port.captured({ limit: 1 })\n        const page = await port.captured({ epoch: cut.epoch, afterSequence: cut.sequence, limit,'],
  'accept-different-captured-upper': ['packages/core/src/conversation-reader.ts', ' || (throughSequence !== undefined && stream.sequence !== throughSequence)', ''],
  'advance-before-complete-unit': ['packages/core/src/conversation-reader.ts', 'frontier: complete ? snapshot.checkpoint : { ...state.checkpoint!, scope: snapshot.checkpoint.scope }', 'frontier: snapshot.checkpoint'],
  'drop-accepted-window-contributions': ['packages/core/src/conversation-reader.ts', 'let indexed: Map<string, ConversationSourceRecord> | undefined', 'view.rows = []; let indexed: Map<string, ConversationSourceRecord> | undefined'],
  'trust-foreign-window-checkpoint': ['packages/core/src/conversation-changes.ts', 'checkpoint.sourceHostId !== source.hostId || !same(checkpoint.frontier.scope, accepted)', '!same(checkpoint.frontier.scope, accepted)'],
  'repeat-window-original': ['packages/core/src/conversation-changes.ts', 'eventIds.has(unit.event.id) || unit.records.some(record => recordIds.has(record.id))', 'false'],
  'evict-watched-window': ['packages/core/src/conversation-reader.ts', 'this.views.set(view.id, view); return view', 'this.views.set(view.id, view); if (this.views.size > 16) this.views.delete(this.views.keys().next().value!); return view'],
  'retain-pre-history-cut': ['packages/core/src/conversation-reader.ts', 'const page = await port.nativePage(state.position.native, limit)',
    'const prior = state.position.native === undefined ? await port.nativeCheckpoint() : undefined; const physical = await port.nativePage(state.position.native, limit); const page = prior ? { ...physical, changesCursor: prior.cursor } : physical'],
  'trust-route-cursor-fields': ['packages/core/src/conversation-reader.ts', 'if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error()', 'if (actual.length !== expected.length) throw Error()'],
  'trust-unrelated-relation': ['packages/core/src/conversation-changes.ts', 'if (!local && !byId.has(conversationRecordId(to)) || local &&', 'if (local &&'],
  'trust-coalesce-claim': ['packages/core/src/conversation-changes.ts', '!same(e.coalesces, expectedCoalesces.length ? expectedCoalesces : undefined)', 'false'],
  'trust-event-anchor': ['packages/core/src/conversation-changes.ts', "if (records.some(record => record.id !== id && anchors.get(record.id) !== id))", 'if (false)'],
  'omit-local-answer-relations': ['packages/conversation/src/conversation-stream.ts', 'relations.push(...conversationRecordRelations(record))', "if (!record.original.item.questionAnswers) relations.push(...conversationRecordRelations(record))"],
  'trust-local-relation-set': ['packages/core/src/conversation-changes.ts', "if (!same(relations.filter(relation => relation.kind === 'answers' || relation.kind === 'observes'), records.flatMap(record => conversationRecordRelations(record))))", 'if (false)'],
  'import-foreign-host-answer': ['packages/core/src/conversation-questions.ts', 'context?.sourceHostId === page.sourceHostId && context.agentSessionId', 'context?.agentSessionId'],
  'trust-invocation-claim': ['packages/core/src/conversation-changes.ts', "if (!same(relations.filter(relation => relation.kind === 'invocation-member'), records.flatMap(record => conversationInvocationMembers(record))))", 'if (false)'],
  'trust-event-role': ['packages/core/src/conversation-changes.ts', 'e.role !== conversationRecordRole(primary) || ', ''],
  'cross-session-watch': ['packages/core/src/client-event-publisher.ts', 'this.conversationSourceListeners.get(sourceSession) ?? []', 'new Map([...this.conversationSourceListeners.values()].flatMap(listeners => [...listeners]))'],
  'forge-source-host-receipt': ['packages/core/src/client.ts', 'return { ...await this.store.loadTimeline(agentSessionId), sourceHostId: descriptor.hostId }', "return { ...await this.store.loadTimeline(agentSessionId), sourceHostId: 'local' }"],
  'drop-source-retry-position': ['packages/core/src/conversation-reader.ts', "coverage[coverage.findIndex(c => c.source.kind === 'native')] = failure;", "failure.gaps = failure.gaps.map(({ continuation: _missing, ...gap }) => gap); coverage[coverage.findIndex(c => c.source.kind === 'native')] = failure;"]
}
export default defineConfig({ ...original, root, resolve: { alias: { ...original.resolve.alias, ...conversationSourceAliases } }, cacheDir: resolve(root, '.cache/conversation-unified', process.env.AGENTMUX_UNIFIED_MUTATION ?? 'baseline'),
  plugins: [{ name: 'unified-conversation-actual-loaded', enforce: 'pre', transform(code, id) {
    const path = relative(root, id.split('?')[0]!); if (!/^packages\/(core|conversation)\/src\//u.test(path) || !/\.ts$/u.test(path)) return
    const before = code, mutation = process.env.AGENTMUX_UNIFIED_MUTATION
    if (mutation) {
      const change = changes[mutation]; if (!change) throw new Error('Unknown unified conversation mutation: ' + mutation)
      if (path === change[0]) {
        if (code.split(change[1]).length !== 2) throw new Error('Missing unique unified mutation anchor: ' + mutation)
        code = code.replace(change[1], change[2])
      }
    }
    const sha = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_UNIFIED_LOADED) appendFileSync(process.env.AGENTMUX_UNIFIED_LOADED, JSON.stringify({ path, originalSHA256: sha(before), sha256: sha(code), ...(before !== code ? { mutation } : {}) }) + '\n')
    if (before !== code) return { code, map: null }
  } }], test: { ...original.test, globalSetup: [], include: process.env.AGENTMUX_UNIFIED_ADJACENT === '1' ? [
    'packages/core/test/conversation-timeline.test.ts', 'packages/core/test/client-event-publisher.test.ts',
    'packages/connectors/test/room-binding.test.ts', 'packages/connectors/test/durable-publication.test.ts', 'packages/connectors/test/publication-worker-consumer.test.ts'
  ] : ['packages/core/test/conversation-unified-public.test.ts', 'packages/core/test/conversation-event-diagnostics.test.ts',
    ...(process.env.AGENTMUX_UNIFIED_QUESTION_READING === '1' ? ['packages/core/test/conversation-question-reference.test.ts'] : []),
    ...(process.env.AGENTMUX_UNIFIED_COMPILED === '1' ? ['packages/core/test/conversation-catch-up.test.ts', 'packages/core/test/conversation-facade.test.ts', 'packages/core/test/conversation-resource-anchor.test.ts'] : [])],
    passWithNoTests: false, fileParallelism: false } })
