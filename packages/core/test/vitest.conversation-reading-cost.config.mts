import original from './vitest.conversation-resilience.config.mts'
import { conversationSourceAliases } from '../../../vitest.config.ts'
import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({ ...original, cacheDir: '.cache/conversation-reading-cost', resolve: { alias: { ...conversationSourceAliases, '@agentmux/core/conversation': resolve(root, 'packages/core/src/conversation.ts') } }, plugins: [...original.plugins ?? [], {
  name: 'actual-conversation-work-counters', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if (!['packages/core/src/conversation.ts', 'packages/core/src/session-user-messages.ts', 'packages/core/src/conversation-outline.ts', 'packages/core/src/conversation-reader.ts', 'packages/core/src/conversation-changes.ts', 'packages/core/src/native-jsonl-history-reader.ts', 'packages/conversation/src/conversation-stream.ts'].includes(path)) return
    let code = source
    const counter = (field: string) => `const probe = Reflect.get(globalThis, '__amuxConversationCost'); if (probe) probe.${field}++;`
    if (path.endsWith('/conversation.ts')) {
      const target = 'const original = record.original, item = original.item'
      if (code.split(target).length !== 2) throw Error('Missing unique reading record adapter')
      code = code.replace(target, counter('adaptations') + '\n    ' + target)
    }
    if (path.endsWith('/session-user-messages.ts')) {
      for (const target of ['const content = sessionUserMessageText(item.contentParts, item.questionAnswers)', 'const questionAnswers = readCapturedHumanQuestionReply(item)?.answers']) {
        if (code.split(target).length !== 2) throw Error('Missing unique source input body projection')
        code = code.replace(target, counter('inputBodies') + '\n      ' + target)
      }
    }
    if (path.endsWith('conversation-reader.ts')) {
      const target = '): HistoryNavigation {'
      if (source.split(target).length !== 2) throw Error('Missing unique actual navigation owner')
      code = source.replace(target, target + '\n  ' + counter('navigationCalls'))
      const signing = "return body + '.' + createHmac('sha256', key).update(body)"
      if (code.split(signing).length !== 2) throw Error('Missing unique signed reader cursor owner')
      code = code.replace(signing, 'if (value.group) { ' + counter('groupSignatures') + ' }\n  ' + signing)
      const size = 'Buffer.byteLength(JSON.stringify(entry))'
      if (code.split(size).length !== 2) throw Error('Missing unique wire entry measurement')
      code = code.replace(size, 'measureWireEntry(entry)') +
        '\nfunction measureWireEntry(entry: ConversationUnitEntry) { ' + counter('wireMeasurements') + ' return ' + size + ' }'
      const body = 'const size = Buffer.byteLength(JSON.stringify(body))'
      if (code.split(body).length !== 2) throw Error('Missing unique original body measurement')
      code = code.replace(body, counter('bodyMeasurements') + '\n  ' + body)
    }
    if (path.endsWith('conversation-stream.ts')) {
      const target = 'export function conversationRevision(value: unknown): string {'
      if (source.split(target).length !== 2) throw Error('Missing unique actual revision owner')
      code = source.replace(target, target + '\n  ' + counter('revisionCalls'))
      const body = 'const body = [primary, ...group.filter(record => record !== primary)]'
      if (code.split(body).length !== 2) throw Error('Missing unique event materialization')
      code = code.replace(body, counter('eventBodies') + '\n    ' + body)
    }
    if (path.endsWith('conversation-changes.ts')) {
      const group = 'const size = retained ?? bytes(entry)'
      if (code.split(group).length !== 2) throw Error('Missing unique consumer group measurement')
      code = code.replace(group, 'const size = retained ?? observedGroupBytes(entry)') +
        '\nfunction observedGroupBytes(entry: ConversationGroupEntry) { ' + counter('groupMeasurements') + ' return bytes(entry) }'
      const target = 'const size = bytes(unit)'
      if (code.split(target).length !== 2) throw Error('Missing unique consumer unit measurement')
      code = code.replace(target, 'const size = observedAssemblyBytes(unit)') +
        '\nfunction observedAssemblyBytes(unit: ConversationUnit) { ' + counter('assemblyMeasurements') + ' return bytes(unit) }'
    }
    if (path.endsWith('native-jsonl-history-reader.ts')) {
      const target = 'const { bytesRead } = await file.read(data, 0, length, position)'
      if (code.split(target).length !== 2) throw Error('Missing unique physical native read')
      code = code.replace(target, target + "\n  const probe = Reflect.get(globalThis, '__amuxConversationCost'); if (probe) probe.nativeBytes += bytesRead;")
    }
    const mutation = process.env.AGENTMUX_READING_COST_MUTATION
    const edits: Record<string, [string,string,string]> = {
      'readapt-retained-records': ['packages/core/src/conversation.ts', 'const cached = accepted && windowContributions.get(unit)', 'const cached = false'],
      'reproject-retained-users': ['packages/core/src/conversation.ts', 'const fresh = units.flatMap((unit, index) => readings[index] ? [] : unit.records.filter(isCompleteConversationRecord))', 'const fresh = records'],
      'share-sdk-window': ['packages/core/src/conversation.ts', 'const accepted = acceptedSnapshots.has(snapshot)', 'const accepted = true'],
      'rebind-outline-span': ['packages/core/src/conversation-outline.ts', 'span = known', 'span = { ...known, checkpoint, coverage, order }'],
      'reuse-revised-outline-group': ['packages/core/src/conversation-outline.ts', 'known.members[members.length - 1 - i] === unit', 'known.members[members.length - 1 - i].event.id === unit.event.id'],
      'reuse-outline-cut': ['packages/core/src/conversation-reader.ts', 'conversationRevision([frontier, snapshot.revision])', 'conversationRevision(frontier)'],
      'ignore-outline-coverage': ['packages/core/src/conversation-reader.ts', 'retainsLiveCoverage(previous.coverage, snapshot.coverage)', 'true'],
      'skip-outline-token': ['packages/core/src/conversation-reader.ts', 'span.entry.group.read === input.cursor', 'true'],
      'resign-outline-groups': ['packages/core/src/conversation-reader.ts', 'const reuseGroups = !!previous?.outline', 'const reuseGroups = false && !!previous?.outline'],
      'remeasure-outline-groups': ['packages/core/src/conversation-changes.ts', 'const size = retained ?? observedGroupBytes(entry)', 'const size = observedGroupBytes(entry)'],
      'repeat-navigation': [
        'packages/core/src/conversation-reader.ts', 'const navigation = snapshot.navigation',
        `const navigation = historyNavigation(snapshot.rows, snapshot.history, snapshot.checkpoint, snapshot.coverage,
          { older: { ...snapshot.navigation.evicted.older }, newer: { ...snapshot.navigation.evicted.newer } })`
      ],
      'restore-unused-locators': ['packages/core/src/conversation-reader.ts', 'const batch: Batch = { ...loaded.batch, index: 0, offset: 0 }', "const batch: Batch = { ...loaded.batch, records: loaded.rows.map(r => ({ id: r.id, reference: r.reference!, revision: r.revision, order: r.order, source: r.original.kind })), index: 0, offset: 0 }"],
      'repeat-unchanged-body': ['packages/core/src/conversation-reader.ts', 'if (relativeView && state.viewRevision === view.revision', 'if (false && relativeView && state.viewRevision === view.revision'],
      'remeasure-retained-bodies': ['packages/core/src/conversation-reader.ts', 'if (retained !== undefined) return retained', 'if (false && retained !== undefined) return retained'],
      'rehash-retained-events': ['packages/conversation/src/conversation-stream.ts', 'if (retained && group.length === retained.records.length', 'if (false && retained && group.length === retained.records.length'],
      'remeasure-warm-whole-entries': ['packages/core/src/conversation-reader.ts', "entry.kind === 'item' ? WHOLE_ENTRY_OVERHEAD", "false && entry.kind === 'item' ? WHOLE_ENTRY_OVERHEAD"],
      'replace-relative-window': ['packages/core/src/conversation-reader.ts', 'if (relative) snapshot.relative = relative', 'void relative'],
      'misstate-relative-base': ['packages/core/src/conversation-reader.ts', 'base: { id: viewId, revision: previous.revision }', "base: { id: viewId + '-wrong', revision: previous.revision }"],
      'drop-relative-continuation': ['packages/core/src/conversation-reader.ts', "const wireCursor = (cursor: Cursor) => ranges && mode === 'inspect'", "const wireCursor = (cursor: Cursor) => false && ranges && mode === 'inspect'"],
      'remeasure-reused-wire-units': ['packages/core/src/conversation-changes.ts', 'append(unit, unitSizes.get(unit)!)', 'append(unit, observedAssemblyBytes(unit))']
    }
    const selected = mutation === 'legacy-all' ? [edits['repeat-navigation']!, edits['restore-unused-locators']!] :
      mutation === 'pin-unchanged-receipt' ? [
        ['packages/core/src/conversation-reader.ts', 'const key = randomBytes(32)', 'const receipts = new Map<string, ConversationChangesPage>(); const key = randomBytes(32)'],
        ['packages/core/src/conversation-reader.ts', 'if (!state.snapshotId) {', 'if (!state.snapshotId) { const cachedReceipt = relativeView && receipts.get(relativeView); if (cachedReceipt) return cachedReceipt;'],
        ['packages/core/src/conversation-reader.ts', 'return unchanged(prior.frame, prior.id, live?.pendingOnly)', 'const receipt = unchanged(prior.frame, prior.id, live?.pendingOnly); receipts.set(relativeView, receipt); return receipt']
      ] : mutation && edits[mutation] ? [edits[mutation]!] : []
    if (mutation && !selected.length) throw Error('Unknown work counter mutation')
    let changed = false
    for (const edit of selected) if (path === edit[0]) { if (code.split(edit[1]).length !== 2) throw Error('Missing unique work counter mutation'); code = code.replace(edit[1],edit[2]); changed = true }
    const sha = (value:string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_READING_COST_LOADED) appendFileSync(process.env.AGENTMUX_READING_COST_LOADED, JSON.stringify({ path, originalSHA256: sha(source), sha256: sha(code), counters: path.endsWith('conversation-reader.ts') || path.endsWith('conversation-stream.ts'), mutation: changed ? mutation : null }) + '\n')
    return code === source ? undefined : code
  }
}], test: { ...original.test, include: ['packages/core/test/conversation-reading-cost.test.ts'], passWithNoTests: false, fileParallelism: false, testTimeout: 60000 } })
