import { fixtureEpoch as _followupFixtureEpoch } from "../../../test/fixture-values.mjs"
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxError } from '../src/errors.js'
import { readCapturedHistoryOpening, readCapturedProcessHistory } from '../src/captured-history.js'
import { observeRead } from '../src/observation-read.js'
import { consumeConversationWindowPage, parseConversationChangesPage, requestRelativeConversationView, type AgentConversationReadPage, type ConversationWindowSnapshot, type ConversationWindowAssembly, type ConversationChangesInput } from '../src/conversation.js'
import { conversationReaderCli } from './helpers/conversation-reader-cli.js'
const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { const errors: unknown[] = []; for (const close of closes.splice(0).reverse()) { try { await close() } catch (error) { errors.push(error) } }; vi.restoreAllMocks(); if (errors.length) throw new AggregateError(errors, 'Private isolation cleanup failed') })
const native = (id: string) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: id } })
async function fixture() {
  const f = await nativeHistoryFixture('claude', jsonl([native('retained-native')])); closes.push(f.close)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  return { ...f, rpc, server, ref: { hostId: 'local', agentSessionId: f.session.agentSessionId } }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const captured = (f: Fixture, id: string, content = id) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
  item: { id, agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content, createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) } })
async function frame(f: Fixture, previous?: ConversationWindowSnapshot) {
  let assembly: ConversationWindowAssembly | undefined, cursor: string | undefined
  for (let count = 0; count < 40; count++) {
    const page = previous ? await f.rpc.call('agent.conversation.changes', { ...f.ref, view: previous.window.view!, checkpoint: previous.window.checkpoint, ...(cursor ? { cursor } : {}), maxBytes: 64 * 1024 })
      : await f.rpc.call('agent.conversation.inspect', { ...f.ref, ...(cursor ? { cursor } : {}), maxBytes: 64 * 1024 })
    const consumed = consumeConversationWindowPage(page, assembly)
    if (consumed.kind === 'complete') {
      const late = !previous && consumed.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      if (!late || !late.continuation) return consumed.snapshot
      cursor = late.continuation; assembly = undefined
      continue
    }
    assembly = consumed.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
  }
  throw Error('The exact original frame must complete')
}
async function availableFrame(f: Fixture, before: ConversationWindowSnapshot) {
  const result = await frame(f, before).then(snapshot => ({ snapshot, error: null }), error => ({ snapshot: null, error: error.code ?? String(error) }))
  expect(result.error, 'An accepted source failure cannot suppress the independent healthy source').toBeNull()
  return result.snapshot!
}
const ids = (snapshot: ConversationWindowSnapshot) => snapshot.units.flatMap(unit => unit.records.map(record => record.original.item.id))
const cut = (snapshot: ConversationWindowSnapshot, kind: 'native' | 'captured') => snapshot.window.checkpoint.frontier.cuts.find(cut => cut.kind === kind)
const untouched = (f: Fixture) => expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])

function complete(page: AgentConversationReadPage, base?: ConversationWindowSnapshot) {
  const result = consumeConversationWindowPage(page, undefined, base)
  if (result.kind !== 'complete') throw Error('The small original outline must fit in one frame')
  expect(result.snapshot.processDetails).toBe('outline')
  expect(result.snapshot.window.checkpoint.frontier.inputProjection).toBe('committed')
  return result.snapshot
}

async function pendingOpening(kind: 'native' | 'captured') {
  const f = await fixture(); await captured(f, 'retained-captured')
  const resume = Promise.withResolvers<void>()
  closes.push(resume.resolve)
  const hold = <A extends unknown[], T>(read: (...args: A) => Promise<T>) => async (...args: A) => {
    await resume.promise; return read(...args)
  }
  const provider = f.client.providers.get('claude')
  const nativePage = provider.readSessionHistoryPage!.bind(provider), capturedPage = f.store[readCapturedHistoryOpening].bind(f.store)
  const opening = kind === 'native'
    ? vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(hold(nativePage))
    : vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(hold(capturedPage))
  const input = { ...f.ref, inputProjection: 'committed' as const, processDetails: 'outline' as const }
  const request = (base: ConversationWindowSnapshot) => ({ ...input,
    view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint })
  return { f, input, request, opening, resume: resume.resolve }
}

function openingCursor(snapshot: ConversationWindowSnapshot) {
  const cursor = snapshot.coverage.flatMap(entry => entry.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  if (!cursor) throw Error('Expected the original opening continuation')
  return cursor
}

it('relative changes deliver the original native opening while afterSequence is still pending over RPC', async () => {
  const { f, input, request, opening, resume } = await pendingOpening('native')
  const base = complete(await f.rpc.call('agent.conversation.inspect', input))
  expect(ids(base)).toEqual(['retained-captured'])
  const lower = cut(base, 'captured')
  if (lower?.kind !== 'captured') throw Error('Expected the original captured cut')
  const read = f.store[readCapturedProcessHistory].bind(f.store)
  const entered = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
  const delta = vi.spyOn(f.store, readCapturedProcessHistory).mockImplementationOnce(async (...args) => {
    entered.resolve(); await observeRead(unblock.promise, args[3]); return read(...args)
  })
  const pending = f.rpc.call('agent.conversation.changes', request(base), { signal: AbortSignal.timeout(2000) })
  try {
    await Promise.race([entered.promise, pending])
    expect(delta.mock.calls[0]?.[1]).toMatchObject({ epoch: lower.epoch, afterSequence: lower.sequence })
    await captured(f, 'new-captured')
    resume()
    const page = await pending
    const joined = complete(page, base)
    expect(page.more).toBe(true)
    expect(joined.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 1 })
    expect(ids(joined).sort()).toEqual(['retained-captured', 'retained-native'])
    expect(cut(joined, 'captured')).toEqual(lower)
    expect(cut(joined, 'native')).toBeDefined()
    expect(delta.mock.calls[0]?.[3]?.aborted).toBe(true)
    unblock.resolve()
    const next = await f.rpc.call('agent.conversation.changes', request(joined))
    const caughtUp = complete(next, joined)
    expect(ids(caughtUp).sort()).toEqual(['new-captured', 'retained-captured', 'retained-native'])
    expect(cut(caughtUp, 'captured')).toMatchObject({ epoch: lower.epoch, sequence: lower.sequence + 1 })
    expect(cut(caughtUp, 'native')).toEqual(cut(joined, 'native'))
    expect(await f.rpc.call('agent.conversation.changes', { ...request(base), cursor: page.window.replay })).toEqual(page)
    expect(opening).toHaveBeenCalledTimes(1)
    expect(delta.mock.calls.map(([, query]) => query.afterSequence)).toEqual([lower.sequence, lower.sequence])
    untouched(f)
  } finally { unblock.resolve(); await pending.catch(() => {}) }
})

