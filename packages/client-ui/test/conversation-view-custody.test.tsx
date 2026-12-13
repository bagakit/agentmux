// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readCapturedProcessHistory } from '../../core/src/captured-history.js'
import { nativeHistoryFixture, jsonl } from '../../core/test/fixtures/native-history-session.js'
import { AgentMuxClient } from '../../core/src/client.js'
import { isolateCoreFixtureEnvironment } from '../../../apps/desktop/test/helpers/isolate-core-environment.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { requestRelativeConversationView } from '@agentmux/core/conversation'
import { ConversationView } from '../src/components/ConversationView.js'
import { useConversationView } from '../src/lib/use-conversation-view.js'
import { conversationReadingAnchor } from '../src/lib/conversation-reading-anchor.js'

const cleanups: Array<() => unknown | Promise<unknown>> = []
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }
async function until(condition: () => boolean) {
  for (let i = 0; i < 400 && !condition(); i++) await act(async () => { await new Promise(done => setTimeout(done, 5)) })
  expect(condition()).toBe(true)
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const directory = await mkdtemp('/tmp/amx-view-custody-')
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  isolateCoreFixtureEnvironment(directory)
})
afterEach(async () => {
  getSelection()?.removeAllRanges()
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0).reverse()) try { await cleanup() } catch (error) { errors.push(error) }
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Owned conversation custody fixture cleanup failed')
})
async function fixture(count = 4, suffix = '') {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: count }, (_, i) => ({ type: 'assistant',
    uuid: 'original-' + i, sessionId: 'native-main', message: { role: 'assistant', content: 'Original readable body ' + i + '.' + suffix } }))))
  cleanups.push(f.close)
  let expectedNative = f.before.native
  const appendNative = async (id: string) => {
    const entry = jsonl([{ type: 'assistant', uuid: id, sessionId: 'native-main', message: { role: 'assistant', content: id } }])
    await appendFile(f.path, entry)
    expectedNative = Buffer.concat([expectedNative, Buffer.from(entry)])
  }
  cleanups.push(async () => { expect(await readFile(f.path)).toEqual(expectedNative); expect(f.controls.flatMap(control => control.mock.calls)).toEqual([]) })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  let disposed = false, view!: ReturnType<typeof useConversationView>, hold = false
  const released: string[] = [], release = f.client.releaseConversationView.bind(f.client)
  vi.spyOn(f.client, 'releaseConversationView').mockImplementation(async input => {
    const result = await release(input); released.push(result.viewId); return result
  })
  function Consumer({ active, client, hostId, options }: { active: boolean; client: AgentMuxClient; hostId: string; options?: Parameters<typeof useConversationView>[3] }) {
    view = useConversationView(client, { hostId, agentSessionId: f.session.agentSessionId }, active,
      { beforeCommit: () => !hold, ...options })
    const reading = view.reading
    return <ClientUiProvider platform={platform}>{reading ? <ConversationView sessionId={f.session.agentSessionId} executionHostId="local"
      page={reading.historyPage ?? null} records={reading.records} originalRecords={reading.originalRecords} coverage={reading.timeline.coverage} /> : null}</ClientUiProvider>
  }
  const render = (active = true, client = f.client, options?: Parameters<typeof useConversationView>[3], hostId = 'local') =>
    act(async () => root.render(<Consumer active={active} client={client} options={options} hostId={hostId} />))
  const replacements: AgentMuxClient[] = []
  cleanups.push(async () => { for (const client of replacements) await client.dispose() })
  const replaceClient = () => {
    const client = f.createClient(() => new AgentMuxClient({ store: f.store }))
    replacements.push(client)
    return client
  }
  const dispose = async () => { if (!disposed) { disposed = true; await act(async () => root.unmount()); host.remove() } }
  cleanups.push(dispose)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const replay = (snapshot: NonNullable<typeof view.snapshot>) => f.client.readAgentConversation({ ...ref, view: snapshot.window.view!,
    ...(snapshot.processDetails ? { processDetails: snapshot.processDetails } : {}) })
  return { ...f, host, ref, appendNative, render, replaceClient, dispose, released, replay, view: () => view, hold: (value: boolean) => { hold = value } }
}

it('reopens the selected original on a replacement reader and continues with its own watch and cursor', async () => {
  // The Core location reader opens 100 records at a time. Leave a real earlier page to request.
  const f = await fixture(103), next = f.replaceClient()
  const options = { limit: 3, readingPosition: () => conversationReadingAnchor(f.host) }
  await f.render(true, f.client, options)
  await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
  const tail = f.view().snapshot!
  await act(async () => { await f.view().earlier(3) })
  const prior = f.view().snapshot!
  const row = f.host.querySelector<HTMLElement>('[data-native-record-id]')!
  const target = prior.units.flatMap(unit => unit.records).find(record => record.reference?.source.recordId === row.dataset.nativeRecordId)!.reference!
  expect(tail.units.some(unit => unit.records.some(record => record.reference?.source.recordId === target.source.recordId))).toBe(false)
  const bounds = new DOMRect(0, 0, 300, 80)
  vi.spyOn(f.host, 'getBoundingClientRect').mockReturnValue(bounds)
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(bounds)
  const text = row.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8)
  await act(async () => getSelection()!.addRange(range))
  await f.render(false, f.client, options)
  const read = vi.spyOn(next, 'readAgentConversation')
  const replacement = { ...options, initialRecord: tail.units[0]!.records[0]!.reference! }
  await f.render(false, next, replacement)
  expect(read).not.toHaveBeenCalled()
  f.hold(true)
  await f.render(true, next, replacement)
  await until(() => f.view().held && !f.view().loading)
  expect(read.mock.calls[0]![0]).toEqual({ ...f.ref, limit: 3, maxBytes: expect.any(Number), record: target })
  expect(f.view().snapshot).toBe(prior)
  const reopened = f.view().inspect().pending!
  expect(reopened.window.id).not.toBe(prior.window.id)
  expect(f.view().inspect().watch).toMatchObject({ bound: true, closed: false, windowId: reopened.window.id })
  f.hold(false)
  await act(async () => f.view().acceptHeld())
  expect(f.view().snapshot).toBe(reopened)
  expect(getSelection()!.toString()).toBe('Original')
  expect(text.isConnected).toBe(true)
  await act(async () => getSelection()!.removeAllRanges())
  expect(reopened.window.navigation.older).toBeTruthy()
  read.mockClear()
  await act(async () => { await f.view().earlier(3) })
  expect(read.mock.calls[0]![0].cursor).toBe(requestRelativeConversationView(reopened.window.navigation.older!))
  expect(f.view().snapshot!.window.revision).toBeGreaterThan(reopened.window.revision)
})

