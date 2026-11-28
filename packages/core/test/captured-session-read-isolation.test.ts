import { afterEach, expect, it, vi } from 'vitest'
import { readFile, appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentMuxFileAgentSessionStore, AgentMuxLifecycleReservation } from '../src/agent-session-store.js'
import type { AgentTimelineMutation } from '../src/types.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../src/agent-session-recovery/continuity-contract.js'
import { readCapturedHistoryOpening, readConversationDuringCapturedWrite } from '../src/captured-history.js'
import * as sessionDatabase from '../src/agent-session-database.js'
import { consumeConversationWindowPage, projectConversationWindow, type AgentConversationReadPage, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { capturedStorageRecords, writeCapturedLegacyFixture } from './helpers/captured-history-fixture.js'
import { savedQuestionJsonl, savedQuestionSource } from './helpers/codex-saved-question.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const closes: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closes.splice(0).reverse()) await close()
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
function pauseCommits(store: AgentMuxFileAgentSessionStore, count = 1, stage: 'before' | 'after' = 'before') {
  const owner = store as unknown as { commit(signal?: AbortSignal, onAttempt?: () => void): Promise<void> }
  const original = owner.commit.bind(owner), gates = Array.from({ length: count }, deferred), entered = gates.map(() => deferred())
  let index = 0
  vi.spyOn(owner, 'commit').mockImplementation(async (...args) => {
    const current = index++
    if (stage === 'after') await original(...args)
    if (gates[current]) { entered[current]!.resolve(); await gates[current]!.promise }
    if (stage === 'before') await original(...args)
  })
  return gates.map((gate, index) => ({ entered: entered[index]!.promise, release: gate.resolve }))
}
async function fixture(ready = true) {
  const h = await rpcOwnerFixture(['captured-reader', 'unrelated-writer'])
  closes.push(h.close)
  const sid = 'captured-reader', session = (await h.store.readMetadata(sid))!, writer = (await h.store.readMetadata('unrelated-writer'))!
  const legacy = await writeCapturedLegacyFixture(h.store.path, capturedStorageRecords(2, 12, sid))
  const cut = { queueId: 'original-input-queue', incarnation: 'original-input-generation', sequence: 1 }
  const expected = [...legacy.expected].reverse()
  const page = ready ? await h.store.readCapturedHistory(sid) : undefined
  if (ready) await h.store.recordInputConversationProjection(sid, cut)
  return { ...h, sid, session, writer, legacy, expected, cut, page }
}
function retainsOriginal(f: Awaited<ReturnType<typeof fixture>>, page: Awaited<ReturnType<AgentMuxFileAgentSessionStore['readCapturedHistory']>>) {
  expect(page.agentSessionId).toBe(f.sid)
  expect(page.records.length).toBeGreaterThan(0)
  expect(page.records.map(record => record.item)).toEqual(f.expected)
  if (f.page) expect(page.stream).toEqual(f.page.stream)
}

async function conversationFixture(prepare?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, limit = 30) {
  const f = await fixture()
  await prepare?.(f)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: f.coreClients })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  closes.push(() => rpc.dispose())
  const ref = { hostId: 'local', agentSessionId: f.sid }
  const input = { ...ref, inputProjection: 'committed' as const, limit }
  async function complete(read: (cursor?: string) => Promise<AgentConversationReadPage>, onPage?: () => void) {
    let pending: ConversationWindowAssembly | undefined, cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
      const page = await read(cursor)
      onPage?.()
      const result = consumeConversationWindowPage(page, pending)
      if (result.kind === 'complete') return result.snapshot
      if (!page.nextCursor || page.nextCursor === cursor) throw new Error('The original frame did not provide its next wire page.')
      cursor = page.nextCursor; pending = result.pending
    }
    throw new Error('The small Captured fixture did not complete its original frame.')
  }
  const inspect = (view?: string, onPage?: () => void) => complete(cursor => {
    const request = { ...input, ...(view ? { view } : {}) }
    return cursor ? rpc.call('agent.conversation.inspect', { ...request, cursor })
      : settledConversationOpening(params => rpc.call('agent.conversation.inspect', params), request)
  }, onPage)
  const original = await inspect()
  const cut = { kind: 'captured' as const, epoch: f.page!.stream.epoch, sequence: f.page!.stream.sequence }
  const items = (snapshot: typeof original) => projectConversationWindow(snapshot).captured.items
  expect(original.window.checkpoint.frontier.cuts).toContainEqual(cut)
  expect(items(original).find(item => item.id === f.legacy.target.id)?.toolOutput).toBe(f.legacy.completed.toolOutput)
  const nextOutput = 'Next confirmed tool output 中🙂'
  const publishNext = (signal?: AbortSignal) => {
    const owner = f.client as unknown as {
      persistAndPublishTimeline(mutation: AgentTimelineMutation, evidence: { source: 'native-hook'; observedAt: number; run: typeof f.session.run },
        sourceHostId: string, signal?: AbortSignal): Promise<void>
    }
    const updatedAt = f.legacy.completed.updatedAt + 1
    return owner.persistAndPublishTimeline({ type: 'update', agentSessionId: f.sid, itemId: f.legacy.target.id, updatedAt,
      toolOutput: nextOutput }, { source: 'native-hook', observedAt: updatedAt, run: f.session.run }, ref.hostId, signal)
  }
  const changes = (snapshot: typeof original) => complete(cursor => rpc.call('agent.conversation.changes',
    { ...input, view: snapshot.window.view!, checkpoint: snapshot.window.checkpoint, ...(cursor ? { cursor } : {}) }))
  const retainsOriginalCut = (snapshot: typeof original) => {
    expect(snapshot.scope).toEqual(original.scope)
    expect(snapshot.window.checkpoint.frontier.cuts).toContainEqual(cut)
    expect(items(snapshot)).toEqual(items(original))
  }
  const advancesOriginalView = async (snapshot: typeof original) => {
    expect(snapshot.window.view).toBeTruthy()
    const live = await changes(snapshot)
    expect(live.scope).toEqual(original.scope)
    expect(live.window.id).toBe(snapshot.window.id)
    expect(live.window.checkpoint.frontier.cuts).toContainEqual({ ...cut, sequence: cut.sequence + 1 })
    expect(items(live).filter(item => item.id === f.legacy.target.id)).toMatchObject([{ toolOutput: nextOutput }])
  }
  return { ...f, inspect, original, cut, nextOutput, publishNext, retainsOriginalCut, advancesOriginalView }
}

