import { fixtureEpoch as _followupFixtureEpoch } from '../../../test/fixture-values.mjs'
import assert from 'node:assert/strict'
import { appendFile, rename, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import { initialHumanMessageId } from '../src/agent-message-identity.js'
import { renderHumanMessage } from '../src/agent-message-render.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { CONVERSATION_MAX_WINDOW_RECORDS, consumeConversationWindowPage, projectConversationReading, projectConversationSummary, projectConversationWindow, requestRelativeConversationView,
  type AgentConversationReadPage, type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation.js'
import type { AgentProvider } from '../src/agent-provider.js'
import { isCompleteConversationRecord, type ConversationReadRecord } from '../src/conversation-process-detail.js'
import type { AgentTimelineItem } from '../src/types.js'
import { conversationReaderCli } from './helpers/conversation-reader-cli.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
const closes: Array<() => unknown | Promise<unknown>> = []
const samples: unknown[] = []
type Probe = { adaptations: number; inputBodies: number; eventBodies: number; groupSignatures: number; groupMeasurements: number; nativeBytes: number; navigationCalls: number; locatorRecords: number; revisionCalls: number; wireMeasurements: number; bodyMeasurements: number; assemblyMeasurements: number }
const probe = (): Probe => ({ adaptations: 0, inputBodies: 0, eventBodies: 0, groupSignatures: 0, groupMeasurements: 0, nativeBytes: 0, navigationCalls: 0, locatorRecords: 0, revisionCalls: 0, wireMeasurements: 0, bodyMeasurements: 0, assemblyMeasurements: 0 })
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks(); Reflect.deleteProperty(globalThis, '__amuxConversationCost')
  if (process.env.AGENTMUX_READING_COST_SAMPLES) await writeFile(process.env.AGENTMUX_READING_COST_SAMPLES, JSON.stringify(samples, null, 2) + '\n')
})
const native = (id: string, body = id) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: body } })
const captured = (sid: string, id: string): AgentTimelineItem => ({ id, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content: id, createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) })
type NativeFixture = Awaited<ReturnType<typeof nativeHistoryFixture>>
function originalItem(record: ConversationReadRecord | undefined) {
  assert(record && isCompleteConversationRecord(record))
  return record.original.item
}
function spyOnHistoryRead<K extends 'readConversationChanges' | 'readSessionHistoryPage' | 'readSessionHistoryRecord'>(provider: AgentProvider, method: K) {
  vi.spyOn(provider, method)
  const read = provider[method]
  assert(read)
  return vi.mocked(read)
}
async function useCapturedOnly(f: NativeFixture) {
  const session = await f.store.readMetadata(f.session.agentSessionId)
  assert(session)
  const { nativeHandle, ...capturedOnly } = session
  assert(nativeHandle)
  await f.store.compareAndSwap(session, capturedOnly)
}
async function localReader(f: NativeFixture, routes = ['local']) {
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => routes.map(hostId => ({ hostId, client: f.client })) })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  return { rpc, ref: { hostId: 'local', agentSessionId: f.session.agentSessionId } }
}
async function fixture(total: number, unrelated: number, sourcePages = 8) {
  const half = total / 2, f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: half }, (_, i) => native('native-' + i))))
  closes.push(f.close)
  for (let index = 0; index < half; index++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: captured(f.session.agentSessionId, 'captured-' + index) })
  assert(f.session.nativeHandle)
  for (let index = 0; index < unrelated; index++) await f.store.compareAndSwap(null, { ...f.session, agentSessionId: 'unrelated-session-' + index,
    run: { runId: 'unrelated-run-' + index }, nativeHandle: { ...f.session.nativeHandle, sessionId: 'unrelated-native-' + index } })
  const { rpc, ref } = await localReader(f)
  const read = (input: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', input)
  const options = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
  let snapshot: ConversationWindowSnapshot | undefined, cursor: string | undefined
  for (let sourcePage = 0; sourcePage < sourcePages; sourcePage++) {
    let assembly: ConversationWindowAssembly | undefined
    for (let fragment = 0; fragment < 200; fragment++) {
      const page = cursor ? await read({ ...options, cursor }) : await settledConversationOpening(read, options)
      const result = consumeConversationWindowPage(page, assembly)
      if (result.kind === 'complete') { snapshot = result.snapshot; break }
      assembly = result.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
    }
    expect(snapshot).toBeTruthy()
    if (!snapshot!.window.navigation.older) break
    cursor = snapshot!.window.navigation.older
  }
  expect(snapshot!.units.flatMap(unit => unit.records)).toHaveLength(Math.min(total, sourcePages * 200))
  return { ...f, rpc, ref, snapshot: snapshot! }
}

