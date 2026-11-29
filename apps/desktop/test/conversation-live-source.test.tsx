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

it.each([
  ['the shared live reader delivers a captured update while the observed native read is still pending', 'native'],
  ['a live notification from captured can pass a pending window and native notice in the same interval', 'both'],
  ['a live notification starts from the whole-window receipt that arrives during coalescing', 'receipt'],
  ['a live notification takes over a stalled whole-window read and preserves the other source', 'request'],
] as const)('%s', async (_title, blocked) => {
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
      expect(view?.inspect()).toMatchObject({ loading: false, dirty: false, inFlight: false, watch: { bound: true, binding: false } })
      expect(view?.snapshot?.window.checkpoint.frontier.cuts).toHaveLength(2)
    }, 1000)
    const first = view!.snapshot!.window, originalView = first.id
    const nativeSource = opening.scope.sources.find(source => source.kind === 'native')!, capturedSource = opening.scope.sources.find(source => source.kind === 'captured')!
    const wakeNative = () => notify!({ ...ref, sourceHostId: 'local', source: nativeSource, kind: 'invalidated' })
    const read = adapter.readConversationChanges, changes = vi.spyOn(adapter, 'readConversationChanges')
    if (blocked !== 'native') changes.mockImplementationOnce(async (...args) => {
      const page = blocked === 'receipt' ? await read(...args) : undefined
      entered.resolve()
      await resume.promise
      return page ?? read(...args)
    })
    if (blocked === 'receipt' || blocked === 'request') {
      const inspect = vi.spyOn(adapter, 'readAgentConversation')
      // The saved write has no notification of its own. Only the whole-window read can deliver it.
      await captured('new-captured')
      await act(async () => { void view!.changes(); await entered.promise })
      await appendFile(f.path, jsonl([row('new-native')]))
      await act(async () => {
        wakeNative()
        if (blocked === 'receipt') resume.resolve()
      })
      // More notices for the same source must not keep postponing its turn.
      const repeat = blocked === 'request' && setInterval(() => {
        if (changes.mock.calls.length === 1) act(wakeNative)
      }, 10)
      try {
        await waitForConversation(() => {
          expect(target.textContent).toContain('new-native')
          expect(target.textContent).toContain('new-captured')
          expect(view?.inspect()).toMatchObject({ dirty: false, inFlight: false, watch: { windowId: originalView } })
        }, 1000)
      } finally { if (repeat) clearInterval(repeat) }
      expect(view!.snapshot!.window.id).toBe(originalView)
      expect(inspect.mock.calls.map(([input]) => input.view ? 'replay' : 'fresh')).toEqual([])
      expect(changes.mock.calls[0]![0].checkpoint).toEqual(first.checkpoint)
      expect(changes.mock.calls[0]![0].source).toBeUndefined()
      expect(changes.mock.calls[1]![0].source).toEqual(nativeSource)
      if (blocked === 'receipt') {
        const delivered = await changes.mock.results[0]!.value
        expect(delivered.checkpoint).not.toEqual(first.checkpoint)
        expect(changes.mock.calls[1]![0].checkpoint).toEqual(delivered.checkpoint)
      } else {
        expect(changes.mock.calls[0]![1]?.signal?.aborted).toBe(true)
        expect(changes.mock.calls[1]![0].checkpoint).toEqual(first.checkpoint)
        expect(changes.mock.calls[2]![0].source).toBeUndefined()
        expect(changes.mock.calls[2]![0].checkpoint).toEqual((await changes.mock.results[1]!.value).checkpoint)
      }
      // Core can return a ready source with more=true while its peer finishes.
      const pages = await Promise.all(changes.mock.results.slice(blocked === 'request' ? 1 : 0).map(result => result.value))
      expect(changes).toHaveBeenCalledTimes((blocked === 'request' ? 3 : 2) + pages.filter(page => page.more).length)
      return
    }
    await appendFile(f.path, jsonl([row('new-native')]))
    await captured('new-captured')
    const held = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async context => { entered.resolve(); await resume.promise; return native(context) })
    try {
      const wakeCaptured = () => notify!({ ...ref, sourceHostId: 'local', source: capturedSource, kind: 'invalidated' })
      if (blocked === 'both') {
        await act(async () => { void view!.changes(); await entered.promise; wakeNative(); wakeCaptured() })
        expect(changes.mock.calls[0]![0].source).toBeUndefined()
      } else {
        await act(async () => wakeNative())
        await act(async () => entered.promise)
        await act(async () => wakeCaptured())
      }
      await waitForConversation(() => expect(target.textContent).toContain('new-captured'), 1000)
      // Neither a deferred notice nor an interrupted source loses its turn.
      await waitForConversation(() => expect(changes.mock.calls.slice(1, 3).map(([input]) => input.source))
        .toEqual([capturedSource, nativeSource]), 1000)
      expect(changes.mock.calls[1]![0].checkpoint).toEqual(first.checkpoint)
      expect(changes.mock.calls[2]![0].checkpoint).toEqual((await changes.mock.results[1]!.value).checkpoint)
      expect(view!.snapshot!.window.id).toBe(originalView)
      expect(target.textContent).toContain('initial-native')
    } finally { resume.resolve(); held.mockRestore() }
  } finally {
    resume.resolve()
    try { await act(async () => root.unmount()); target.remove() } finally { await f.close() }
  }
})