function nextUnixInspect(client: Awaited<ReturnType<typeof fixture>>['client']) {
  const arrival = deferred(), inspect = client.readAgentConversation.bind(client)
  vi.spyOn(client, 'readAgentConversation').mockImplementationOnce((...args) => { arrival.resolve(); return inspect(...args) })
  return arrival.promise
}

function physicalCapturedCut(f: Awaited<ReturnType<typeof conversationFixture>>) {
  const db = new DatabaseSync(f.store.path, { readOnly: true })
  try {
    const sequence = db.prepare('SELECT sequence FROM captured_streams WHERE session_id=?').get(f.sid)?.sequence
    const row = db.prepare('SELECT item_json FROM captured_record_versions WHERE session_id=? AND record_id=? ORDER BY sequence DESC LIMIT 1')
      .get(f.sid, f.legacy.target.id)
    return { sequence, toolOutput: JSON.parse(String(row?.item_json)).toolOutput }
  } finally { db.close() }
}

async function nativeFixtureHandle(f: Pick<Awaited<ReturnType<typeof fixture>>, 'root'>, ended = false) {
  const transcriptPath = join(f.root, 'native.jsonl')
  const nativeHandle = { kind: 'provider' as const, providerId: savedQuestionSource.providerId,
    sessionId: savedQuestionSource.nativeSessionId, transcriptPath }
  const original = ended
    ? { type: 'event_msg', payload: { type: 'agent_message', message: 'Exact final after writer end.', phase: 'final_answer' } }
    : { type: 'response_item', payload: { type: 'message', id: 'bound-native-original', role: 'assistant',
      content: [{ type: 'output_text', text: 'Exact native body after binding.' }] } }
  await writeFile(transcriptPath, savedQuestionJsonl([
    { type: 'session_meta', payload: { id: nativeHandle.sessionId, cwd: f.root } },
    original
  ]) + (ended ? '{"type":"response_item"' : ''))
  return nativeHandle
}

