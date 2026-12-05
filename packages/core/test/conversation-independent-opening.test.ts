import { holdSourceOpening, settledConversationOpening, type HistoryPageProvider } from './helpers/settled-conversation-opening.js'
import { join } from 'node:path'
import { promiseHooks } from 'node:v8'
import { expect, it, vi } from 'vitest'
import { readCapturedHistoryOpening } from '../src/captured-history.js'
import { consumeConversationWindowPage, requestRelativeConversationView, type AgentConversationReadPage, type ConversationWindowSnapshot, type ConversationWindowAssembly } from '../src/conversation-changes.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { jsonl, nativeHistoryFixture, seedUnrelatedHistory } from './fixtures/native-history-session.js'

function bodies(page: AgentConversationReadPage | ConversationWindowSnapshot) {
  const frame = 'units' in page ? { kind: 'complete' as const, snapshot: page } : consumeConversationWindowPage(page)
  if (frame.kind !== 'complete') throw Error('The two small source records must fit one complete reading frame')
  return frame.snapshot.units.flatMap(unit => unit.records.flatMap(({ original }) => {
    if (original.kind === 'native') return original.item.contentParts.flatMap(part => part.kind === 'text' ? [part.text] : [])
    return original.kind === 'captured' ? [original.item.content] : []
  }))
}

// Only count continuations created by readers that have already cancelled.
// A race lost to abort can still wake up when the shared page finally arrives.
async function cancelledReaders(read: (signal: AbortSignal) => Promise<unknown>) {
  const { ConversationReaderState } = await import('../src/conversation-reader.js')
  const original = ConversationReaderState.prototype.get
  const lookup = vi.spyOn(ConversationReaderState.prototype, 'get')
  const created = new WeakSet<object>()
  try {
    for (let i = 0; i < 16; i++) {
      const entered = holdSourceOpening(), controller = new AbortController()
      lookup.mockImplementationOnce(function (this: InstanceType<typeof ConversationReaderState>, ...args) {
        const view = original.apply(this, args)
        // Limit observation to this reader's synchronous attachment to the
        // view. Exclude RPC teardown, other requests and the test harness.
        const stop = promiseHooks.onInit(promise => { created.add(promise) })
        queueMicrotask(() => stop())
        entered.resolve()
        return view
      })
      const waiting = read(controller.signal)
      await Promise.race([entered.promise, waiting])
      controller.abort()
      await expect(waiting).rejects.toMatchObject({ code: 'CONTROL_CANCELLED' })
    }
  } finally { lookup.mockRestore() }
  return created
}

