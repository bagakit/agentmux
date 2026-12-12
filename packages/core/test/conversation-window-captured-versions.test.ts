import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { consumeConversationWindowPage, projectConversationWindow, type ConversationTimelineReadInput, type ConversationWindowAssembly, type AgentConversationReadPage, type ConversationWindowSnapshot } from '../src/conversation.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { readCapturedHistoryOpening } from '../src/captured-history.js'
import * as sessionDatabase from '../src/agent-session-database.js'
import * as capturedImport from '../src/captured-history-import.js'
import { capturedStorageRecords, writeCapturedLegacyFixture } from './helpers/captured-history-fixture.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})
async function complete(read: (input: ConversationTimelineReadInput) => Promise<AgentConversationReadPage>, input: ConversationTimelineReadInput) {
  let pending: ConversationWindowAssembly | undefined, cursor = input.cursor
  for (let i = 0; i < 200; i++) {
    const page = await read({ ...input, ...(cursor ? { cursor } : {}) }), result = consumeConversationWindowPage(page, pending)
    if (result.kind === 'complete') return result.snapshot
    pending = result.pending; cursor = page.nextCursor!
  }
  throw new Error('The original frame did not finish within its bounded wire pages')
}

it('an older page keeps the live version of a captured record the window already accepted', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-0', sessionId: 'native-main', message: { role: 'user', content: 'Native body' } }])); closes.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore(); await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); closes.push(() => client.dispose())
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, input = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
  const write = (index: number, status: 'streaming' | 'complete' = 'complete', content = 'Captured body ' + index) => store.applyTimelineMutation({ type: 'upsert', agentSessionId: ref.agentSessionId,
    item: { id: 'captured-' + index, agentSessionId: ref.agentSessionId, kind: 'tool_call', source: 'native-hook', status, title: 'Task', content, createdAt: index + 1, updatedAt: index + 1 } })
  for (let index = 0; index < 150; index++) await write(index, index === 40 ? 'streaming' : 'complete', index === 40 ? 'Running task' : undefined)
  const read = (cursor?: string) => complete(value => settledConversationOpening(query => client.readAgentConversation(query), value), { ...input, ...(cursor ? { cursor } : {}) })
  const items = (snapshot: ConversationWindowSnapshot) => new Map(projectConversationWindow(snapshot).captured.items.map(item => [item.id, item]))
  const opened = await read()
  // A long-running tool call outside the first page finishes while the window is open.
  await write(40, 'complete', 'Task finished')
  const capturedRead = vi.spyOn(store, 'readCapturedHistory')
  const live = await complete(value => client.readConversationChanges({ ...value, checkpoint: opened.window.checkpoint, view: opened.window.view! }), input)
  const cut = opened.window.checkpoint.frontier.cuts.find(value => value.kind === 'captured')!
  expect(capturedRead).toHaveBeenCalledExactlyOnceWith(ref.agentSessionId, { epoch: cut.epoch, afterSequence: cut.sequence, limit: 100 }, undefined)
  expect(items(live).get('captured-40')).toMatchObject({ content: 'Task finished' })
  // The older page was frozen before the update, so it still holds the running version.
  const older = await read(live.window.navigation.older!)
  expect(items(older).get('captured-40')).toMatchObject({ content: 'Task finished' })
  expect(items(older).has('captured-0')).toBe(true)
  // Reading back down keeps the accepted version too.
  if (older.window.navigation.newer) expect(items(await read(older.window.navigation.newer)).get('captured-40')).toMatchObject({ content: 'Task finished' })
}, 60000)

async function publicCapturedOpening() {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-native', sessionId: 'native-main', message: { role: 'user', content: 'Original native body' } }]))
  closes.push(f.close)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, input = { ...ref, inputProjection: 'committed' as const, limit: 100 }
  const write = (id: string, at: number, content = id) => f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: ref.agentSessionId,
    item: { id, agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content, createdAt: at, updatedAt: at } })
  const inspect = (cursor?: string) => complete(value => settledConversationOpening(query => rpc.call('agent.conversation.inspect', query), value), { ...input, ...(cursor ? { cursor } : {}) })
  const items = (snapshot: ConversationWindowSnapshot) => snapshot.units.flatMap(unit => unit.records.map(({ original }) =>
    original.kind === 'deferred' ? original.item.item : original.item))
  return { ...f, rpc, ref, input, write, inspect, items }
}

