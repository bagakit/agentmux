import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { afterEach, expect, it, vi } from 'vitest'
import { consumeConversationWindowPage, CONVERSATION_MAX_READ_BYTES, type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation-changes.js'
import type { ConversationObservation } from '../src/conversation-changes.js'
import { AgentMuxError } from '../src/errors.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { transientHistoryFixture } from './helpers/transient-history-fixture.js'

afterEach(() => { vi.restoreAllMocks() })

function complete(page: Parameters<typeof consumeConversationWindowPage>[0]) {
  const result = consumeConversationWindowPage(page)
  expect(result.kind).toBe('complete')
  if (result.kind !== 'complete') throw new Error('This small original source must fit one complete frame')
  return result.snapshot
}
const originals = (snapshot: ReturnType<typeof complete>) => snapshot.units.flatMap(unit => unit.records.map(record => record.reference?.source.recordId))

it('Pi original public window consumes linked native appends through its own same-page changes cut', async () => {
  const message = (id: string, parentId: string | null) => ({ type: 'message', id, parentId,
    message: { role: 'user', content: [{ type: 'text', text: 'Same original native input.' }] } })
  const f = await nativeHistoryFixture('pi', cwd => jsonl([
    { type: 'session', version: 3, id: 'native-main', cwd }, message('original', null)
  ]))
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const appended = jsonl([message('same-body-new', 'original'), message('untimed-new', 'same-body-new')])
  try {
    const initial = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(originals(complete(initial))).toEqual(['original'])
    await appendFile(f.path, appended)
    const changed = await f.client.readConversationChanges({ ...ref, checkpoint: initial.window.checkpoint, view: initial.window.view! })
    expect(changed.order.direction).toBe('newest-first')
    expect(originals(complete(changed)), JSON.stringify({ coverage: changed.coverage }))
      .toEqual(['untimed-new', 'same-body-new', 'original'])
    expect(complete(changed).units.flatMap(unit => unit.records).every(record =>
      record.original.kind === 'native' && record.reference?.source.kind === 'native' &&
      record.reference.source.providerId === 'pi' && record.reference.source.nativeSessionId === 'native-main')).toBe(true)
    expect(await f.store.loadMetadata()).toEqual(metadata)
    expect((await f.bytes()).native).toEqual(Buffer.concat([f.before.native, Buffer.from(appended)]))
    expect(f.controls).toHaveLength(6)
    f.controls.forEach(control => expect(control).not.toHaveBeenCalled())
  } finally { await f.close() }
})

it.each(['metadata', 'witness'] as const)('unified reading consumes the original active transient source and recovers after %s uncertainty', async kind => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  const observations: ConversationObservation[] = []
  try {
    observer = await f.client.observeConversation(ref, value => observations.push(value))
    expect(observer.scope.sources.filter(source => source.kind === 'native')).toEqual([{ kind: 'native', ...f.source }])
    expect(f.discover).toHaveBeenCalledOnce()
    const initial = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect({ sources: initial.scope.sources.filter(source => source.kind === 'native'), ids: originals(complete(initial)) })
      .toEqual({ sources: [{ kind: 'native', ...f.source }], ids: ['original'] })
    f.fail(kind); f.invalidate()
    await vi.waitFor(() => expect(f.changes).toHaveLength(1))
    expect(f.changes[0]).toMatchObject({ kind: 'unavailable', source: f.source,
      code: kind === 'metadata' ? 'EIO' : 'AGENT_SESSION_STORE_BUSY' })
    expect(observations).toMatchObject([{ kind: 'unavailable', source: { kind: 'native', ...f.source },
      code: kind === 'metadata' ? 'EIO' : 'AGENT_SESSION_STORE_BUSY' }])
    expect(observer.closed.aborted).toBe(false)
    expect(f.released).not.toHaveBeenCalled()
    await expect(f.client.writeAgent({ agentSessionId: ref.agentSessionId, expectedRun: f.retained.run, source: 'user', data: 'x' }))
      .resolves.toMatchObject({ appliedByteRange: { startByte: 0, endByte: 1 } })
    expect(f.input).toHaveBeenCalledOnce()
    await f.append(); f.invalidate()
    await vi.waitFor(() => expect(f.changes).toHaveLength(2))
    expect(f.changes[1]).toEqual({ kind: 'invalidated', agentSessionId: ref.agentSessionId, source: f.source })
    expect(observations).toMatchObject([{ kind: 'unavailable' }, { kind: 'invalidated', source: { kind: 'native', ...f.source } }])
    const recovered = await f.client.readConversationChanges({ ...ref, checkpoint: initial.window.checkpoint, view: initial.window.view! })
    expect(recovered.order.direction).toBe('newest-first')
    expect(originals(complete(recovered))).toEqual(['later', 'original'])
    expect(recovered.scope).toEqual(initial.scope)
    expect(f.released).not.toHaveBeenCalled()
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce(); expect(f.input).toHaveBeenCalledOnce()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(await f.store.loadMetadata()).toEqual(metadata)
  } finally { observer?.dispose(); await f.close() }
})