it.each(['tail', 'different identity', 'different Host'])('opens latest on a replacement reader for the %s without borrowing a previous position', async scenario => {
  const f = await fixture(), next = f.replaceClient()
  await f.render()
  await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
  const prior = f.view().snapshot!
  await f.render(false)
  const readingPosition = vi.fn(() => scenario === 'tail' ? 'tail' as const : { kind: 'record' as const, id: prior.units[0]!.records[0]!.reference!.source.recordId, offset: 0 })
  const read = vi.spyOn(next, 'readAgentConversation')
  const hostId = scenario === 'different Host' ? 'other' : f.ref.hostId
  if (hostId !== f.ref.hostId) read.mockRejectedValue(new Error('Other Host unavailable'))
  await f.render(true, next, { readingPosition, ...(scenario === 'different identity' ? { identity: 'other' } : {}) }, hostId)
  await until(() => read.mock.calls.length > 0 && !f.view().loading)
  expect(read.mock.calls[0]![0]).toEqual({ ...f.ref, hostId, processDetails: 'deferred', limit: 100, maxBytes: expect.any(Number) })
  expect(readingPosition).toHaveBeenCalledTimes(scenario === 'tail' ? 1 : 0)
  if (hostId !== f.ref.hostId) {
    expect(f.view().snapshot).toBeNull()
    expect(f.host.textContent).not.toContain('Original readable body')
  } else {
    await until(() => f.view().inspect().watch.bound)
    expect(f.view().inspect().watch).toMatchObject({ closed: false, windowId: f.view().snapshot!.window.id })
  }
})

it.each(['layout', 'segment', 'different native source'] as const)('reopens the captured original with a colliding native ID (%s)', async scenario => {
  const f = await fixture(), next = f.replaceClient(), agentSessionId = f.ref.agentSessionId
  await f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
    id: 'original-0', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Captured reply',
    content: 'Original captured reply', status: 'complete', createdAt: 2, updatedAt: 2
  } }, { source: 'agentmux', observedAt: 2 }, 'local')
  await f.render()
  await until(() => Boolean(f.host.textContent?.includes('Original captured reply') && !f.view().loading))
  const rows = f.view().reading!.records.filter(row => row.rawId === 'original-0')
  expect(rows).toHaveLength(2)
  const captured = rows.find(row => row.source.kind === 'captured')!
  await f.render(false)
  if (scenario === 'different native source') {
    const replacement = { kind: 'provider' as const, providerId: 'claude', sessionId: 'new-native', transcriptPath: join(f.root, 'new.jsonl') }
    await writeFile(replacement.transcriptPath, '')
    const metadata = (await f.store.readMetadata(agentSessionId))!
    await f.store.compareAndSwapMetadata(metadata, { ...metadata, nativeHandle: replacement, updatedAt: metadata.updatedAt + 1 })
  }
  const read = vi.spyOn(next, 'readAgentConversation')
  await f.render(true, next, { readingPosition: () => scenario === 'segment'
    ? { kind: 'segment', id: JSON.stringify(['item', captured.rawId]), offset: 0 }
    : { kind: 'layout', id: captured.id, offset: 0 } })
  await until(() => f.view().inspect().watch.bound && !f.view().loading)
  expect(read.mock.calls[0]![0].record).toEqual({ ...f.ref, source: { kind: 'captured', recordId: 'original-0' } })
  expect(f.host.textContent).toContain('Original captured reply')
})

async function independentHistories() {
  const first = await fixture(), other = await fixture()
  expect(other.ref).toEqual(first.ref)
  for (const f of [first, other]) {
    const agentSessionId = f.ref.agentSessionId
    await f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
      id: 'same-record', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
      content: f === first ? 'First original' : 'Different history', status: 'complete', createdAt: 2, updatedAt: 2
    } }, { source: 'agentmux', observedAt: 2 }, 'local')
  }
  await first.render()
  await until(() => Boolean(first.host.textContent?.includes('First original') && first.view().inspect().watch.bound && !first.view().loading))
  return { first, other }
}

it('rejects a replacement reader with another captured epoch even if it can locate the same record ID', async () => {
  const { first, other } = await independentHistories()
  const prior = first.view().snapshot!, row = first.view().reading!.records.find(record => record.source.kind === 'captured')!
  await first.render(false)
  await first.render(true, other.client, { readingPosition: () => ({ kind: 'layout', id: row.id, offset: 0 }) })
  await until(() => Boolean(first.view().error || first.view().snapshot !== prior))
  expect(first.view().snapshot).toBe(prior)
  expect(first.host.textContent).toContain('First original')
  expect(first.host.textContent).not.toContain('Different history')
  expect(first.view().error).toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await first.dispose()
})