it.each([
  { held: 'native', empty: false, selected: false }, { held: 'captured', empty: false, selected: false },
  { held: 'native', empty: true, selected: false }, { held: 'captured', empty: true, selected: false },
  { held: 'captured', empty: false, selected: true }
] as const)('opens a verified frame over Unix while $held waits (ready source empty=$empty, selected native=$selected)', async ({ held, empty, selected }) => {
  const f = await nativeHistoryFixture('claude', empty && held === 'captured' ? '' : jsonl([{ type: 'user', uuid: 'native-original', sessionId: 'native-main',
    message: { role: 'user', content: 'Native original' } }]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  try {
    if (!empty || held === 'captured') await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
      id: 'captured-original', agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
      title: 'Captured original', content: 'Captured original', createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const entered = holdSourceOpening(), resume = holdSourceOpening()
    const wait = <A extends unknown[], T>(run: (...args: A) => Promise<T>) => async (...args: A) => {
      entered.resolve(); await resume.promise; return await run(...args)
    }
    const provider = f.client.providers.get('claude') as HistoryPageProvider
    const nativePage = provider.readSessionHistoryPage.bind(provider), capturedPage = f.store[readCapturedHistoryOpening].bind(f.store)
    const reader = held === 'native'
      ? vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(wait(nativePage))
      : vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(wait(capturedPage))
    let first: AgentConversationReadPage | undefined, release: string | undefined, watch: { dispose(): Promise<void> } | undefined
    const source = { providerId: 'claude', nativeSessionId: 'native-main' }
    const opening = rpc.call('agent.conversation.inspect', { ...ref, ...(selected ? { nativeSource: source } : {}) }).then(page => { first = page; release = page.window.view! })
    try {
      await entered.promise
      const ready = held === 'native' ? 'captured' : 'native'
      await vi.waitFor(() => expect(first && bodies(first)).toEqual(empty ? [] : [ready === 'native' ? 'Native original' : 'Captured original']), { timeout: 1500 })
      const original = first!
      expect(original.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual([ready])
      if (selected) {
        expect(original.scope.sources).toContainEqual({ kind: 'native', ...source })
        expect(original.window.checkpoint.frontier.cuts).toEqual([{ kind: 'native', checkpoint: expect.objectContaining({ source }) }])
      }
      const pending = original.coverage.find(source => source.source.kind === held)
      expect(pending).toMatchObject({ current: 'partial', gaps: [{ code: 'AGENT_CONVERSATION_SOURCE_OPENING', continuation: expect.any(String) }] })
      const cancelled = empty ? await cancelledReaders(signal =>
        rpc.call('agent.conversation.inspect', { ...ref, cursor: pending!.gaps[0]!.continuation! }, { signal })) : undefined
      const events = vi.fn()
      watch = await rpc.subscribe('agent.conversation.watch', { ...ref, view: release! }, { onInitial() {}, onEvent: events })
      events.mockClear()
      let wakeups = 0
      const stop = cancelled && promiseHooks.onBefore(promise => { if (cancelled.has(promise)) wakeups++ })
      try {
        resume.resolve()
        await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
          kind: 'invalidated', code: 'AGENT_CONVERSATION_SOURCE_OPENING_READY', source: expect.objectContaining({ kind: held }) }) })))
        expect(wakeups, 'Delivering the original page must not wake cancelled readers').toBe(0)
      } finally { stop?.() }
      const next = await rpc.call('agent.conversation.changes', { ...ref, view: release!, checkpoint: original.window.checkpoint })
      expect(next.window.id).toBe(original.window.id)
      expect(next.window.revision).toBeGreaterThan(original.window.revision)
      expect(bodies(next).sort()).toEqual(empty ? [held === 'native' ? 'Native original' : 'Captured original'] : ['Captured original', 'Native original'])
      expect(next.window.checkpoint.frontier.cuts).toEqual(expect.arrayContaining([...original.window.checkpoint.frontier.cuts]))
      expect(next.window.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
      expect(next.scope.sources).toContainEqual({ kind: 'native', providerId: 'claude', nativeSessionId: 'native-main' })
      const captured = next.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')
      expect(next.scope.sources).toContainEqual({ kind: 'captured', epoch: captured?.epoch })
      release = next.window.view!
      expect(reader).toHaveBeenCalledTimes(1)
    } finally {
      resume.resolve()
      try { await opening; await watch?.dispose(); if (release) await rpc.call('agent.conversation.release', { ...ref, view: release }) }
      finally { reader.mockRestore(); await rpc.dispose() }
    }
  } finally { await server.stop(); await f.close() }
})

it('keeps original Earlier receipts and both remaining page chains when the other opening joins a visited view', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 4 }, (_, i) => ({
    type: 'user', uuid: 'n' + i, sessionId: 'native-main', message: { role: 'user', content: 'native ' + i }
  }))))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, resume = holdSourceOpening()
  let view: string | undefined
  try {
    for (let i = 0; i < 3; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId,
      item: { id: 'c' + i, agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
        title: 'Captured', content: 'captured ' + i, createdAt: i + 1, updatedAt: i + 1 } })
    const captured = f.store[readCapturedHistoryOpening].bind(f.store)
    vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await resume.promise; return captured(...args) })
    const read = async (cursor?: string) => {
      let assembly: ConversationWindowAssembly | undefined
      for (;;) {
        const page = await f.client.readAgentConversation({ ...ref, limit: 1, ...(cursor ? { cursor } : {}) })
        view = page.window.view ?? page.window.replay
        const frame = consumeConversationWindowPage(page, assembly)
        if (frame.kind === 'complete') return frame.snapshot
        assembly = frame.pending; cursor = page.nextCursor!
      }
    }
    const pending = (page: ConversationWindowSnapshot) => page.coverage.flatMap(source => source.gaps)
      .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')!.continuation!
    const first = await read()
    expect(bodies(first)).toEqual(['native 3'])
    const earlier = await read(first.window.navigation.older!)
    expect(bodies(earlier)).toEqual(['native 3', 'native 2'])
    await expect(read(pending(first))).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    resume.resolve()
    let accepted = await read(pending(earlier))
    expect(accepted.window.id).toBe(earlier.window.id)
    expect(bodies(accepted)).toEqual(expect.arrayContaining(['native 3', 'native 2', 'captured 2']))
    const replay = await read(first.window.replay)
    expect(replay.scope).toEqual(first.scope)
    expect(bodies(replay)).toEqual(['native 3'])
    for (let visit = 0; accepted.window.navigation.older && visit < 8; visit++) accepted = await read(accepted.window.navigation.older)
    expect(accepted.window.navigation.older).toBeNull()
    expect(bodies(accepted).sort()).toEqual(['captured 0', 'captured 1', 'captured 2', 'native 0', 'native 1', 'native 2', 'native 3'])
  } finally { resume.resolve(); if (view) await f.client.releaseConversationView({ ...ref, view }); await f.close() }
})