it('cancelling a concurrent SDK probe preserves the other reader and the original opening', async () => {
  const { f, input, request, opening, resume } = await pendingOpening('native')
  const base = complete(await f.client.readAgentConversation(input))
  const read = f.store[readCapturedProcessHistory].bind(f.store)
  const entered = Promise.withResolvers<AbortSignal>(), held = Promise.withResolvers<void>()
  vi.spyOn(f.store, readCapturedProcessHistory).mockImplementationOnce(async (...args) => {
    entered.resolve(args[3]!)
    await observeRead(held.promise, args[3])
    return read(...args)
  })
  const controller = new AbortController()
  const probe = f.client.readConversationChanges(request(base), { signal: controller.signal })
  try {
    const signal = await entered.promise
    expect(await f.client.readConversationChanges(request(base))).toMatchObject({ update: 'unchanged', more: false })
    controller.abort()
    await expect(probe).rejects.toMatchObject({ name: 'AbortError' })
    expect(signal.aborted).toBe(true)
    resume()
    const joined = complete(await f.client.readAgentConversation({ ...input, cursor: openingCursor(base) }))
    expect(ids(joined).sort()).toEqual(['retained-captured', 'retained-native'])
    expect(opening).toHaveBeenCalledTimes(1)
  } finally { controller.abort(); held.resolve(); await probe.catch(() => {}) }
})

it.each(['native', 'captured'] as const)('repeated empty SDK changes preserve the original pending %s continuation', async kind => {
  const { f, input, request, opening, resume } = await pendingOpening(kind)
  const base = complete(await f.client.readAgentConversation(input))
  const continuation = { ...input, cursor: openingCursor(base) }
  const controller = new AbortController()
  const waiting = f.client.readAgentConversation(continuation, { signal: controller.signal })
    .then(() => undefined, error => error)
  try {
    for (let i = 0; i < 2; i++) {
      const same = await f.client.readConversationChanges(request(base))
      expect(same).toMatchObject({ update: 'unchanged', items: [], more: false, checkpoint: base.window.checkpoint })
      expect(complete(same, base)).toBe(base)
    }
  } finally { controller.abort(); await waiting }
  expect(await waiting).toMatchObject({ name: 'AbortError' })
  resume()
  const joined = complete(await f.client.readAgentConversation(continuation))
  expect(joined.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 1 })
  expect(ids(joined).sort()).toEqual(['retained-captured', 'retained-native'])
  expect(opening).toHaveBeenCalledTimes(1)
  untouched(f)
})

it.each(['append', 'replace'] as const)('native %s remains visible before the captured opening joins', async change => {
  const { f, input, request, opening, resume } = await pendingOpening('captured')
  const base = complete(await f.rpc.call('agent.conversation.inspect', input))
  expect(ids(base)).toEqual(['retained-native'])
  if (change === 'append') await appendFile(f.path, jsonl([native('new-native')]))
  else await writeFile(f.path, jsonl([native('replacement-source-bytes')]))
  const first = complete(await f.rpc.call('agent.conversation.changes', request(base)), base)
  const updated = change === 'append'
  expect(first.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 1 })
  expect(ids(first).sort()).toEqual(updated ? ['new-native', 'retained-native'] : ['retained-native'])
  if (updated) expect(cut(first, 'native')).not.toEqual(cut(base, 'native'))
  else expect(cut(first, 'native')).toEqual(cut(base, 'native'))
  const coverage = first.coverage.find(entry => entry.source.kind === 'native')
  expect(coverage?.current).toBe(updated ? 'complete-through-cut' : 'unavailable')
  const cursor = openingCursor(first)
  resume()
  const joined = complete(await f.rpc.call('agent.conversation.inspect', { ...input, cursor }))
  expect(ids(joined).sort()).toEqual([...ids(first), 'retained-captured'].sort())
  expect(cut(joined, 'native')).toEqual(cut(first, 'native'))
  expect(joined.coverage.find(entry => entry.source.kind === 'native')).toEqual(coverage)
  expect(opening).toHaveBeenCalledTimes(1)
  untouched(f)
})

