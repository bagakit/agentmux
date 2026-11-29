// @vitest-environment happy-dom
/// <reference lib="es2024.promise" />
import { fixtureEpoch as _followupFixtureEpoch } from "../../../test/fixture-values.mjs"
import { DatabaseSync } from 'node:sqlite'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AgentSessionHistoryPage, type AgentTimelineItem } from '@agentmux/core'
import { requestRelativeConversationView } from '@agentmux/core/conversation'
import { commitCapturedMutation, readCapturedHistoryOpening, readCapturedProcessHistory } from '../../../packages/core/src/captured-history'
import { rebuildCapturedOrder } from '../../../packages/core/src/captured-history-order'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { createClientUiRoot } from './helpers/client-ui-render'
import { api } from '../src/renderer/src/lib/api'
import { useSessionConversationWindow } from '../src/renderer/src/lib/session-conversation-window'
import type { AgentNativeSourceFacts } from '../src/shared/agent-native-source'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  const failures: unknown[] = []
  for (const close of closes.splice(0).reverse()) { try { await close() } catch (error) { failures.push(error) } }
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (failures.length) throw new AggregateError(failures, 'Private source-page retry cleanup failed')
})
const wait = (assertion: () => void) => vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); assertion()
}, { timeout: 7000, interval: 20 })

// A readable first source can precede both its peer and the watch catch-up.
function expectCaughtUp(view: ReturnType<typeof useSessionConversationWindow>) {
  const state = view.inspect()
  expect(state.snapshot).toBe(view.snapshot)
  expect(state).toMatchObject({ loading: false, dirty: false, inFlight: false, pending: null,
    watch: { bound: true, binding: false, windowId: view.snapshot!.window.id } })
}