it('keeps the same native record readable when an independent captured epoch changes', async () => {
  const { first, other } = await independentHistories()
  const prior = first.view().snapshot!
  await first.render(false)
  const read = vi.spyOn(other.client, 'readAgentConversation')
  await first.render(true, other.client, { readingPosition: () => ({ kind: 'record', id: 'original-0', offset: 0 }) })
  await until(() => first.view().inspect().watch.bound && !first.view().loading)
  const epoch = (snapshot: typeof prior) => snapshot.scope.sources.find(source => source.kind === 'captured')?.epoch
  expect(epoch(prior)).toBeTruthy()
  expect(epoch(first.view().snapshot!)).not.toEqual(epoch(prior))
  expect(read.mock.calls[0]![0].record).toMatchObject({ ...first.ref, source: { kind: 'native', recordId: 'original-0' } })
  expect(first.host.textContent).toContain('Original readable body 0')
  await first.dispose()
})

it.each(['missing', 'unmeasurable'])('retains the accepted frame when the protected anchor is %s until explicit Current', async reason => {
  const f = await fixture(), next = f.replaceClient()
  await f.render()
  await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
  const prior = f.view().snapshot!, body = f.host.querySelector('.log-turn__body')
  await f.render(false)
  const read = vi.spyOn(next, 'readAgentConversation')
  await f.render(true, next, { readingPosition: () => reason === 'missing' ? { kind: 'record', id: 'outside-original-frame', offset: 0 } : null })
  expect(read).not.toHaveBeenCalled()
  expect(f.view().snapshot).toBe(prior)
  expect(f.host.querySelector('.log-turn__body')).toBe(body)
  expect(f.view().error?.message).toContain('The displayed window is retained.')
  await act(async () => { await f.view().returnToLatest() })
  expect(f.view().snapshot!.window.id).not.toBe(prior.window.id)
  expect(f.view().error).toBeNull()
})

it('retains previously read native records while the original captured checkpoint advances independently', async () => {
  const f = await fixture()
  await f.render()
  await until(() => Boolean(f.view().snapshot && !f.view().loading && f.host.textContent?.includes('Original readable body 0.')))
  const original = f.view().snapshot!
  const provider = f.client.providers.get('claude')
  f.client.providers.replace({ ...provider,
    readSessionHistoryPage: async () => { throw new Error('Original native page unavailable') },
    readConversationChanges: async () => { throw new Error('Original native changes unavailable') }
  })
  await act(async () => { await f.view().refresh() })
  expect(f.view().snapshot!.window.id).toBe(original.window.id)
  expect(f.view().error?.message).toContain('Original native page unavailable')
  expect(f.host.textContent).toContain('Original readable body 0.')
  expect(f.released).not.toContain(original.window.id)

  const content = 'A captured record after the original native source stopped responding'
  const readChanges = vi.spyOn(f.client, 'readConversationChanges')
  await act(async () => {
    const agentSessionId = f.session.agentSessionId
    await f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
      id: 'healthy-captured', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Captured reply', content,
      status: 'complete', createdAt: 2, updatedAt: 2
    } }, { source: 'agentmux', observedAt: 2 }, 'local')
    await f.view().changes()
  })
  await until(() => Boolean(f.host.textContent?.includes(content)))
  expect(readChanges).toHaveBeenCalledWith(expect.objectContaining({ ...f.ref, view: requestRelativeConversationView(original.window.view!), checkpoint: original.window.checkpoint }), expect.anything())
  expect(f.view().snapshot!.window.id).toBe(original.window.id)
  expect(f.host.textContent).toContain('Original readable body 0.')
  expect(f.view().snapshot!.coverage).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: expect.objectContaining({ kind: 'native' }), current: 'unavailable' })
  ]))
})

