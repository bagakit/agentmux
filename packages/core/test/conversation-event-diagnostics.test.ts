import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { consumeConversationWindowPage, conversationCoverageWithDiagnostics, requestRelativeConversationView,
  type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'

vi.mock('node:child_process', async importOriginal => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return { ...real, fork: (path: string | URL, args: string[], options: import('node:child_process').ForkOptions) => real.fork(
    String(path).endsWith('/dist/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../src/control-endpoint-listener-worker.ts', import.meta.url))
      : path, args, options) }
})

it('streams 101 unrelated unread targets on the original contributions and resolves only the target later read', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  const target = (index: number) => ({ ...ref, source: { kind: 'captured' as const, recordId: 'unread-original-' + index } })
  const original = (recordId: string, index: number) => ({
    id: recordId, agentSessionId: ref.agentSessionId, kind: 'assistant_message' as const, source: 'native-hook' as const,
    status: 'complete' as const, title: 'Original recorded observation', content: 'Independent original ' + index,
    createdAt: fixtureEpoch(0, 0, 1) + index, updatedAt: fixtureEpoch(0, 0, 1) + index
  })
  const observe = (index: number) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
    ...original('observation-' + index, index), ...(index === 100 ? { content: 'Original evidence 中🙂 '.repeat(2_200) } : {}),
    conversation: { observes: target(index) }
  } })
  const code = 'CONVERSATION_OBSERVED_TARGET_UNREAD'
  const reports = (snapshot: ConversationWindowSnapshot) => conversationCoverageWithDiagnostics(snapshot.coverage, snapshot.units)
    .flatMap(source => source.gaps.filter(gap => gap.code === code).map(gap => gap.record!.source.recordId)).sort()

  try {
    for (let index = 0; index < 100; index++) await observe(index)
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const input = { ...ref, limit: 100, maxBytes: 1024 * 1024 }
      const first = await settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), input)
      const opened = consumeConversationWindowPage(first)
      if (opened.kind !== 'complete') throw Error('The original first window did not complete.')
      expect(opened.snapshot.units).toHaveLength(100)
      expect(reports(opened.snapshot)).toHaveLength(100)

      async function advance(base: ConversationWindowSnapshot, maxBytes: number) {
        const changes = { ...input, maxBytes, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint }
        let cursor: string | undefined, pending: ConversationWindowAssembly | undefined, fragments = 0, reused = 0
        for (let step = 0; step < 20; step++) {
          const page = await rpc.call('agent.conversation.changes', { ...changes, ...(cursor ? { cursor } : {}) })
          expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxBytes)
          expect(page.window.id).toBe(base.window.id)
          expect(page.coverage.flatMap(source => source.gaps).some(gap => gap.code === code)).toBe(false)
          fragments += page.items.filter(entry => entry.kind === 'fragment').length
          reused += page.items.reduce((total, entry) => total + (entry.kind === 'base' ? entry.count : 0), 0)
          const result = consumeConversationWindowPage(page, pending, base)
          if (result.kind === 'complete') return { snapshot: result.snapshot, fragments, reused }
          pending = result.pending
          cursor = page.nextCursor!
        }
        throw Error('The original window did not reach a complete frame.')
      }

      await observe(100)
      const { snapshot, fragments, reused } = await advance(opened.snapshot, 24 * 1024)
      expect(fragments).toBeGreaterThan(1)
      expect(reused).toBe(100)
      expect(snapshot.units).toHaveLength(101)
      const ids = new Map(snapshot.units.flatMap(unit => unit.event.relations.flatMap(relation =>
        relation.kind === 'observes' && 'recordId' in relation.target.source
          ? [[relation.from.source.recordId, relation.target.source.recordId] as const] : [])))
      expect(ids).toEqual(new Map(Array.from({ length: 101 }, (_, index) => ['observation-' + index, target(index).source.recordId])))
      expect(reports(snapshot)).toEqual(Array.from({ length: 101 }, (_, index) => target(index).source.recordId).sort())
      const last = snapshot.units.find(unit => unit.records[0]?.original.item.id === 'observation-100')!
      expect(last.event.diagnostics).toEqual([expect.objectContaining({ recordId: last.records[0]!.id, code, record: target(100) })])

      await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: original(target(100).source.recordId, 101) })
      const next = await advance(snapshot, 24 * 1024)
      const checked = next.snapshot.units.find(unit => unit.event.id === last.event.id)!
      expect(checked.event.revision).not.toBe(last.event.revision)
      expect(checked.event.diagnostics).toBeUndefined()
      expect(checked.records).toEqual(last.records)
      expect(next.reused).toBe(100)
      expect(reports(next.snapshot)).toEqual(Array.from({ length: 100 }, (_, index) => target(index).source.recordId).sort())
    } finally { await rpc.dispose() }
  } finally { await server.stop(); await f.close() }
}, 15_000)