it.each(['native', 'captured'] as const)('relative live changes expose the ready source while the original %s read waits', async heldKind => {
  const f = await fixture(); await captured(f, 'retained-captured')
  const base = await frame(f)
  const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
  closes.push(() => watch.dispose())
  await appendFile(f.path, jsonl([native('new-native')])); await captured(f, 'new-captured')
  const readyKind = heldKind === 'native' ? 'captured' : 'native'
  const provider = f.client.providers.get('claude')
  const nativeRead = provider.readConversationChanges!.bind(provider), capturedRead = f.store.readCapturedHistory.bind(f.store)
  const entered = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
  const nativeSpy = vi.spyOn(provider, 'readConversationChanges')
  const capturedSpy = vi.spyOn(f.store, 'readCapturedHistory')
  if (heldKind === 'native') nativeSpy.mockImplementationOnce(async input => {
    entered.resolve(); await observeRead(unblock.promise, input.signal); return nativeRead(input)
  })
  else capturedSpy.mockImplementationOnce(async (...args) => {
    entered.resolve(); await observeRead(unblock.promise, args[2]); return capturedRead(...args)
  })
  const request = (view: ConversationWindowSnapshot) => ({ ...f.ref,
    view: requestRelativeConversationView(view.window.view!), checkpoint: view.window.checkpoint })
  const firstConnection = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.server.path } })
  const firstRead = firstConnection.call('agent.conversation.changes', request(base))
  try {
    await entered.promise
    let delivered: Awaited<typeof firstRead> | undefined
    void firstRead.then(page => { delivered = page }, () => {})
    await vi.waitFor(() => expect(delivered, 'Healthy source must reach the actual RPC consumer before the blocked source is released').toBeDefined(), { timeout: 800 })
    const first = consumeConversationWindowPage(delivered!, undefined, base)
    if (first.kind !== 'complete') throw Error('The original small frame must complete')
    expect(delivered!.more).toBe(true)
    expect(first.snapshot.window.id).toBe(base.window.id)
    expect(first.snapshot.window.revision).toBe(base.window.revision + 1)
    expect(ids(first.snapshot)).toContain(`new-${readyKind}`)
    expect(ids(first.snapshot)).not.toContain(`new-${heldKind}`)
    expect(cut(first.snapshot, heldKind)).toEqual(cut(base, heldKind))
    await firstConnection.dispose()
    unblock.resolve()
    const page = await f.rpc.call('agent.conversation.changes', request(first.snapshot))
    const last = consumeConversationWindowPage(page, undefined, first.snapshot)
    if (last.kind !== 'complete') throw Error('The remaining original frame must complete')
    expect(last.snapshot.window.id).toBe(base.window.id)
    expect(last.snapshot.window.revision).toBe(base.window.revision + 2)
    expect(ids(last.snapshot).filter(id => id.startsWith('new-')).sort()).toEqual(['new-captured', 'new-native'])
    expect(cut(last.snapshot, readyKind)).toEqual(cut(first.snapshot, readyKind))
    expect(nativeSpy).toHaveBeenCalledTimes(1)
    expect(capturedSpy).toHaveBeenCalledTimes(1)
    expect(page.more).toBe(false)
    untouched(f)
  } finally { unblock.resolve(); await firstRead.catch(() => {}); await firstConnection.dispose() }
})

it('a ready source completes fragments and its next cut while a hidden view releases the waiting read', async () => {
  const f = await fixture(); await captured(f, 'retained-captured')
  const base = await frame(f)
  const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
  const body = 'Original committed captured content. '.repeat(1400)
  await captured(f, 'captured-first', body); await captured(f, 'captured-second')
  await appendFile(f.path, jsonl([native('original-native-after-reveal')]))
  const provider = f.client.providers.get('claude'), original = provider.readConversationChanges!.bind(provider)
  const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), cancelled = Promise.withResolvers<void>()
  const readNative = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async input => {
    entered.resolve()
    try { await observeRead(held.promise, input.signal); return await original(input) }
    finally { if (input.signal?.aborted) cancelled.resolve() }
  })
  const readCaptured = vi.spyOn(f.store, 'readCapturedHistory')
  const request = async (before: ConversationWindowSnapshot, maxBytes: number) => {
    const input = { ...f.ref, view: requestRelativeConversationView(before.window.view!), checkpoint: before.window.checkpoint, limit: 1, maxBytes }
    let page = await f.rpc.call('agent.conversation.changes', input), fragments = 0
    for (let count = 0, assembly: ConversationWindowAssembly | undefined; count < 16; count++) {
      fragments += page.items.filter(item => item.kind === 'fragment').length
      const result = consumeConversationWindowPage(page, assembly, before)
      if (result.kind === 'complete') return { snapshot: result.snapshot, more: page.more, fragments }
      assembly = result.pending
      // Each follow-up uses the original signed exact frame, on another connection.
      const connection = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.server.path } })
      try { page = await connection.call('agent.conversation.changes', { ...input, cursor: page.nextCursor! }) }
      finally { await connection.dispose() }
    }
    throw Error('The original delta fragments did not complete')
  }
  const opening = request(base, 16 * 1024)
  const beforeRelease = async <T>(pending: Promise<T>) => {
    let result: T | undefined
    void pending.then(value => { result = value }, () => {})
    await vi.waitFor(() => expect(result, 'The ready captured cut must arrive before releasing Native').toBeDefined(), { timeout: 1000 })
    return await pending
  }
  try {
    await entered.promise
    const first = await beforeRelease(opening)
    expect(first.fragments).toBeGreaterThan(1)
    const accepted = first.snapshot.units.flatMap(unit => unit.records).find(record => record.original.item.id === 'captured-first')
    expect(accepted?.original.item).toMatchObject({ content: body })
    expect(ids(first.snapshot)).toContain('captured-first')
    expect(ids(first.snapshot)).not.toContain('captured-second')
    const second = await beforeRelease(request(first.snapshot, 48 * 1024))
    expect(ids(second.snapshot)).toEqual(expect.arrayContaining(['captured-first', 'captured-second']))
    expect(second.snapshot.window.revision).toBe(base.window.revision + 2)
    expect(cut(second.snapshot, 'native')).toEqual(cut(base, 'native'))
    expect(first.more && second.more).toBe(true)
    expect(readNative).toHaveBeenCalledTimes(1); expect(readCaptured).toHaveBeenCalledTimes(2)
    await watch.dispose()
    await beforeRelease(cancelled.promise.then(() => 'released'))
    const replay = consumeConversationWindowPage(await f.rpc.call('agent.conversation.inspect', { ...f.ref,
      view: second.snapshot.window.view!, maxBytes: 256 * 1024 }))
    if (replay.kind !== 'complete') throw Error('The original accepted frame must replay after watch disposal')
    expect(replay.snapshot.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 2 })
    expect(ids(replay.snapshot)).toEqual(ids(second.snapshot))
    const third = await request(second.snapshot, 64 * 1024)
    expect(third.snapshot.window.id).toBe(base.window.id)
    expect(ids(third.snapshot)).toContain('original-native-after-reveal')
    expect(third.more).toBe(false)
    untouched(f)
  } finally { held.resolve(); await opening.catch(() => {}); await watch.dispose() }
})

