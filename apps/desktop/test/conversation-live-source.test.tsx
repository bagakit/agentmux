// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { appendFile } from 'node:fs/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { useConversationView, type ConversationViewClient } from '@agentmux/client-ui/use-conversation-view'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session.js'
import { readCapturedProcessHistory } from '../../../packages/core/src/captured-history'
import { waitForConversation } from './helpers/wait-for-conversation'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import type { ConversationObservation } from '@agentmux/core/conversation'
const row = (uuid: string) => ({ type: 'user', uuid, sessionId: 'native-main', message: { role: 'user', content: uuid } })

async function openReader() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const f = await nativeHistoryFixture('claude', jsonl([row('initial-native')]))
  const target = document.createElement('div'), root = createRoot(target)
  const startup = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  onTestFinished(async () => {
    resume.resolve()
    try { await act(async () => root.unmount()); target.remove() }
    finally {
      try { await f.close() } finally { vi.restoreAllMocks(); vi.unstubAllGlobals() }
    }
  })
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const captured = (id: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
    id, agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content: id,
    createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
  await captured('initial-captured')
  const opening = await f.client.conversationCheckpoint(ref)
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
  document.body.append(target)
  const Probe = () => {
    view = useConversationView(adapter, ref, true)
    return createElement('pre', {}, view.snapshot?.units.flatMap(unit => unit.records.map(({ original }) =>
      original.kind === 'captured' ? original.item.content : original.kind === 'native'
        ? original.item.contentParts.map(part => part.kind === 'text' ? part.text : '').join('') : '')).join(' '))
  }
  await act(async () => root.render(createElement(Probe)))
  await act(async () => startup.promise)
  await waitForConversation(() => {
    expect(target.textContent).toContain('initial-native')
    expect(target.textContent).toContain('initial-captured')
    expect(view?.inspect()).toMatchObject({ loading: false, dirty: false, inFlight: false, watch: { bound: true, binding: false } })
    expect(view?.snapshot?.window.checkpoint.frontier.cuts).toHaveLength(2)
  }, 1000)
  const first = view!.snapshot!.window
  const nativeSource = opening.scope.sources.find(source => source.kind === 'native')!
  const capturedSource = opening.scope.sources.find(source => source.kind === 'captured')!
  const wakeNative = () => notify!({ ...ref, sourceHostId: 'local', source: nativeSource, kind: 'invalidated' })
  const wakeCaptured = () => notify!({ ...ref, sourceHostId: 'local', source: capturedSource, kind: 'invalidated' })
  const wakeBoth = () => { wakeNative(); wakeCaptured() }
  const appendNative = (id = 'new-native') => appendFile(f.path, jsonl([row(id)]))
  const appendSaved = (id = 'new-captured') => captured(id)
  const inspect = vi.spyOn(adapter, 'readAgentConversation')
  const read = adapter.readConversationChanges, changes = vi.spyOn(adapter, 'readConversationChanges')
  const holdWindow = async (at: 'request' | 'receipt', start = () => { void view!.changes() }) => {
    const entered = Promise.withResolvers<void>()
    changes.mockImplementationOnce(async (...args) => {
      const page = at === 'receipt' ? await read(...args) : undefined
      entered.resolve()
      await resume.promise
      return page ?? read(...args)
    })
    await act(async () => { start(); await entered.promise })
    expect(changes.mock.calls[0]![0].source).toBeUndefined()
    expect(changes.mock.calls[0]![0].checkpoint).toEqual(first.checkpoint)
  }
  const holdNative = (until = resume.promise, sampleFirst = false) => {
    const provider = f.client.providers.get('claude'), native = provider.readConversationChanges!.bind(provider)
    const entered = Promise.withResolvers<void>()
    const requests = vi.spyOn(provider, 'readConversationChanges').mockImplementation(async context => {
      const sample = sampleFirst ? await native(context) : undefined
      entered.resolve()
      await until
      return sample ?? native(context)
    })
    return { entered: entered.promise, requests }
  }
  const savedVisible = (body = 'new-captured') => waitForConversation(() => {
    const reads = changes.mock.calls.map(([input]) => input.source?.kind ?? 'window')
    expect(view!.snapshot!.window.id).toBe(first.id)
    expect(target.textContent, `Reads: ${reads.join(' → ')}`).toContain(body)
  }, 1000)
  const settled = async (nativeChanged = true) => {
    await waitForConversation(() => {
      expect(view!.inspect()).toMatchObject({ dirty: false, inFlight: false, watch: { windowId: first.id } })
      expect(target.textContent).toContain('new-captured')
      if (nativeChanged) expect(target.textContent).toContain('new-native')
      else expect(target.textContent).not.toContain('new-native')
    }, 1000)
    expect(view!.snapshot!.window.id).toBe(first.id)
    expect(inspect.mock.calls.map(([input]) => input.view ? 'replay' : 'fresh')).toEqual([])
  }
  return { f, target, first, get view() { return view! }, resume, changes, nativeSource, capturedSource,
    wakeNative, wakeCaptured, wakeBoth, appendNative, appendSaved, holdWindow, holdNative, savedVisible, settled }
}