it('releasing the first view cancels its active pending-source continuation', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'n', sessionId: 'native-main', message: { role: 'user', content: 'one' } }]))
  const resume = holdSourceOpening(), entered = holdSourceOpening(), ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  try {
    const read = f.store[readCapturedHistoryOpening].bind(f.store)
    vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { entered.resolve(); await resume.promise; return read(...args) })
    const first = await f.client.readAgentConversation(ref)
    await entered.promise
    const cursor = first.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')!.continuation!
    const { ConversationReaderState } = await import('../src/conversation-reader.js')
    const original = ConversationReaderState.prototype.get, reading = holdSourceOpening()
    const lookup = vi.spyOn(ConversationReaderState.prototype, 'get').mockImplementation(function (this: InstanceType<typeof ConversationReaderState>, ...args) {
      const result = original.apply(this, args); reading.resolve(); return result
    })
    try {
      const waiter = f.client.readAgentConversation({ ...ref, cursor }).then(() => null, error => error)
      await reading.promise
      await f.client.releaseConversationView({ ...ref, view: first.window.view! })
      const aborted = await waiter
      expect(aborted?.name).toBe('AbortError')
      await expect(f.client.readAgentConversation({ ...ref, cursor })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    } finally { lookup.mockRestore() }
  } finally { resume.resolve(); await f.close() }
})

it.each([false, true])('cancelling a cursor preserves its concurrent reader and original result (deferred=%s)', async deferred => {
  const { ConversationBackfillDeferred, ConversationReaderState, readAgentConversation } = await import('../src/conversation-reader.js')
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'n', sessionId: 'native-main', message: { role: 'user', content: 'native' } }]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const state = new ConversationReaderState(), resume = holdSourceOpening()
  try {
    const error = new ConversationBackfillDeferred()
    const nativePage = vi.fn(async () => {
      await resume.promise
      if (deferred) throw error
      return f.client.sessionHistoryPage(ref.agentSessionId)
    })
    const unexpected = async () => { throw Error('Only the original page should be read') }
    const port = { state, descriptor: { ...ref, state: 'active' as const, history: f.session }, nativePage,
      capturedOpening: () => f.store[readCapturedHistoryOpening](ref.agentSessionId, 30), captured: unexpected,
      nativeChanges: unexpected, nativeCheckpoint: unexpected, nativeRecord: unexpected }
    const first = await readAgentConversation(ref, port)
    const cursor = first.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')!.continuation!
    const controller = new AbortController()
    const retained = readAgentConversation({ ...ref, cursor }, port)
    const cancelled = readAgentConversation({ ...ref, cursor }, { ...port, signal: controller.signal })
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    resume.resolve()
    if (deferred) {
      await expect(retained).rejects.toBe(error)
      await expect(readAgentConversation({ ...ref, cursor }, port)).rejects.toBe(error)
    } else {
      const next = await retained
      expect(next.window.id).toBe(first.window.id)
      expect(bodies(next)).toEqual(['native'])
    }
    expect(nativePage).toHaveBeenCalledTimes(1)
  } finally { resume.resolve(); state.dispose(); await f.close() }
})