it('opens the same latest page in bounded work and replays it without rereading or measuring original bodies', async ({ task }) => {
  const pageSize = 20, latest = Array.from({ length: pageSize }, (_, index) => native(`latest-${index}`, 'Original body 中🙂. '.repeat(72)))
  const coldByteCounts: number[] = []
  const benchmark: Record<string, Record<string, number>> = {}
  for (const total of [100, 1000]) {
    const prefix = Array.from({ length: total - pageSize }, (_, index) => native(`earlier-${index}`, 'Earlier body. '.repeat(110)))
    const f = await nativeHistoryFixture('claude', jsonl([...prefix, ...latest])); closes.push(f.close)
    const { rpc, ref } = await localReader(f), input = { ...ref, limit: pageSize, maxBytes: 256 * 1024 }
    const cold = probe(); Reflect.set(globalThis, '__amuxConversationCost', cold)
    const coldStart = performance.now()
    const first = await rpc.call('agent.conversation.inspect', input)
    const page = first.window.itemCount ? first : await settledConversationOpening(request => request.cursor
      ? rpc.call('agent.conversation.inspect', request) : Promise.resolve(first), input)
    const coldMs = performance.now() - coldStart
    expect(page.window.complete).toBe(true)
    expect(page.items.map(entry => entry.kind === 'item' && originalItem(entry.item.records[0]).id)).toEqual(latest.map(item => item.uuid).reverse())
    const accepted = consumeConversationWindowPage(page)
    if (accepted.kind !== 'complete') throw Error('The original latest page did not complete')
    coldByteCounts.push(cold.nativeBytes)
    const repeats = []
    for (let attempt = 0; attempt < 5; attempt++) {
      const warm = probe(); Reflect.set(globalThis, '__amuxConversationCost', warm)
      const warmStart = performance.now()
      const replay = await rpc.call('agent.conversation.inspect', { ...input, cursor: page.window.replay })
      repeats.push({ ...warm, elapsedMs: performance.now() - warmStart })
      expect(replay).toEqual(page)
    }
    samples.push({ phase: 'cold-and-replay', total, cold: { ...cold, elapsedMs: coldMs }, warm: repeats })
    expect(cold.nativeBytes).toBeGreaterThan(0)
    expect(cold.nativeBytes).toBeLessThan(256 * 1024)
    expect(cold.revisionCalls).toBeLessThanOrEqual(8 * pageSize)
    // Replays still validate the complete wire DTO at the transport boundaries.
    for (const warm of repeats) {
      expect(warm).toMatchObject({ nativeBytes: 0, navigationCalls: 0, wireMeasurements: 0, bodyMeasurements: 0 })
      expect(warm.revisionCalls).toBeLessThanOrEqual(4 * pageSize)
    }

    benchmark['records-' + total] = {
      total, pageItems: page.window.itemCount, coldBytes: cold.nativeBytes, coldRevisionCalls: cold.revisionCalls,
      replays: repeats.length, replayBytes: repeats.reduce((bytes, replay) => bytes + replay.nativeBytes, 0)
    }
    let snapshot = accepted.snapshot
    for (let index = 0; index < 3; index++) {
      await appendFile(f.path, jsonl([native(`later-${index}`)]))
      const delta = await rpc.call('agent.conversation.changes', { ...input, view: requestRelativeConversationView(snapshot.window.view!), checkpoint: snapshot.window.checkpoint })
      const updated = consumeConversationWindowPage(delta, undefined, snapshot)
      if (updated.kind !== 'complete') throw Error('The appended original did not complete')
      snapshot = updated.snapshot
    }
    await expect(rpc.call('agent.conversation.inspect', { ...input, cursor: page.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    const original = accepted.snapshot.units[0]!.records[0]!
    const reopened = await rpc.call('agent.conversation.inspect', { ...input, record: original.reference! })
    expect(reopened.items).toContainEqual(expect.objectContaining({ kind: 'item', item: expect.objectContaining({ records: expect.arrayContaining([
      expect.objectContaining({ reference: original.reference, revision: original.revision, original: original.original })
    ]) }) }))
  }
  expect(coldByteCounts[1]).toBe(coldByteCounts[0])
  Object.assign(task.meta, { benchmark })
})

function writerExit(agentSessionId: string, run: { runId: string }): AgentMuxContinuityOperation {
  const operationId = 'current-launch'
  return { operationId, agentSessionId, trigger: 'creation', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY },
    previousRun: run, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'reattachable', reason: 'original-creation',
    evidence: { kind: 'run-running', observedAt: 1 }, supervision: { phase: 'settled', reason: 'frontend-backend-ended',
      activeAttemptOperationId: operationId, attemptCount: 1, attemptLimit: 1, observedAt: 1,
      process: { run, state: 'interrupted', observedAt: 1 } } }
}

it.each([1, 128])('native delta metadata keeps signing and the original human claim with %i unrelated operations', async count => {
  const f = await nativeHistoryFixture('claude', jsonl([native('before')]))
  closes.push(f.close)
  const { agentSessionId, run } = f.session
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'original-prompt' }
  const lifecycleOperationId = 'original-launch', body = 'Original human message'
  const prompt = renderHumanMessage(initialHumanMessageId(agentSessionId, lifecycleOperationId), body)
  const continuityOperations: Record<string, AgentMuxContinuityOperation> = {}
  for (let index = 0; index < count; index++) {
    const operationId = 'prior-resume-' + index
    continuityOperations[operationId] = { operationId, agentSessionId, trigger: 'standing-maintenance',
      policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY, continuationPrompt: 'unrelated recovery body '.repeat(128) },
      previousRun: run, kind: 'unavailable', reason: 'prior-attempt', admittedAt: 1, observedAt: 1,
      rechecks: 0, evidence: { kind: 'agent-session-store' } }
  }
  await f.store.compareAndSwap(f.session, { ...f.session, continuityOperations, continuity: writerExit(agentSessionId, run),
    creation: { createOperationId: 'original-create', initialPrompt: 'confirmed', initialInputKey: key },
    initialInput: { key, lifecycleOperationId, input: { submissionId: key.submissionId, prompt: body },
      message: { authorHuman: true, userContent: body }, prompt, digest: createHash('sha256').update(prompt).digest('base64url'),
      delivery: 'launch', state: 'launch-carried', receipt: { kind: 'runtime-launch', operationId: lifecycleOperationId, run, observedAt: 1 } } })
  const { rpc, ref } = await localReader(f)
  const opening = await settledConversationOpening(input => rpc.call('agent.conversation.inspect', input), { ...ref, limit: 10 })
  const base = consumeConversationWindowPage(opening)
  if (base.kind !== 'complete') throw Error('Expected the original conversation')
  const input = { ...ref, view: requestRelativeConversationView(base.snapshot.window.view!), checkpoint: base.snapshot.window.checkpoint }
  const db = new DatabaseSync(f.storePath, { readOnly: true })
  let rowBytes: number
  try { rowBytes = Number(db.prepare('SELECT octet_length(json) AS bytes FROM sessions WHERE id=?').get(agentSessionId)!.bytes) }
  finally { db.close() }
  const source = f.client.providers.get('claude')
  const provider = spyOnHistoryRead(source, 'readConversationChanges')
  const history = spyOnHistoryRead(source, 'readSessionHistoryPage'), exact = spyOnHistoryRead(source, 'readSessionHistoryRecord')
  const fullReads = vi.spyOn(f.store, 'readMetadata')
  const rows: number[] = []
  let readMs = 0, cloned = 0
  const get = StatementSync.prototype.get, clone = globalThis.structuredClone
  const reads = vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function(this: StatementSync, ...args: Parameters<StatementSync['get']>) {
    const started = performance.now(), row = get.apply(this, args)
    const elapsed = performance.now() - started
    if (typeof row?.json === 'string' && row.json.includes(f.session.hookToken)) {
      rows.push(Buffer.byteLength(row.json)); readMs += elapsed
    }
    return row
  })
  const copies = vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
    if (value && typeof value === 'object' && 'operationId' in value && String(value.operationId).startsWith('prior-resume-')) cloned++
    return clone(value, options)
  })
  const unchanged = await rpc.call('agent.conversation.changes', input)
  expect(unchanged.update).toBe('unchanged')
  await appendFile(f.path, jsonl([native('adopted', prompt)]))
  const page = await rpc.call('agent.conversation.changes', input)
  const result = consumeConversationWindowPage(page, undefined, base.snapshot)
  if (result.kind !== 'complete') throw Error('Expected the updated conversation')
  const adopted = result.snapshot.units.flatMap(unit => unit.records).find(record => originalItem(record).id === 'adopted')!
  expect(originalItem(adopted).conversation?.adoptedInput?.key).toEqual(key)
  const deltaRows = rows.slice(), deltaReadMs = readMs
  const later = await f.client.sessionHistoryPage(agentSessionId)
  expect(later.items.find(item => item.id === 'adopted')?.conversation?.adoptedInput?.key).toEqual(key)
  const located = await rpc.call('agent.conversation.inspect', { ...ref, anchor: {
    record: adopted.reference!, revision: adopted.revision, frontier: result.snapshot.window.checkpoint } })
  expect(located.items.flatMap(entry => entry.kind === 'item' ? entry.item.records.map(record => record.original) : []))
    .toContainEqual(adopted.original)
  expect(await provider.mock.calls[0]![0].confirmNativeWriterEnded!()).toBe(true)
  reads.mockRestore(); copies.mockRestore()
  expect(provider).toHaveBeenCalledTimes(2)
  expect(history).toHaveBeenCalledOnce()
  expect(exact).toHaveBeenCalledOnce()
  for (const [request] of [...provider.mock.calls, ...history.mock.calls, ...exact.mock.calls]) {
    expect(request.contentSigningSecret).toBe(f.session.hookToken)
    expect(request.confirmNativeWriterEnded).toBeTypeOf('function')
  }
  samples.push({ phase: 'native-delta-metadata', count, rowBytes, deltaRows, deltaReadMs, rows, readMs, cloned, fullReads: fullReads.mock.calls.length })
  expect(rowBytes).toBeGreaterThan(count * 3000)
  expect(deltaRows).toHaveLength(2)
  expect(rows).toHaveLength(5)
  expect.soft(Math.max(...rows)).toBeLessThan(3000)
  expect.soft(cloned).toBe(0)
  expect.soft(fullReads).not.toHaveBeenCalled()
  expect((await new AgentMuxFileAgentSessionStore(f.storePath).readMetadata(agentSessionId))?.continuityOperations).toEqual(continuityOperations)
  // A matching wire cannot overcome a broken link to the original creation key.
  const checkpoint = await f.client.sessionHistoryCheckpoint(agentSessionId)
  const corrupt = new DatabaseSync(f.storePath)
  try { corrupt.prepare("UPDATE sessions SET json=json_set(json,'$.creation.initialInputKey.submissionId','different') WHERE id=?").run(agentSessionId) }
  finally { corrupt.close() }
  provider.mockClear()
  await expect(f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
  expect(provider).not.toHaveBeenCalled()
})

