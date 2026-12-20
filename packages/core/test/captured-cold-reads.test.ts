import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { readCapturedHistoryOpening, readCapturedProcessHistory } from '../src/captured-history-contract.js'
import { rebuildCapturedOrder } from '../src/captured-history-order.js'
import { commitCapturedMutation } from '../src/captured-history.js'
import { collectColdSegments } from '../src/captured-cold-segments.js'
import { consumeConversationWindowPage, type ConversationTimelineReadInput, type ConversationWindowAssembly } from '../src/conversation.js'
import { capturedStorageRecords, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture(count = 32) {
  const id = 'closed-tools', reference = { hostId: 'local', agentSessionId: id }
  const f = await rpcOwnerFixture([id, 'neighbor'])
  cleanup.push(f.close)
  const { store, client } = f
  const source = capturedStorageRecords(count, 0, id)
  const user = source[0]!, output = mixedToolOutput('common', 205)
  const tools = source.filter(item => item.kind === 'tool_call').map(item => ({
    ...item, status: 'complete' as const, toolOutput: output
  }))
  const at = tools.at(-1)!.createdAt + 1
  const reply = { id: 'answer', kind: 'assistant_message', agentSessionId: id, source: 'native-hook', title: 'Answer',
    status: 'complete', createdAt: at, updatedAt: at, content: 'final original answer'.repeat(256) } as const
  for (const item of [user, ...tools, reply])
    await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })

  const run = (await store.readMetadata(id))!.run
  const stop = { kind: 'stop' as const, reservationId: 'original', ownerId: 'fixture', ownerPid: process.pid,
    agentSessionId: id, expectedRun: run, operationId: 'original', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'isolated', operationKey: 'fixture', runId: run.runId } }
  await store.reserveLifecycle(stop)
  const retired = (await store.commitLifecycle(stop, null))!
  const before = await store.readCapturedHistory(id, { limit: 200 })
  const usage = await store.readCapturedUsage(id, {})
  const tier = await client.tierAgentSessionRecord({ ...reference, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired), tier: 'cold' })
  expect(tier.frames).toBe(count)
  const db = new DatabaseSync(store.path)
  cleanup.push(() => db.close())
  const [segment] = collectColdSegments(db, id)
  const target = before.records.at(-2)!
  const exact = { epoch: before.stream.epoch, throughSequence: before.stream.sequence,
    recordId: tools[0]!.id, recordRevision: target.revision }
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  return { ...f, reader, db, id, reference, tools, reply, user, before, usage, target, exact, file: segment!.path, tier }
}

/** Count original seek reads, not SQLite reads or regenerated JSON. */
function traceSegment(file: string) {
  const opens = vi.spyOn(fs, 'openSync')
  const reads = vi.spyOn(fs, 'readSync')
  syncBuiltinESMExports()
  return () => {
    const files = opens.mock.calls.flatMap(([path], i) => String(path) === file ? [opens.mock.results[i]!.value] : [])
    const bytes = reads.mock.calls.reduce((total, [fd], i) => total + (files.includes(fd) ? Number(reads.mock.results[i]!.value) : 0), 0)
    reads.mockClear()
    opens.mockClear()
    return { opens: files.length, bytes }
  }
}

it.each([32, 80])('reads only selected blocks and no tool bodies for summaries or user scans with %i tools', async count => {
  const { reader, client, db, id, reference, tools, user, reply, target, exact, file, tier, before, usage } = await fixture(count)
  const io = traceSegment(file)
  const history = { ...reference, source: 'captured' as const }
  expect(await reader.readCapturedUsage(id, {})).toEqual(usage)
  expect(await reader.hasCapturedActivity(id, exact.recordId)).toBe(false)
  expect((await reader.readSessionDirectory('local')).find(row => row.agentSessionId === id)?.promptTitle).toBeDefined()
  expect((await reader.readCapturedHistory(id, { limit: 1 })).records[0]!.item).toEqual(reply)
  expect((await reader.readCapturedHistory(id, { recordId: user.id })).records[0]!.item).toEqual(user)
  expect((await reader.loadTimeline(id, 'deferred')).items).toHaveLength(count + 2)
  const opening = await reader[readCapturedHistoryOpening](id, 8, 'deferred')
  expect(opening).toMatchObject({ page: { records: expect.arrayContaining([{ ...before.records[0] },
    expect.objectContaining({ recordId: tools.at(-1)!.id })]) } })
  const request = { ...history, kind: 'user-message' as const, scanLimit: count + 1 }
  const page = await client.readAgentSessionHistory(request)
  expect(page).toMatchObject({ userMessages: [], scan: { examined: count + 1, complete: false } })
  const tail = await client.readAgentSessionHistory({ ...request, cursor: page.nextCursor! })
  expect(tail).toMatchObject({ userMessages: [{ rawId: user.id, content: user.content }],
    scan: { examined: 1, complete: true }, capturedStream: { gaps: [] } })
  expect(io()).toEqual({ opens: 0, bytes: 0 })

  expect((await reader.readCapturedHistory(id, exact)).records).toEqual([target])
  const one = io()
  expect(one.opens).toBe(1)
  expect(one.bytes).toBeGreaterThan(0)
  expect(one.bytes).toBeLessThan(tier.segmentBytes)
  expect(await reader.readCapturedHistory(id, { limit: 200 })).toEqual(before)
  const all = io()
  expect(all.bytes).toBe(tier.segmentBytes)
  expect(all.opens).toBeLessThan(count)
  const text = await client.readAgentSessionHistory({ ...history, kind: 'text', query: tools[0]!.toolInput! })
  expect(text.items).toEqual([{ kind: 'item', item: tools[0] }])
  expect(io().bytes).toBe(tier.segmentBytes)

  db.prepare('DELETE FROM captured_process_headers WHERE sequence=?').run(target.sequence)
  const bytes = Buffer.byteLength(JSON.stringify(target.item))
  const outline = (maxBytes: number) => reader[readCapturedProcessHistory](id, exact, maxBytes)
  expect((await outline(bytes - 1)).records).toMatchObject([{ bodyBytes: bytes, revision: target.revision }])
  expect(io().opens).toBe(0)
  const repaired = await outline(bytes)
  expect(repaired.records).toMatchObject([{ recordId: exact.recordId, processHeader: { item: { id: exact.recordId } } }])
  expect(io()).toEqual(one)
  expect(await outline(1)).toEqual(repaired)
  expect(io().opens).toBe(0)
  console.info('Cold segment file reads', { count, one, all })
})