it('opens one captured SQLite snapshot whose originals precede a late append and retirement during the native read', async () => {
  const f = await publicCapturedOpening()
  await f.write('first-captured', 1)
  const { stream } = await f.write('updated-later', 2, 'Original captured version')
  const opening = vi.spyOn(f.store, readCapturedHistoryOpening)
  const captured = vi.spyOn(f.store, 'readCapturedHistory')
  const provider = f.client.providers.get('claude')
  if (!provider.readSessionHistoryPage) throw Error('Expected native history')
  const readNative = provider.readSessionHistoryPage.bind(provider)
  const native = vi.spyOn(provider as Required<Pick<typeof provider, 'readSessionHistoryPage'>>, 'readSessionHistoryPage').mockImplementationOnce(async input => {
    await f.write('late-captured', 3)
    await f.write('updated-later', 4, 'Later captured version')
    return await readNative(input)
  })

  const first = await f.inspect(), cut = { kind: 'captured', epoch: stream.epoch, sequence: stream.sequence }
  expect(opening).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId, 100)
  expect(captured).not.toHaveBeenCalled()
  expect(native).toHaveBeenCalledTimes(1)
  expect(f.items(first).map(item => item.id)).toEqual(expect.arrayContaining(['original-native', 'first-captured', 'updated-later']))
  expect(f.items(first).find(item => item.id === 'updated-later')).toMatchObject({ content: 'Original captured version' })
  expect(f.items(first).map(item => item.id)).not.toContain('late-captured')
  expect(first.window.checkpoint.frontier.cuts).toContainEqual(cut)

  // The Store really retired the old body after the snapshot, so a later physical read cannot substitute for it.
  const oldCut = await f.store.readCapturedHistory(f.ref.agentSessionId, { epoch: stream.epoch, throughSequence: stream.sequence })
  expect(oldCut.records).toContainEqual(expect.objectContaining({ item: null, recordId: 'updated-later' }))
  captured.mockClear()
  const transactions = vi.spyOn(f.store as unknown as { withCapturedRead(): Promise<unknown> }, 'withCapturedRead')
  const live = await complete(value => f.rpc.call('agent.conversation.changes', { ...value, view: first.window.view!, checkpoint: first.window.checkpoint }), f.input)
  expect(captured).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId, { epoch: stream.epoch, afterSequence: stream.sequence, limit: 100 }, expect.any(AbortSignal))
  expect(transactions).toHaveBeenCalledOnce()
  expect(live.window.id).toBe(first.window.id)
  expect(live.window.checkpoint.frontier.cuts).toContainEqual({ ...cut, sequence: stream.sequence + 2 })
  expect(f.items(live).map(item => item.id)).toContain('late-captured')
  expect(f.items(live).filter(item => item.id === 'updated-later')).toMatchObject([{ content: 'Later captured version' }])
  expect(opening).toHaveBeenCalledTimes(1)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('pages captured changes through the original frozen upper cut and rejects a different Store receipt', async () => {
  const f = await publicCapturedOpening()
  const { stream } = await f.write('captured-before', 1)
  const { checkpoint: lower } = await f.rpc.call('agent.conversation.checkpoint', f.ref)
  await f.write('inside-one', 2)
  const { stream: upperStream } = await f.write('inside-two', 3)
  const { checkpoint: through } = await f.rpc.call('agent.conversation.checkpoint', f.ref)
  await f.write('outside-upper', 4)
  const owner = f.store.readCapturedHistory.bind(f.store), captured = vi.spyOn(f.store, 'readCapturedHistory')
  const read = (checkpoint = lower) => f.rpc.call('agent.conversation.changes', { ...f.ref, checkpoint, through, limit: 1 })
  const first = await read()
  const second = await read(first.checkpoint)
  const originals = [first, second].map(page => {
    const accepted = consumeConversationWindowPage(page)
    if (accepted.kind !== 'complete') throw Error('Expected a complete bounded captured page')
    return f.items(accepted.snapshot).map(item => item.id)
  })
  expect(originals).toEqual([['inside-one'], ['inside-two']])
  expect([first.more, second.more]).toEqual([true, false])
  const request = { epoch: stream.epoch, afterSequence: stream.sequence, throughSequence: upperStream.sequence, limit: 1 }
  expect(captured.mock.calls).toEqual([[f.ref.agentSessionId, request, expect.any(AbortSignal)],
    [f.ref.agentSessionId, { ...request, afterSequence: stream.sequence + 1 }, expect.any(AbortSignal)]])
  expect(second.checkpoint.frontier.cuts.find(value => value.kind === 'captured')).toEqual(through.frontier.cuts.find(value => value.kind === 'captured'))

  captured.mockImplementationOnce((id, input) => {
    const { throughSequence: _ignoredUpper, ...unbounded } = input!
    return owner(id, unbounded)
  })
  const rejected = await read()
  expect(rejected.coverage.find(value => value.source.kind === 'captured')).toMatchObject({ current: 'unavailable',
    gaps: [expect.objectContaining({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })] })
  expect(rejected.checkpoint.frontier.cuts.find(value => value.kind === 'captured')).toEqual(lower.frontier.cuts.find(value => value.kind === 'captured'))
  expect(rejected.items).toEqual([])
  expect(rejected.more).toBe(false)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('reports the actual captured opening failure while the original native body remains readable', async () => {
  const f = await publicCapturedOpening()
  await f.write('captured-original', 1)
  const db = new DatabaseSync(f.store.path)
  try {
    const retained = String(db.prepare('SELECT gaps_json FROM captured_streams WHERE session_id=?').get(f.ref.agentSessionId)!.gaps_json)
    const replaceGaps = db.prepare('UPDATE captured_streams SET gaps_json=? WHERE session_id=?')
    expect(replaceGaps.run('{', f.ref.agentSessionId).changes).toBe(1)
    await expect(f.store.readCapturedHistory(f.ref.agentSessionId)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })

    const window = await f.inspect()
    expect(f.items(window).map(item => item.id)).toEqual(['original-native'])
    expect(window.coverage.find(value => value.source.kind === 'captured')).toMatchObject({
      source: { kind: 'captured' }, current: 'unavailable', gaps: [{ code: 'AGENT_SESSION_STORE_UNAVAILABLE' }],
    })
    expect(window.window.checkpoint.frontier.cuts.map(cut => cut.kind)).not.toContain('captured')

    expect(replaceGaps.run(retained, f.ref.agentSessionId).changes).toBe(1)
    expect(f.items(await f.inspect()).map(item => item.id)).toEqual(expect.arrayContaining(['original-native', 'captured-original']))
  } finally { db.close() }
})

it('preserves captured provenance and a signed retry when a row after the latest captured original fails decoding', async () => {
  const f = await publicCapturedOpening(), damaged = 'earlier-captured', latest = 'latest-captured'
  await f.write(damaged, 1)
  const { stream } = await f.write(latest, 2)
  const db = new DatabaseSync(f.store.path)
  try {
    const read = db.prepare('SELECT item_json FROM captured_record_versions WHERE session_id=? AND record_id=?')
    const update = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE session_id=? AND record_id=?')
    const retained = String(read.get(f.ref.agentSessionId, damaged)!.item_json)
    expect(update.run('{', f.ref.agentSessionId, damaged).changes).toBe(1)
    const opening = vi.spyOn(f.store, readCapturedHistoryOpening)
    const first = await f.inspect()
    expect(opening).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId, 100)
    expect(f.items(first).map(item => item.id)).toEqual(['original-native'])
    const source = { kind: 'captured', epoch: stream.epoch }, cut = { ...source, sequence: stream.sequence }
    expect(first.scope.sources).toContainEqual(source)
    expect(first.window.checkpoint.frontier.cuts).toContainEqual(cut)
    const failure = first.coverage.find(coverage => coverage.source.kind === 'captured')
    expect(failure).toMatchObject({ source, current: 'unavailable', gaps: [{ code: 'AGENT_SESSION_STORE_UNAVAILABLE', continuation: expect.any(String) }] })

    expect(update.run(retained, f.ref.agentSessionId, damaged).changes).toBe(1)
    const retry = await f.inspect(failure!.gaps[0]!.continuation!)
    expect(f.items(retry).map(item => item.id)).toEqual(expect.arrayContaining([damaged, latest]))
    expect(retry.window.checkpoint.frontier.cuts).toContainEqual(cut)
    expect(opening).toHaveBeenCalledTimes(1)

    // A damaged latest body does not erase the separately confirmed capture cut.
    expect(update.run('{', f.ref.agentSessionId, latest).changes).toBe(1)
    const latestUnavailable = await f.inspect()
    expect(latestUnavailable.scope.sources).toContainEqual(source)
    expect(latestUnavailable.window.checkpoint.frontier.cuts).toContainEqual(cut)
    expect(latestUnavailable.coverage.find(coverage => coverage.source.kind === 'captured')).toMatchObject({
      source, current: 'unavailable', gaps: [{ code: 'AGENT_SESSION_STORE_UNAVAILABLE', continuation: expect.any(String) }]
    })
    expect(f.items(latestUnavailable).map(item => item.id)).toEqual(['original-native'])
    expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  } finally { db.close() }
})