it('a fresh public current observation and its first unified read share the original unsaved native source', async () => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  let bound: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  try {
    observer = await f.client.observeConversation(ref, () => {})
    expect(observer.scope.sources.filter(source => source.kind === 'native')).toEqual([{ kind: 'native', ...f.source }])
    const initial = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(initial.scope).toEqual(observer.scope)
    expect(originals(complete(initial))).toEqual(['original'])
    bound = await f.client.observeConversation({ ...ref, view: initial.window.view! }, () => {})
    expect(bound.scope).toEqual(initial.scope)
    observer.dispose()
    expect(bound.closed.aborted).toBe(false)
    expect(f.released).not.toHaveBeenCalled()
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce()
    expect(f.input).not.toHaveBeenCalled()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(await f.store.loadMetadata()).toEqual(metadata)
    bound.dispose()
    expect(f.released).toHaveBeenCalledOnce()
    // Once this original consumer releases its resource, ordinary saved reads
    // have no operation-local current witness to borrow and never probe Runtime.
    const saved = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(originals(complete(saved))).toEqual(['old'])
    expect(f.discover).toHaveBeenCalledOnce()
  } finally { bound?.dispose(); observer?.dispose(); await f.close() }
})

it('an accepted original view keeps its exact saved watch while another current observation owns a different source', async () => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined, current: typeof observer
  const observations: ConversationObservation[] = []
  try {
    const initial = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(originals(complete(initial))).toEqual(['old'])
    expect(f.discover).not.toHaveBeenCalled()
    expect(f.kernel.status).not.toHaveBeenCalled()
    current = await f.client.observeConversation(ref, () => {})
    expect(current.scope.sources).toContainEqual({ kind: 'native', ...f.source })
    observer = await f.client.observeConversation({ ...ref, view: initial.window.view! }, value => observations.push(value))
    expect(observer.scope).toEqual(initial.scope)
    expect(f.observe.mock.calls.map(([context]) => context.source.nativeSessionId)).toEqual(['native-main', 'retained-old'])
    const [savedWatch] = f.observe.mock.calls[1]!
    savedWatch.onChange({ kind: 'invalidated', source: savedWatch.source })
    expect(observations).toEqual([expect.objectContaining({ kind: 'invalidated', source: { kind: 'native', ...savedWatch.source } })])
    expect(observer.coverage.find(value => value.source.kind === 'native')?.current).not.toBe('unavailable')
    expect(f.discover).toHaveBeenCalledOnce()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(f.input).not.toHaveBeenCalled()
    expect(await f.store.loadMetadata()).toEqual(metadata)
  } finally { observer?.dispose(); current?.dispose(); await f.close() }
})

it('a new current observation rediscovers its source after the exact view takes custody of the previous witness', async () => {
  const f = await transientHistoryFixture()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  let exact: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined, current: typeof exact
  try {
    current = await f.client.observeConversation(ref, () => {})
    const page = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(originals(complete(page))).toEqual(['original'])
    exact = await f.client.observeConversation({ ...ref, view: page.window.view! }, () => {})
    current.dispose()
    expect(f.observe).toHaveBeenCalledOnce()
    expect(f.released).not.toHaveBeenCalled()

    const saved = f.retained.nativeHandle
    if (saved?.kind !== 'provider') throw new Error('The fixture requires a saved native locator')
    f.discover.mockResolvedValueOnce({ handle: saved, assertCurrent: f.witness })
    current = await f.client.observeConversation(ref, () => {})
    expect(f.discover).toHaveBeenCalledTimes(2)
    expect(current.scope.sources).toContainEqual({ kind: 'native', providerId: saved.providerId, nativeSessionId: saved.sessionId })
    expect(f.observe.mock.calls.map(([context]) => context.source.nativeSessionId)).toEqual(['native-main', 'retained-old'])
    expect(originals(complete(await f.client.readAgentConversation({ ...ref, view: page.window.view! })))).toEqual(['original'])
    expect(exact.closed.aborted).toBe(false)
    expect(f.input).not.toHaveBeenCalled()
  } finally { exact?.dispose(); current?.dispose(); await f.close() }
})