it.each(['operation', 'row'])('native delta metadata fences a foreign %s on the same Run and handle', async target => {
  const f = await nativeHistoryFixture('claude', jsonl([native('before')]))
  closes.push(f.close)
  const { agentSessionId, run } = f.session
  const provider = spyOnHistoryRead(f.client.providers.get('claude'), 'readConversationChanges')
  await f.store.compareAndSwap(f.session, { ...f.session, continuity: writerExit(agentSessionId, run) })
  const checkpoint = await f.client.sessionHistoryCheckpoint(agentSessionId)
  const confirm = provider.mock.calls[0]![0].confirmNativeWriterEnded!
  expect(await confirm()).toBe(true)
  const db = new DatabaseSync(f.storePath)
  try {
    const foreign = writerExit('foreign-session', run)
    db.prepare(`UPDATE sessions SET json=json_set(json,'$.agentSessionId',?,'$.continuity',json(?),
      '$.continuityOperations',json(?)) WHERE id=?`).run(target === 'row' ? foreign.agentSessionId : agentSessionId,
        JSON.stringify(foreign), JSON.stringify({ [foreign.operationId]: foreign }), agentSessionId)
    expect.soft(await confirm()).toBe(false)
    if (target === 'row') {
      await expect(f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
      expect(provider).toHaveBeenCalledOnce()
    } else {
      await expect(f.store.readMetadata(agentSessionId)).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
      await appendFile(f.path, jsonl([native('original-record')]))
      const changes = await f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })
      expect(changes.items.map(item => item.id)).toContain('original-record')
      expect(provider.mock.calls[1]![0].confirmNativeWriterEnded).toBeUndefined()
    }
  } finally { db.close() }
})

it.each(['withdrawn', 'other Run'])('native delta metadata rechecks %s exit evidence without blocking the original Run', async mode => {
  const f = await nativeHistoryFixture('claude', jsonl([native('before')]))
  closes.push(f.close)
  const { agentSessionId, run } = f.session
  const provider = spyOnHistoryRead(f.client.providers.get('claude'), 'readConversationChanges')
  const original = { ...f.session, continuity: writerExit(agentSessionId, run) }
  await f.store.compareAndSwap(f.session, original)
  const checkpoint = await f.client.sessionHistoryCheckpoint(agentSessionId)
  const confirm = provider.mock.calls[0]![0].confirmNativeWriterEnded!
  expect(await confirm()).toBe(true)
  const continuity = { ...original.continuity }
  if (mode === 'withdrawn') delete continuity.supervision
  else continuity.supervision = writerExit(agentSessionId, { runId: 'other-run' }).supervision!
  await f.store.compareAndSwap(original, { ...original, continuity })
  expect.soft(await confirm()).toBe(false)
  await appendFile(f.path, jsonl([native('still-readable')]))
  const changes = await f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })
  expect(changes.items.map(item => item.id)).toContain('still-readable')
  expect(provider.mock.calls[1]![0].confirmNativeWriterEnded).toBeUndefined()
})

it('native delta metadata retains current writer exit evidence and rechecks the original source', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([native('before')]))
  closes.push(f.close)
  const { agentSessionId, run } = f.session
  const provider = spyOnHistoryRead(f.client.providers.get('claude'), 'readConversationChanges')
  const checkpoint = await f.client.sessionHistoryCheckpoint(agentSessionId)
  expect(provider.mock.calls[0]![0].confirmNativeWriterEnded).toBeUndefined()
  await f.store.compareAndSwap(f.session, { ...f.session, continuity: writerExit(agentSessionId, run) })
  await f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })
  const confirm = provider.mock.calls[1]![0].confirmNativeWriterEnded!
  expect(await confirm()).toBe(true)
  const db = new DatabaseSync(f.storePath)
  try {
    db.prepare("UPDATE sessions SET json=json_set(json,'$.nativeHandle.sessionId','replacement') WHERE id=?").run(agentSessionId)
    expect(await confirm()).toBe(false)
    await expect(f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
    // SQLite's JSON5 reader would silently accept the trailing comma without the strict guard.
    db.prepare("UPDATE sessions SET json=substr(json,1,length(json)-1)||',}' WHERE id=?").run(agentSessionId)
    await expect(f.client.sessionHistoryCheckpoint(agentSessionId)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
    expect(provider).toHaveBeenCalledTimes(2)
  } finally { db.close() }
})