it('releases replaced accepted windows even when their exact observers never bound', async () => {
  const f = await fixture(), observe = f.client.observeConversation.bind(f.client)
  vi.spyOn(f.client, 'observeConversation').mockImplementation(async (input, listener, options) => {
    if (input.view) throw Object.assign(new Error('Controlled original view observer unavailable.'), { code: 'CONTROL_UNAVAILABLE' })
    return observe(input, listener, options)
  })
  await f.render(); await until(() => Boolean(f.view().snapshot && f.view().observationError && !f.view().loading))
  const first = f.view().snapshot!, body = f.host.querySelector('.log-turn__body')
  expect(body?.textContent).toContain('Original readable body')
  const originalRead = f.client.readAgentConversation.bind(f.client), waiting = gate()
  // Either source can finish first. Hold the replacement itself, including a single-page reply.
  let replacing = false
  vi.spyOn(f.client, 'readAgentConversation').mockImplementationOnce(async (input, options) => {
    const page = await originalRead(input, options)
    replacing = true
    await waiting.promise
    return page
  })
  let replacement!: Promise<void>
  try {
    await act(async () => { replacement = f.view().refresh(); await Promise.resolve() })
    await until(() => replacing)
    expect(f.view().snapshot!.window.id).toBe(first.window.id)
    expect(f.host.querySelector('.log-turn__body')).toBe(body)
  } finally { waiting.release(); await act(async () => { await replacement }) }
  const second = f.view().snapshot!
  expect(second.window.id).not.toBe(first.window.id)
  expect(f.host.querySelector('.log-turn__body')).toBe(body)
  await f.dispose(); await until(() => f.released.includes(first.window.id) && f.released.includes(second.window.id))
  await expect(f.replay(first)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  await expect(f.replay(second)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
})

it('admits a confirmed empty replacement source after reading its opening cursor', async () => {
  const f = await fixture()
  await f.render()
  await until(() => Boolean(f.view().snapshot && !f.view().loading && f.host.textContent?.includes('Original readable body')))
  const first = f.view().snapshot!
  const replacement = { kind: 'provider' as const, providerId: 'claude', sessionId: 'empty-native', transcriptPath: join(f.root, 'empty.jsonl') }
  await writeFile(replacement.transcriptPath, '')
  const metadata = (await f.store.readMetadata(f.ref.agentSessionId))!
  await f.store.compareAndSwapMetadata(metadata, { ...metadata, nativeHandle: replacement, updatedAt: metadata.updatedAt + 1 })
  await act(async () => { await f.view().selectSource({ providerId: replacement.providerId, nativeSessionId: replacement.sessionId }) })
  const next = f.view().snapshot!
  expect(next.window.id).not.toBe(first.window.id)
  expect(next.units).toHaveLength(0)
  expect(next.window.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining({ kind: 'native', checkpoint: expect.objectContaining({ source: { providerId: 'claude', nativeSessionId: replacement.sessionId } }) }))
  expect(next.coverage.flatMap(source => source.gaps)).toEqual([])
  expect(f.host.textContent).not.toContain('Original readable body')
  await until(() => f.released.includes(first.window.id))
})

it('pins the displayed window and Range while a replacement is held, then parks only the admitted window', async () => {
  const f = await fixture(); await f.render(); await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
  const first = f.view().snapshot!, body = f.host.querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8); getSelection()!.addRange(range)
  f.hold(true); await act(async () => { await f.view().refresh() })
  expect(f.view().held).toBe(true); expect(f.host.querySelector('.log-turn__body')).toBe(body)
  expect(getSelection()!.toString()).toBe('Original')
  expect((await f.replay(first)).window.id).toBe(first.window.id)
  const held = f.view().inspect().pending!; expect(held.window.id).not.toBe(first.window.id)
  f.hold(false); await act(async () => f.view().acceptHeld())
  await until(() => f.released.includes(first.window.id))
  expect(f.view().snapshot!.window.id).toBe(held.window.id)
  await f.render(false); expect((await f.replay(held)).window.id).toBe(held.window.id)
  expect(getSelection()!.toString()).toBe('Original')
  await f.render(); await until(() => !f.view().loading)
  expect(f.view().snapshot!.window.id).toBe(held.window.id)
  await f.dispose(); await until(() => f.released.includes(held.window.id))
})

it('cancels a held exact-record candidate without releasing its original rollback window', async () => {
  const f = await fixture(); await f.render(); await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
  const first = f.view().snapshot!, body = f.host.querySelector('.log-turn__body'), controller = new AbortController()
  const target = first.units[0]!.records[0]!.reference!
  f.hold(true); await act(async () => { await f.view().selectRecord(target, { signal: controller.signal }) })
  expect(f.view().held).toBe(true)
  const candidate = f.view().inspect().pending!
  expect((await f.replay(first)).window.id).toBe(first.window.id)
  await act(async () => controller.abort(new Error('The original location intent was cancelled.')))
  await until(() => !f.view().held && f.released.includes(candidate.window.id))
  expect(f.view().snapshot!.window.id).toBe(first.window.id); expect(f.host.querySelector('.log-turn__body')).toBe(body)
  expect((await f.replay(first)).window.id).toBe(first.window.id)
  await expect(f.replay(candidate)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
})

async function parkedReader() {
  const f = await fixture()
  const idle = () => {
    const state = f.view().inspect()
    return state.snapshot?.window.checkpoint.frontier.cuts.length === 2 && state.watch.bound && !state.watch.binding &&
      !state.loading && !state.inFlight && !state.dirty
  }
  await f.render()
  await until(idle)
  const parked = f.view().snapshot!
  await f.render(false)
  return { f, idle, parked }
}

it('does not resample a completed parked batch on a quiet view', async () => {
  const { f, idle } = await parkedReader()
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  await f.render()
  await until(idle)
  expect(await changes.mock.results[0]!.value).toMatchObject({ more: false })
  expect(changes.mock.calls.map(([input]) => input.refreshSources)).toEqual([undefined, undefined])
})

it.each(['read first', 'watch first', 'notified'] as const)('continues the pending native read after an empty joint refresh, prioritizing queued writes (%s)', async order => {
  const { f, idle, parked } = await parkedReader(), { agentSessionId } = f.ref
  await f.appendNative('pending-native')
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'first', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
    content: 'First captured reply.', status: 'complete', createdAt: 2, updatedAt: 2 } })
  const slow = gate(), first = gate(), deliver = gate()
  const provider = f.client.providers.get('claude'), native = provider.readConversationChanges!.bind(provider)
  const reads = vi.spyOn(provider as Required<Pick<typeof provider, 'readConversationChanges'>>, 'readConversationChanges')
    .mockImplementation(async context => { await slow.promise; return native(context) })
  const read = f.client.readConversationChanges.bind(f.client), observe = f.client.observeConversation.bind(f.client)
  vi.spyOn(f.client, 'observeConversation').mockImplementationOnce(async (...args) => {
    if (order !== 'watch first') await first.promise
    const handle = await observe(...args)
    first.release()
    return handle
  })
  let refresh: Awaited<ReturnType<typeof read>> | undefined
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    if (order === 'watch first') await first.promise
    const page = await read(...args)
    first.release()
    if (args[0].refreshSources) { refresh = page; await deliver.promise }
    return page
  })
  try {
    await f.render()
    await until(() => Boolean(refresh))
    expect(f.host.textContent).toContain('First captured reply.')
    expect(refresh).toMatchObject({ update: 'unchanged', more: true, checkpoint: f.view().snapshot!.window.checkpoint })
    if (order === 'notified') {
      await act(async () => {
        await f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
          id: 'during-refresh', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
          content: 'New captured reply.', status: 'complete', createdAt: 3, updatedAt: 3 } }, { source: 'agentmux', observedAt: 3 }, 'local')
      })
      await until(() => f.view().inspect().watch.invalidations > 0)
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { deliver.release(); await changes.mock.results[1]!.value })
    if (order === 'notified') await act(async () => vi.advanceTimersByTimeAsync(50))
    vi.useRealTimers()
    const continuation = order === 'notified' ? 3 : 2
    if (order === 'notified') {
      expect(changes.mock.calls[2]![0].source?.kind).toBe('captured')
      await until(() => Boolean(f.host.textContent?.includes('New captured reply.')))
    }
    expect(changes).toHaveBeenCalledTimes(continuation + 1)
    expect(changes.mock.calls[2]![0]).toMatchObject({ checkpoint: refresh!.checkpoint, view: requestRelativeConversationView(refresh!.window.view!) })
    const accepted = order === 'notified' ? await changes.mock.results[2]!.value : refresh!
    const request = changes.mock.calls[continuation]![0]
    expect(request.checkpoint).toEqual(accepted.checkpoint)
    expect(request.source).toBeUndefined()
    expect(request.refreshSources).toBeUndefined()
    expect(reads.mock.calls.filter(([context]) => !context.signal?.aborted)).toHaveLength(1)
    slow.release()
    await until(idle)
    expect(f.view().snapshot!.window.id).toBe(parked.window.id)
    expect(f.host.textContent).toContain('pending-native')
    // Only a native read retained across the refresh owes another check of its advanced cut.
    const advanced = await changes.mock.results[continuation]!.value
    expect(advanced.more).toBe(order === 'watch first')
    expect(advanced.checkpoint).not.toEqual(refresh!.checkpoint)
    if (advanced.more) expect(changes.mock.calls[continuation + 1]![0].checkpoint).toEqual(advanced.checkpoint)
    expect(reads).toHaveBeenCalledTimes(2)
    expect(changes).toHaveBeenCalledTimes(continuation + 1 + Number(advanced.more))
    expect(changes.mock.calls.filter(([input]) => input.refreshSources)).toHaveLength(1)
  } finally { vi.useRealTimers(); slow.release(); first.release(); deliver.release() }
})