it('an active current witness cannot redirect an accepted view, signed replay, exact record, or original changes cut', async () => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  try {
    const saved = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    const accepted = complete(saved), oldRecord = accepted.units[0]!.records[0]!.reference!
    expect(originals(accepted)).toEqual(['old'])
    expect(f.discover).not.toHaveBeenCalled()
    expect(f.kernel.status).not.toHaveBeenCalled()
    observer = await f.client.observeConversation(ref, () => {})
    expect(observer.scope.sources.filter(source => source.kind === 'native')).toEqual([{ kind: 'native', ...f.source }])
    for (const selection of [{ view: saved.window.view! }, { cursor: saved.window.replay }, { record: oldRecord },
      { nativeSource: { providerId: 'claude', nativeSessionId: 'retained-old' } }]) {
      const original = selection.nativeSource
        ? await settledConversationOpening(input => f.client.readAgentConversation(input), { ...ref, ...selection })
        : await f.client.readAgentConversation({ ...ref, ...selection })
      expect(original.scope).toEqual(saved.scope)
      expect(originals(complete(original))).toEqual(['old'])
    }
    const unchanged = await f.client.readConversationChanges({ ...ref, view: saved.window.view!, checkpoint: saved.window.checkpoint })
    expect(unchanged.scope).toEqual(saved.scope)
    expect(originals(complete(unchanged))).toEqual(['old'])
    expect(observer.closed.aborted).toBe(false)
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce()
    expect(f.released).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(await f.store.loadMetadata()).toEqual(metadata)
  } finally { observer?.dispose(); await f.close() }
})

it('cancelling a fresh current watch releases its eventual original handle and allows a new observer without retaining its witness', async () => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  const originalObserve = f.observe.getMockImplementation()!
  let releaseOpening!: () => void
  const opening = new Promise<void>(resolve => { releaseOpening = resolve })
  f.observe.mockImplementationOnce(async context => {
    const handle = await originalObserve(context)
    await opening
    return handle
  })
  const controller = new AbortController(), cancellation = new Error('Original current consumer cancelled')
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  try {
    const pending = f.client.observeConversation(ref, () => {}, { signal: controller.signal })
    const cancelled = expect(pending).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_CANCELLED' })
    await vi.waitFor(() => expect(f.observe).toHaveBeenCalledOnce())
    controller.abort(cancellation)
    await cancelled
    expect(f.released).not.toHaveBeenCalled()
    releaseOpening()
    await vi.waitFor(() => expect(f.released).toHaveBeenCalledOnce())
    const saved = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(originals(complete(saved))).toEqual(['old'])
    expect(f.discover).toHaveBeenCalledOnce()
    observer = await f.client.observeConversation(ref, () => {})
    const current = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(current.scope).toEqual(observer.scope)
    expect(originals(complete(current))).toEqual(['original'])
    expect(observer.closed.aborted).toBe(false)
    expect(f.observe).toHaveBeenCalledTimes(2); expect(f.discover).toHaveBeenCalledTimes(2)
    expect(f.released).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(await f.store.loadMetadata()).toEqual(metadata)
  } finally { controller.abort(cancellation); releaseOpening(); observer?.dispose(); await f.close() }
})

