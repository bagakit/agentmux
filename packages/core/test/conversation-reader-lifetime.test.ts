import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { consumeConversationWindowPage, type AgentConversationReadPage, type ConversationWindowAssembly } from '../src/conversation.js'
import { conversationReaderCli } from './helpers/conversation-reader-cli.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { ConversationReaderState } from '../src/conversation-reader.js'
import type { AgentMuxClient } from '../src/client.js'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const native = (id: string, body: string) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: body } })
async function fixture(body = 'Original complete body', earlier?: string, hostId = 'local') {
  const f = await nativeHistoryFixture('claude', jsonl([...(earlier ? [native('earlier', earlier)] : []), native('original', body)]))
  closes.push(f.close)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId, client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  return { ...f, rpc, ref: { hostId, agentSessionId: f.session.agentSessionId } }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
function holdPages(f: Fixture) {
  // The selected native source enters this original logical reader, not the public convenience method.
  const reader = f.client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }
  const original = reader.readSessionHistoryPage.bind(f.client), gates: Array<{ resolve(): void; reject(error: Error): void }> = []
  const pending: Promise<unknown>[] = []
  const spy = vi.spyOn(reader, 'readSessionHistoryPage').mockImplementation(async (...args: Parameters<typeof original>) => {
    // Delay delivery only after the actual Provider operation has completed.
    // Seventeen logical reads never bypass its physical read concurrency limit.
    const page = await original(...args), signal = args[1]?.signal
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal?.reason)
      const done = (error?: Error) => { signal?.removeEventListener('abort', abort); error ? reject(error) : resolve() }
      signal?.addEventListener('abort', abort, { once: true })
      gates.push({ resolve: () => done(), reject: error => done(error) })
      if (signal?.aborted) abort()
    })
    return page
  })
  const start = (input: { limit?: number; maxBytes?: number } = {}) => { const promise = f.rpc.call('agent.conversation.inspect', { ...f.ref, limit: 100, ...input }); pending.push(promise); void promise.catch(() => {}); return promise }
  closes.push(async () => { spy.mockRestore(); for (const gate of gates) gate.resolve(); await Promise.allSettled(pending) })
  return { gates, spy, start, wait: (count: number) => vi.waitFor(() => expect(gates).toHaveLength(count), { timeout: 5000 }) }
}
const untouched = (f: Fixture) => expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
async function resume(f: Fixture, view: string) {
  const result = await f.rpc.call('agent.conversation.inspect', { ...f.ref, view }).then(page => ({ page, error: undefined }), error => ({ page: undefined, error }))
  expect(result.error?.code ?? null, 'The exact response view must survive its active read handoff: ' + (result.error?.message ?? '')).toBeNull()
  expect(result.page).toBeDefined(); return result.page!
}