it('keeps exact positions, input and verified neighbors usable while a selected file is absent or damaged, then retries', async () => {
  const { reader, client, id, db, reference, user, reply, before, exact, target, file, rawInput } = await fixture()
  async function inspect(input: ConversationTimelineReadInput) {
    let pending: ConversationWindowAssembly | undefined, cursor: string | undefined
    for (let i = 0; i < 40; i++) {
      const page = await client.readAgentConversation({ ...input, ...(cursor ? { cursor } : {}) })
      const result = consumeConversationWindowPage(page, pending)
      if (result.kind === 'complete') return result.snapshot
      pending = result.pending
      cursor = page.nextCursor!
    }
    throw Error('Original window did not complete')
  }
  const opened = await inspect({ ...reference, processDetails: 'deferred', limit: 40 })
  const source = opened.units.flatMap(unit => unit.records).find(record => record.reference?.source.recordId === exact.recordId)!
  const anchor = { record: source.reference!, revision: source.revision, frontier: opened.window.checkpoint }
  const readExact = () => inspect({ ...reference, anchor })
  expect((await readExact()).units.flatMap(unit => unit.records)).toMatchObject([{ original: { item: target.item } }])
  const original = fs.readFileSync(file)
  fs.renameSync(file, file + '.away')
  const gap = { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', message: expect.stringMatching(/segment.*retry/) }
  expect((await reader.readCapturedHistory(id, exact))).toMatchObject({
    records: [{ item: null, recordId: exact.recordId, sequence: target.sequence, revision: target.revision }], stream: { gaps: [gap] } })
  const unavailable = await readExact()
  expect(unavailable.units).toEqual([])
  expect(unavailable.coverage.find(source => source.source.kind === 'captured'))
    .toMatchObject({ current: 'unavailable', gaps: [{ ...gap, record: anchor.record }] })
  const recent = await reader.loadTimeline(id)
  expect(recent.items).toEqual([user, reply])
  expect(recent.stream).toMatchObject({ gaps: [gap], positions: [{ id: user.id }, { id: reply.id }] })
  const raw = await client.readAgentSessionHistory({ ...reference, source: 'captured', limit: 100 })
  expect(raw.items).toEqual([{ kind: 'item', item: reply }, { kind: 'item', item: user }])
  expect(raw.capturedStream?.gaps).toEqual([gap])

  db.exec('DELETE FROM captured_order_roots WHERE through_sequence>1; UPDATE captured_order_cuts SET indexed_through=1')
  rebuildCapturedOrder(db, id)
  const ordered = { order: { through: exact.throughSequence, before: [] }, limit: 100 }
  const partial = await reader.readCapturedHistory(id, ordered)
  expect(partial.records.map(row => row.sequence)).toEqual(before.records.map(row => row.sequence))
  expect(partial.records.at(-2)!.item).toBeNull()
  const neighborRun = (await reader.readMetadata('neighbor'))!.run
  await client.writeAgent({ agentSessionId: 'neighbor', expectedRun: neighborRun, source: 'user', data: 'ordinary input' })
  expect(rawInput).toHaveBeenCalledOnce()
  expect(() => commitCapturedMutation(db, { type: 'upsert', agentSessionId: id, item: target.item! }))
    .toThrow(expect.objectContaining({ code: gap.code }))

  fs.renameSync(file + '.away', file)
  const damaged = Buffer.from(original)
  damaged[0] = damaged[0]! ^ 1
  fs.writeFileSync(file, damaged)
  const mixed = await reader.readCapturedHistory(id, ordered)
  expect(mixed.records.at(-2)!.item).toBeNull()
  expect(mixed.records[1]).toEqual(before.records[1])
  expect(mixed.stream.gaps).toEqual([gap])
  fs.writeFileSync(file, original)
  expect((await reader.readCapturedHistory(id, ordered)).records).toEqual(before.records)
  expect((await readExact()).units.flatMap(unit => unit.records)).toMatchObject([{ original: { item: target.item } }])
  expect(rawInput).toHaveBeenCalledOnce()
})