it.each([[16, 0], [16, 32], [104, 32], [CONVERSATION_MAX_WINDOW_RECORDS, 32]] as const)('a %i-record public window with %i unrelated Sessions reuses the accepted body and reads a later append', async (total, unrelated) => {
  const f = await fixture(total, unrelated), cost = probe()
  Reflect.set(globalThis, '__amuxConversationCost', cost)
  const input = { ...f.ref, view: requestRelativeConversationView(f.snapshot.window.view!), checkpoint: f.snapshot.window.checkpoint,
    limit: 100, maxBytes: 64 * 1024 }
  expect(input.view).not.toBe(f.snapshot.window.view)
  const receipts: number[] = []
  let replay: string | undefined
  for (let n = 0; n < 2; n++) {
    const receipt = await f.rpc.call('agent.conversation.changes', input)
    expect(receipt.update, 'An unchanged read must not re-send the original bodies').toBe('unchanged')
    expect(receipt.items).toEqual([])
    expect(receipt.window.view).toBe(f.snapshot.window.view)
    expect(receipt.window.checkpoint).toEqual(f.snapshot.window.checkpoint)
    const result = consumeConversationWindowPage(receipt, undefined, f.snapshot)
    expect(result.kind === 'complete' && result.snapshot).toBe(f.snapshot)
    receipts.push(Buffer.byteLength(JSON.stringify(receipt)))
    replay = receipt.window.replay
  }
  expect(cost.revisionCalls, 'An unchanged read must not rebuild original event revisions').toBe(0)
  expect(cost.navigationCalls, 'An unchanged read must preserve accepted navigation without deriving it again').toBe(0)
  expect(cost.wireMeasurements, 'An unchanged read must measure zero original wire entries').toBe(0)
  expect(cost.bodyMeasurements, 'An unchanged read must measure zero original body sizes').toBe(0)
  const unchangedWork = { ...cost }
  const map = Array.prototype.map
  vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], callback: any, context?: unknown) {
    const result = map.call(this, callback, context) as any[], value = result[0]
    if (value && typeof value === 'object' && typeof value.id === 'string' && 'reference' in value && 'revision' in value && 'order' in value &&
      (value.source === 'native' || value.source === 'captured') && !('original' in value)) cost.locatorRecords += result.length
    return result
  })
  // Count actual Provider reads; Core may retain an exact native source without
  // traversing the public convenience methods for an unqualified current source.
  const provider = f.client.providers.get('claude')
  const pageRead = spyOnHistoryRead(provider, 'readSessionHistoryPage'), changes = spyOnHistoryRead(provider, 'readConversationChanges'), capturedRead = vi.spyOn(f.store, 'readCapturedHistory'), targets = vi.spyOn(f.store, 'readHistorySource'), all = vi.spyOn(f.store, 'load')
  await appendFile(f.path, jsonl([native('related-native-delta', 'Original delta body '.repeat(6000))]))
  const started = performance.now()
  let assembly: ConversationWindowAssembly | undefined, cursor: string | undefined, accepted: ConversationWindowSnapshot | undefined
  let bytes = 0, pages = 0, reused = 0, originalEntries = 0
  for (let fragment = 0; fragment < 200; fragment++) {
    const page = await f.rpc.call('agent.conversation.changes', { ...input, ...(cursor ? { cursor } : {}) })
    expect(page.update, 'The next read of the same cut must discover a newly appended original and retain the exact base').toEqual({
      kind: 'relative', base: { id: f.snapshot.window.id, revision: f.snapshot.window.revision }
    })
    for (const entry of page.items) {
      if (entry.kind === 'base') reused += entry.count
      else originalEntries++
    }
    bytes += Buffer.byteLength(JSON.stringify(page)); pages++
    const result = consumeConversationWindowPage(page, assembly, f.snapshot)
    if (result.kind === 'complete') { accepted = result.snapshot; break }
    assembly = result.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
  }
  const elapsedMs = performance.now() - started
  expect(accepted).toBeTruthy()
  expect(pages).toBeGreaterThan(1)
  expect(pages).toBeLessThanOrEqual(5)
  expect(bytes).toBeLessThan(235 * 1024)
  expect(reused).toBe(Math.min(total, CONVERSATION_MAX_WINDOW_RECORDS - 1))
  expect(originalEntries).toBeLessThanOrEqual(4)
  samples.push({ total, unrelated, unchangedReceiptBytes: receipts, unchangedWork, retainedAfter: accepted!.units.flatMap(unit => unit.records).length, wirePages: pages, wireBytes: bytes, reused, originalEntries, elapsedMs,
    ...cost, sourceCalls: { nativePage: pageRead.mock.calls.length, nativeChanges: changes.mock.calls.length, captured: capturedRead.mock.calls.length }, metadataTargets: [...new Set(targets.mock.calls.map(call => call[0]))], enumerations: all.mock.calls.length })
  const originalRecords = new Map(f.snapshot.units.flatMap(unit => unit.records).map(record => [record.id, record]))
  const afterRecords = accepted!.units.flatMap(unit => unit.records)
  expect(afterRecords).toHaveLength(Math.min(total + 1, CONVERSATION_MAX_WINDOW_RECORDS))
  const delta = afterRecords.find(record => originalItem(record).id === 'related-native-delta')!
  expect(delta).toBeTruthy()
  expect(delta.original.kind === 'native' && delta.original.item.contentParts).toEqual([{ kind: 'text', text: 'Original delta body '.repeat(6000), contentEligibility: 'unconfirmed' }])
  for (const record of afterRecords) if (record !== delta) expect(record).toEqual(originalRecords.get(record.id))
  const originalUnits = new Map(f.snapshot.units.map(unit => [unit.event.id, unit]))
  expect(accepted!.units.filter(unit => unit === originalUnits.get(unit.event.id))).toHaveLength(reused)
  expect(accepted!.window.id).toBe(f.snapshot.window.id); expect(accepted!.scope).toEqual(f.snapshot.scope)
  expect(pageRead).not.toHaveBeenCalled(); expect(changes).toHaveBeenCalledTimes(1); expect(capturedRead).toHaveBeenCalledTimes(1)
  expect(targets.mock.calls.every(call => call[0] === f.session.agentSessionId)).toBe(true); expect(all).not.toHaveBeenCalled()
  expect(cost.navigationCalls, 'An immutable Snapshot needs one adjacency derivation across all wire fragments').toBe(1)
  expect(cost.locatorRecords, 'Discarded Batch locator copies are not consumed by the public frame').toBe(0)
  expect(cost.eventBodies, 'One append must materialize only the new event body').toBe(1)
  expect(cost.revisionCalls, 'An append must not compute event revisions for unchanged originals').toBeLessThanOrEqual(8)
  expect(cost.bodyMeasurements, 'Only the appended row and its new semantic unit need original body sizes').toBe(2)
  expect(cost.assemblyMeasurements, 'The consumer must measure only the new complete unit').toBe(1)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  assert(replay)
  const replayed = await f.rpc.call('agent.conversation.changes', { ...input, cursor: replay })
  expect(replayed).toMatchObject({ update: 'unchanged', items: [], checkpoint: input.checkpoint,
    window: { view: f.snapshot.window.view, revision: f.snapshot.window.revision, replay } })
  expect(() => consumeConversationWindowPage(replayed)).toThrow()
  expect(() => consumeConversationWindowPage(replayed, undefined, accepted)).toThrow()
  await expect(f.rpc.call('agent.conversation.changes', { ...input, view: f.snapshot.window.view!, cursor: replay })).rejects.toThrow()
  await expect(f.rpc.call('agent.conversation.changes', { ...input, agentSessionId: 'other-session', cursor: replay })).rejects.toThrow()
})

it('uses a signed relative older cursor and can reopen the same accepted result in complete mode', async () => {
  const f = await fixture(224, 0, 1)
  const older = f.snapshot.window.navigation.older
  expect(older).toBeTruthy()
  const input = { ...f.ref, cursor: requestRelativeConversationView(older!), preserveCurrent: true, limit: 100, maxBytes: 32 * 1024 }
  const first = await f.rpc.call('agent.conversation.inspect', input)
  expect(first.update).toEqual({ kind: 'relative', base: { id: f.snapshot.window.id, revision: f.snapshot.window.revision } })
  expect(first.items.some(entry => entry.kind === 'base')).toBe(true)
  expect(() => consumeConversationWindowPage(first)).toThrow()
  const replay = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: first.window.replay, maxBytes: 24 * 1024 })
  expect(replay.update).toEqual(first.update)
  expect(replay.window.revision).toBe(first.window.revision)
  let page = first, assembled = consumeConversationWindowPage(page, undefined, f.snapshot)
  for (let step = 0; step < 20 && assembled.kind === 'pending'; step++) {
    expect(page.nextCursor).toBeTruthy()
    page = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: page.nextCursor! })
    assembled = consumeConversationWindowPage(page, assembled.pending, f.snapshot)
  }
  if (assembled.kind !== 'complete') throw Error('Relative older frame did not complete')
  const accepted = assembled.snapshot
  expect(accepted.units).toHaveLength(224)
  const before = new Set(f.snapshot.units)
  expect(accepted.units.filter(unit => before.has(unit))).toHaveLength(200)
  expect(accepted.window.checkpoint).toEqual(f.snapshot.window.checkpoint)
  const open = { ...f.ref, view: accepted.window.view!, limit: 100, maxBytes: 1024 * 1024 }
  let full = await f.rpc.call('agent.conversation.inspect', open)
  expect(full.update).toBeUndefined()
  let recovered = consumeConversationWindowPage(full)
  for (let step = 0; step < 20 && recovered.kind === 'pending'; step++) {
    full = await f.rpc.call('agent.conversation.inspect', { ...f.ref, limit: 100, maxBytes: 1024 * 1024, cursor: full.nextCursor! })
    expect(full.update).toBeUndefined()
    recovered = consumeConversationWindowPage(full, recovered.pending)
  }
  if (recovered.kind !== 'complete') throw Error('Full recovery frame did not complete')
  expect(recovered.snapshot.units).toEqual(accepted.units)
  expect(recovered.snapshot.window.revision).toBe(accepted.window.revision)
})