// The saved write has no notification of its own. Only the whole-window read can deliver it.
it.each([
  ['a live notification starts from the whole-window receipt that arrives during coalescing', 'receipt'],
  ['a live notification takes over a stalled whole-window read and preserves the other source', 'request'],
] as const)('%s', async (_title, blocked) => {
  const x = await openReader(), { changes, first } = x
  await x.appendSaved()
  await x.holdWindow(blocked)
  await x.appendNative()
  await act(async () => {
    x.wakeNative()
    if (blocked === 'receipt') x.resume.resolve()
  })
  await x.settled()
  expect(changes.mock.calls[1]![0].source).toEqual(x.nativeSource)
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
})

it.each([
  ['continuous native notifications cannot starve the interrupted whole-window catch-up', true],
  ['continuous native notifications with unchanged bytes still allow the saved catch-up', false],
] as const)('%s', async (_title, changed) => {
  const x = await openReader(), { changes } = x
  await x.appendSaved()
  await x.holdWindow('request')
  if (changed) await x.appendNative()
  act(x.wakeNative)
  // Keep waking native until the unannounced saved write is visible.
  const repeat = setInterval(() => { act(x.wakeNative) }, 10)
  try { await x.savedVisible() } finally { clearInterval(repeat) }
  await x.settled(changed)
  expect(changes.mock.calls[0]![1]?.signal?.aborted).toBe(true)
  expect(changes.mock.calls[1]![0].source).toEqual(x.nativeSource)
  expect(changes.mock.calls[1]![0].checkpoint).toEqual(x.first.checkpoint)
  if (!changed) expect((await changes.mock.results[1]!.value).update).toBe('unchanged')
  const catchUp = changes.mock.calls.findIndex(([input], index) => index > 1 && !input.source)
  expect(catchUp).toBeGreaterThan(1)
  expect(changes.mock.calls[catchUp]![0].checkpoint).toEqual((await changes.mock.results[catchUp - 1]!.value).checkpoint)
})

it('keeps a completed two-source refresh while a second pair of notices is coalescing', async () => {
  const x = await openReader()
  await x.appendNative()
  await x.appendSaved()
  await x.holdWindow('receipt', x.wakeBoth)
  expect(x.changes.mock.calls[0]![0].refreshSources).toBe(true)
  await x.appendNative('second-native')
  await x.appendSaved('second-captured')
  // Keep the completed receipt in transit across the 50 ms coalescing deadline.
  await act(async () => { x.wakeBoth(); await new Promise(resolve => setTimeout(resolve, 100)) })
  expect(x.changes).toHaveBeenCalledTimes(1)
  expect(x.changes.mock.calls[0]![1]?.signal?.aborted).toBe(false)
  await act(async () => x.resume.resolve())
  await x.settled()
  expect(x.target.textContent).toContain('second-native')
  expect(x.target.textContent).toContain('second-captured')
})