it.each(['resume', 'release'] as const)('refreshSources resamples both accepted cuts while the other reader still awaits native (%s)', async finish => {
  const f = await fixture(); await captured(f, 'captured-first')
  const base = await frame(f)
  const request = { ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint }
  const provider = f.client.providers.get('claude'), nativeRead = provider.readConversationChanges!.bind(provider)
  const held = Promise.withResolvers<void>(), sampled = Promise.withResolvers<void>()
  const readNative = vi.spyOn(provider, 'readConversationChanges').mockImplementation(async input => {
    await observeRead(held.promise, input.signal)
    return nativeRead(input)
  })
  const original = f.store.readCapturedHistory.bind(f.store)
  const readCaptured = vi.spyOn(f.store, 'readCapturedHistory').mockImplementationOnce(async (...args) => {
    const page = await original(...args)
    sampled.resolve()
    return page
  })
  const peer = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.server.path } })
  const pending = peer.call('agent.conversation.changes', request)
    .then(page => ({ page, code: undefined }), error => ({ page: undefined, code: error.code }))
  try {
    await sampled.promise
    const signal = readNative.mock.calls[0]![0].signal
    expect(signal?.aborted).toBe(false)
    await appendFile(f.path, jsonl([native('new-native')]))
    await captured(f, 'captured-second')
    const fresh = await f.rpc.call('agent.conversation.changes', { ...request, refreshSources: true }, { signal: AbortSignal.timeout(1500) })
    const next = consumeConversationWindowPage(fresh, undefined, base)
    if (next.kind !== 'complete') throw Error('The refreshed original frame must complete')
    expect(fresh.more).toBe(true)
    expect(next.snapshot.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 1 })
    expect(ids(next.snapshot).sort()).toEqual(['captured-first', 'captured-second', 'retained-native'])
    expect(cut(next.snapshot, 'native')).toEqual(cut(base, 'native'))
    expect(cut(next.snapshot, 'captured')).not.toEqual(cut(base, 'captured'))
    expect(readNative).toHaveBeenCalledTimes(2); expect(readCaptured).toHaveBeenCalledTimes(2)
    expect(signal?.aborted).toBe(false)
    if (finish === 'release') {
      const released = await f.rpc.call('agent.conversation.release', { ...f.ref, view: base.window.view! })
      expect(released).toMatchObject({ viewId: base.window.id, released: true })
      await vi.waitFor(() => expect(signal?.aborted, 'Releasing the original view must stop the displaced native read').toBe(true))
      expect(await pending).toEqual({ page: undefined, code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    } else {
      held.resolve()
      const result = await pending
      if (result.page) expect(consumeConversationWindowPage(result.page, undefined, base)).toMatchObject({ kind: 'complete', snapshot: { window: { id: base.window.id } } })
      else expect(result.code).toBe('AGENT_CONVERSATION_VIEW_EXPIRED')
    }
    untouched(f)
  } finally { held.resolve(); await pending; await peer.dispose() }
})

it('refreshSources bypasses a frozen response while its original cursor replays without another source read', async () => {
  const f = await fixture(); await captured(f, 'retained-captured')
  const prior = await frame(f)
  await captured(f, 'before-refresh')
  const base = await frame(f, prior)
  const request = { ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint, maxBytes: 16 * 1024 }
  const readNative = vi.spyOn(f.client.providers.get('claude'), 'readConversationChanges')
  const original = f.store.readCapturedHistory.bind(f.store)
  const readCaptured = vi.spyOn(f.store, 'readCapturedHistory')
  const refresh = async () => {
    const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
    const held = Promise.withResolvers<void>()
    readCaptured.mockImplementationOnce(async (...args) => {
      await observeRead(held.promise, args[2])
      return original(...args)
    })
    try {
      const empty = await f.rpc.call('agent.conversation.changes', { ...request, refreshSources: true }, { signal: AbortSignal.timeout(1500) })
      expect(empty).toMatchObject({ update: 'unchanged', more: true, checkpoint: request.checkpoint })
      held.resolve()
      return await f.rpc.call('agent.conversation.changes', request)
    } finally { held.resolve(); await watch.dispose() }
  }
  const body = 'Frozen original content. '.repeat(1800)
  await captured(f, 'captured-first', body)
  const frozen = await refresh()
  expect(frozen.window.complete).toBe(false)
  expect(frozen.items.some(item => item.kind === 'fragment')).toBe(true)
  await expect(f.rpc.call('agent.conversation.changes', { ...f.ref, refreshSources: true,
    view: requestRelativeConversationView(prior.window.view!), checkpoint: prior.window.checkpoint }))
    .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  expect(await f.rpc.call('agent.conversation.changes', request)).toEqual(frozen)
  await captured(f, 'captured-second')
  let page = await refresh()
  expect(page.window.itemCount).toBe(frozen.window.itemCount + 1)
  expect(await f.rpc.call('agent.conversation.changes', { ...request, cursor: frozen.window.replay })).toEqual(frozen)
  let result = consumeConversationWindowPage(page, undefined, base)
  for (let count = 0; result.kind !== 'complete' && count < 16; count++) {
    expect(page.nextCursor).toBeTruthy()
    page = await f.rpc.call('agent.conversation.changes', { ...request, cursor: page.nextCursor! })
    result = consumeConversationWindowPage(page, result.pending, base)
  }
  if (result.kind !== 'complete') throw Error('The original refreshed fragments did not complete')
  expect(ids(result.snapshot).sort()).toEqual(['before-refresh', 'captured-first', 'captured-second', 'retained-captured', 'retained-native'])
  expect(result.snapshot.units.flatMap(unit => unit.records).find(record => record.original.item.id === 'captured-first')?.original.item).toMatchObject({ content: body })
  expect(readNative).toHaveBeenCalledTimes(2); expect(readCaptured).toHaveBeenCalledTimes(2)
  untouched(f)
})