it('admits both original pages in one frame when both are already available', async () => {
  const { ConversationReaderState, readAgentConversation } = await import('../src/conversation-reader.js')
  const state = new ConversationReaderState()
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'n', sessionId: 'native-main', message: { role: 'user', content: 'native' } }]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  try {
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId,
      item: { id: 'c', agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
        title: 'Captured', content: 'captured', createdAt: 1, updatedAt: 1 } })
    const native = await f.client.sessionHistoryPage(ref.agentSessionId), captured = await f.store[readCapturedHistoryOpening](ref.agentSessionId, 30)
    const unexpected = async () => { throw Error('The original source page is already available') }
    const page = await readAgentConversation(ref, { state, descriptor: { ...ref, state: 'active', history: f.session },
      nativePage: async () => native, capturedOpening: async () => captured, captured: unexpected,
      nativeChanges: unexpected, nativeCheckpoint: unexpected, nativeRecord: unexpected })
    expect(bodies(page).sort()).toEqual(['captured', 'native'])
    expect(page.window.revision).toBe(1)
    expect(page.window.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
    expect(page.coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')).toBe(false)
  } finally { state.dispose(); await f.close() }
})

it('reuses the accepted native body when an independently opened captured stream confirms its first epoch', async () => {
  const nativeText = 'Original native evidence 中🙂. '.repeat(1_600)
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'native-original', sessionId: 'native-main',
    message: { role: 'user', content: nativeText } }]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  const resume = holdSourceOpening()
  const original = f.store[readCapturedHistoryOpening].bind(f.store)
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
    await resume.promise
    return await original(...args)
  })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const first = await rpc.call('agent.conversation.inspect', { ...ref, maxBytes: 1024 * 1024 })
      const opened = consumeConversationWindowPage(first)
      if (opened.kind !== 'complete') throw Error('Expected the original readable window.')
      const base = opened.snapshot
      expect(bodies(base)).toEqual([nativeText])
      expect(base.scope.sources).toContainEqual({ kind: 'captured' })
      expect(base.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['native'])
      const events = vi.fn()
      const watch = await rpc.subscribe('agent.conversation.watch', { ...ref, view: base.window.view! }, {
        onInitial() {}, onEvent: events
      })
      try {
        resume.resolve()
        await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
          kind: 'invalidated', source: expect.objectContaining({ kind: 'captured' }) }) })))
        const receipt = await rpc.call('agent.conversation.changes', { ...ref, maxBytes: 16 * 1024,
          view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint })
        expect(receipt.items).toEqual([{ kind: 'base', from: 0, count: 1 }])
        expect(receipt.window.id).toBe(base.window.id)
        expect(() => consumeConversationWindowPage(receipt, undefined, structuredClone(base))).toThrow()
        const foreignCut = structuredClone(receipt)
        foreignCut.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')!.checkpoint.cursor = 'another-original-cut'
        expect(() => consumeConversationWindowPage(foreignCut, undefined, base)).toThrow()
        const merged = consumeConversationWindowPage(receipt, undefined, base)
        if (merged.kind !== 'complete') throw Error('The retained body must take one small receipt.')
        expect(merged.snapshot.units[0]).toBe(base.units[0])
        expect(merged.snapshot.window.checkpoint.frontier.cuts).toEqual(expect.arrayContaining([...base.window.checkpoint.frontier.cuts]))
        const captured = merged.snapshot.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
        expect(captured.epoch).toEqual(expect.any(String))
        expect(merged.snapshot.scope.sources).toContainEqual({ kind: 'captured', epoch: captured.epoch })
        const complete = await rpc.call('agent.conversation.inspect', { ...ref, view: merged.snapshot.window.view!, maxBytes: 1024 * 1024 })
        expect(bodies(complete)).toEqual([nativeText])
        await rpc.call('agent.conversation.release', { ...ref, view: merged.snapshot.window.view! })
      } finally { await watch.dispose() }
    } finally { await rpc.dispose() }
  } finally { resume.resolve(); await server.stop(); await f.close() }
})