it('restores the same native changes cut after a partial opening in one of two Desktop readers', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reference = { hostId: 'local', agentSessionId: 'mote-partial-native-opening' }
  const source = { providerId: 'codex', nativeSessionId: 'mote-original-native-source' }
  const record = (id: string, text: string): AgentSessionHistoryPage['items'][number] => ({
    id, kind: 'assistant-message', contentParts: [{ kind: 'text', text }]
  })
  let nativeAvailable = false
  const f = await conversationPagePortFixture(reference, source, async () => {
    if (!nativeAvailable) throw new AgentMuxError('Original native page is temporarily unavailable', 'AGENT_SESSION_HISTORY_UNAVAILABLE')
    return { agentSessionId: reference.agentSessionId, source, items: [record('native-first', 'Original native reply')], nextCursor: null }
  })
  closes.push(f.close)
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  const listeners = new Set<Parameters<typeof f.client.observeSessionHistory>[1]>()
  const exactWatch = f.client['watchSessionHistory']
  f.client['watchSessionHistory'] = async (_id, notify) => {
    listeners.add(notify)
    return { source, dispose() { listeners.delete(notify) } }
  }
  closes.push(() => { f.client['watchSessionHistory'] = exactWatch })
  const discovery = Promise.withResolvers<void>()
  closes.push(() => discovery.resolve())
  const checkpoint = f.nativeCheckpoint.getMockImplementation()!
  f.nativeCheckpoint.mockImplementation(async (...args) => { await discovery.promise; return checkpoint(...args) })
  await f.publishCaptured([{ id: 'saved-captured', agentSessionId: reference.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Captured input', content: 'Saved original input', createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) }])

  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const readers = new Map<string, ReturnType<typeof useSessionConversationWindow>>()
  function Reader({ identity }: { identity: string }) {
    const view = useSessionConversationWindow({ reference, identity, enabled: true }, () => true, 0)
    readers.set(identity, view)
    return <section data-reader={identity}>{view.projection?.records.map(item => <p key={item.id}>{item.content}</p>)}</section>
  }
  const main = () => readers.get('main')!
  const cut = (view: ReturnType<typeof useSessionConversationWindow>) => view.snapshot?.window.checkpoint.frontier.cuts.find(value => value.kind === 'native')
  const message = (reader: string, text: string) => [...host.querySelectorAll(`[data-reader="${reader}"] p`)].find(node => node.textContent === text)
  await act(async () => root.render(<><Reader identity="main" /></>))
  await wait(() => {
    expect(message('main', 'Saved original input')).toBeDefined()
    expect(main().snapshot?.scope.sources).toContainEqual({ kind: 'native', ...source })
    expect(cut(main())).toBeUndefined()
    expect(f.nativeCheckpoint).toHaveBeenCalled()
  })
  const saved = message('main', 'Saved original input')
  await act(async () => {
    nativeAvailable = true
    discovery.resolve()
    root.render(<><Reader identity="main" /><Reader identity="floating" /></>)
  })
  await wait(() => {
    expect(message('floating', 'Original native reply')).toBeDefined()
    expect(cut(main())).toMatchObject({ kind: 'native', checkpoint: { source } })
    expect(message('main', 'Original native reply')).toBeDefined()
    expect(message('main', 'Saved original input')).toBe(saved)
  })

  // Both view-qualified watches have completed their initial read/watch catch-up.
  await wait(() => {
    for (const view of readers.values()) {
      expect(changes.mock.settledResults.some(result => result.type === 'fulfilled' &&
        result.value.window.id === view.snapshot?.window.id && result.value.update === 'unchanged' &&
        result.value.checkpoint.frontier.cuts.some(cut => cut.kind === 'native'))).toBe(true)
    }
  })
  const originalNativeReads = f.nativeChanges.mock.calls.length
  f.nativeChanges.mockImplementation(async (_id, options) => ({ ...reference, source,
    items: options.checkpoint?.cursor === 'mote-following-native-cut' ? [] : [record('native-live', 'Original later reply')],
    checkpoint: { agentSessionId: reference.agentSessionId, source, cursor: 'mote-following-native-cut' }, more: false }))
  await act(async () => {
    await f.publishCaptured([{ id: 'wake-original-window', agentSessionId: reference.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
      title: 'Another captured input', content: 'Another captured input', createdAt: _followupFixtureEpoch(0, 0, 2), updatedAt: _followupFixtureEpoch(0, 0, 2) }])
  })
  await wait(() => {
    for (const reader of ['main', 'floating']) {
      expect(message(reader, 'Another captured input')).toBeDefined()
      expect(message(reader, 'Original later reply')).toBeUndefined()
    }
    expect(f.nativeChanges).toHaveBeenCalledTimes(originalNativeReads)
  })
  await act(async () => {
    for (const notify of listeners) notify({ kind: 'invalidated', source, agentSessionId: reference.agentSessionId })
  })
  await wait(() => {
    for (const reader of ['main', 'floating']) expect(cut(readers.get(reader)!)?.checkpoint.cursor).toBe('mote-following-native-cut')
    expect(message('main', 'Original later reply')).toBeDefined()
    expect(message('floating', 'Original later reply')).toBeDefined()
  })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('Desktop keeps an accepted source across same-target confirmation and requires navigation only after a different locator is accepted', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reference = { hostId: 'local', agentSessionId: 'original-source-confirmation-reader' }
  const sourceA = { providerId: 'claude', nativeSessionId: 'original-native-a' }
  const sourceB = { ...sourceA, nativeSessionId: 'original-native-b' }
  const f = await conversationPagePortFixture(reference, sourceA, async (_id, _options, originalSource) => {
    const source = originalSource ?? sourceA
    return { agentSessionId: reference.agentSessionId, source, nextCursor: null, items: [{
      id: `${source.nativeSessionId}-answer`, kind: 'assistant-message',
      contentParts: [{ kind: 'text', text: `Original body ${source.nativeSessionId}` }]
    }] }
  })
  closes.push(f.close)
  const metadata = (await f.store.readMetadata(reference.agentSessionId))!
  const handleA = { kind: 'provider' as const, providerId: 'claude' as const, sessionId: sourceA.nativeSessionId,
    transcriptPath: `${metadata.workspacePath}/original-a.jsonl` }
  const handleB = { ...handleA, sessionId: sourceB.nativeSessionId, transcriptPath: `${metadata.workspacePath}/original-b.jsonl` }
  await f.store.compareAndSwap(metadata, { ...metadata, nativeHandle: handleA })
  let facts: AgentNativeSourceFacts = { nativeHandle: handleA }
  const checkpoint = (source: AgentSessionHistoryPage['source']) => ({ agentSessionId: reference.agentSessionId, source, cursor: 'original-page-cut' })
  f.nativeCheckpoint.mockImplementation(async (_id, _options, originalSource) => ({ ...reference, source: originalSource ?? sourceA,
    items: [], checkpoint: checkpoint(originalSource ?? sourceA), more: false }))
  f.nativeChanges.mockImplementation(async (_id, options, originalSource) => ({ ...reference, source: originalSource ?? options.checkpoint!.source,
    items: [], checkpoint: checkpoint(originalSource ?? options.checkpoint!.source), more: false }))
  vi.mocked(f.client.observeSessionHistory).mockImplementation(async () => {
    const current = (await f.store.readMetadata(reference.agentSessionId))!.nativeHandle!
    return { source: { providerId: sourceA.providerId, nativeSessionId: current.sessionId }, dispose() {} }
  })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  let current!: ReturnType<typeof useSessionConversationWindow>
  function Consumer() {
    current = useSessionConversationWindow({ reference, identity: 'original-confirmation-window', enabled: true, nativeSourceFacts: facts }, () => true, 0)
    return <div>{current.projection?.records.map(record => <p key={record.id}>{record.content}</p>)}</div>
  }
  const select = async (handle: typeof handleA, operationId?: string) => {
    const before = (await f.store.readMetadata(reference.agentSessionId))!
    if (before.nativeHandle?.kind !== 'provider') throw new Error('The reading fixture requires its original Provider locator')
    const observedAt = before.updatedAt + 1
    const next = { ...before, nativeHandle: handle, updatedAt: observedAt,
      nativeBinding: { source: operationId ? 'user-selected' as const : 'process-witness' as const, run: before.run, observedAt },
      ...(operationId ? { nativeConfirmation: { operationId, run: before.run, previousNativeHandle: before.nativeHandle, nativeHandle: handle,
        candidateObservedAt: before.updatedAt, observedAt, basis: 'run-main-candidate' as const } } : {}) }
    await f.store.compareAndSwap(before, next)
    facts = next
    await act(async () => root.render(<Consumer />))
  }
  const opening = f.store[readCapturedHistoryOpening].bind(f.store)
  const captured = Promise.withResolvers<void>()
  closes.push(() => captured.resolve())
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
    await captured.promise
    return opening(...args)
  })
  await select(handleA, 'first-confirmation')
  await wait(() => { expect(current.page?.source).toEqual(sourceA); expect(current.error).toBeNull() })
  const first = current.snapshot!, originalNode = host.querySelector('p')!
  expect(first.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['native'])
  const selection = document.getSelection()!, range = document.createRange()
  range.setStart(originalNode.firstChild!, 0); range.setEnd(originalNode.firstChild!, 8)
  selection.removeAllRanges(); selection.addRange(range)
  closes.push(() => selection.removeAllRanges())
  await act(async () => captured.resolve())
  await wait(() => {
    expectCaughtUp(current)
    expect(current.snapshot!.window.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining({ kind: 'captured', sequence: 0 }))
  })
  const originalSnapshot = current.snapshot!
  expect(originalSnapshot.window.id).toBe(first.window.id)
  expect(originalSnapshot.window.revision).toBeGreaterThan(first.window.revision)
  expect(host.querySelector('p')).toBe(originalNode); expect(selection.getRangeAt(0)).toBe(range)
  const originalReads = f.nativeRead.mock.calls.length
  await select(handleA, 'same-target-upgrade')
  expect(current.historical, 'Confirming the same target must not turn its accepted source into historical reading').toBe(false)
  expect(current.error).toBeNull(); expect(current.snapshot).toBe(originalSnapshot)
  expect(host.querySelector('p')).toBe(originalNode); expect(selection.getRangeAt(0)).toBe(range)
  expect(f.nativeRead).toHaveBeenCalledTimes(originalReads)
  await select(handleB, 'choose-b-without-reading')
  expect(current.historical).toBe(true); expect(current.error).toContain('Native source changed')
  expect(current.snapshot).toBe(originalSnapshot); expect(host.querySelector('p')).toBe(originalNode)
  await select(handleA, 'return-to-unreplaced-a')
  expect(current.historical).toBe(false); expect(current.error).toBeNull()
  expect(current.snapshot).toBe(originalSnapshot); expect(host.querySelector('p')).toBe(originalNode)
  expect(selection.getRangeAt(0)).toBe(range); expect(f.nativeRead).toHaveBeenCalledTimes(originalReads)
  // A different locator is a source fact, not a legal same-ID confirmation receipt.
  await select({ ...handleA, transcriptPath: `${metadata.workspacePath}/different-a.jsonl` })
  expect(current.historical, 'The same native ID in another exact locator is still a source change').toBe(true)
  expect(current.error).toContain('Native source changed'); expect(host.querySelector('p')).toBe(originalNode)
  await select(handleB, 'choose-b-for-explicit-reading')
  await act(async () => current.showCurrentSource())
  await wait(() => { expect(current.page?.source).toEqual(sourceB); expectCaughtUp(current); expect(current.error).toBeNull() })
  const acceptedB = current.snapshot, nodeB = host.querySelector('p')!
  expect(nodeB.textContent).toBe(`Original body ${sourceB.nativeSessionId}`)
  await select(handleA, 'return-after-accepting-b')
  expect(current.historical).toBe(true); expect(current.error).toContain('Native source changed')
  expect(current.snapshot).toBe(acceptedB); expect(host.querySelector('p')).toBe(nodeB)
  const read = f.client.readAgentConversation.bind(f.client)
  vi.spyOn(f.client, 'readAgentConversation').mockRejectedValueOnce(new AgentMuxError('The original Core view is unavailable', 'AGENT_CONVERSATION_VIEW_EXPIRED'))
    .mockImplementation(read)
  await act(async () => current.showCurrentSource())
  await wait(() => { expect(current.loading).toBe(false); expect(current.error).toContain('The original Core view is unavailable') })
  expect(current.snapshot).toBe(acceptedB); expect(host.querySelector('p')).toBe(nodeB)
  await select(handleA, 'same-target-with-core-error')
  expect(current.error, 'Source identity must not hide a real Core view failure').toContain('The original Core view is unavailable')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

// History exists before either reader mounts. Seed its prefix in one transaction
// on the private Store and publish the final record through the normal client.
async function seedCaptured(f: Awaited<ReturnType<typeof conversationPagePortFixture>>, items: AgentTimelineItem[]) {
  const last = items.at(-1)!
  await f.store.readCapturedHistory(last.agentSessionId, { limit: 1 })
  const db = new DatabaseSync(f.store.path)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const item of items.slice(0, -1)) commitCapturedMutation(db, { type: 'append', agentSessionId: item.agentSessionId, item })
    db.exec('COMMIT')
    rebuildCapturedOrder(db, last.agentSessionId)
  } finally { db.close() }
  const stream = await f.publishCaptured([last])
  expect(stream.sequence).toBe(items.length)
}

it.each([
  { failedSource: 'native', phase: 'primitive' },
  { failedSource: 'captured', phase: 'primitive' },
  { failedSource: 'native', phase: 'qualification' },
  { failedSource: 'native', phase: 'peer-rejected' }
] as const)(
  'Desktop retries the original $failedSource source after $phase failure while the other source keeps its accepted EOF', async ({ failedSource, phase }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reference = { hostId: 'local', agentSessionId: 'original-source-page-retry' }, source = { providerId: 'claude', nativeSessionId: 'original-native' }
  const nativeRows: AgentSessionHistoryPage['items'] = Array.from({ length: 200 }, (_, index) => ({ id: `native-${index}`, kind: 'assistant-message', startedAt: _followupFixtureEpoch(0, 0, 1),
    contentParts: [{ kind: 'text', text: `Original native body ${index}` }] }))
  const f = await conversationPagePortFixture(reference, source, async (_id, input = {}) => ({ agentSessionId: reference.agentSessionId, source,
    items: input.cursor ? nativeRows.slice(0, 100) : nativeRows.slice(100), nextCursor: input.cursor ? null : 'original-older-page' }))
  closes.push(f.close)
  const capturedTotal = phase === 'peer-rejected' ? 300 : 200
  await seedCaptured(f, Array.from({ length: capturedTotal }, (_, index) => ({
    id: `captured-${index}`, agentSessionId: reference.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
    title: 'Original captured answer', content: `Original captured body ${index}`, createdAt: index + 1, updatedAt: index + 1
  })))
  const metadata = await f.store.readMetadata(reference.agentSessionId)
  const capturedHead = await f.store.readCapturedHistory(reference.agentSessionId, { limit: 100 })
  expect(capturedHead.nextBeforeFirstSequence).toBe(capturedTotal - 99)
  const native = f.nativeRead.getMockImplementation()!
  const opening = vi.spyOn(f.store, readCapturedHistoryOpening)
  const captured = f.store[readCapturedProcessHistory].bind(f.store)
  // This fixture owns a readable native source without a physical transcript.
  const watchNative = f.client['watchSessionHistory']
  f.client['watchSessionHistory'] = async (_sessionId, _notify, options) => {
    options.signal?.throwIfAborted()
    return { source, dispose() {} }
  }
  closes.push(() => { f.client['watchSessionHistory'] = watchNative })
  let nativeOlderAttempts = 0
  const capturedOlderPages: NonNullable<Parameters<typeof captured>[1]>[] = []
  f.nativeRead.mockImplementation(async (...args) => {
    if (args[1]?.cursor === 'original-older-page') nativeOlderAttempts++
    if (failedSource === 'native' && args[1]?.cursor === 'original-older-page' && nativeOlderAttempts === 1) {
      if (phase === 'qualification') return { ...await native(...args), changesCursor: 'unaccepted-source-cut', nextCursor: null }
      throw new AgentMuxError('Exact native older page unavailable', 'AGENT_SESSION_HISTORY_UNAVAILABLE')
    }
    return native(...args)
  })
  // Desktop reads process projections at the opening page's logical order boundary.
  // The separate sequence-only history probe does not deliver an Earlier page.
  vi.spyOn(f.store, readCapturedProcessHistory).mockImplementation(async (...args) => {
    const [, input] = args
    if (input?.order?.before.length) {
      capturedOlderPages.push(structuredClone(input))
      if (failedSource === 'captured' && capturedOlderPages.length === 1) throw new AgentMuxError('Exact captured older page unavailable', 'AGENT_SESSION_HISTORY_UNAVAILABLE')
    }
    return captured(...args)
  })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  let current!: ReturnType<typeof useSessionConversationWindow>
  function Consumer() {
    current = useSessionConversationWindow({ reference, identity: 'original-reader', enabled: true }, () => true, 0)
    return <div>{current.projection?.records.map(record => <p key={record.id}>{record.content}</p>)}</div>
  }
  await act(async () => root.render(<Consumer />))
  await wait(() => {
    expect(host.textContent).toContain('Original native body 199')
    expect(host.textContent).toContain(`Original captured body ${capturedTotal - 1}`)
    expectCaughtUp(current)
  })
  expect(opening).toHaveBeenCalledOnce()
  const first = opening.mock.settledResults[0]
  if (first?.type !== 'fulfilled' || !('page' in first.value)) throw new Error('Expected the original captured opening page')
  const { nextOrderBefore, stream } = first.value.page
  const windowId = current.snapshot!.window.id
  expect(nextOrderBefore?.map(([, , sequence]) => sequence)).toEqual([capturedHead.nextBeforeFirstSequence])
  expect(stream).toMatchObject({ epoch: capturedHead.stream.epoch, sequence: capturedTotal })
  const olderPage = { epoch: stream.epoch, throughSequence: stream.sequence, order: { through: stream.sequence, before: nextOrderBefore }, limit: 100 }
  expect(nativeOlderAttempts).toBe(0); expect(capturedOlderPages).toHaveLength(0)
  await act(async () => { expect(await current.prepareDirection('earlier')).toBeTruthy() })
  await wait(() => { expect(current.error).toContain(phase === 'qualification' ? 'changed its frozen changes boundary' : `Exact ${failedSource} older page unavailable`); expect(current.loading).toBe(false) })
  const failed = current.snapshot!, failure = failed.coverage.find(row => row.source.kind === failedSource)!
  expect(failed.window.id).toBe(windowId)
  expect(failed.window.navigation.older).toBeTruthy()
  expect(current.retryLabel).toBe('Retry')
  expect(failed.units.reduce((count, unit) => count + unit.records.length, 0)).toBe(300)
  expect(failed.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')?.checkpoint.cursor).toBe('original-page-cut')
  expect(failure.current).toBe('unavailable'); expect(failure.gaps.some(gap => Boolean(gap.continuation))).toBe(true)
  expect(nativeOlderAttempts).toBe(1); expect(capturedOlderPages).toEqual([olderPage])
  const healthySource = failedSource === 'native' ? 'captured' : 'native'
  if (phase === 'peer-rejected') {
    // Earlier belongs to the still-readable peer. Its rejection must not
    // erase the source error or turn a later Retry into an opening request.
    expect(failed.window.navigation.available?.older).toBeTruthy()
    const reads = vi.spyOn(f.client, 'readAgentConversation').mockRejectedValueOnce(new AgentMuxError('Peer page rejected', 'AGENT_SESSION_HISTORY_UNAVAILABLE'))
    await act(async () => { await current.prepareDirection('earlier') })
    await wait(() => expect(current.error).toContain('Peer page rejected'))
    expect(current.snapshot).toBe(failed)
    expect(reads.mock.calls[0]![0].cursor).toBeTruthy()
    await act(async () => current.retry())
    await wait(() => {
      expect(current.loading).toBe(false)
      expect(host.textContent).toContain('Original captured body 0')
      expect(current.error).toContain('Exact native older page unavailable')
    })
    expect(reads.mock.calls[1]![0].cursor).toBe(reads.mock.calls[0]![0].cursor)
    expect(current.snapshot!.window.id).toBe(windowId)
    expect(nativeOlderAttempts).toBe(1)
    expect(capturedOlderPages[1]?.order?.before.map(([, , sequence]) => sequence)).toEqual([101])
  }
  expect(current.snapshot!.window.navigation.older).toBeTruthy()
  expect(current.snapshot!.window.navigation.available?.older).toBeNull()
  const healthy = current.snapshot!.units.flatMap(unit => unit.records).filter(record => record.original.kind === healthySource).map(record => record.id)
  expect(healthy).toHaveLength(capturedTotal)
  expect(host.textContent).toContain('Original native body 199'); expect(host.textContent).toContain('Original captured body 199')
  const selected = [...host.querySelectorAll('p')].find(p => p.textContent === `Original ${healthySource} body 199`)!
  const range = document.createRange(), selection = window.getSelection()!
  range.selectNodeContents(selected)
  selection.addRange(range)
  closes.push(() => selection.removeAllRanges())
  const acceptedPages = [...capturedOlderPages]
  const settled = current.settledReads
  await act(async () => current.retry())
  await wait(() => {
    expect(current.settledReads).toBeGreaterThan(settled)
    expect(current.loading).toBe(false)
  })
  expect(failedSource === 'native' ? nativeOlderAttempts : capturedOlderPages.length, 'Explicit source Retry must reach the original failed page rather than treating unavailable as EOF').toBe(2)
  expect(failedSource === 'native' ? capturedOlderPages.length : nativeOlderAttempts, 'The other source already reached its accepted EOF').toBe(capturedTotal / 100 - 1)
  expect(host.textContent).toContain(`Original ${failedSource} body 0`)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(range.toString()).toBe(`Original ${healthySource} body 199`)
  expect(host.contains(selected)).toBe(true)
  expect(capturedOlderPages).toEqual(failedSource === 'captured' ? [olderPage, olderPage] : acceptedPages)
  expect(opening).toHaveBeenCalledOnce()
  expect(f.nativeRead.mock.calls.filter(([, input]) => !input?.cursor)).toHaveLength(1)
  expect(f.nativeRead.mock.calls.at(-1)![1]?.cursor).toBe('original-older-page')
  expect(current.snapshot!.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')?.checkpoint.cursor).toBe('original-page-cut')
  expect(current.error).toBeNull(); expect(current.snapshot!.window.id).toBe(failed.window.id)
  expect(current.snapshot!.units.reduce((count, unit) => count + unit.records.length, 0)).toBe(capturedTotal + 200)
  expect(current.snapshot!.units.flatMap(unit => unit.records).filter(record => record.original.kind === healthySource).map(record => record.id)).toEqual(healthy)
  expect(current.snapshot!.coverage.find(row => row.source.kind === failedSource)!.current).not.toBe('unavailable')
  expect(await f.store.readMetadata(reference.agentSessionId)).toEqual(metadata)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['unchanged', 'advanced'])('Desktop retries the rejected captured page on an %s window without probing the unavailable native head', async freshness => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reference = { hostId: 'local', agentSessionId: 'partial-adjacent-desktop' }
  const source = { providerId: 'codex', nativeSessionId: 'partial-adjacent-original' }
  const f = await conversationPagePortFixture(reference, source, async () => {
    throw new AgentMuxError('Original native head unavailable', 'AGENT_SESSION_HISTORY_UNAVAILABLE')
  })
  closes.push(f.close)
  await seedCaptured(f, Array.from({ length: 350 }, (_, index) => ({
    id: 'original-' + index, agentSessionId: reference.agentSessionId, kind: 'user_message', source: 'user',
    status: 'complete', title: 'Captured input', content: 'Original input ' + index, createdAt: index + 1, updatedAt: index + 1
  })))
  const host = document.createElement('div'); document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  let current!: ReturnType<typeof useSessionConversationWindow>
  function Consumer({ identity = 'original-window' }: { identity?: string }) {
    current = useSessionConversationWindow({ reference, identity, enabled: true }, () => true, 0)
    return <div>{current.projection?.records.map(record => <p key={record.id}>{record.content}</p>)}</div>
  }
  const watch = Promise.withResolvers<void>()
  closes.push(() => watch.resolve())
  const changes = f.client.readConversationChanges.bind(f.client)
  const catchUp = vi.spyOn(f.client, 'readConversationChanges').mockImplementationOnce(async (...args) => {
    await watch.promise
    return changes(...args)
  })
  await act(async () => root.render(<Consumer />))
  await wait(() => {
    expect(current.snapshot?.window.navigation.available?.older).toBeTruthy()
    expect(host.textContent).toContain('Original input 349')
    expect(catchUp).toHaveBeenCalled()
  })
  expect(current.prepareDirection('earlier')).toBeNull()
  await act(async () => watch.resolve())
  await wait(() => expectCaughtUp(current))
  const failed = f.nativeRead.mock.calls.length
  for (const original of [150, 50]) {
    await act(async () => { expect(await current.prepareDirection('earlier')).toBeTruthy() })
    await wait(() => expect(host.textContent).toContain('Original input ' + original))
    expect(f.nativeRead).toHaveBeenCalledTimes(failed)
    expect(current.error).toContain('Original native head unavailable')
  }

  // A rejected read did not accept a partial frame. Retry the exact readable
  // direction, without probing the known unavailable peer.
  const displayed = current.snapshot!
  const previousRetry = current.retry
  const read = vi.spyOn(f.client, 'readAgentConversation').mockRejectedValueOnce(new AgentMuxError('Earlier read rejected', 'AGENT_SESSION_HISTORY_UNAVAILABLE'))
  await act(async () => {
    const pending = current.prepareDirection('earlier')
    expect(pending).not.toBeNull()
    await pending
  })
  expect(read).toHaveBeenCalledOnce()
  expect(current.inspect().errorOperation).toBe('older')
  expect(current.error).toContain('Earlier read rejected')
  expect(current.snapshot).toBe(displayed)
  expect(read.mock.calls[0]![0].cursor).toBeTruthy()
  if (freshness === 'advanced') {
    await act(async () => {
      await f.publishCaptured([{ id: 'following-turn', agentSessionId: reference.agentSessionId, kind: 'user_message', source: 'user',
        status: 'complete', title: 'Captured input', content: 'Following message', createdAt: 351, updatedAt: 351 }])
    })
    await wait(() => { expect(host.textContent).toContain('Following message'); expectCaughtUp(current) })
    expect(current.snapshot!.window.id).toBe(displayed.window.id)
    expect(current.snapshot!.window.revision).toBeGreaterThan(displayed.window.revision)
    expect(current.error).toContain('Earlier read rejected')
    expect(current.inspect().errorOperation).toBe('older')
    expect(read).toHaveBeenCalledOnce()
  }
  const cursor = current.snapshot!.window.navigation.available!.older!
  expect(cursor).toBeTruthy()
  await act(async () => current.retry())
  await wait(() => expect(host.textContent).toContain('Original input 0'))
  expect(read).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.at(-1)![0].cursor).toBe(requestRelativeConversationView(cursor))
  if (freshness === 'unchanged') expect(read.mock.calls[1]![0].cursor).toBe(read.mock.calls[0]![0].cursor)
  else {
    expect(read.mock.calls[1]![0].cursor).not.toBe(read.mock.calls[0]![0].cursor)
    expect(host.textContent).toContain('Following message')
  }
  expect(current.inspect().errorOperation).toBeNull()
  expect(f.nativeRead).toHaveBeenCalledTimes(failed)
  expect(current.error).toContain('Original native head unavailable')

  await act(async () => root.render(<Consumer identity="replacement-window" />))
  await wait(() => {
    expect(current.loading).toBe(false)
    expect(current.snapshot!.window.id).not.toBe(displayed!.window.id)
    expect(current.error).toContain('Original native head unavailable')
  })
  const replacement = current.snapshot, acceptedReads = read.mock.calls.length
  await act(async () => { previousRetry() })
  expect(current.inspect().inFlight).toBe(false)
  expect(read).toHaveBeenCalledTimes(acceptedReads)
  expect(current.snapshot).toBe(replacement)
})