it('refreshSources replays an unchanged cut with more and resumes only the pending native read', async () => {
  const f = await fixture(); await captured(f, 'retained-captured')
  const base = await frame(f)
  const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
  const request = { ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint }
  const provider = f.client.providers.get('claude'), original = provider.readConversationChanges!.bind(provider)
  const held = Promise.withResolvers<void>()
  const readNative = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async input => {
    await observeRead(held.promise, input.signal)
    return original(input)
  })
  const readCaptured = vi.spyOn(f.store, 'readCapturedHistory')
  try {
    await appendFile(f.path, jsonl([native('new-native')]))
    const page = await f.rpc.call('agent.conversation.changes', { ...request, refreshSources: true }, { signal: AbortSignal.timeout(1500) })
    expect(page).toMatchObject({ update: 'unchanged', items: [], more: true, checkpoint: request.checkpoint })
    const same = consumeConversationWindowPage(page, undefined, base)
    if (same.kind !== 'complete') throw Error('The unchanged receipt must preserve the accepted frame')
    expect(same.snapshot).toBe(base)
    expect(() => parseConversationChangesPage(page, request)).toThrow(/unchanged/i)
    expect(await f.rpc.call('agent.conversation.changes', { ...request, cursor: page.window.replay })).toEqual(page)
    expect(readNative).toHaveBeenCalledTimes(1); expect(readCaptured).toHaveBeenCalledTimes(1)
    expect(readNative.mock.calls[0]![0].signal?.aborted).toBe(false)
    held.resolve()
    const resumed = await f.rpc.call('agent.conversation.changes', request)
    const next = consumeConversationWindowPage(resumed, undefined, base)
    if (next.kind !== 'complete') throw Error('The pending native change must complete')
    expect(resumed.more).toBe(false)
    expect(next.snapshot.window).toMatchObject({ id: base.window.id, revision: base.window.revision + 1 })
    expect(ids(next.snapshot).sort()).toEqual(['new-native', 'retained-captured', 'retained-native'])
    expect(cut(next.snapshot, 'captured')).toEqual(cut(base, 'captured'))
    expect(readNative).toHaveBeenCalledTimes(1); expect(readCaptured).toHaveBeenCalledTimes(1)
    untouched(f)
  } finally { held.resolve(); await watch.dispose() }
})

it.each(['continue', 'refresh'])('an empty sample overtaken by a wake waits for the next reader (%s)', async mode => {
  const f = await fixture(); await captured(f, 'first')
  const base = await frame(f)
  const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
  const read = f.store.readCapturedHistory.bind(f.store)
  const held = Promise.withResolvers<void>()
  const reads = vi.spyOn(f.store, 'readCapturedHistory').mockImplementationOnce(async (...args) => {
    const empty = await read(...args)
    await held.promise
    return empty
  })
  try {
    await appendFile(f.path, jsonl([native('second')]))
    const first = await f.rpc.call('agent.conversation.changes', { ...f.ref,
      view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint })
    const result = consumeConversationWindowPage(first, undefined, base)
    if (result.kind !== 'complete') throw Error('Expected native progress')
    const { snapshot } = result
    const request = { ...f.ref, view: requestRelativeConversationView(snapshot.window.view!), checkpoint: snapshot.window.checkpoint }
    const refresh: ConversationChangesInput = { ...request, refreshSources: true }
    expect(await f.rpc.call('agent.conversation.changes', refresh)).toMatchObject({ update: 'unchanged', more: true })
    held.resolve()
    await reads.mock.results[0]!.value
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(reads).toHaveBeenCalledTimes(1)
    await captured(f, 'after-wake')
    let page = await f.rpc.call('agent.conversation.changes', mode === 'refresh' ? refresh : request)
    if (page.update === 'unchanged' && page.more) page = await f.rpc.call('agent.conversation.changes', request)
    const resumed = consumeConversationWindowPage(page, undefined, snapshot)
    if (resumed.kind !== 'complete') throw Error('Expected the late captured change')
    expect(ids(resumed.snapshot).sort()).toEqual(['after-wake', 'first', 'retained-native', 'second'])
    expect(resumed.snapshot.window.id).toBe(base.window.id)
    expect(reads).toHaveBeenCalledTimes(2)
    untouched(f)
  } finally { held.resolve(); await watch.dispose() }
})

it('a same-cut no-op and watch disposal leave another original unary read attached', async () => {
  const f = await fixture(); await captured(f, 'retained-captured')
  const base = await frame(f)
  const watch = await f.rpc.subscribe('agent.conversation.watch', { ...f.ref, view: base.window.view! }, { onInitial() {}, onEvent() {} })
  const provider = f.client.providers.get('claude'), original = provider.readConversationChanges!.bind(provider)
  const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<AbortSignal | undefined>()
  const nativeRead = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async input => {
    entered.resolve(input.signal)
    await observeRead(held.promise, input.signal)
    return await original(input)
  })
  const request = { ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint }
  const generic = f.rpc.call('agent.conversation.changes', request)
  void generic.catch(() => {})
  try {
    const signal = await entered.promise
    const sameCut = await f.rpc.call('agent.conversation.changes', { ...request, source: base.scope.sources.find(source => source.kind === 'native')! })
    expect(sameCut).toMatchObject({ update: 'unchanged', window: { id: base.window.id, revision: base.window.revision } })
    await watch.dispose()
    expect(signal?.aborted).toBe(false)
    held.resolve()
    expect(await generic).toMatchObject({ update: 'unchanged', window: { id: base.window.id, revision: base.window.revision } })
    expect(nativeRead).toHaveBeenCalledTimes(2)
    untouched(f)
  } finally { held.resolve(); await generic.catch(() => {}); await watch.dispose() }
})

