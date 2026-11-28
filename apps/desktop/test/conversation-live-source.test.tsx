// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { appendFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useConversationView, type ConversationViewClient } from '@agentmux/client-ui/use-conversation-view'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session.js'
import { waitForConversation } from './helpers/wait-for-conversation'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import type { ConversationObservation } from '@agentmux/core/conversation'
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const row = (uuid: string) => ({ type: 'user', uuid, sessionId: 'native-main', message: { role: 'user', content: uuid } })

it('the shared live reader delivers a captured update while the observed native read is still pending', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('initial-native')]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const captured = (id: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
    id, agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content: id,
    createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
  await captured('initial-captured')
  const opening = await f.client.conversationCheckpoint(ref)
  const startup = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const provider = f.client.providers.get('claude'), native = provider.readConversationChanges!.bind(provider)
  let notify: ((event: ConversationObservation) => void) | undefined
  let view: ReturnType<typeof useConversationView> | undefined
  const adapter: ConversationViewClient = {
    readAgentConversation: f.client.readAgentConversation.bind(f.client),
    readConversationChanges: f.client.readConversationChanges.bind(f.client),
    releaseConversationView: f.client.releaseConversationView.bind(f.client),
    observeConversation: async (request, listener, options) => {
      // Let the real opening join. After both initial records arrive, the test supplies the two live invalidations in order.
      const handle = await f.client.observeConversation(request, event => { if (!notify) listener(event) }, options)
      if (request.view && handle.scope.sources.some(source => source.kind === 'captured' && source.epoch)) {
        notify = listener
        startup.resolve()
      }
      return handle
    }
  }
  const target = document.createElement('div'), root = createRoot(target)
  document.body.append(target)
  const Probe = () => {
    view = useConversationView(adapter, ref, true)
    return createElement('pre', {}, view.snapshot?.units.flatMap(unit => unit.records.map(record => record.original.item.id)).join(' '))
  }
  try {
    await act(async () => root.render(createElement(Probe)))
    await act(async () => startup.promise)
    await waitForConversation(() => {
      expect(target.textContent).toContain('initial-native')
      expect(target.textContent).toContain('initial-captured')
      expect(view?.loading).toBe(false)
    }, 1000)
    const originalView = view!.snapshot!.window.id
    await appendFile(f.path, jsonl([row('new-native')]))
    await captured('new-captured')
    const nativeSource = opening.scope.sources.find(source => source.kind === 'native')!, capturedSource = opening.scope.sources.find(source => source.kind === 'captured')!
    const held = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async context => { entered.resolve(); await resume.promise; return native(context) })
    try {
      await act(async () => notify!({ ...ref, sourceHostId: 'local', source: nativeSource, kind: 'invalidated' }))
      await act(async () => entered.promise)
      await act(async () => notify!({ ...ref, sourceHostId: 'local', source: capturedSource, kind: 'invalidated' }))
      await waitForConversation(() => expect(target.textContent).toContain('new-captured'), 1000)
      expect(view!.snapshot!.window.id).toBe(originalView)
      expect(target.textContent).toContain('initial-native')
    } finally { resume.resolve(); held.mockRestore() }
  } finally {
    try { await act(async () => root.unmount()); target.remove() } finally { await f.close() }
  }
})