it('opens the same captured cut when the first native page fails and keeps frozen checkpoint on its original read path', async () => {
  const f = await publicCapturedOpening(), { stream } = await f.write('original-captured', 1)
  const opening = vi.spyOn(f.store, readCapturedHistoryOpening), captured = vi.spyOn(f.store, 'readCapturedHistory')
  await rename(f.path, f.path + '.retained')
  try {
    const first = await f.inspect()
    expect(f.items(first).map(item => item.id)).toEqual(['original-captured'])
    expect(first.coverage.find(coverage => coverage.source.kind === 'native')).toMatchObject({ current: 'unavailable', gaps: [{ continuation: expect.any(String) }] })
    const cut = { kind: 'captured', epoch: stream.epoch, sequence: stream.sequence }
    expect(first.window.checkpoint.frontier.cuts).toContainEqual(cut)
    expect(opening).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId, 100)
    expect(captured).not.toHaveBeenCalled()

    const frozen = await f.rpc.call('agent.conversation.checkpoint', f.ref)
    expect(frozen.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining(cut))
    expect(captured).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId, { limit: 1 }, expect.any(AbortSignal))
    expect(opening).toHaveBeenCalledTimes(1)
  } finally { await rename(f.path + '.retained', f.path) }
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('bounds Captured opening reads during preparation and uses one read after the original order is ready', async () => {
  const f = await publicCapturedOpening(), id = f.ref.agentSessionId
  const legacy = await writeCapturedLegacyFixture(f.store.path, capturedStorageRecords(1, 12, id))
  await f.write('first-confirmed', 1)
  const witness = vi.spyOn(capturedImport, 'capturedFileWitness')
  await appendFile(legacy.path, '\n')
  const { stream } = await f.write('second-confirmed', 2)
  const observations = () => witness.mock.calls.filter(([path]) => path === legacy.path).length
  const writeObservations = observations()

  const owner = new AsyncLocalStorage<{ databases: number; witnesses: number }>()
  const openDatabase = sessionDatabase.readCurrentSessionDatabase
  vi.spyOn(sessionDatabase, 'readCurrentSessionDatabase').mockImplementation((...args) => {
    const reading = owner.getStore()
    if (reading) reading.databases++
    return openDatabase(...args)
  })
  const opening = f.store[readCapturedHistoryOpening].bind(f.store)
  const physical: Array<{ databases: number; witnesses: number }> = []
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementation(async (...args) => {
    const reading = { databases: 0, witnesses: 0 }, before = observations()
    const result = await owner.run(reading, () => opening(...args))
    reading.witnesses = observations() - before
    physical.push(reading)
    return result
  })

  const accepted = await f.inspect(), source = { kind: 'captured', epoch: stream.epoch }
  expect(f.items(accepted).map(item => item.id)).toEqual(expect.arrayContaining(['original-native', 'first-confirmed', 'second-confirmed', legacy.target.id]))
  expect(accepted.window.checkpoint.frontier.cuts).toContainEqual({ ...source, sequence: stream.sequence })
  const capturedCoverage = accepted.coverage.find(coverage => coverage.source.kind === 'captured')
  expect(capturedCoverage).toMatchObject({
    source, gaps: [{ code: 'CAPTURED_ORIGINAL_CHANGED_AFTER_HANDOVER' }]
  })
  const reopened = await f.inspect()
  expect(f.items(reopened).map(item => item.id)).toEqual(f.items(accepted).map(item => item.id))
  expect(reopened.window.checkpoint.frontier).toEqual(accepted.window.checkpoint.frontier)
  expect(reopened.coverage.find(coverage => coverage.source.kind === 'captured')).toEqual(capturedCoverage)
  expect.soft(physical, 'preparation reads its current cut and the prepared page; a ready opening reads the cut and originals together').toEqual([
    { databases: 2, witnesses: 2 }, { databases: 1, witnesses: 1 }
  ])
  expect.soft(writeObservations, 'a ready Captured write must not inspect the independently preserved original file').toBe(0)
})