it.each(['native', 'captured'] as const)('a qualified live source advances while the other %s read is pending', async heldKind => {
  const f = await fixture()
  await captured(f, 'retained-captured')
  const base = await frame(f), request = { ...f.ref, view: base.window.view!, checkpoint: base.window.checkpoint }
  const readyKind = heldKind === 'native' ? 'captured' : 'native'
  const heldSource = base.scope.sources.find(source => source.kind === heldKind)!
  const readySource = base.scope.sources.find(source => source.kind === readyKind)!
  await appendFile(f.path, jsonl([native('new-native')]))
  await captured(f, 'new-captured')

  const entered = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
  const hold = <A extends unknown[], T>(read: (...args: A) => Promise<T>) => async (...args: A) => {
    entered.resolve(); await unblock.promise; return await read(...args)
  }
  const provider = f.client.providers.get('claude')
  const slow = heldKind === 'native' ? vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(hold(provider.readConversationChanges!.bind(provider)))
    : vi.spyOn(f.store, 'readCapturedHistory').mockImplementationOnce(hold(f.store.readCapturedHistory.bind(f.store)))
  const pending = f.rpc.call('agent.conversation.changes', { ...request, source: heldSource })
    .then(page => ({ page, code: undefined }), error => ({ page: undefined, code: error.code }))
  let next: Awaited<ReturnType<typeof frame>> | undefined
  try {
    await entered.promise
    const ready = f.rpc.call('agent.conversation.changes', { ...request, source: readySource })
    let received: Awaited<typeof ready> | undefined
    void ready.then(page => { received = page }, () => undefined)
    await vi.waitFor(() => expect(received, 'The accepted view must advance the requested source while the other read waits').toBeDefined(), { timeout: 1000 })
    const completed = consumeConversationWindowPage(await ready)
    if (completed.kind !== 'complete') throw Error('The original bounded updates must complete')
    next = completed.snapshot
    expect(next.window.id).toBe(base.window.id)
    expect(ids(next)).toEqual(expect.arrayContaining(['retained-native', 'retained-captured', `new-${readyKind}`]))
    expect(ids(next)).not.toContain(`new-${heldKind}`)
    expect(cut(next, heldKind)).toEqual(cut(base, heldKind))
    expect(next.coverage.find(source => source.source.kind === heldKind)).toEqual(base.coverage.find(source => source.source.kind === heldKind))
    expect(slow).toHaveBeenCalledTimes(1)
    const page = await ready, checkpoint = { ...page.checkpoint, frontier: { ...page.checkpoint.frontier,
      cuts: page.checkpoint.frontier.cuts.filter(value => value.kind !== heldKind) } }
    expect(() => parseConversationChangesPage({ ...page, checkpoint, window: { ...page.window, checkpoint } }, { ...request, source: readySource }))
      .toThrow(/moved another original cut/)
  } finally {
    unblock.resolve()
    const result = await pending
    if (next) expect(result.code).toBe('AGENT_CONVERSATION_VIEW_EXPIRED')
    slow.mockRestore()
  }
  const updated = { ...f.ref, view: next!.window.view!, checkpoint: next!.window.checkpoint }
  await expect(f.rpc.call('agent.conversation.changes', { ...updated, source: { kind: 'captured', epoch: 'foreign-stream' } })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const late = consumeConversationWindowPage(await f.rpc.call('agent.conversation.changes', { ...updated, source: heldSource }))
  expect(late.kind === 'complete' && ids(late.snapshot)).toEqual(expect.arrayContaining(['new-native', 'new-captured']))
  if (heldKind === 'native' && late.kind === 'complete') {
    await captured(f, 'followed-by-cli')
    const cli = await conversationReaderCli(f.root); closes.push(cli.close)
    const result = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify({ ...f.ref,
      source: readySource, view: late.snapshot.window.view!, checkpoint: late.snapshot.window.checkpoint }))
    expect(result.code, result.stderr).toBe(0)
    const assembled = consumeConversationWindowPage(JSON.parse(result.stdout).result)
    if (assembled.kind !== 'complete') throw Error('The compiled CLI original source read must complete')
    expect(ids(assembled.snapshot)).toContain('followed-by-cli')
    expect(cut(assembled.snapshot, 'native')).toEqual(cut(late.snapshot, 'native'))
  }
  untouched(f)
}, 15000)