it('never reuses a changes page beyond the frozen upper checkpoint', async () => {
  const f = await fixture()
  const session = await f.store.readMetadata(f.ref.agentSessionId)
  await f.store.compareAndSwap(session!, { ...session!, nativeHandle: undefined })
  const append = (id: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.ref.agentSessionId, item: {
    id, agentSessionId: f.ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content: id,
    createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
  await append('base')
  const base = await f.rpc.call('agent.conversation.inspect', f.ref)
  await append('within-range')
  const narrow = (await f.rpc.call('agent.conversation.checkpoint', f.ref)).checkpoint
  await append('beyond-range')
  const wide = (await f.rpc.call('agent.conversation.checkpoint', f.ref)).checkpoint
  const request = { ...f.ref, view: base.window.view!, checkpoint: base.window.checkpoint }
  const larger = await f.rpc.call('agent.conversation.changes', { ...request, through: wide })
  expect(larger.checkpoint).toEqual(wide)
  const replay = await f.rpc.call('agent.conversation.changes', { ...request, through: wide, cursor: larger.window.replay })
  expect(replay).toEqual(larger)
  await expect(f.rpc.call('agent.conversation.changes', { ...request, through: narrow })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  const replayedBound = await f.rpc.call('agent.conversation.changes', { ...f.ref, checkpoint: request.checkpoint, through: narrow })
  expect(replayedBound.checkpoint).toEqual(narrow)
  expect(replayedBound.items.flatMap(entry => entry.kind === 'item' ? entry.item.records.map(record => record.original.item.id) : []))
    .toEqual(['within-range'])
  untouched(f)
})

it('keeps the accepted view frame, replay and watch across multiple unfinished candidates', async () => {
  const body = 'Original Unicode 中🙂. '.repeat(1800), f = await fixture(body, 'Earlier ' + body)
  const first = await f.rpc.call('agent.conversation.inspect', { ...f.ref, limit: 1, maxBytes: 256 * 1024 })
  expect(first.window.complete).toBe(true)
  expect(first.window.navigation.older).toBeTruthy()
  const input = { ...f.ref, limit: 1, maxBytes: 16 * 1024 }, older = { ...input, cursor: first.window.navigation.older! }
  const preserved = await f.rpc.call('agent.conversation.inspect', { ...older, preserveCurrent: true })
  const ordinary = await f.rpc.call('agent.conversation.inspect', older)
  await appendFile(f.path, jsonl([native('appended', body)]))
  const changed = await f.rpc.call('agent.conversation.changes', { ...input, view: first.window.view!, checkpoint: first.window.checkpoint })
  const pending = [preserved, ordinary, changed]
  expect(pending.map(page => [page.window.id, page.window.complete, page.window.revision]))
    .toEqual(Array.from({ length: 3 }, () => [first.window.id, false, first.window.revision + 1]))
  expect(new Set(pending.map(page => page.window.replay)).size).toBe(3)
  const current = await f.rpc.call('agent.conversation.inspect', { ...f.ref, view: first.window.view!, maxBytes: 256 * 1024 })
  expect(current.window.revision).toBe(first.window.revision)
  expect(current.items).toEqual(first.items)
  const replay = await f.rpc.call('agent.conversation.inspect', { ...f.ref, cursor: first.window.replay, limit: 1, maxBytes: 256 * 1024 })
  expect(replay).toEqual(first)
  const observation = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: first.window.view! }, { onEvent() {} })
  await observation.dispose()
  untouched(f)
})

it('releases an independent changes fragment through its replay token', async () => {
  const f = await fixture(), checkpoint = (await f.rpc.call('agent.conversation.checkpoint', f.ref)).checkpoint
  await appendFile(f.path, jsonl([native('later', 'Original content 中🙂. '.repeat(2000))]))
  const input = { ...f.ref, checkpoint, limit: 1, maxBytes: 16 * 1024 }
  const page = await f.rpc.call('agent.conversation.changes', input)
  expect(page.window).toMatchObject({ view: null, complete: false })
  expect(page.items[0]?.kind).toBe('fragment')
  const release = { ...f.ref, view: page.window.replay }
  await expect(f.rpc.call('agent.conversation.release', release)).resolves.toMatchObject({ viewId: page.window.id, released: true })
  await expect(f.rpc.call('agent.conversation.release', release)).resolves.toMatchObject({ viewId: page.window.id, released: false })
  await expect(f.rpc.call('agent.conversation.changes', { ...input, cursor: page.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  untouched(f)
})

it.each(['cancel', 'dispose during read', 'dispose during return'] as const)('ends a Hosted conversation observation before its held receipt (%s)', async mode => {
  const f = await fixture()
  vi.spyOn(f.client, 'connect').mockResolvedValue()
  vi.spyOn(f.client, 'connectRuntime').mockResolvedValue()
  vi.spyOn(f.client, 'runtimeProjection').mockResolvedValue({ hostId: 'local', subjects: [] })
  const { sdk, dispose } = await hostedTestClient(f.client)
  closes.push(dispose)
  const peer = await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref)
  const read = f.client.readAgentConversation.bind(f.client), release = f.client.releaseConversationView.bind(f.client)
  const issued = Promise.withResolvers<AgentConversationReadPage>(), reply = Promise.withResolvers<void>(), ack = Promise.withResolvers<void>()
  // Hold delivery after the original Core has created or returned the window.
  vi.spyOn(f.client, 'readAgentConversation').mockImplementationOnce(async (...args) => {
    const page = await read(...args)
    issued.resolve(page); await reply.promise
    return page
  })
  const released = vi.fn()
  const returned = vi.spyOn(f.client, 'releaseConversationView').mockImplementationOnce(async input => {
    const receipt = await release(input)
    released(receipt)
    await ack.promise
    return receipt
  })
  const controller = new AbortController(), cancelled = vi.fn(), closed = vi.fn()
  const pending = sdk.readAgentConversation(f.ref, { signal: controller.signal }).catch(cancelled)
  try {
    const page = await issued.promise
    expect(page.window.id).not.toBe(peer.window.id)
    controller.abort()
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledWith(controller.signal.reason))
    expect(returned).not.toHaveBeenCalled()
    if (mode !== 'dispose during read') {
      const borrowed = await sdk.readAgentConversation({ ...f.ref, cursor: peer.window.replay })
      expect(borrowed.window.id).toBe(peer.window.id)
      reply.resolve()
      await vi.waitFor(() => expect(released).toHaveBeenCalledWith(expect.objectContaining({ viewId: page.window.id, released: true })))
      expect(returned).toHaveBeenCalledExactlyOnceWith({ ...f.ref, view: page.window.view ?? page.window.replay })
      await expect(read({ ...f.ref, cursor: page.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    }
    if (mode !== 'cancel') {
      void sdk.dispose().then(closed)
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
    }
    const resumed = await read({ ...f.ref, view: peer.window.view! })
    expect(resumed.window.id).toBe(peer.window.id)
    expect(resumed.items).toEqual(peer.items)
    if (mode === 'dispose during read') {
      reply.resolve()
      await vi.waitFor(() => expect(released).toHaveBeenCalledWith(expect.objectContaining({ viewId: page.window.id, released: true })))
    }
    expect(returned).toHaveBeenCalledTimes(1)
  } finally {
    reply.resolve(); ack.resolve()
    await pending
  }
  untouched(f)
})

it('releases an unreturned routed response without releasing a borrowed view', async () => {
  const f = await fixture(undefined, undefined, 'selected-route-'.repeat(160))
  const session = await f.store.readMetadata(f.ref.agentSessionId)
  await f.store.compareAndSwap(session!, { ...session!, nativeHandle: undefined })
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.ref.agentSessionId, item: {
    id: 'original-body', agentSessionId: f.ref.agentSessionId, kind: 'assistant_message', source: 'agentmux', status: 'complete', title: 'Reply',
    content: 'Original body '.repeat(2200), createdAt: 100, updatedAt: 100
  } })
  const inspect = vi.spyOn(f.client, 'readAgentConversation'), release = vi.spyOn(f.client, 'releaseConversationView')
  const input = { ...f.ref, maxBytes: 8 * 1024, limit: 1 }
  await expect(f.rpc.call('agent.conversation.inspect', input)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  await expect(inspect.mock.results[0]?.value).resolves.toMatchObject({ window: { complete: false } })
  expect(release).toHaveBeenCalledOnce()
  await expect(release.mock.results[0]?.value).resolves.toMatchObject({ released: true })
  const owned = await f.rpc.call('agent.conversation.inspect', { ...f.ref, maxBytes: 256 * 1024 })
  await expect(f.rpc.call('agent.conversation.inspect', { ...input, view: owned.window.view! })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  expect(release).toHaveBeenCalledOnce()
  expect((await resume(f, owned.window.view!)).window).toMatchObject({ id: owned.window.id, revision: owned.window.revision })
  untouched(f)
})

it('a first public response remains resumable and observable while sixteen other original reads are still in flight', async () => {
  const f = await fixture(), hold = holdPages(f), requests: Promise<AgentConversationReadPage>[] = []
  for (let i = 0; i < 17; i++) { requests.push(hold.start()); await hold.wait(i + 1) }
  hold.gates[0]!.resolve()
  const first = await settledConversationOpening(input => input.cursor ? f.rpc.call('agent.conversation.inspect', input) : requests[0]!, f.ref)
  expect(first.window.complete).toBe(true); expect(first.window.itemCount).toBe(1)
  const repeated = await resume(f, first.window.view!)
  expect(repeated.window).toMatchObject({ id: first.window.id, revision: first.window.revision, checkpoint: first.window.checkpoint, complete: true }); expect(repeated.items).toEqual(first.items)
  const opening = vi.fn()
  const observation = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: first.window.view! }, { onInitial: opening, onEvent() {} })
  expect(opening).toHaveBeenCalledTimes(1); await observation.dispose()
  const released = await f.rpc.call('agent.conversation.release', { ...f.ref, view: first.window.view! })
  expect(released).toMatchObject({ viewId: first.window.id, released: true })
  await expect(f.rpc.call('agent.conversation.inspect', { ...f.ref, view: first.window.view! })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  untouched(f)
})

it('every original parked window survives unrelated completed reads until its explicit release', async () => {
  const f = await fixture(), hold = holdPages(f), requests: Promise<AgentConversationReadPage>[] = []
  for (let i = 0; i < 24; i++) { requests.push(hold.start()); await hold.wait(i + 1) }
  const parked: AgentConversationReadPage[] = []
  for (let i = 1; i < 24; i++) { hold.gates[i]!.resolve(); parked.push(await requests[i]!) }
  hold.gates[0]!.resolve(); const latest = await requests[0]!
  expect((await resume(f, latest.window.view!)).window.id).toBe(latest.window.id)
  for (const page of parked) {
    expect((await resume(f, page.window.view!)).window.id).toBe(page.window.id)
    expect(await f.rpc.call('agent.conversation.release', { ...f.ref, view: page.window.view! })).toMatchObject({ released: true })
    await expect(f.rpc.call('agent.conversation.inspect', { ...f.ref, view: page.window.view! })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  }
  untouched(f)
})

it('cancelled and failed original reads return their qualification and explicit release never resurrects an in-flight view', async () => {
  const f = await fixture()
  const page = await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref)
  const controller = new AbortController()
  const reader = f.client as unknown as { nativeHistoryChangesPage: AgentMuxClient['readSessionHistoryChanges'] }
  const native = reader.nativeHistoryChangesPage.bind(f.client)
  let entered = false
  const changes = vi.spyOn(reader, 'nativeHistoryChangesPage').mockImplementation(async (...args: Parameters<typeof native>) => {
    const result = await native(...args); entered = true
    await new Promise<void>((resolve, reject) => {
      const signal = args[1]!.signal!, abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    return result
  })
  const cancelled = f.client.readConversationChanges({ ...f.ref, checkpoint: page.window.checkpoint, view: page.window.view! }, { signal: controller.signal })
  void cancelled.catch(() => {}); await vi.waitFor(() => expect(entered).toBe(true)); controller.abort(new Error('Only this original reader was cancelled'))
  await expect(cancelled).rejects.toThrow('Only this original reader was cancelled'); changes.mockRestore()
  for (let i = 0; i < 17; i++) await f.client.readAgentConversation(f.ref)
  expect((await f.client.readAgentConversation({ ...f.ref, view: page.window.view! })).window.id).toBe(page.window.id)

  // An opening receipt can fit the budget before the original body arrives.
  const failed = await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref)
  expect(failed.items.length).toBeGreaterThan(0)
  await expect(f.client.readAgentConversation({ ...f.ref, view: failed.window.view!, maxBytes: 4096 })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  for (let i = 0; i < 17; i++) await f.client.readAgentConversation(f.ref)
  expect((await f.client.readAgentConversation({ ...f.ref, view: failed.window.view! })).window.id).toBe(failed.window.id)

  const released = await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref)
  let ready = false, releaseRead!: () => void
  const source = vi.spyOn(reader, 'nativeHistoryChangesPage').mockImplementation(async (...args: Parameters<typeof native>) => {
    const result = await native(...args); ready = true
    await new Promise<void>(resolve => { releaseRead = resolve })
    return result
  })
  const reading = f.client.readConversationChanges({ ...f.ref, checkpoint: released.window.checkpoint, view: released.window.view! })
  let readingError: unknown
  void reading.catch(error => { readingError = error })
  try {
    await vi.waitFor(() => expect(ready || Boolean(readingError)).toBe(true))
    expect(readingError).toBeUndefined(); expect(ready).toBe(true)
    expect(await f.client.releaseConversationView({ ...f.ref, view: released.window.view! })).toMatchObject({ released: true })
  } finally { releaseRead?.(); await Promise.allSettled([reading]); source.mockRestore() }
  await expect(f.client.readAgentConversation({ ...f.ref, view: released.window.view! })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  expect((await f.bytes()).native).toEqual(f.before.native); expect(await f.store.load()).toEqual([expect.objectContaining({ agentSessionId: f.session.agentSessionId, run: f.session.run })])
  untouched(f)
})

it('fragment replay and exact release preserve the original frame without reviving released temporary state', async () => {
  const body = 'Original fragmented Unicode 中🙂. '.repeat(1800), f = await fixture(body)
  const input = { ...f.ref, maxBytes: 16 * 1024, limit: 1 }, hold = holdPages(f), requests: Promise<AgentConversationReadPage>[] = []
  for (let i = 0; i < 17; i++) { requests.push(hold.start(input)); await hold.wait(i + 1) }
  hold.gates[0]!.resolve()
  const first = await settledConversationOpening(query => query.cursor ? f.rpc.call('agent.conversation.inspect', query) : requests[0]!, input)

  expect(first.window.complete).toBe(false); expect(first.items).toHaveLength(1); expect(first.items[0]!.kind).toBe('fragment')
  const replay = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: first.window.replay })
  expect(replay).toEqual(first)
  let page = first, assembly: ConversationWindowAssembly | undefined
  for (let i = 0; i < 60; i++) {
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(input.maxBytes)
    const result = consumeConversationWindowPage(page, assembly)
    if (result.kind === 'complete') {
      expect(result.snapshot.units).toHaveLength(1)
      expect(result.snapshot.units[0]!.records[0]!.original).toMatchObject({ item: { contentParts: [{ kind: 'text', text: body }] } })
      expect(result.snapshot.window.id).toBe(first.window.id); break
    }
    assembly = result.pending; expect(page.nextCursor).toBeTruthy()
    page = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: page.nextCursor! })
  }
  expect(page.window.complete).toBe(true)
  const cli = await conversationReaderCli(f.root); closes.push(cli.close)
  const repeated = await cli.run(['agent', 'conversation', 'inspect', '--input', '-'], JSON.stringify({ ...f.ref, view: page.window.view!, maxBytes: 128 * 1024 }))
  expect(repeated.code, repeated.stderr).toBe(0)
  const output = JSON.parse(repeated.stdout)
  expect(output.operation).toBe('agent.conversation.inspect'); expect(output.result.window).toMatchObject({ id: first.window.id, revision: first.window.revision, complete: true })
  expect(consumeConversationWindowPage(output.result)).toMatchObject({ kind: 'complete' })
  const release = await f.rpc.call('agent.conversation.release', { ...f.ref, view: page.window.view! })
  expect(release.released).toBe(true)
  await expect(f.rpc.call('agent.conversation.inspect', { ...input, cursor: first.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  untouched(f)
})

it('a failed new read releases its unreturned window while a failed continuation preserves its owner', async () => {
  const f = await fixture()
  const create = vi.spyOn(ConversationReaderState.prototype, 'create')
  await expect(f.client.readAgentConversation({ ...f.ref, maxBytes: 4096 })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  expect(create).toHaveBeenCalledOnce()
  const view = create.mock.results[0]!.value!, state = create.mock.instances[0]! as unknown as ConversationReaderState
  expect(() => state.get(view.id, f.ref, view.scope)).toThrow(/expired/)
  const accepted = await f.client.readAgentConversation(f.ref)
  await expect(f.client.readAgentConversation({ ...f.ref, view: accepted.window.view!, maxBytes: 4096 })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  expect((await f.client.readAgentConversation({ ...f.ref, view: accepted.window.view! })).window.id).toBe(accepted.window.id)
  untouched(f)
})