it('coalesces both live cuts into one joint sample after reactivation', async () => {
  const { f, idle, parked } = await parkedReader()
  const watch = vi.spyOn(f.client, 'observeConversation')
  await f.render()
  await until(idle)
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  const notify = watch.mock.calls[0]![1]
  await act(async () => {
    for (let i = 0; i < 100; i++) for (const source of parked.scope.sources) {
      notify({ ...f.ref, sourceHostId: parked.sourceHostId, source, kind: 'invalidated' })
    }
  })
  await until(idle)
  expect(changes.mock.calls[0]![0]).toMatchObject({ checkpoint: parked.window.checkpoint, refreshSources: true })
  expect(changes.mock.calls.filter(([input]) => input.refreshSources)).toHaveLength(1)
})

it('finishes a fragmented changes response when its first page beats the pending notification timer', async () => {
  const { f, idle, parked } = await parkedReader(), { agentSessionId } = f.ref
  await f.render()
  await until(idle)
  const content = 'Fragmented response. '.repeat(4000)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'fragmented', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
    content, status: 'complete', createdAt: 2, updatedAt: 2 } })
  const first = gate(), rest = gate(), read = f.client.readConversationChanges.bind(f.client)
  let continuation: string | null | undefined
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (input, options) => {
    if (input.cursor) await rest.promise
    const page = await read({ ...input, maxBytes: 32 * 1024 }, options)
    if (continuation === undefined) { continuation = page.nextCursor; await first.promise }
    return page
  })
  try {
    await act(async () => { void f.view().changes() })
    await until(() => continuation !== undefined)
    expect(continuation).toBeTruthy()
    const before = f.view().inspect().watch.invalidations
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      await f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
        id: 'during-transfer', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
        content: 'Received during transfer.', status: 'complete', createdAt: 3, updatedAt: 3 } },
        { source: 'agentmux', observedAt: 3 }, 'local')
      expect(f.view().inspect().watch.invalidations).toBe(before + 1)
      first.release()
    })
    expect(changes.mock.calls[1]![0].cursor).toBe(continuation)
    await act(async () => vi.runOnlyPendingTimersAsync())
    expect(changes).toHaveBeenCalledTimes(2)
    expect(changes.mock.calls[1]![1]?.signal?.aborted).toBe(false)
    vi.useRealTimers()
    rest.release()
    await until(idle)
    const inputs = changes.mock.calls.map(([input]) => input)
    const pages = await Promise.all(changes.mock.results.map(result => result.value))
    const end = pages.findIndex(page => page.window.complete)
    expect(end).toBeGreaterThan(0)
    expect(inputs.slice(1, end + 1).map(input => input.cursor)).toEqual(pages.slice(0, end).map(page => page.nextCursor))
    // The notification is first after assembly. A slower peer can still
    // require one whole-window continuation, as reported by the final page.
    const source = parked.scope.sources.find(source => source.kind === 'captured')
    expect(source).toBeDefined()
    const tail = inputs.slice(end + 1)
    expect(tail.map(input => input.source)).toEqual(pages[end]!.more ? [source, undefined] : [source])
    for (const [index, input] of tail.entries()) {
      expect(input.cursor).toBeUndefined()
      expect(input.refreshSources).toBeUndefined()
      expect(input.checkpoint).toEqual(pages[end + index]!.window.checkpoint)
    }
    expect(pages[end + 1]!.window.revision).toBeGreaterThan(pages[end]!.window.revision)
    expect(f.view().snapshot!.window.id).toBe(parked.window.id)
    expect(f.view().reading!.captured.items.map(item => [item.id, item.content])).toEqual([
      ['fragmented', content], ['during-transfer', 'Received during transfer.']])
    expect(f.host.textContent).toContain('Received during transfer.')
  } finally { vi.useRealTimers(); first.release(); rest.release() }
})