it('uncertain current native qualification preserves the independent captured page and exact captured record', async () => {
  const f = await transientHistoryFixture()
  const metadata = await f.store.loadMetadata()
  const ref = { hostId: 'local', agentSessionId: f.retained.agentSessionId }
  const captured = { id: 'independent-captured', agentSessionId: ref.agentSessionId, kind: 'assistant_message' as const,
    source: 'native-hook' as const, status: 'complete' as const, title: 'Original captured reply',
    content: 'Independent captured content remains readable.', createdAt: 1, updatedAt: 1 }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: captured })
  let observer: Awaited<ReturnType<typeof f.client.observeConversation>> | undefined
  try {
    observer = await f.client.observeConversation(ref, () => {})
    f.fail('witness')
    const page = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    const snapshot = complete(page), record = snapshot.units.flatMap(unit => unit.records).find(record => record.original.kind === 'captured')
    expect(record?.original.item).toEqual(captured)
    // A single failed checkpoint can recover at the same-page original read.
    // Sustained native uncertainty must stay local to that independent source.
    f.witness.mockRejectedValue(new AgentMuxError('Private current witness is busy', 'AGENT_SESSION_STORE_BUSY'))
    const unavailable = await settledConversationOpening(input => f.client.readAgentConversation(input), ref)
    expect(complete(unavailable).units.flatMap(unit => unit.records).find(record => record.original.kind === 'captured')?.original.item).toEqual(captured)
    expect(unavailable.coverage.find(coverage => coverage.source.kind === 'native')).toMatchObject({
      current: 'unavailable', gaps: [{ code: 'AGENT_SESSION_STORE_BUSY' }] })
    if (!record?.reference) throw new Error('The independent original captured record must remain in the complete public frame')
    const exact = await f.client.readAgentConversation({ ...ref, record: record.reference })
    expect(originals(complete(exact))).toEqual([captured.id])
    expect(observer.closed.aborted).toBe(false)
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce()
    expect(f.released).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
    expect(f.client.agentSession(ref.agentSessionId).run).toEqual(f.retained.run)
    expect(f.client.agentSession(ref.agentSessionId).nativeHandle).toEqual(f.retained.nativeHandle)
    expect(await f.store.loadMetadata()).toEqual(metadata)
  } finally { observer?.dispose(); await f.close() }
})


async function assembled(read: (input: ConversationTimelineReadInput) => Promise<Parameters<typeof consumeConversationWindowPage>[0]>,
  input: ConversationTimelineReadInput): Promise<ConversationWindowSnapshot> {
  let cursor = input.cursor, pending: ConversationWindowAssembly | undefined
  for (;;) {
    const page = await read({ ...input, ...(cursor ? { cursor } : {}) })
    const result = consumeConversationWindowPage(page, pending)
    if (result.kind === 'complete') {
      const late = result.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      if (!late?.continuation) return result.snapshot
      cursor = late.continuation; pending = undefined
      continue
    }
    pending = result.pending
    cursor = page.nextCursor!
  }
}

it.each(['claude', 'pi'] as const)('keeps a full byte-limited %s native page adjacent to the original older records over Unix', async provider => {
  const body = 'z'.repeat(50_000)
  const ids = Array.from({ length: 90 }, (_, index) => 'row-' + index)
  const f = await nativeHistoryFixture(provider, cwd => jsonl([
    ...(provider === 'pi' ? [{ type: 'session', version: 3, id: 'native-main', cwd }] : []),
    ...ids.map((id, index) => provider === 'pi'
      ? { type: 'message', id, parentId: ids[index - 1] ?? null, message: { role: 'user', content: body } }
      : { type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: body } })
  ]))
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
    let token: string | undefined
    try {
      const read = (cursor?: string) => assembled(async input => {
        const page = await rpc.call('agent.conversation.inspect', input)
        token = page.window.view ?? page.window.replay
        return page
      }, { ...ref, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES, ...(cursor ? { cursor } : {}) })
      const first = await read()
      expect(originals(first)[0]).toBe(ids.at(-1))
      expect(first.window.navigation.older).toBeTruthy()
      // The file can grow while reading older pages. This navigation keeps its original cut.
      const later = provider === 'pi' ? { type: 'message', id: 'later', parentId: ids.at(-1), message: { role: 'user', content: 'later' } }
        : { type: 'user', uuid: 'later', sessionId: 'native-main', message: { role: 'user', content: 'later' } }
      await appendFile(f.path, jsonl([later]))
      const all = await read(first.window.navigation.older!)
      expect(originals(all)).toEqual([...ids].reverse())
      expect(all.window.navigation.older).toBeNull()
      expect(all.window.checkpoint).toEqual(first.window.checkpoint)
      expect(all.units.every(unit => unit.records[0]?.original.kind === 'native' &&
        unit.records[0].original.item.contentParts[0]?.kind === 'text' && unit.records[0].original.item.contentParts[0].text === body)).toBe(true)
    } finally {
      if (token) await rpc.call('agent.conversation.release', { ...ref, view: token })
      await rpc.dispose()
    }
  } finally { await server.stop(); await f.close() }
})