it.each([false, true])('joins the native first page on its original Unix view while four unrelated readers are held (captured=%s)', async (captured) => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'native-first', sessionId: 'native-main',
    message: { role: 'user', content: 'Native first page' } }]))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: ref.hostId, client: f.client }] })
  const blockers = Array.from({ length: 4 }, holdSourceOpening)
  const resumeFirstPage = holdSourceOpening()
  const background: ReturnType<typeof f.client.sessionHistoryPage>[] = []
  let restoreProviderRead: (() => void) | undefined
  try {
    const unrelated = await seedUnrelatedHistory(f)
    if (captured) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
      id: 'captured-first', agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
      title: 'Captured first page', content: 'Captured first page', createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
    const provider = f.client.providers.get('claude') as HistoryPageProvider, original = provider.readSessionHistoryPage.bind(provider)
    let occupied = 0, completed = 0
    const providerReads = vi.spyOn(provider, 'readSessionHistoryPage').mockImplementation(async request => {
      await (request.agentSessionId === unrelated ? blockers[occupied++]!.promise : resumeFirstPage.promise)
      const page = await original(request)
      if (request.agentSessionId === unrelated) completed++
      return page
    })
    restoreProviderRead = () => providerReads.mockRestore()
    const openingReads = () => providerReads.mock.calls.filter(([request]) => request.agentSessionId === ref.agentSessionId)
    const startBackground = async () => {
      for (const _ of blockers) {
        const read = f.client.sessionHistoryPage(unrelated, { limit: 1 })
        void read.catch(() => {})
        background.push(read)
      }
      await vi.waitFor(() => expect(occupied).toBe(4))
    }
    if (captured) await startBackground()

    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    let view: string | undefined, watch: { dispose(): Promise<void> } | undefined
    try {
      const first = await rpc.call('agent.conversation.inspect', ref)
      view = first.window.view!
      expect(first.coverage.find(source => source.source.kind === 'native')).toMatchObject({
        current: 'partial', gaps: [{ code: 'AGENT_CONVERSATION_SOURCE_OPENING', continuation: expect.any(String) }]
      })
      expect(bodies(first)).toEqual(captured ? ['Captured first page'] : [])
      const events = vi.fn()
      watch = await rpc.subscribe('agent.conversation.watch', { ...ref, view }, { onInitial() {}, onEvent: events })
      await vi.waitFor(() => expect(openingReads()).toHaveLength(1))
      if (!captured) await startBackground()
      expect(providerReads).toHaveBeenCalledTimes(5)
      await expect(f.client.sessionHistoryPage(unrelated)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUSY' })
      resumeFirstPage.resolve()
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
        kind: 'invalidated', code: 'AGENT_CONVERSATION_SOURCE_OPENING_READY', source: expect.objectContaining({ kind: 'native' })
      }) })))

      const joined = await rpc.call('agent.conversation.changes', { ...ref, view, checkpoint: first.window.checkpoint })
      view = joined.window.view!
      expect(joined.window.id).toBe(first.window.id)
      expect(bodies(joined).sort()).toEqual(captured ? ['Captured first page', 'Native first page'] : ['Native first page'])
      expect(joined.window.checkpoint.frontier.cuts).toEqual(expect.arrayContaining([...first.window.checkpoint.frontier.cuts]))
      expect(joined.coverage.find(source => source.source.kind === 'native')?.gaps).toEqual([])
      expect(openingReads().map(([request]) => request.cursor)).toEqual([undefined])
      expect(completed).toBe(0)
      expect(f.controls.length).toBeGreaterThan(0)
      for (const control of f.controls) expect(control).not.toHaveBeenCalled()
      for (const blocker of blockers) blocker.resolve()
      expect(await Promise.all(background)).toEqual(blockers.map(() => expect.objectContaining({
        agentSessionId: unrelated, items: [expect.objectContaining({ id: 'unrelated-original' })]
      })))
    } finally {
      try { await watch?.dispose(); if (view) await rpc.call('agent.conversation.release', { ...ref, view }) }
      finally { await rpc.dispose() }
    }
  } finally {
    resumeFirstPage.resolve()
    for (const blocker of blockers) blocker.resolve()
    await Promise.allSettled(background)
    restoreProviderRead?.()
    await server.stop()
    await f.close()
  }
})