it.each([
  ['the shared live reader delivers a captured update while the observed native read is still pending', 'native'],
  ['a live notification from captured can pass a pending window and native notice in the same interval', 'both'],
  ['a live notification from captured still progresses when native wakes last in the same interval', 'both-reversed'],
  ['a live notification refreshes an empty saved result already read by the pending Core window', 'old-work'],
  ['a two-source refresh with an empty saved result lets a later saved write advance before native', 'empty-refresh'],
] as const)('%s', async (_title, blocked) => {
  const x = await openReader(), { first, changes, target, resume } = x
  const nativeCut = first.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')!
  const savedCut = first.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  const { entered } = x.holdNative()
  if (blocked === 'old-work' || blocked === 'empty-refresh') {
    // Core already sampled the saved source and is awaiting its native peer.
    const saved = vi.spyOn(x.f.store, readCapturedProcessHistory)
    await act(async () => {
      if (blocked === 'empty-refresh') x.wakeBoth()
      else void x.view.changes()
      await entered
    })
    await waitForConversation(() => expect(saved).toHaveBeenCalled(), 1000)
    expect(saved.mock.calls[0]![1]).toMatchObject({ epoch: savedCut.epoch, afterSequence: savedCut.sequence })
    expect(await saved.mock.results[0]!.value).toMatchObject({ records: [], stream: { sequence: savedCut.sequence } })
    if (blocked === 'empty-refresh') {
      expect(changes.mock.calls[0]![0].refreshSources).toBe(true)
      await waitForConversation(() => expect(changes.mock.settledResults[0]).toMatchObject({
        type: 'fulfilled', value: { update: 'unchanged', more: true, checkpoint: first.checkpoint }
      }), 1000)
    }
  }
  await x.appendNative()
  await x.appendSaved()
  if (blocked === 'native') {
    act(x.wakeNative)
    await act(async () => entered)
    act(x.wakeCaptured)
  } else {
    if (blocked === 'both' || blocked === 'both-reversed') await x.holdWindow('request')
    act(() => {
      if (blocked === 'both-reversed') { x.wakeCaptured(); x.wakeNative() }
      else x.wakeBoth()
    })
    expect(changes.mock.calls[0]![0].source).toBeUndefined()
  }
  await x.savedVisible()
  const interim = x.view.snapshot!.window.checkpoint, nextSaved = interim.frontier.cuts.find(cut => cut.kind === 'captured')!
  expect(interim.frontier.cuts).toContainEqual(nativeCut)
  expect(nextSaved).toMatchObject({ epoch: savedCut.epoch, sequence: savedCut.sequence + 1 })
  expect(changes.mock.calls[1]![0].checkpoint).toEqual(first.checkpoint)
  expect(target.textContent).toContain('initial-native')
  expect(target.textContent).not.toContain('new-native')
  if (blocked === 'native') {
    // An interrupted source still gets its own turn from the accepted cut.
    await waitForConversation(() => expect(changes.mock.calls.slice(1, 3).map(([input]) => input.source))
      .toEqual([x.capturedSource, x.nativeSource]), 1000)
    expect(changes.mock.calls[2]![0].checkpoint).toEqual(interim)
  }
  await act(async () => resume.resolve())
  await x.settled()
  const final = x.view.snapshot!.window
  expect(final.checkpoint.frontier.cuts).toContainEqual(nextSaved)
  expect(final.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')!.checkpoint.cursor).not.toBe(nativeCut.checkpoint.cursor)
})

it.each([
  ['reads a second saved write while the native peer of the first receipt is still pending', false],
  ['resamples a delayed empty native result after the second saved write wakes both sources', true],
] as const)('%s', async (_title, sampled) => {
  const x = await openReader(), { first, changes, target } = x
  const nativeCut = first.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')!
  const savedCut = first.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  const releaseNative = Promise.withResolvers<void>()
  const { entered, requests } = x.holdNative(releaseNative.promise, sampled)
  try {
    if (!sampled) await x.appendNative()
    await x.appendSaved()
    await x.holdWindow('receipt')
    await entered
    if (sampled) await x.appendNative()
    // The first saved page is frozen in Core. Both sources wake before it reaches the reader.
    await x.appendSaved('second-captured')
    await act(async () => { x.wakeCaptured(); x.wakeNative(); x.resume.resolve() })
    const page = await changes.mock.results[0]!.value
    expect(page.more).toBe(true)
    expect(page.checkpoint.frontier.cuts).toContainEqual(nativeCut)
    expect(page.checkpoint.frontier.cuts).toContainEqual({ ...savedCut, sequence: savedCut.sequence + 1 })
    await x.savedVisible('second-captured')
    expect(changes.mock.calls[1]![0].checkpoint).toEqual(page.checkpoint)
    expect(target.textContent).toContain('new-captured')
    expect(target.textContent).not.toContain('new-native')
    expect(x.view.snapshot!.window.checkpoint.frontier.cuts).toContainEqual(nativeCut)
    expect(x.view.snapshot!.window.checkpoint.frontier.cuts).toContainEqual({ ...savedCut, sequence: savedCut.sequence + 2 })
    expect(requests).toHaveBeenCalledTimes(1)
  } finally { await act(async () => releaseNative.resolve()) }
  await x.settled()
  if (sampled) {
    expect(await requests.mock.results[0]!.value).toMatchObject({ items: [], cursor: nativeCut.checkpoint.cursor, more: false })
    expect(requests).toHaveBeenCalledTimes(2)
    expect(requests.mock.calls[1]![0].after).toBe(nativeCut.checkpoint.cursor)
  }
  expect(target.textContent).toContain('second-captured')
  expect(x.view.snapshot!.window.checkpoint.frontier.cuts).toContainEqual({ ...savedCut, sequence: savedCut.sequence + 2 })
})