it('delivers source coverage changes with only retained base ranges', async () => {
  const f = await fixture(16, 0)
  const original = f.snapshot
  const changed = async (base: ConversationWindowSnapshot) => {
    const page = await f.rpc.call('agent.conversation.changes', {
      ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint, limit: 100
    })
    expect(page.update).toMatchObject({ kind: 'relative', base: { id: base.window.id, revision: base.window.revision } })
    expect(page.items).toEqual([{ kind: 'base', from: 0, count: 16 }])
    const result = consumeConversationWindowPage(page, undefined, base)
    if (result.kind !== 'complete') throw Error('The original coverage change did not complete')
    expect(result.snapshot.units.every((unit, index) => unit === original.units[index])).toBe(true)
    expect(result.snapshot.window.checkpoint).toEqual(base.window.checkpoint)
    return result.snapshot
  }
  await rename(f.path, f.path + '.retained')
  let missing: ConversationWindowSnapshot
  try { missing = await changed(original) }
  finally { await rename(f.path + '.retained', f.path) }
  expect(missing.coverage.find(source => source.source.kind === 'native')).toMatchObject({ current: 'unavailable' })
  const restored = await changed(missing)
  expect(restored.coverage.find(source => source.source.kind === 'native')).toMatchObject({ current: 'complete-through-cut', gaps: [] })
})

it('keeps a captured-only original readable across a Hosted connection and a later real captured append', async () => {
  const f = await nativeHistoryFixture('claude', ''); closes.push(f.close)
  await useCapturedOnly(f)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const append = (id: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: captured(ref.agentSessionId, id) })
  await append('original-captured')
  const owner = new AgentMuxHostedRuntimeService(f.client, f.storePath, () => ({ runtimeId: 'captured-runtime', ownerInstanceId: 'captured-owner',
    protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null }))
  closes.push(() => owner.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), hostedRuntime: () => owner,
    http: { host: '127.0.0.1', port: 0, token: 'captured-test-token' }, coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: `http://127.0.0.1:${server.httpAddress!.port}/`, token: 'captured-test-token' } })
  closes.push(() => rpc.dispose())
  const hosted = await connectHostedAgentMux({ rpc, connectOnDemand: true, expectedRuntimeId: 'captured-runtime' })
  closes.push(() => hosted.dispose())
  const original = consumeConversationWindowPage(await hosted.readAgentConversation(ref))
  if (original.kind !== 'complete') throw Error('The one captured original did not fit')
  const base = original.snapshot, view = base.window.view!
  expect(base.coverage).toContainEqual(expect.objectContaining({ source: expect.objectContaining({ kind: 'native-unavailable' }), current: 'unavailable' }))
  const input = { ...ref, checkpoint: base.window.checkpoint, view: requestRelativeConversationView(view) }
  const receipt = await hosted.readConversationChanges(input)
  expect(receipt).toMatchObject({ update: 'unchanged', items: [], coverage: base.coverage, window: { view } })
  expect(consumeConversationWindowPage(receipt, undefined, base)).toEqual({ kind: 'complete', snapshot: base })
  await append('later-captured')
  const changed = await hosted.readConversationChanges(input)
  expect(changed.update).toMatchObject({ kind: 'relative' })
  const snapshot = consumeConversationWindowPage(changed, undefined, base)
  expect(snapshot.kind === 'complete' && snapshot.snapshot.units.flatMap(unit => unit.records.map(record => originalItem(record).id))).toEqual(['later-captured', 'original-captured'])
  const legacy = await hosted.readConversationChanges({ ...ref, view: changed.window.view!, checkpoint: changed.checkpoint })
  expect(legacy.update).toBeUndefined()
  expect(legacy.items).toHaveLength(2)
  await f.store.applyTimelineMutation({ type: 'update', agentSessionId: ref.agentSessionId, itemId: 'original-captured',
    updatedAt: _followupFixtureEpoch(0, 0, 2), content: 'Original captured identity at its later revision' })
  const revised = await hosted.readConversationChanges({ ...ref, view: requestRelativeConversationView(legacy.window.view!), checkpoint: legacy.checkpoint })
  expect(revised.update).toMatchObject({ kind: 'relative' })
  expect(revised.items).toContainEqual(expect.objectContaining({ kind: 'item', item: expect.objectContaining({ records: [
    expect.objectContaining({ original: expect.objectContaining({ item: expect.objectContaining({ id: 'original-captured', content: 'Original captured identity at its later revision' }) }) })
  ] }) }))

  const cut = revised.checkpoint
  const fixedInput = { ...ref, checkpoint: cut, through: cut }
  await expect(hosted.readConversationChanges({ ...fixedInput, view: requestRelativeConversationView(revised.window.view!) })).rejects.toThrow()
  const cli = await conversationReaderCli(f.root); closes.push(cli.close)
  const output = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify(fixedInput))
  expect(output.code, output.stderr || output.stdout).toBe(0)
  expect(JSON.parse(output.stdout).result).toMatchObject({ checkpoint: cut, items: [], more: false })
  expect(JSON.parse(output.stdout).result.update).toBeUndefined()
  const opening = await cli.run(['agent', 'conversation', 'inspect', '--input', '-'], JSON.stringify(ref))
  expect(opening.code, opening.stderr || opening.stdout).toBe(0)
  const cliBase = consumeConversationWindowPage(JSON.parse(opening.stdout).result)
  if (cliBase.kind !== 'complete') throw Error('Compiled CLI original window did not complete')
  await append('compiled-cli-append')
  const relative = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify({
    ...ref, view: requestRelativeConversationView(cliBase.snapshot.window.view!), checkpoint: cliBase.snapshot.window.checkpoint
  }))
  expect(relative.code, relative.stderr || relative.stdout).toBe(0)
  const response = JSON.parse(relative.stdout).result
  expect(response.update).toMatchObject({ kind: 'relative' })
  expect(response.items).toContainEqual({ kind: 'base', from: 0, count: 2 })
  const fromCli = consumeConversationWindowPage(response, undefined, cliBase.snapshot)
  expect(fromCli.kind === 'complete' && fromCli.snapshot.units.flatMap(unit => unit.records).map(record => originalItem(record).id))
    .toContain('compiled-cli-append')
})

async function outlineFixture(withNative = false) {
  const f = await nativeHistoryFixture('claude', withNative ? jsonl([native('native-opening')]) : ''); closes.push(f.close)
  const { ref, rpc } = await localReader(f, ['local', 'other-route'])
  if (!withNative) await useCapturedOnly(f)
  const write = (id: string, time: number, kind: 'step' | 'peer' | 'message' = 'message', content = id) =>
    f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
      id, agentSessionId: ref.agentSessionId, source: kind === 'peer' ? 'native-hook' : 'agentmux', status: 'complete',
      title: id, createdAt: time, updatedAt: time, ...(kind === 'step' ? { kind: 'tool_call', toolInput: 'original ' + id } : { kind: 'assistant_message', content })
    } })
  const input = { ...ref, processDetails: 'outline' as const, limit: 100 }
  const inspect = (request: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', request)
  const child = (cursor: string, limit = 1) => inspect({ ...ref, cursor, processDetails: 'deferred', limit })
  return { ...f, rpc, ref, write, input, inspect, child }
}

function completeOutlinePage(page: AgentConversationReadPage, base?: ConversationWindowSnapshot) {
  const result = consumeConversationWindowPage(page, undefined, base)
  if (result.kind !== 'complete') throw Error('Expected one complete bounded outline or child page')
  return result.snapshot
}
function outlineGroups(snapshot: ConversationWindowSnapshot) {
  return snapshot.outline!.flatMap(row => row.kind === 'group' ? [row.group] : [])
}

