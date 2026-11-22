// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { AgentMuxClient, AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import {
  consumeConversationWindowPage, requestRelativeConversationView, type ConversationTimelineReadInput,
  type ConversationWindowAssembly, type ConversationWindowSnapshot
} from '@agentmux/core/conversation'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { renderClientUiMarkup } from './helpers/client-ui-render'

it('keeps the common original message order in frozen Earlier and Newer windows through public reads and the shared DOM', async () => {
  // Physical source sequences are monotone. Their clocks can move backwards independently.
  const indices = Array.from({ length: 800 }, (_, index) => index)
  const native = indices.map(index => ({
    type: 'user', uuid: 'native-' + index, sessionId: 'native-main',
    timestamp: new Date(fixtureEpoch(1, 0, index * 1000 + (index % 7 === 0 ? 200000 : -40000))).toISOString(),
    message: { role: 'user', content: 'Native original ' + index }
  }))
  const fixture = await nativeHistoryFixture('claude', jsonl(native))
  const store = new AgentMuxMemoryAgentSessionStore()
  const client = fixture.createClient(() => new AgentMuxClient({ store }))
  try {
    await store.compareAndSwap(null, fixture.session)
    const ref = { hostId: 'local', agentSessionId: fixture.session.agentSessionId }
    for (const index of indices) {
      const at = fixtureEpoch(1, 0, index * 1000 + (index % 11 === 0 ? -90000 : 20000))
      await store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId,
        item: { id: 'captured-' + index, agentSessionId: ref.agentSessionId, kind: 'user_message',
          source: 'user', status: 'complete', title: 'Captured', content: 'Captured original ' + index, createdAt: at, updatedAt: at } })
    }

    async function read(selection: Pick<ConversationTimelineReadInput, 'view' | 'cursor'>, base?: ConversationWindowSnapshot) {
      const input = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
      let page = await client.readAgentConversation({ ...input, ...selection })
      let pending: ConversationWindowAssembly | undefined
      if (base) expect(page.update).toEqual({ kind: 'relative', base: { id: base.window.id, revision: base.window.revision } })
      for (;;) {
        const result = consumeConversationWindowPage(page, pending, base)
        if (result.kind === 'complete') return result.snapshot
        pending = result.pending
        expect(page.nextCursor).toBeTruthy()
        page = await client.readAgentConversation({ ...input, cursor: page.nextCursor! })
      }
    }

    function displayed(snapshot: ConversationWindowSnapshot) {
      const frame = projectConversationWindow(snapshot)
      const markup = renderClientUiMarkup(<ConversationView executionHostId={ref.hostId} sessionId={ref.agentSessionId}
        page={frame.historyPage} timeline={frame.captured} records={frame.records} originalRecords={frame.originalRecords} />)
      const doc = new DOMParser().parseFromString(markup, 'text/html')
      const bodies = [...doc.querySelectorAll('.log-turn__body')].map(node => node.textContent!.trim())
      expect(bodies).toEqual(frame.records.map(record => record.content))
      return bodies
    }

    let frame = await read({})
    const frozen = frame.window.checkpoint
    while (frame.window.navigation.older) frame = await read({ cursor: requestRelativeConversationView(frame.window.navigation.older) }, frame)
    // Returning through successive newer pages leaves a large mixed overlap between two genuinely different windows.
    expect(frame.window.navigation.newer).toBeTruthy()
    frame = await read({ cursor: requestRelativeConversationView(frame.window.navigation.newer!) }, frame)
    const prior = displayed(frame)
    expect(frame.window.navigation.newer).toBeTruthy()
    const next = await read({ cursor: requestRelativeConversationView(frame.window.navigation.newer!) }, frame)
    expect(next.window.id).toBe(frame.window.id)
    expect(next.window.checkpoint).toEqual(frozen)
    expect(next.window.revision).toBeGreaterThan(frame.window.revision)
    const full = await read({ view: next.window.view! })
    expect(full.units.map(unit => unit.event.id)).toEqual(next.units.map(unit => unit.event.id))
    const after = displayed(next)
    const priorSet = new Set(prior), afterSet = new Set(after)
    const overlap = prior.filter(body => afterSet.has(body))
    expect(overlap.length).toBeGreaterThan(800)
    expect(overlap.some(body => body.startsWith('Native original'))).toBe(true)
    expect(overlap.some(body => body.startsWith('Captured original'))).toBe(true)
    expect(after.filter(body => priorSet.has(body))).toEqual(overlap)
  } finally {
    try { await client.dispose() } finally { await fixture.close() }
  }
}, 90000)