it.each(['before reply', 'during continuation', 'after continuation commit'])('samples the installation gap when the physical subscription opens %s', async order => {
  const { f, idle, parked } = await parkedReader()
  await f.appendNative('parked-original')
  const delayedReceipt = order === 'after continuation commit' ? gate() : null
  if (delayedReceipt) {
    const { agentSessionId } = f.ref
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: 'committed', agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
      content: 'Already committed.', status: 'complete', createdAt: 2, updatedAt: 2 } })
  }
  const entering = gate(), install = gate(), deliver = gate(), slow = gate()
  const provider = f.client.providers.get('claude'), watch = provider.observeSessionHistory!.bind(provider)
  const peer = f.store[readCapturedProcessHistory].bind(f.store)
  const peerReads: AbortSignal[] = []
  let sampled = false
  vi.spyOn(provider as Required<Pick<typeof provider, 'observeSessionHistory'>>, 'observeSessionHistory').mockImplementationOnce(async context => {
    entering.release(); await install.promise
    return watch(context)
  })
  vi.spyOn(f.store, readCapturedProcessHistory).mockImplementation(async (...args) => {
    if (args[1]?.afterSequence !== undefined) { peerReads.push(args[3]!); await slow.promise }
    return peer(...args)
  })
  const read = f.client.readConversationChanges.bind(f.client)
  const replay = vi.spyOn(f.client, 'readAgentConversation')
  let committed: Awaited<ReturnType<typeof read>> | undefined
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    await entering.promise
    const page = await read(...args)
    if (args[0].refreshSources && !sampled) { sampled = true; await deliver.promise }
    else if (delayedReceipt && sampled && !committed) { committed = page; await delayedReceipt.promise }
    return page
  })
  try {
    await f.render()
    await until(() => sampled)
    expect(f.view().inspect().watch.bound).toBe(false)
    expect(f.host.textContent).toContain('parked-original')
    if (order !== 'before reply') {
      deliver.release()
      await until(() => changes.mock.calls.length >= 3)
      if (delayedReceipt) {
        slow.release()
        await until(() => Boolean(committed))
        expect(committed!.window.revision).toBeGreaterThan(f.view().snapshot!.window.revision)
      }
      expect(f.view().inspect().inFlight).toBe(true)
      expect(changes.mock.calls[2]![1]?.signal?.aborted).toBe(false)
    }
    await f.appendNative('before-subscription')
    install.release()
    await until(() => f.view().inspect().watch.bound)
    if (order === 'before reply') expect(changes).toHaveBeenCalledTimes(2)
    deliver.release()
    if (delayedReceipt) {
      await until(idle)
      expect(f.host.textContent).toContain('Already committed.')
      expect(f.host.textContent).toContain('before-subscription')
      await expect(changes.mock.results[3]!.value).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
      expect(changes.mock.calls[4]![0]).toMatchObject({ checkpoint: committed!.window.checkpoint, refreshSources: true })
      await act(async () => { delayedReceipt.release(); await changes.mock.results[2]!.value })
    } else {
      await until(() => Boolean(f.host.textContent?.includes('before-subscription')))
      expect(peerReads.filter(signal => !signal.aborted)).toHaveLength(1)
    }
    if (order !== 'before reply') expect(changes.mock.calls[2]![1]?.signal?.aborted).toBe(true)
    slow.release()
    await until(idle)
    expect(f.view().inspect().watch.invalidations).toBe(0)
    expect(f.view().snapshot!.window.id).toBe(parked.window.id)
    expect(f.view().reading!.historyPage!.items.map(item => item.id)).toContain('before-subscription')
    expect(f.host.textContent).toContain('before-subscription')
    expect(f.view().error).toBeNull()
    expect(replay).toHaveBeenCalledTimes(delayedReceipt ? 1 : 0)
    expect(peerReads).toHaveLength(2)
    const refreshes = changes.mock.calls.map(([input]) => input.refreshSources)
    if (delayedReceipt) {
      expect(f.view().reading!.captured.items.map(item => item.id)).toEqual(['committed'])
      const refreshed = await changes.mock.results[4]!.value
      expect(refreshes).toEqual([undefined, true, undefined, true, true, ...(refreshed.more ? [undefined] : [])])
    } else {
      expect(refreshes).toEqual(order === 'before reply' ?
        [undefined, true, true, undefined] : [undefined, true, undefined, true, undefined])
    }
  } finally { entering.release(); install.release(); deliver.release(); slow.release(); delayedReceipt?.release() }
})