it.each([1, 10, 30, 48])('appends one fragmented message after %i stable outline groups without signing or sending them again', async count => {
  const { input: options, write, rpc } = await outlineFixture()
  for (let i = 0; i < count; i++) {
    await write('step-' + i, 2 * i + 1, 'step')
    await write('barrier-' + i, 2 * i + 2)
  }
  const input = { ...options, inputProjection: 'committed' as const }
  const cold = probe(); Reflect.set(globalThis, '__amuxConversationCost', cold)
  const opening = await rpc.call('agent.conversation.inspect', { ...input, maxBytes: 1024 * 1024, retainLatest: true })
  const base = completeOutlinePage(opening)
  expect(outlineGroups(base)).toHaveLength(count)
  expect(cold.groupSignatures).toBe(count)
  expect(cold.groupMeasurements).toBe(count)
  await write('fixed-tail', 200, 'message', 'tail 中🙂'.repeat(1600))
  const cost = probe(); Reflect.set(globalThis, '__amuxConversationCost', cost)
  const request = { ...input, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint, maxBytes: 16 * 1024 }
  let cursor: string | undefined, pending: ConversationWindowAssembly | undefined, updated: ConversationWindowSnapshot | undefined
  let pages = 0, wireBytes = 0, sentGroups = 0, reused = 0
  for (let fragment = 0; fragment < 100; fragment++) {
    const page = await rpc.call('agent.conversation.changes', { ...request, ...(cursor ? { cursor } : {}) })
    expect(page.update).toEqual({ kind: 'relative', base: { id: base.window.id, revision: base.window.revision } })
    pages++; wireBytes += Buffer.byteLength(JSON.stringify(page))
    for (const entry of page.items) {
      if (entry.kind === 'base') reused += entry.count
      else if (entry.kind === 'group' || entry.kind === 'fragment' && entry.groupRead) sentGroups++
    }
    const result = consumeConversationWindowPage(page, pending, base)
    if (result.kind === 'complete') { updated = result.snapshot; break }
    pending = result.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
  }
  if (!updated) throw Error('The appended original never completed')
  samples.push({ phase: 'outline-append', count, pages, wireBytes, sentGroups, reused, ...cost })
  expect(pages).toBeGreaterThan(1)
  expect({ signatures: cost.groupSignatures, sentGroups, reused }).toEqual({ signatures: 0, sentGroups: 0, reused: count * 2 })
  expect(cost.groupMeasurements).toBe(0)
  expect(cost.eventBodies).toBe(1)
  expect(cost.revisionCalls).toBeLessThanOrEqual(8)
  expect(cost.assemblyMeasurements).toBe(1)
  expect(wireBytes).toBeLessThan(50 * 1024)
  expect(updated.units[0]!.records[0]!.original.item).toMatchObject({ id: 'fixed-tail', content: 'tail 中🙂'.repeat(1600) })
  expect(updated.outline).toHaveLength(count * 2 + 1)
  for (const [index, row] of base.outline!.entries()) if (row.kind === 'group') expect(updated.outline![index + 1]).toBe(row)
})