it('a rejected native primitive keeps its exact cut and body while actual captured progress reaches public RPC and the compiled CLI', async () => {
  const f = await fixture(), before = await frame(f)
  await writeFile(f.path, jsonl([native('replacement-source-bytes')]))
  await captured(f, 'independent-captured-progress')
  const after = await availableFrame(f, before)
  expect(ids(after)).toEqual(expect.arrayContaining(['retained-native', 'independent-captured-progress']))
  expect(ids(after)).not.toContain('replacement-source-bytes'); expect(cut(after, 'native')).toEqual(cut(before, 'native'))
  expect(cut(after, 'captured')).not.toEqual(cut(before, 'captured'))
  expect(after.coverage.find(source => source.source.kind === 'native')).toMatchObject({ current: 'unavailable', gaps: [expect.objectContaining({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })] })
  expect(after.coverage.find(source => source.source.kind === 'captured')!.current).toBe('complete-through-cut')
  const cli = await conversationReaderCli(f.root); closes.push(cli.close)
  const result = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify({ ...f.ref, view: after.window.view!, checkpoint: after.window.checkpoint, maxBytes: 4 * 1024 * 1024 }))
  expect(result.code, result.stderr).toBe(0)
  const parsed = consumeConversationWindowPage(JSON.parse(result.stdout).result); expect(parsed.kind).toBe('complete')
  if (parsed.kind === 'complete') { expect(ids(parsed.snapshot)).toEqual(ids(after)); expect(cut(parsed.snapshot, 'native')).toEqual(cut(before, 'native')); expect(parsed.snapshot.coverage.find(source => source.source.kind === 'native')!.current).toBe('unavailable') }
  untouched(f)
})
it('an accepted view follows captured changes across native rebinding and resumes the original native cut', async () => {
  const f = await fixture()
  await captured(f, 'original-captured')
  const before = await frame(f)
  const replacement = { kind: 'provider' as const, providerId: 'claude', sessionId: 'replacement-native', transcriptPath: join(f.root, 'replacement.jsonl') }
  await writeFile(replacement.transcriptPath, jsonl([{ ...native('replacement-body'), sessionId: replacement.sessionId }]))
  const original = (await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwapMetadata(original, { ...original, nativeHandle: replacement, updatedAt: original.updatedAt + 1 })
  await captured(f, 'new-captured')
  const selected = await frame(f)
  expect(ids(selected)).toContain('replacement-body')
  const providerRead = vi.spyOn(f.client['providers'].get('claude'), 'readConversationChanges')
  const capturedRead = vi.spyOn(f.store, 'readCapturedHistory')
  const input = { ...f.ref, view: requestRelativeConversationView(before.window.view!), checkpoint: before.window.checkpoint }
  await expect(f.rpc.call('agent.conversation.changes', { ...f.ref, checkpoint: before.window.checkpoint }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  for (const changed of [{ ...input, agentSessionId: 'foreign-session' }, { ...input, view: input.view + 'x' },
    { ...input, checkpoint: selected.window.checkpoint }]) {
    await expect(f.rpc.call('agent.conversation.changes', changed)).rejects.toBeTruthy()
  }
  expect(capturedRead).not.toHaveBeenCalled()
  const page = await f.rpc.call('agent.conversation.changes', input)
  const assembled = consumeConversationWindowPage(page, undefined, before)
  if (assembled.kind !== 'complete') throw Error('The small relative changes frame must complete in one response.')
  let after = assembled.snapshot
  if (page.more) {
    // A confirmed rebinding can reach the caller before the captured query.
    // Both results must remain on the original view and converge at its cuts.
    expect(after.window.id).toBe(before.window.id)
    expect(cut(after, 'native')).toEqual(cut(before, 'native'))
    const next = await f.rpc.call('agent.conversation.changes', { ...input,
      view: requestRelativeConversationView(after.window.view!), checkpoint: after.window.checkpoint })
    const remaining = consumeConversationWindowPage(next, undefined, after)
    if (remaining.kind !== 'complete') throw Error('The remaining relative changes must complete')
    after = remaining.snapshot
    expect(next.more).toBe(false)
  }
  expect(after.window.id).toBe(before.window.id)
  expect(after.scope).toEqual(before.scope)
  expect(ids(after)).toEqual(expect.arrayContaining(['retained-native', 'original-captured', 'new-captured']))
  expect(ids(after)).not.toContain('replacement-body')
  expect(cut(after, 'native')).toEqual(cut(before, 'native'))
  expect(cut(after, 'captured')).toEqual(cut(selected, 'captured'))
  expect(cut(after, 'captured')).not.toEqual(cut(before, 'captured'))
  expect(after.coverage.find(({ source }) => source.kind === 'native')).toMatchObject({
    current: 'unavailable', gaps: [expect.objectContaining({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })]
  })
  expect(capturedRead).toHaveBeenCalled()
  expect(providerRead).not.toHaveBeenCalled()

  const current = (await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwapMetadata(current, { ...current, nativeHandle: original.nativeHandle, updatedAt: current.updatedAt + 1 })
  await appendFile(f.path, jsonl([native('more-original-native')]))
  const recovered = await availableFrame(f, after)
  expect(recovered.window.id).toBe(before.window.id)
  expect(ids(recovered)).toEqual(expect.arrayContaining(['more-original-native', 'new-captured']))
  expect(cut(recovered, 'native')).not.toEqual(cut(before, 'native'))
  expect(recovered.coverage.find(({ source }) => source.kind === 'native')?.current).toBe('complete-through-cut')
  untouched(f)
})

it.each(['refusal', 'epoch', 'future', 'range', 'omitted', 'foreign-page', 'unordered', 'changed-position', 'within-batch-position'] as const)('a captured %s failure keeps its exact cut and originals while native progress remains readable', async mode => {
  const f = await fixture(); await captured(f, 'retained-captured'); const before = await frame(f)
  if (mode === 'range' || mode === 'omitted' || mode === 'foreign-page' || mode === 'unordered') await captured(f, 'unqualified-captured-row')
  if (mode === 'unordered') await captured(f, 'unqualified-captured-row-second')
  if (mode === 'within-batch-position') {
    await captured(f, 'same-batch-original')
    await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: f.session.agentSessionId, item: { id: 'same-batch-original', agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Changed original', content: 'Unqualified changed batch position', createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 2) } })
  }
  if (mode === 'changed-position') await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: f.session.agentSessionId, item: { id: 'retained-captured', agentSessionId: f.session.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Changed original', content: 'Unqualified changed source position', createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 2) } })
  await appendFile(f.path, jsonl([native('independent-native-progress')]))
  const read = f.store.readCapturedHistory.bind(f.store)
  const leaf = vi.spyOn(f.store, 'readCapturedHistory').mockImplementation(async (...args) => {
    const page = await read(...args)
    if (mode === 'refusal') throw new AgentMuxError('The exact captured primitive refused its original cut.', 'CONTROL_PROTOCOL_ERROR')
    if (mode === 'epoch') return { ...page, stream: { ...page.stream, epoch: 'different-original-epoch' } }
    if (mode === 'future') return { ...page, stream: { ...page.stream, sequence: 0 } }
    if (args[1]?.afterSequence !== undefined) {
      if (mode === 'range') throw new AgentMuxError('The exact captured range is unavailable.', 'AGENT_CONVERSATION_CAPTURED_GAP')
      if (mode === 'omitted') return { ...page, records: [] }
      if (mode === 'foreign-page') return { ...page, agentSessionId: 'foreign-page-source' }
      if (mode === 'unordered') return { ...page, records: [...page.records].reverse() }
      if (mode === 'within-batch-position') {
        expect(page.records).toHaveLength(2)
        expect(page.records[0]).toMatchObject({ item: null, recordId: 'same-batch-original' })
        return { ...page, records: page.records.map((record, index) => ({ ...record, firstSequence: record.firstSequence + index })) }
      }
      if (mode === 'changed-position') return { ...page, records: page.records.map(record => ({ ...record, firstSequence: record.firstSequence + 1 })) }
    }
    return page
  })
  const after = await availableFrame(f, before)
  expect(ids(after)).toEqual(expect.arrayContaining(['retained-native', 'retained-captured', 'independent-native-progress']))
  expect(ids(after)).not.toContain('unqualified-captured-row'); expect(ids(after)).not.toContain('unqualified-captured-row-second'); expect(ids(after)).not.toContain('same-batch-original')
  expect(cut(after, 'captured'), 'A failed source cannot advance its frontier').toEqual(cut(before, 'captured')); expect(cut(after, 'native')).not.toEqual(cut(before, 'native'))
  expect(after.coverage.find(source => source.source.kind === 'captured')!.current).toBe('unavailable'); expect(after.coverage.find(source => source.source.kind === 'captured')!.gaps.length).toBeGreaterThan(0)
  expect(after.scope).toEqual(before.scope)
  if (mode === 'refusal') {
    const cli = await conversationReaderCli(f.root); closes.push(cli.close)
    const result = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify({ ...f.ref, view: after.window.view!, checkpoint: after.window.checkpoint, maxBytes: 4 * 1024 * 1024 }))
    expect(result.code, result.stderr).toBe(0)
    const parsed = consumeConversationWindowPage(JSON.parse(result.stdout).result); expect(parsed.kind).toBe('complete')
    if (parsed.kind === 'complete') { expect(ids(parsed.snapshot)).toEqual(ids(after)); expect(cut(parsed.snapshot, 'captured')).toEqual(cut(before, 'captured')); expect(parsed.snapshot.coverage.find(source => source.source.kind === 'captured')!.current).toBe('unavailable') }
  }
  leaf.mockRestore()
  if (mode === 'within-batch-position') {
    const retried = await availableFrame(f, after)
    expect(retried.window.id).toBe(before.window.id)
    expect(ids(retried)).toEqual(expect.arrayContaining(['same-batch-original', 'retained-captured', 'independent-native-progress']))
    expect(cut(retried, 'captured')).not.toEqual(cut(before, 'captured'))
  }
  untouched(f)
})
it('foreign whole-input scope and modified signed view intent still reject before either source primitive runs', async () => {
  const f = await fixture(), before = await frame(f)
  const nativeRead = vi.spyOn(f.client, 'readSessionHistoryChanges'), capturedRead = vi.spyOn(f.store, 'readCapturedHistory')
  const input: ConversationChangesInput = { ...f.ref, view: before.window.view!, checkpoint: before.window.checkpoint }
  const signatureStart = input.view!.lastIndexOf('.') + 1
  const changedSignature = input.view!.slice(0, signatureStart) + (input.view![signatureStart] === 'A' ? 'B' : 'A') + input.view!.slice(signatureStart + 1)
  for (const changed of [{ ...input, agentSessionId: 'foreign-session' }, { ...input, view: changedSignature },
    { ...input, checkpoint: { ...input.checkpoint, frontier: { ...input.checkpoint.frontier, cuts: input.checkpoint.frontier.cuts.map(cut => cut.kind === 'captured' ? { ...cut, sequence: cut.sequence + 1 } : cut) } } }]) {
    await expect(f.rpc.call('agent.conversation.changes', changed)).rejects.toBeTruthy()
  }
  expect(nativeRead).not.toHaveBeenCalled(); expect(capturedRead).not.toHaveBeenCalled(); untouched(f)
})

it('a foreign result from an accurately selected native primitive is isolated before any of its rows or cut are admitted', async () => {
  const f = await fixture(), before = await frame(f)
  // Inject at the actual native port result, after the Provider's own source validation.
  const original = f.client['nativeHistoryChangesPage'].bind(f.client)
  const client = f.client as unknown as { nativeHistoryChangesPage: typeof original }
  const leaf = vi.spyOn(client, 'nativeHistoryChangesPage').mockImplementation(async (...args) => {
    const result = await original(...args)
    return { ...result, agentSessionId: 'foreign-native-result', items: [{ id: 'unqualified-native-row', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Unqualified source body' }] }] }
  })
  await captured(f, 'captured-with-rejected-native-result')
  const after = await availableFrame(f, before)
  expect(leaf).toHaveBeenCalled()
  expect(ids(after)).toEqual(expect.arrayContaining(['retained-native', 'captured-with-rejected-native-result']))
  expect(ids(after)).not.toContain('unqualified-native-row'); expect(cut(after, 'native')).toEqual(cut(before, 'native'))
  expect(after.coverage.find(source => source.source.kind === 'native')!.current).toBe('unavailable'); untouched(f)
})