it.each([
  ['captured', 'read first'], ['captured', 'watch first'], ['native', 'read first'], ['native', 'watch first'],
  ['captured', 'late ACK'], ['native', 'late ACK'],
  ['captured', 'late wake'], ['native', 'late wake'],
] as const)('receives a second %s original during watch opening while its peer is slow (%s)', async (fast, order) => {
  const { f, idle, parked } = await parkedReader(), { agentSessionId } = f.ref
  const append = (id: string, time: number) => fast === 'native' ? f.appendNative(id) :
    f.client['persistAndPublishTimeline']({ type: 'append', agentSessionId, item: {
      id, agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
      content: id, status: 'complete', createdAt: time, updatedAt: time } }, { source: 'agentmux', observedAt: time }, 'local')
  await append('parked-original', 2)
  const slow = gate(), subscribed = gate(), reply = gate(), binding = gate(), deliver = gate()
  let slowReads = 0, more: boolean | undefined
  const waitForPeer = async () => { slowReads++; await slow.promise }
  if (fast === 'captured') {
    const provider = f.client.providers.get('claude'), read = provider.readConversationChanges!.bind(provider)
    vi.spyOn(provider as Required<Pick<typeof provider, 'readConversationChanges'>>, 'readConversationChanges').mockImplementation(async context => { await waitForPeer(); return read(context) })
  } else {
    const read = f.store[readCapturedProcessHistory].bind(f.store)
    vi.spyOn(f.store, readCapturedProcessHistory).mockImplementation(async (...args) => {
      if (args[1]?.afterSequence !== undefined) await waitForPeer()
      return read(...args)
    })
  }
  const read = f.client.readConversationChanges.bind(f.client), observe = f.client.observeConversation.bind(f.client)
  vi.spyOn(f.client, 'observeConversation').mockImplementationOnce(async (...args) => {
    const handle = await observe(...args)
    subscribed.release(); await binding.promise
    return handle
  })
  const samples: boolean[] = []
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    if (args[0].refreshSources) samples.push(f.view().inspect().watch.bound)
    await subscribed.promise
    const page = await read(...args)
    if (more === undefined) { more = page.more; await reply.promise }
    else await deliver.promise
    return page
  })
  try {
    await f.render()
    await until(() => slowReads > 0 && more !== undefined)
    expect(more).toBe(true)
    if (order === 'late wake') {
      await act(async () => reply.release())
      await until(() => changes.mock.calls.length >= 2)
    }
    const before = f.view().inspect().watch.invalidations
    await act(async () => { await append('during-opening', 3) })
    await until(() => f.view().inspect().watch.invalidations > before)
    await act(async () => (order === 'watch first' ? binding : reply).release())
    if (order === 'late ACK' || order === 'late wake') {
      await until(() => changes.mock.calls.length >= 2)
      expect(f.view().inspect().watch).toMatchObject({ bound: false, binding: true })
    }
    await act(async () => (order === 'watch first' ? reply : binding).release())
    await until(() => f.view().inspect().watch.bound)
    deliver.release()
    await until(() => changes.mock.calls.length >= 2)
    if (order === 'late wake') expect(changes.mock.calls[1]![0].refreshSources).toBe(true)
    else expect(changes.mock.calls[1]![0].source?.kind).toBe(fast)
    await until(() => Boolean(f.host.textContent?.includes('during-opening')))
    expect(slowReads).toBe(1)
    slow.release()
    await until(idle)
    expect(f.view().snapshot!.window.id).toBe(parked.window.id)
    expect(f.view().error).toBeNull()
    const reading = f.view().reading!
    const originals = fast === 'native' ? reading.historyPage!.items : reading.captured.items
    for (const id of ['parked-original', 'during-opening']) {
      expect(originals.filter(item => item.id === id)).toHaveLength(1)
      expect(f.host.textContent).toContain(id)
    }
    expect(samples).toEqual(order === 'late wake' ? [false, true] : [true])
    expect(slowReads).toBeLessThanOrEqual(2)
  } finally { slow.release(); subscribed.release(); reply.release(); binding.release(); deliver.release() }
})

it.each(['read first', 'watch first', 'notified', 'held', 'left'] as const)('closes only the parked read/watch gap before the next timer (%s)', async order => {
  const { f, parked } = await parkedReader(), { agentSessionId } = f.ref
  const append = (id: string, time: number) => f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id, agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
    content: id, status: 'complete', createdAt: time, updatedAt: time } })
  await append('While parked', 2)
  const read = f.client.readConversationChanges.bind(f.client), observe = f.client.observeConversation.bind(f.client)
  const reply = gate(), subscribe = gate(), binding = gate(), catchUp = gate()
  let pageReady = false, watchReady = false
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementationOnce(async (...args) => {
    const page = await read(...args)
    pageReady = true; await reply.promise
    return page
  }).mockImplementationOnce(async (...args) => { await catchUp.promise; return read(...args) })
  const watch = vi.spyOn(f.client, 'observeConversation').mockImplementationOnce(async (...args) => {
    await subscribe.promise
    const handle = await observe(...args)
    watchReady = true; await binding.promise
    return handle
  })
  const source = parked.scope.sources.find(value => value.kind === 'captured')!
  const notify = () => act(async () => {
    for (let i = 0; i < 100; i++) watch.mock.calls[0]![1]({ ...f.ref, sourceHostId: parked.sourceHostId, source, kind: 'invalidated' })
  })
  try {
    f.hold(order === 'held')
    await f.render()
    await until(() => pageReady && watch.mock.calls.length === 1)
    expect(watch.mock.calls[0]![0].view).toBe(parked.window.view)
    expect(changes.mock.calls[0]![0].checkpoint).toEqual(parked.window.checkpoint)
    // No notification can cover a write after the page but before subscription.
    await append('During handoff', 3)
    subscribe.release()
    await until(() => watchReady)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wake = { ...f.ref, sourceHostId: parked.sourceHostId, source, kind: 'invalidated' as const }
    for (const key of ['agentSessionId', 'hostId', 'sourceHostId']) watch.mock.calls[0]![1]({ ...wake, [key]: 'other' })
    expect(f.view().inspect().dirty).toBe(false)
    const watchFirst = order === 'watch first' || order === 'notified'
    await act(async () => (watchFirst ? binding : reply).release())
    expect(changes).toHaveBeenCalledTimes(1)
    if (order === 'left') await f.render(false)
    if (order === 'notified') await notify()
    await act(async () => (watchFirst ? reply : binding).release())
    if (order === 'notified') {
      expect(changes).toHaveBeenCalledTimes(1)
      await act(async () => vi.runOnlyPendingTimersAsync())
      expect(changes.mock.calls[1]![0].source).toEqual(source)
    }
    if (order === 'held' || order === 'left') {
      await act(async () => vi.runOnlyPendingTimersAsync())
      expect(changes).toHaveBeenCalledTimes(1)
      if (order === 'left') return
      expect(f.view().snapshot).toBe(parked)
      expect(f.view().held).toBe(true)
      f.hold(false)
      await act(async () => f.view().acceptHeld())
    }
    expect(changes).toHaveBeenCalledTimes(2)
    expect(f.host.textContent).toContain('While parked')
    expect(changes.mock.calls[1]![0].checkpoint).toEqual(f.view().snapshot!.window.checkpoint)
    vi.useRealTimers()
    catchUp.release()
    await until(() => !f.view().inspect().inFlight && !f.view().inspect().dirty)
    expect(f.view().error).toBeNull()
    expect(f.view().reading!.captured.items.map(item => item.id)).toContain('During handoff')
    expect(f.host.textContent).toContain('During handoff')
    expect(f.view().snapshot!.window.id).toBe(parked.window.id)
    changes.mockClear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await notify()
    expect(f.view().inspect().watch.invalidations).toBeGreaterThanOrEqual(100)
    expect(changes).not.toHaveBeenCalled()
    await act(async () => vi.runOnlyPendingTimersAsync())
    expect(changes).toHaveBeenCalledTimes(1)
    expect(changes.mock.calls[0]![0].source).toEqual(source)
    vi.useRealTimers()
    await until(() => !f.view().inspect().inFlight && !f.view().inspect().dirty)
  } finally {
    vi.useRealTimers()
    reply.release(); subscribe.release(); binding.release(); catchUp.release()
  }
})