it('keeps the original outline span across frame eviction and isolates a real same-ID revision until its final holder releases it', async () => {
  const { ref, rpc, write, store, input, inspect, child } = await outlineFixture()
  await write('one', 1, 'step'); await write('peer', 2, 'peer'); await write('two', 3, 'step')
  await write('boundary', 4); await write('independent', 5, 'step'); await write('tail', 6)
  const initial = completeOutlinePage(await inspect({ ...input, retainLatest: true }))
  const [independent, group] = outlineGroups(initial)
  expect(group).toMatchObject({ count: 2, peers: [{ after: 1 }] })
  const other = completeOutlinePage(await inspect(input))
  expect(outlineGroups(other)[1]!.read).not.toBe(group!.read)
  const read = { ...ref, processDetails: 'deferred' as const, cursor: group!.read }
  await expect(inspect({ ...read, view: other.window.view! })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_INVALID_CURSOR' })
  await expect(inspect({ ...read, inputProjection: 'committed' })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_INVALID_CURSOR' })
  await expect(inspect({ ...read, hostId: 'other-route' })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await expect(child('x' + group!.read)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })

  let current = initial
  const advance = async () => {
    const page = await rpc.call('agent.conversation.changes', { ...input, checkpoint: current.window.checkpoint,
      view: requestRelativeConversationView(current.window.view!) })
    expect(page.update).toMatchObject({ kind: 'relative', base: { id: current.window.id, revision: current.window.revision } })
    current = completeOutlinePage(page, current)
    return page
  }
  for (let i = 0; i < 3; i++) {
    await write('append-' + i, 7 + i)
    await advance()
    expect(outlineGroups(current)[1]).toBe(group)
  }
  await expect(inspect({ ...input, cursor: initial.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  const opened = completeOutlinePage(await child(group!.read))
  expect(opened.window.checkpoint).toEqual(initial.window.checkpoint)
  expect(opened.window.checkpoint).not.toEqual(current.window.checkpoint)
  expect(opened.coverage).toEqual(initial.coverage)
  expect(opened.order).toEqual(initial.order)
  expect(opened.units[0]!.records[0]!.reference!.source.recordId).toBe('two')
  const original = completeOutlinePage(await child(group!.read, 2)).units[1]!.records[0]!
  expect(original.reference!.source.recordId).toBe('one')
  const locate = { ...ref, processDetails: 'deferred' as const, record: original.reference!, view: current.window.view! }
  expect(completeOutlinePage(await inspect(locate)).units[0]!.records[0]).toEqual(original)

  await store.applyTimelineMutation({ type: 'update', agentSessionId: ref.agentSessionId, itemId: 'one',
    updatedAt: 11, status: 'failed', toolInput: 'revised original' })
  const probeRevision = probe(); Reflect.set(globalThis, '__amuxConversationCost', probeRevision)
  const changed = await advance()
  expect(probeRevision.groupSignatures).toBe(1)
  expect(changed.items.filter(entry => entry.kind === 'group')).toHaveLength(1)
  const [stable, revised] = outlineGroups(current)
  expect(stable).toBe(independent)
  expect(revised).toMatchObject({ id: group!.id, count: 2, failureCount: 1 })
  expect(revised!.revision).not.toBe(group!.revision)
  expect(revised!.read).not.toBe(group!.read)
  const fresh = completeOutlinePage(await child(revised!.read, 2))
  expect(fresh.window.checkpoint).toEqual(current.window.checkpoint)
  expect(fresh.units[1]!.records[0]!.revision).not.toBe(original.revision)
  expect(completeOutlinePage(await child(group!.read, 2)).units[1]!.records[0]).toEqual(original)
  for (let i = 0; i < 3; i++) { await write('later-' + i, 12 + i); await advance() }
  await expect(child(group!.read)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  expect(completeOutlinePage(await child(revised!.read, 2)).units).toEqual(fresh.units)
  await rpc.call('agent.conversation.release', { ...ref, view: current.window.view! })
  await expect(child(revised!.read)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  const frozen = completeOutlinePage(await child(opened.window.navigation.older!))
  expect(frozen.window.checkpoint).toEqual(initial.window.checkpoint)
  expect(frozen.units[0]!.records[0]).toEqual(original)
})

it('binds outline reads to changed source coverage even at the same cut', async () => {
  const { ref, rpc, write, path, input, inspect, child } = await outlineFixture(true)
  await write('original', 1, 'step'); await write('boundary', 2)
  const initial = completeOutlinePage(await settledConversationOpening(inspect, input))
  const group = outlineGroups(initial)[0]!
  const observe = async (base: ConversationWindowSnapshot) => completeOutlinePage(await rpc.call('agent.conversation.changes', {
    ...input, source: base.scope.sources.find(source => source.kind === 'native')!,
    checkpoint: base.window.checkpoint, view: requestRelativeConversationView(base.window.view!)
  }), base)
  let missing: ConversationWindowSnapshot
  await rename(path, path + '.retained')
  try { missing = await observe(initial) }
  finally { await rename(path + '.retained', path) }
  const changed = outlineGroups(missing)[0]!
  expect(missing.window.checkpoint).toEqual(initial.window.checkpoint)
  expect(missing.coverage.find(entry => entry.source.kind === 'native')!.current).toBe('unavailable')
  expect(changed.revision).toBe(group.revision)
  expect(changed.read).not.toBe(group.read)
  expect((await child(group.read)).coverage).toEqual(initial.coverage)
  expect((await child(changed.read)).coverage).toEqual(missing.coverage)
  const restored = await observe(missing)
  expect((await child(outlineGroups(restored)[0]!.read)).coverage).toEqual(restored.coverage)
  expect((await child(changed.read)).coverage).toEqual(missing.coverage)
  await expect(inspect({ ...ref, cursor: changed.read, processDetails: 'deferred',
    nativeSource: { providerId: 'claude', nativeSessionId: 'another-source' } })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
})

it.each([false, true])('keeps the live outline cut on adjacent history unless the source fails (unavailable: %s)', async unavailable => {
  const step = (id: string) => ({ type: 'assistant', uuid: id, sessionId: 'native-main',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'inspect', input: { id } }] } })
  const f = await nativeHistoryFixture('claude', jsonl([step('older-step'), native('boundary'), step('current-step'), native('tail')]))
  closes.push(f.close)
  const { rpc, ref } = await localReader(f)
  const inspect = (request: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', request)
  const input = { ...ref, inputProjection: 'committed' as const, processDetails: 'outline' as const, limit: 100 }
  const initial = completeOutlinePage(await settledConversationOpening(inspect, { ...input, retainLatest: true, limit: 2 }))
  const [group] = outlineGroups(initial)
  expect(group?.count).toBe(1)
  const source = initial.scope.sources.find(value => value.kind === 'native')!
  await appendFile(f.path, jsonl([native('append')]))
  const live = completeOutlinePage(await rpc.call('agent.conversation.changes', { ...input, source,
    view: requestRelativeConversationView(initial.window.view!), checkpoint: initial.window.checkpoint }), initial)
  expect(outlineGroups(live)[0]).toBe(group)
  expect(live.coverage.find(row => row.source.kind === 'native')!.current).toBe('complete-through-cut')
  const cost = probe(); Reflect.set(globalThis, '__amuxConversationCost', cost)
  if (unavailable) await rename(f.path, f.path + '.retained')
  let adjacent: AgentConversationReadPage
  try { adjacent = await inspect({ ...input, cursor: requestRelativeConversationView(live.window.navigation.older!) }) }
  finally { if (unavailable) await rename(f.path + '.retained', f.path) }
  const expanded = completeOutlinePage(adjacent, live), [current, older] = outlineGroups(expanded)
  expect(expanded.window.checkpoint).toEqual(live.window.checkpoint)
  expect(expanded.coverage.find(row => row.source.kind === 'native')!.current).toBe(unavailable ? 'unavailable' : 'partial')
  expect(cost.groupSignatures).toBe(1)
  expect(adjacent.items.filter(entry => entry.kind === 'group')).toHaveLength(1)
  const child = (cursor: string) => inspect({ ...ref, cursor, processDetails: 'deferred' })
  const original = await child(group!.read)
  expect(original.window.checkpoint).toEqual(initial.window.checkpoint)
  expect(original.coverage).toEqual(initial.coverage)
  expect(completeOutlinePage(original).units[0]!.records[0]!.reference!.source.recordId).toBe('current-step')
  if (unavailable) {
    expect(current!.read).not.toBe(group!.read)
    expect((await child(current!.read)).coverage).toEqual(expanded.coverage)
  } else {
    expect(current).toBe(group)
    expect(adjacent.items).toContainEqual({ kind: 'base', from: 0, count: live.window.itemCount })
    const page = await child(older!.read)
    expect(page.window.checkpoint).toEqual(live.window.checkpoint)
    expect(page.coverage).toEqual(expanded.coverage)
    expect(completeOutlinePage(page).units[0]!.records[0]!.reference!.source.recordId).toBe('older-step')
  }
})

it('reuses an adjacent outline at the same cut and replaces just the span that gains a visible peer', async () => {
  const { rpc, write, input, inspect, child } = await outlineFixture()
  await write('older', 1, 'step'); await write('boundary', 2)
  await write('one', 3, 'step'); await write('peer', 4, 'peer'); await write('two', 5, 'step')
  const base = completeOutlinePage(await inspect({ ...input, limit: 3 }))
  const [group] = outlineGroups(base)
  expect(group).toMatchObject({ count: 2, peers: [{ after: 1 }] })
  const cost = probe(); Reflect.set(globalThis, '__amuxConversationCost', cost)
  const adjacent = await inspect({ ...input, preserveCurrent: true, cursor: requestRelativeConversationView(base.window.navigation.older!) })
  expect(adjacent.items).toContainEqual({ kind: 'base', from: 0, count: 2 })
  const expanded = completeOutlinePage(adjacent, base)
  expect(expanded.window.checkpoint).toEqual(base.window.checkpoint)
  const [retained, older] = outlineGroups(expanded)
  expect(retained).toBe(group)
  expect(older?.count).toBe(1)
  expect(cost.groupSignatures).toBe(1)
  expect(cost.groupMeasurements).toBe(1)

  await write('new-peer', 6, 'peer')
  const change = await rpc.call('agent.conversation.changes', { ...input,
    view: requestRelativeConversationView(expanded.window.view!), checkpoint: expanded.window.checkpoint })
  const extended = completeOutlinePage(change, expanded)
  const [replaced, stable] = outlineGroups(extended)
  expect(stable).toBe(older)
  expect(replaced).toMatchObject({ id: group!.id, count: 2, peers: [{ after: 1 }, { after: 2 }] })
  expect(replaced!.revision).not.toBe(group!.revision)
  expect(replaced!.read).not.toBe(group!.read)
  const steps = completeOutlinePage(await child(replaced!.read, 2))
  expect(steps.units.map(unit => unit.records[0]!.reference!.source.recordId)).toEqual(['two', 'one'])
  const replay = completeOutlinePage(await inspect({ ...input, view: extended.window.view! }))
  expect(replay.outline).toEqual(extended.outline)
})

it.each([2, 100])('adapts one appended user body over %i retained reading records', async total => {
  const f = await fixture(total, 0)
  const cold = probe(); Reflect.set(globalThis, '__amuxConversationCost', cold)
  const prior = projectConversationWindow(f.snapshot)
  expect(prior.inputs).toHaveLength(total / 2)
  expect(cold.adaptations).toBe(total)
  expect(prior.originalRecords).toHaveLength(total)
  expect(cold.adaptations).toBe(2 * total)
  expect(cold.inputBodies).toBe(total / 2)

  await appendFile(f.path, jsonl([native('one-new-input', 'one new body')]))
  const page = await f.rpc.call('agent.conversation.changes', { ...f.ref, view: requestRelativeConversationView(f.snapshot.window.view!),
    checkpoint: f.snapshot.window.checkpoint, limit: 100, maxBytes: 1024 * 1024 })
  expect(page.update).toMatchObject({ kind: 'relative' })
  const next = completeOutlinePage(page, f.snapshot)
  const cost = probe(); Reflect.set(globalThis, '__amuxConversationCost', cost)
  const updated = projectConversationWindow(next)
  const eventRows = cost.adaptations
  expect(updated.originalRecords).toHaveLength(total + 1)
  samples.push({ phase: 'window-adapter', total, eventRows, ...cost })
  expect({ inputBodies: cost.inputBodies, eventRows, adaptations: cost.adaptations }).toEqual({ inputBodies: 1, eventRows: 1, adaptations: 2 })
  expect(updated.inputs.find(input => input.rawId === 'one-new-input')?.content).toBe('one new body')
  const reused = (before: readonly object[], after: readonly object[]) => {
    const accepted = new Set(after)
    return before.filter(value => accepted.has(value)).length
  }
  expect(reused(prior.records, updated.records)).toBe(total)
  expect(reused(prior.inputs, updated.inputs)).toBe(total / 2)
  expect(reused(prior.originalRecords, updated.originalRecords)).toBe(total)
})

it('isolates mutable SDK copies and free reading from accepted window rows, including a later first original read', async () => {
  const f = await fixture(2, 0)
  const prior = projectConversationWindow(f.snapshot)
  const first = prior.inputs[0]!
  expect(Reflect.set(first, 'content', 'tamper')).toBe(false)
  expect(Reflect.set(first.contentParts[0]!, 'text', 'tamper')).toBe(false)
  expect(Reflect.set(prior.records[0]!.source, 'recordId', 'tamper')).toBe(false)
  prior.historyPage!.source.nativeSessionId = 'tamper'
  const mutable = structuredClone(f.snapshot)
  const unowned = projectConversationWindow(mutable)
  unowned.inputs[0]!.content = 'other text'
  const local = mutable.units.flatMap(unit => unit.records).find(record => record.original.kind === 'native')!
  if (local.original.kind !== 'native') throw Error('Missing user original')
  local.original.item.contentParts = [{ kind: 'text', text: 'edited SDK source' }]
  expect(projectConversationWindow(mutable).inputs[0]!.content).toBe('edited SDK source')
  const route = projectConversationWindow({ ...f.snapshot, hostId: 'another-route' })
  expect(route.inputs[0]!.hostId).toBe('another-route')
  expect(route.inputs[0]!.id).not.toBe(first.id)

  await appendFile(f.path, jsonl([native('tail-input')]))
  const next = completeOutlinePage(await f.rpc.call('agent.conversation.changes', { ...f.ref,
    checkpoint: f.snapshot.window.checkpoint, view: requestRelativeConversationView(f.snapshot.window.view!) }), f.snapshot)
  const reading = projectConversationWindow(next)
  expect(reading.inputs[0]).toBe(first)
  const originals = reading.originalRecords
  expect(originals.map(row => row.rawId)).toEqual(reading.timeline.records.map(source => source.original.item.id))
  const original = originals.find(row => row.rawId === first.rawId)!
  expect(original.input?.content).toBe('native-0')
  expect(original.source).toMatchObject({ nativeSessionId: 'native-main' })
  expect(prior.originalRecords.find(row => row.rawId === first.rawId)).toBe(original)
  const source = { ...f.ref, historyPage: reading.historyPage, timeline: reading.captured, routeHostId: f.ref.hostId }
  const free = projectConversationReading(source)
  expect(free.inputs[0]).not.toBe(first)
  free.inputs[0]!.content = 'free projection'
  const summary = projectConversationSummary(source).find(row => row.rawId === first.rawId)!
  expect(summary).not.toHaveProperty('input')
  expect(summary).not.toHaveProperty('event')
  expect(summary.content).toBe(first.content)
  expect(first.content).toBe('native-0')
})

it('keeps the current deferred frontier while reusing captured user rows and reading a changed version', async () => {
  const { store, ref, write, inspect, rpc } = await outlineFixture()
  await write('step', 1, 'step')
  await store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: { id: 'captured-input',
    agentSessionId: ref.agentSessionId, title: 'message', kind: 'user_message', status: 'complete', source: 'user', content: 'initial', createdAt: 2, updatedAt: 2 } })
  const input = { ...ref, processDetails: 'deferred' as const }
  let base = completeOutlinePage(await inspect(input))
  const before = projectConversationWindow(base)
  const advance = async () => {
    base = completeOutlinePage(await rpc.call('agent.conversation.changes', { ...input, checkpoint: base.window.checkpoint,
      view: requestRelativeConversationView(base.window.view!) }), base)
    return projectConversationWindow(base)
  }
  await write('new-tail', 3)
  const cost = probe(); Reflect.set(globalThis, '__amuxConversationCost', cost)
  const after = await advance()
  expect(after.inputs).toBe(before.inputs)
  expect(Reflect.set(before.inputs, 'length', 0)).toBe(false)
  expect(after.inputs[0]).toBe(before.inputs[0])
  expect(after.inputs[0]!.content).toBe('initial')
  expect(cost.inputBodies).toBe(0)
  expect(after.records[0]!.deferred?.frontier).toBe(base.window.checkpoint)
  expect(after.records[0]!.deferred?.frontier).not.toEqual(before.records[0]!.deferred?.frontier)
  expect(after.originalRecords.map(record => record.rawId)).toEqual(['captured-input', 'new-tail'])
  await store.applyTimelineMutation({ type: 'update', agentSessionId: ref.agentSessionId, itemId: 'captured-input', updatedAt: 4, content: 'revised' })
  const changed = await advance()
  expect(changed.inputs).not.toBe(after.inputs)
  expect(changed.inputs[0]!.content).toBe('revised')
  expect(changed.originalRecords[0]!.input?.content).toBe('revised')
  expect(cost.inputBodies).toBe(1)
  expect(before.inputs[0]!.content).toBe('initial')
})

it('changes input collections across reclassification, changed-then-back and skipped projections without retaining old windows', async () => {
  const { store, ref, inspect, rpc } = await outlineFixture()
  const user = { id: 'original', agentSessionId: ref.agentSessionId, source: 'user' as const, title: 'Original input',
    kind: 'user_message' as const, status: 'complete' as const, content: 'Same original input', createdAt: 1, updatedAt: 1 }
  let revision = 0
  const write = (item: import('../src/types.js').AgentTimelineItem) => store.applyTimelineMutation({ type: 'upsert', agentSessionId: ref.agentSessionId, item: { ...item, updatedAt: ++revision } })
  await write({ ...user, id: 'neighbor', source: 'native-hook', kind: 'assistant_message', content: 'Neighbor' })
  await write(user)
  let base = completeOutlinePage(await inspect(ref))
  const advance = async () => {
    base = completeOutlinePage(await rpc.call('agent.conversation.changes', { ...ref, checkpoint: base.window.checkpoint,
      view: requestRelativeConversationView(base.window.view!) }), base)
  }
  const output = { ...user, source: 'native-hook' as const, kind: 'assistant_message' as const, content: 'Working', updatedAt: 2 }
  const observe = async () => {
    const first = projectConversationWindow(base)
    expect(first.inputs).toHaveLength(1)
    const retained = [new WeakRef(base), new WeakRef(first.inputs), new WeakRef(first.inputs[0]!)]
    await write(output); await advance()
    const changed = projectConversationWindow(base)
    expect(changed.inputs).toHaveLength(0)
    expect(changed.inputs).not.toBe(first.inputs)
    await write({ ...output, content: 'Working again', updatedAt: 3 }); await advance()
    expect(projectConversationWindow(base).inputs).toBe(changed.inputs)
    await write(user); await advance()
    const restored = projectConversationWindow(base)
    expect(restored.inputs).not.toBe(first.inputs)
    expect(restored.inputs[0]!.content).toBe(user.content)
    await write(output); await advance()
    await write(user); await advance()
    const skipped = projectConversationWindow(base)
    expect(skipped.inputs).not.toBe(restored.inputs)
    expect(skipped.inputs[0]!.content).toBe(user.content)
    return retained
  }
  const retired = await observe()
  for (let i = 4; i < 10; i++) {
    await write({ ...output, content: 'Current ' + i, updatedAt: i }); await advance()
  }
  const { setFlagsFromString } = await import('node:v8')
  const { runInNewContext } = await import('node:vm')
  const { setImmediate: nextJob } = await import('node:timers/promises')
  setFlagsFromString('--expose_gc')
  const collect: () => void = runInNewContext('gc')
  for (let i = 0; i < 4; i++) { await nextJob(); collect(); await nextJob() }
  expect(retired.map(item => Boolean(item.deref()))).toEqual([false, false, false])
  expect(projectConversationWindow(base).inputs).toHaveLength(0)
})