it('Earlier progresses on the original Unix cursor and only releases the extra permit after cancelled I/O settles', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({
    type: 'user', uuid: 'original-' + index, sessionId: 'native-main',
    message: { role: 'user', content: 'Original history ' + index }
  }))
  const f = await nativeHistoryFixture('claude', jsonl(rows))
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: ref.hostId, client: f.client }] })
  const blockers = Array.from({ length: 4 }, holdSourceOpening)
  const finishCancelledRead = holdSourceOpening()
  const background: Promise<unknown>[] = []
  let restoreProviderRead: (() => void) | undefined
  try {
    const unrelated = await seedUnrelatedHistory(f)
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const input = { ...ref, limit: 2, maxBytes: 256 * 1024 }
      const first = await settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), input)
      expect(bodies(first)).toEqual(['Original history 5', 'Original history 4'])
      expect(first.window.navigation.older).toBeTruthy()
      const cursor = requestRelativeConversationView(first.window.navigation.older!)
      const accepted = consumeConversationWindowPage(first)
      if (accepted.kind !== 'complete') throw Error('The original opening must be complete.')
      const provider = f.client.providers.get('claude') as HistoryPageProvider, original = provider.readSessionHistoryPage.bind(provider)
      let occupied = 0, interactiveReads = 0, completed = 0, inFlight = 0, peak = 0
      const providerReads = vi.spyOn(provider, 'readSessionHistoryPage').mockImplementation(async request => {
        peak = Math.max(peak, ++inFlight)
        try {
          if (request.agentSessionId === unrelated) await blockers[occupied++]!.promise
          else if (interactiveReads++ === 0) await finishCancelledRead.promise
          request.signal.throwIfAborted()
          const page = await original(request)
          if (request.agentSessionId === unrelated) completed++
          return page
        } finally { inFlight-- }
      })
      restoreProviderRead = () => providerReads.mockRestore()
      for (const _ of blockers) background.push(f.client.sessionHistoryPage(unrelated, { limit: 1 }))
      await vi.waitFor(() => expect(occupied).toBe(4))
      const inspect = vi.spyOn(f.client, 'readAgentConversation')
      const cancelled = new AbortController()
      const cancelledRead = rpc.call('agent.conversation.inspect', { ...input, cursor }, { signal: cancelled.signal })
        .then(() => false, () => true)
      await vi.waitFor(() => expect(interactiveReads).toBe(1))
      cancelled.abort()
      expect(await cancelledRead).toBe(true)
      await vi.waitFor(() => expect(providerReads.mock.calls[4]?.[0]?.signal.aborted).toBe(true))
      const active = rpc.call('agent.conversation.inspect', { ...input, cursor })
      let settled = false
      void active.then(() => { settled = true }, () => { settled = true })
      await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2))
      expect(inspect.mock.calls[1]![0].cursor).toEqual(inspect.mock.calls[0]![0].cursor)
      inspect.mockRestore()
      expect(settled).toBe(false)
      expect(providerReads).toHaveBeenCalledTimes(5)
      finishCancelledRead.resolve()
      let earlier = await active
      expect(peak).toBe(5)
      expect(earlier.window.id).toBe(first.window.id)
      expect(earlier.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'native'))
        .toEqual(first.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'native'))
      let frame = consumeConversationWindowPage(earlier, undefined, accepted.snapshot)
      for (let part = 0; part < 4 && frame.kind === 'pending'; part++) {
        earlier = await rpc.call('agent.conversation.inspect', { ...input, cursor: earlier.nextCursor! })
        frame = consumeConversationWindowPage(earlier, frame.pending, accepted.snapshot)
      }
      if (frame.kind !== 'complete') throw Error('The original Earlier window must complete after the slot is released.')
      expect(bodies(frame.snapshot)).toEqual(['Original history 5', 'Original history 4', 'Original history 3', 'Original history 2'])
      expect(providerReads.mock.calls.slice(4).map(([request]) => [request.agentSessionId, request.cursor])).toEqual([
        [ref.agentSessionId, expect.any(String)], [ref.agentSessionId, providerReads.mock.calls[4]![0].cursor]
      ])
      expect(completed).toBe(0)
      await rpc.call('agent.conversation.release', { ...ref, view: earlier.window.view! })
    } finally { await rpc.dispose() }
  } finally {
    finishCancelledRead.resolve()
    for (const blocker of blockers) blocker.resolve()
    await Promise.allSettled(background)
    restoreProviderRead?.()
    await server.stop()
    await f.close()
  }
})