it.each(['cancelling a held location', 'superseding a pending watch with a failed selection'] as const)('resumes an interrupted change on the original view after %s', async interruption => {
  const f = await fixture(); await f.render()
  await until(() => {
    const state = f.view().inspect()
    return state.snapshot?.window.checkpoint.frontier.cuts.length === 2 && state.watch.bound && !state.watch.binding &&
      !state.loading && !state.inFlight && !state.dirty
  })
  const first = f.view().snapshot!, reply = gate(), opening = gate()
  const read = f.client.readConversationChanges.bind(f.client)
  const changes = vi.spyOn(f.client, 'readConversationChanges').mockImplementationOnce(async (...args) => {
    await reply.promise
    return read(...args)
  })
  const content = 'Captured while locating an earlier message'
  const mutation = { type: 'append', agentSessionId: f.ref.agentSessionId, item: {
    id: 'during-location', agentSessionId: f.ref.agentSessionId, kind: 'assistant_message', source: 'agentmux', title: 'Reply',
    content, status: 'complete', createdAt: 2, updatedAt: 2
  } } as const
  try {
    if (interruption === 'cancelling a held location') {
      await f.store.applyTimelineMutation(mutation)
      await act(async () => { void f.view().changes() })
      expect(changes).toHaveBeenCalledTimes(1)
      const controller = new AbortController()
      f.hold(true)
      await act(async () => { await f.view().selectRecord(first.units[0]!.records[0]!.reference!, { signal: controller.signal }) })
      expect(f.view().held).toBe(true)
      f.hold(false)
      await act(async () => controller.abort())
    } else {
      await act(async () => f.client['persistAndPublishTimeline'](mutation, { source: 'agentmux', observedAt: 2 }, 'local'))
      await until(() => changes.mock.calls.length === 1)
      expect(changes.mock.calls[0]![0].source?.kind).toBe('captured')
      const observe = f.client.observeConversation.bind(f.client)
      let binding = false
      vi.spyOn(f.client, 'observeConversation').mockImplementationOnce(async (...args) => {
        const handle = await observe(...args)
        binding = true; await opening.promise
        return handle
      })
      const target = { providerId: 'claude', nativeSessionId: 'native-main' } as const
      let superseded!: Promise<void>
      await act(async () => { superseded = f.view().selectSource(target) })
      await until(() => binding)
      expect(f.view().inspect().watch).toMatchObject({ binding: true, windowId: first.window.id })
      vi.spyOn(f.client, 'readAgentConversation').mockRejectedValueOnce(new Error('Newer selection failed'))
      await act(async () => { await f.view().selectSource(target) })
      expect(f.view().error?.message).toBe('Newer selection failed')
      await act(async () => { opening.release(); await superseded })
    }
    await until(() => Boolean(f.host.textContent?.includes(content)))
    expect(f.view().snapshot!.window.id).toBe(first.window.id)
    expect(f.view().inspect().watch).toMatchObject({ bound: true, closed: false, windowId: first.window.id })
    expect(changes.mock.calls.map(([input]) => input.checkpoint)).toEqual([first.window.checkpoint, first.window.checkpoint])
    expect(changes.mock.calls[1]![0].source).toEqual(changes.mock.calls[0]![0].source)
  } finally { opening.release(); reply.release() }
})

it.each(['complete', 'partial'] as const)('releases a late %s candidate after a newer original window owns presentation', async representation => {
  const largeBody = representation === 'partial' ? ' Original message.'.repeat(5000) : ''
  const f = await fixture(4, largeBody), original = f.client.readAgentConversation.bind(f.client), waiting = gate()
  let armed = false, entered = false, candidate: Awaited<ReturnType<typeof original>> | undefined
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
    if (armed && !input.cursor) {
      armed = false
      candidate = await original({ ...input, ...(representation === 'partial' ? { maxBytes: 32 * 1024 } : {}) }, options)
      entered = true; await waiting.promise
      return candidate
    }
    return original(input, options)
  })
  try {
    await f.render(); await until(() => Boolean(f.view().snapshot && !f.view().loading && !f.view().inspect().dirty))
    if (representation === 'partial') await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
      item: { id: 'captured-extra', agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook',
        status: 'complete', title: 'Original captured reply', content: largeBody, createdAt: 1, updatedAt: 1 } })
    armed = true
    let abandoned!: Promise<void>
    await act(async () => { abandoned = f.view().refresh(); await Promise.resolve() })
    await until(() => entered)
    expect(candidate!.window.complete).toBe(representation === 'complete')
    await act(async () => { await f.view().refresh() })
    const accepted = f.view().snapshot!, body = f.host.querySelector('.log-turn__body')
    expect(accepted.window.id).not.toBe(candidate!.window.id)
    waiting.release(); await act(async () => { await abandoned })
    await until(() => f.released.includes(candidate!.window.id))
    expect(f.view().snapshot).toBe(accepted); expect(f.host.querySelector('.log-turn__body')).toBe(body)
    await expect(f.client.readAgentConversation({ ...f.ref, view: candidate!.window.replay, processDetails: 'deferred' })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  } finally { waiting.release() }
})