function retainsNativeBody(snapshot: ConversationWindowSnapshot, ended = false) {
  expect(snapshot.scope.sources).toContainEqual({ kind: 'native', ...savedQuestionSource })
  expect(snapshot.units.flatMap(unit => unit.records).filter(record => record.original.kind === 'native').map(record => record.original.item))
    .toContainEqual(ended ? expect.objectContaining({ id: expect.stringMatching(/^codex-record:/u), messagePhase: 'final',
      contentParts: [expect.objectContaining({ text: 'Exact final after writer end.' })] }) : expect.objectContaining({ id: 'bound-native-original',
      contentParts: [expect.objectContaining({ text: 'Exact native body after binding.' })] }))
}

it.each(['captured only', 'native and captured across two pages', 'ended native final and captured across two pages', 'cancelled write and retry'] as const)('committed Unix Latest reads the ready Captured cut before a same-source update commits with %s', async source => {
  const rolledBack = source === 'cancelled write and retry'
  const mixed = !rolledBack && source !== 'captured only'
  const ended = source === 'ended native final and captured across two pages'
  const f = await conversationFixture(mixed ? async f => {
    const nativeHandle = await nativeFixtureHandle(f, ended), operationId = 'original-continuity'
    const { updatedAt: admittedAt, run } = f.session, observedAt = admittedAt + 1
    await f.store.compareAndSwapMetadata(f.session, { ...f.session, updatedAt: observedAt, nativeHandle,
      ...(ended ? { continuity: { operationId, agentSessionId: f.sid, trigger: 'creation',
        policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, previousRun: run, admittedAt, observedAt, rechecks: 0,
        kind: 'reattachable', reason: 'original-creation', evidence: { kind: 'run-running', observedAt: admittedAt },
        supervision: { phase: 'settled', reason: 'frontend-backend-ended', activeAttemptOperationId: operationId,
          attemptCount: 1, attemptLimit: 1, observedAt, process: { run, state: 'interrupted', observedAt } }
      } } : {})
    })
  } : undefined, mixed ? 6 : 30)
  const [pause] = pauseCommits(f.store), pending: Promise<unknown>[] = []
  const controller = new AbortController()
  try {
    const write = f.publishNext(controller.signal); pending.push(write)
    await pause!.entered
    expect(physicalCapturedCut(f)).toEqual({ sequence: f.cut.sequence, toolOutput: f.legacy.completed.toolOutput })
    const arrival = nextUnixInspect(f.client)
    let opened = false, pages = 0
    const read = f.inspect(undefined, () => { pages++ }).then(value => { opened = true; return value }); pending.push(read)
    await arrival
    await vi.waitFor(() => expect(opened, 'the Unix Latest request must be independent of the ordinary pending Captured writer').toBe(true),
      { timeout: 1200, interval: 10 })
    const openedBeforeCommit = await read
    f.retainsOriginalCut(openedBeforeCommit)
    expect(pages).toBe(mixed ? 2 : 1)
    if (mixed) retainsNativeBody(openedBeforeCommit, ended)
    if (rolledBack) {
      const cancelled = expect(write).rejects.toMatchObject({ name: 'AbortError' }); pending.push(cancelled)
      controller.abort(); pause!.release(); await cancelled
      expect(physicalCapturedCut(f)).toEqual({ sequence: f.cut.sequence, toolOutput: f.legacy.completed.toolOutput })
      await f.publishNext()
    } else { pause!.release(); await write }
    await f.advancesOriginalView(openedBeforeCommit)
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('a Captured update visible to SQLite before its durability acknowledgement cannot advance committed Unix Latest', async () => {
  const f = await conversationFixture(), [pause] = pauseCommits(f.store, 1, 'after'), pending: Promise<unknown>[] = []
  try {
    let acknowledged = false
    const write = f.publishNext().then(() => { acknowledged = true }); pending.push(write)
    await pause!.entered
    expect(physicalCapturedCut(f)).toEqual({ sequence: f.cut.sequence + 1, toolOutput: f.nextOutput })

    const arrival = nextUnixInspect(f.client)
    let held = true, unacknowledged: typeof f.original | undefined
    const read = f.inspect().then(snapshot => { if (held) unacknowledged = snapshot; return snapshot }); pending.push(read)
    await arrival
    await delay(100)
    expect(acknowledged).toBe(false)
    if (unacknowledged) f.retainsOriginalCut(unacknowledged)
    held = false
    pause!.release(); await write; await read
    await f.advancesOriginalView(f.original)
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('committed Unix Latest repeats its write-phase proof after the read connection has opened', async () => {
  const f = await conversationFixture(), pending: Promise<unknown>[] = []
  const beforeCommit = deferred(), commitAllowed = deferred(), afterCommit = deferred(), acknowledge = deferred()
  const beforeOpen = deferred(), openAllowed = deferred()
  const owner = f.store as unknown as { commit(signal?: AbortSignal, onAttempt?: () => void): Promise<void> }
  const commit = owner.commit.bind(owner)
  vi.spyOn(owner, 'commit').mockImplementationOnce(async (...args) => {
    beforeCommit.resolve(); await commitAllowed.promise
    await commit(...args)
    afterCommit.resolve(); await acknowledge.promise
  })
  const readDuringWrite = f.store[readConversationDuringCapturedWrite].bind(f.store)
  vi.spyOn(f.store, readConversationDuringCapturedWrite).mockImplementationOnce(async (...args) => {
    const open = sessionDatabase.readCurrentSessionDatabase
    const pauseOpen = vi.spyOn(sessionDatabase, 'readCurrentSessionDatabase').mockImplementationOnce(async (...args) => {
      beforeOpen.resolve(); await openAllowed.promise
      return await open(...args)
    })
    try { return await readDuringWrite(...args) } finally { pauseOpen.mockRestore() }
  })
  try {
    const write = f.publishNext(); pending.push(write); await beforeCommit.promise
    let settled = false
    const read = f.inspect().then(snapshot => { settled = true; return snapshot }); pending.push(read)
    await beforeOpen.promise
    commitAllowed.resolve(); await afterCommit.promise
    expect(physicalCapturedCut(f)).toEqual({ sequence: f.cut.sequence + 1, toolOutput: f.nextOutput })
    openAllowed.resolve()
    await delay(100)
    expect(settled, 'this reader lost its pre-COMMIT proof while opening the SQLite connection').toBe(false)
    acknowledge.resolve(); await write; await read
    await f.advancesOriginalView(f.original)
  } finally {
    commitAllowed.resolve(); openAllowed.resolve(); acknowledge.resolve()
    await Promise.allSettled(pending)
  }
})

it('current-source observation does not acquire a Captured opening body', async () => {
  const f = await conversationFixture(), [pause] = pauseCommits(f.store), pending: Promise<unknown>[] = []
  try {
    const write = f.publishNext(); pending.push(write); await pause!.entered
    const source = vi.spyOn(f.store, 'readHistorySource'), opening = vi.spyOn(f.store, readConversationDuringCapturedWrite)
    const observation = f.client.observeConversation({ hostId: 'local', agentSessionId: f.sid, inputProjection: 'committed' }, () => {})
      .then(handle => { handle.dispose(); return handle.scope }); pending.push(observation)
    await vi.waitFor(() => expect(source.mock.calls.length + opening.mock.calls.length).toBeGreaterThan(0), { timeout: 1200, interval: 10 })
    expect(opening, 'background source observation has no opening body to present').not.toHaveBeenCalled()
    pause!.release(); await write
    expect((await observation).sources).toContainEqual({ kind: 'captured', epoch: f.cut.epoch })
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('committed Unix Latest waits for a preceding metadata write that binds a different native source', async () => {
  const f = await conversationFixture(), nativeHandle = await nativeFixtureHandle(f), pending: Promise<unknown>[] = []
  const [pause] = pauseCommits(f.store)
  try {
    const write = f.store.compareAndSwapMetadata(f.session, { ...f.session, updatedAt: f.session.updatedAt + 1, nativeHandle })
    pending.push(write); await pause!.entered
    const arrival = nextUnixInspect(f.client)
    let opened = false
    const read = f.inspect().then(snapshot => { opened = true; return snapshot }); pending.push(read)
    await arrival; await delay(100)
    expect(opened, 'the exact native binding write must settle before the reader qualifies its source').toBe(false)
    pause!.release(); await write
    const later = await read
    retainsNativeBody(later)
    expect(later.window.checkpoint.frontier.cuts).toContainEqual(f.cut)
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('a retired record deleted after the physical read still rejects the late and previously accepted Unix views', async () => {
  const f = await conversationFixture(async f => {
    const reservation: AgentMuxLifecycleReservation = { kind: 'stop', agentSessionId: f.sid, expectedRun: f.session.run,
      reservationId: 'original-stop-reservation', operationId: 'original-stop', ownerId: 'original-stop-owner',
      ownerPid: process.pid, expiresAt: Date.now() + 60_000,
      stopOperation: { daemonInstance: 'fixture-runtime', operationKey: 'fixture-only', runId: f.session.run.runId } }
    await f.store.reserveLifecycle(reservation)
    await f.store.commitLifecycle(reservation, null)
  })
  const retirement = (await f.store.readRetiredAgentSession(f.sid))!
  const arrival = deferred(), release = deferred(), readOpening = f.store[readCapturedHistoryOpening].bind(f.store)
  const pending: Promise<unknown>[] = []
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
    const read = await readOpening(...args)
    arrival.resolve(); await release.promise
    return read
  })
  try {
    const rejected = expect(f.inspect()).rejects.toMatchObject({ code: 'AGENT_SESSION_RECORD_DELETED' }); pending.push(rejected)
    await arrival.promise
    const receipt = await f.store.deleteRecord(retirement, 'original-deletion')
    expect(receipt).toMatchObject({ admitted: true, retirement: { recordDeletion: { operationId: 'original-deletion', phase: 'pending' } } })
    release.resolve(); await rejected
    expect(f.original.window.view).toBeTruthy()
    await expect(f.inspect(f.original.window.view!)).rejects.toMatchObject({ code: 'AGENT_SESSION_RECORD_DELETED' })
  } finally { release.resolve(); await Promise.allSettled(pending) }
})

it('ready actual Core timeline/history and FileStore page/projection finish before an unrelated writer commits', async () => {
  const f = await fixture(), [pause] = pauseCommits(f.store), pending: Promise<unknown>[] = []
  try {
    pending.push(f.store.compareAndSwapMetadata(f.writer, { ...f.writer, updatedAt: f.writer.updatedAt + 1 }))
    await pause!.entered
    let done = false
    const reads = Promise.all([
      f.client.sessionTimeline(f.sid),
      f.client.readAgentSessionHistory({ hostId: 'local', agentSessionId: f.sid, source: 'captured', limit: 20 }),
      f.store.readCapturedHistory(f.sid),
      f.store.readInputConversationProjection(f.sid)
    ]).then(result => { done = true; return result })
    pending.push(reads)
    await vi.waitFor(() => expect(done, 'the real ready captured chain must not join an unrelated writer').toBe(true), { timeout: 1200, interval: 10 })
    const [timeline, publicHistory, page, projection] = await reads
    expect(timeline.items.length).toBeGreaterThan(0)
    expect([...timeline.items].reverse()).toEqual(f.expected)
    expect(timeline.stream?.epoch).toBe(f.page!.stream.epoch)
    expect(publicHistory.items).toEqual(f.expected.map(item => ({ kind: 'item', item })))
    retainsOriginal(f, page)
    expect(projection).toEqual({ cut: f.cut, pending: [], next: null })
    expect(await readFile(f.legacy.path)).toEqual(f.legacy.original)
    expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('an original pending projection write still holds its exact Session reader through commit', async () => {
  const f = await fixture(), [pause] = pauseCommits(f.store), pending: Promise<unknown>[] = []
  const next = { ...f.cut, sequence: 2 }
  try {
    pending.push(f.store.recordInputConversationProjection(f.sid, next)); await pause!.entered
    let done = false
    const read = f.store.readInputConversationProjection(f.sid).then(value => { done = true; return value }); pending.push(read)
    await delay(40); expect(done, 'the original projection write must remain in its Session barrier').toBe(false)
    pause!.release()
    expect(await read).toEqual({ cut: next, pending: [], next: null })
    retainsOriginal(f, await f.store.readCapturedHistory(f.sid))
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('actual Core timeline waits for both original ordered mutations without waiting on its own preparation', async () => {
  const f = await fixture(), pauses = pauseCommits(f.store, 2), pending: Promise<unknown>[] = []
  const first = f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.sid, itemId: f.legacy.target.id,
    updatedAt: f.legacy.completed.updatedAt + 1, toolOutput: 'first exact result' })
  pending.push(first); await pauses[0]!.entered
  const second = f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.sid, itemId: f.legacy.target.id,
    updatedAt: f.legacy.completed.updatedAt + 2, toolOutput: 'second exact result' })
  pending.push(second)
  let done = false
  const read = f.client.sessionTimeline(f.sid).then(value => { done = true; return value }); pending.push(read)
  try {
    await delay(30); expect(done).toBe(false)
    pauses[0]!.release(); await first; await pauses[1]!.entered
    await delay(30); expect(done).toBe(false)
    pauses[1]!.release()
    const timeline = await read, accepted = await second
    expect(timeline.items.find(item => item.id === f.legacy.target.id)?.toolOutput).toBe('second exact result')
    expect(timeline.stream?.epoch).toBe(f.page!.stream.epoch)
    expect(timeline.stream?.sequence).toBe(accepted.stream.sequence)
    expect((await second).revision).toBe((await first).revision + 1)
  } finally { for (const pause of pauses) pause.release(); await Promise.allSettled(pending) }
})

it('ready captured readers join an original cross-Session lifecycle settlement and retain their source', async () => {
  const f = await fixture(), pending: Promise<unknown>[] = []
  const reservation: AgentMuxLifecycleReservation = { kind: 'resume', agentSessionId: f.writer.agentSessionId, expectedRun: f.writer.run,
    reservationId: 'original-cross-reservation', operationId: 'original-cross-resume', ownerId: 'original-cross-owner',
    ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
  await f.store.reserveLifecycle(reservation)
  const [pause] = pauseCommits(f.store)
  try {
    pending.push(f.store.releaseLifecycle(reservation)); await pause!.entered
    let done = false
    const reads = Promise.all([f.client.sessionTimeline(f.sid), f.store.readCapturedHistory(f.sid), f.store.readInputConversationProjection(f.sid)])
      .then(value => { done = true; return value }); pending.push(reads)
    await delay(40); expect(done).toBe(false)
    pause!.release()
    const [timeline, page, projection] = await reads
    retainsOriginal(f, page)
    expect(timeline.stream?.epoch).toBe(page.stream.epoch)
    expect(projection.cut).toEqual(f.cut)
    expect(await f.store.readLifecycleReservation(f.writer.agentSessionId)).toBeNull()
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('cold original preparation/import/ready writes are scoped and hand over complete bytes in order', async () => {
  const f = await fixture(false), pauses = pauseCommits(f.store, 3), pending: Promise<unknown>[] = []
  const handover = f.store.readCapturedHistory(f.sid); pending.push(handover)
  try {
    for (let stage = 0; stage < pauses.length; stage++) {
      await pauses[stage]!.entered
      let done = false
      const source = f.client.sessionHistorySources({ agentSessionId: f.sid }).then(value => { done = true; return value }); pending.push(source)
      await delay(35); expect(done, `original captured preparation stage ${stage} must own its Session write`).toBe(false)
      pauses[stage]!.release()
    }
    const page = await handover
    retainsOriginal(f, page)
    expect(page.stream.epoch).toBeTypeOf('string')
    expect(await readFile(f.legacy.path)).toEqual(f.legacy.original)
    expect(await f.store.readCapturedHistory(f.sid)).toEqual(page)
  } finally { for (const pause of pauses) pause.release(); await Promise.allSettled(pending) }
})

it('cancelling a captured mutation waiting on its own writer leaves that original writer and source intact', async () => {
  const f = await fixture(), [pause] = pauseCommits(f.store), pending: Promise<unknown>[] = []
  const controller = new AbortController()
  try {
    pending.push(f.store.compareAndSwapMetadata(f.session, { ...f.session, updatedAt: f.session.updatedAt + 1 })); await pause!.entered
    const mutation = f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.sid, itemId: f.legacy.target.id,
      updatedAt: f.legacy.completed.updatedAt + 1, toolOutput: 'must not be applied' }, controller.signal)
    const rejected = expect(mutation).rejects.toMatchObject({ name: 'AbortError' }); pending.push(rejected)
    controller.abort(); await rejected
    pause!.release()
    retainsOriginal(f, await f.store.readCapturedHistory(f.sid))
  } finally { pause!.release(); await Promise.allSettled(pending) }
})

it('ready captured source changes retain original accepted records with the existing explicit gap', async () => {
  const f = await fixture()
  await appendFile(f.legacy.path, '\n')
  const page = await f.store.readCapturedHistory(f.sid)
  expect(page.records.map(record => record.item)).toEqual(f.expected)
  expect(page.stream.epoch).toBe(f.page!.stream.epoch)
  expect(page.stream.gaps).toContainEqual(expect.objectContaining({ code: 'CAPTURED_ORIGINAL_CHANGED_AFTER_HANDOVER' }))
})