const revised = (uuid: string, content: string) => ({ type: 'user', uuid, sessionId: 'native-main', message: { role: 'user', content } })
const nativeBodies = (frame: ConversationWindowSnapshot) => frame.units.flatMap(unit => unit.records.flatMap(({ original }) =>
  original.kind === 'native' ? original.item.contentParts.flatMap(part => part.kind === 'text' ? [[original.item.id, part.text]] : []) : []))

it.each([2, 3])('visits a frozen Claude revision at its earliest position after cold opening and reopening with limit %i', async limit => {
  const f = await nativeHistoryFixture('claude', jsonl([revised('r', 'one'), revised('m', 'middle'), revised('r', 'two')]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId, limit }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      for (const version of ['two', 'three']) {
        const read = (cursor?: string) => assembled(input => rpc.call('agent.conversation.inspect', input), { ...ref, ...(cursor ? { cursor } : {}) })
        let frame = await read()
        const initial = frame
        expect(nativeBodies(frame).find(([id]) => id === 'r')).toEqual(['r', version])
        if (limit === 3 && version === 'two') expect(nativeBodies(frame)).toEqual([['m', 'middle'], ['r', 'two']])
        if (version === 'two') await appendFile(f.path, jsonl([revised('r', 'three')]))
        let pages = 0
        while (frame.window.navigation.older && pages++ < 4) frame = await read(frame.window.navigation.older)
        expect(frame.window.navigation.older).toBeNull()
        expect(frame.window.navigation.newer).toBeNull()
        expect(nativeBodies(frame)).toEqual([['m', 'middle'], ['r', version]])
        expect(frame.window.checkpoint).toEqual(initial.window.checkpoint)
        if (version === 'two') {
          const live = await assembled(input => rpc.call('agent.conversation.changes', {
            ...input, view: frame.window.view!, checkpoint: frame.window.checkpoint
          }), ref)
          expect(nativeBodies(live)).toEqual([['m', 'middle'], ['r', 'three']])
        }
        await rpc.call('agent.conversation.release', { hostId: ref.hostId, agentSessionId: ref.agentSessionId, view: frame.window.view! })
      }
    } finally { await rpc.dispose() }
  } finally { await server.stop(); await f.close() }
})

it('reopens a cold-revision body from its frozen page after the body has left the window', async () => {
  const neighbors = Array.from({ length: 1350 }, (_, index) => revised('m' + index, String(index)))
  const f = await nativeHistoryFixture('claude', jsonl([revised('r', 'one'), ...neighbors, revised('r', 'two')]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  try {
    const read = (cursor?: string) => assembled(input => f.client.readAgentConversation(input), { ...ref, limit: 100,
      maxBytes: CONVERSATION_MAX_READ_BYTES, ...(cursor ? { cursor } : {}) })
    let frame = await read()
    const initial = frame
    expect(nativeBodies(frame)[0]).toEqual(['r', 'two'])
    await appendFile(f.path, jsonl([revised('r', 'later')]))
    let visited = 0
    while (frame.window.navigation.older && visited++ < 16) frame = await read(frame.window.navigation.older)
    expect(frame.window.navigation.older).toBeNull()
    expect(nativeBodies(frame).at(-1)).toEqual(['r', 'two'])
    expect(frame.window.checkpoint).toEqual(initial.window.checkpoint)
    expect(frame.window.navigation.newer).toBeTruthy()
    while (frame.window.navigation.newer && visited++ < 32) frame = await read(frame.window.navigation.newer)
    expect(frame.window.navigation.newer).toBeNull()
    expect(nativeBodies(frame)[0]).toEqual(['m1349', '1349'])
    expect(nativeBodies(frame).some(([id]) => id === 'r')).toBe(false)
    await f.client.releaseConversationView({ ...ref, view: frame.window.view! })
  } finally { await f.close() }
}, 60000)
