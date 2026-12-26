import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, type TestContext } from 'vitest'
import { retainedFileBytes } from '../../../test/helpers/retained-file-bytes.mjs'
import { AgentMuxFileAgentSessionStore as Store } from '../src/agent-session-store.js'
import type { CapturedOrderPosition } from '../src/captured-history-contract.js'
import type { AgentTimelineItem } from '../src/types.js'
import { capturedStorageRecords, capturedStorageSession, capturedStorageSessionId as id } from './helpers/captured-history-fixture.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

const readers = { direct: [Store], rollback: [Store], recovery: [Store] }
const downgrade = { ...readers, rollback: 'inline' } as const
const tools = capturedStorageRecords(128).filter(item => item.kind === 'tool_call').map((item, index) => ({
  ...item, id: 'tool_' + String(index).padStart(159, 'x')
}))
const unavailable = { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' }

function inspect<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return read(db) } finally { db.close() }
}

function snapshot(path: string) {
  return inspect(path, db => {
    const roots = db.prepare('SELECT through_sequence,root_id FROM captured_order_roots ORDER BY through_sequence').all()
    const tree = db.prepare(`SELECT count(*) AS nodes,sum(typeof(record_id)='blob') AS refs,
      sum(octet_length(record_id)) AS keys FROM captured_order_tree_nodes`).get()!
    const pages = db.prepare(`SELECT sum(pgsize) AS bytes FROM dbstat
      WHERE name IN ('captured_order_tree_nodes','captured_order_tree_session')`).get()!
    return {
      app: db.prepare('PRAGMA application_id').get()!.application_id,
      incarnation: db.prepare('SELECT incarnation FROM identity').get()!.incarnation,
      sequence: roots.map(row => Number(row.through_sequence)),
      roots: roots.map(row => Number(row.root_id)),
      cost: { nodes: Number(tree.nodes), refs: Number(tree.refs), keys: Number(tree.keys), treeBytes: Number(pages.bytes) }
    }
  })
}

async function fixture(onTestFinished: TestContext['onTestFinished'], checkpoints = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-checkpoints-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new Store(path)
  const session = capturedStorageSession(root)
  await store.compareAndSwap(null, session)
  const expectedIncarnation = inspect(path, db => String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation))
  const mode = checkpoints ? 'checkpoints-v1' : 'reference-v1'
  expect(await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers, checkpoints }))
    .toMatchObject({ mode, writeMode: mode })
  return { root, session, path, store, expectedIncarnation }
}

const append = (store: Store, item: AgentTimelineItem) =>
  store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })

const read = (store: Store, epoch: string, through: number, limit = 128, before: CapturedOrderPosition = []) =>
  store.readCapturedHistory(id, { epoch, throughSequence: through, order: { through, before }, limit })

it('reduces physical roots and append work while reopening every original cut', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const cuts = tools.map((_, i) => i + 1)
  async function measure(checkpoints: boolean) {
    const { root, path, store } = await fixture(onTestFinished, checkpoints)
    const initialBytes = await retainedFileBytes(root)
    probe.target(path)
    probe.reset()
    for (const item of tools) expect((await append(store, item)).changed).toBe(true)
    const write = probe.stats(), retainedBytes = await retainedFileBytes(root)
    const { roots, sequence, cost } = snapshot(path)
    expect(sequence).toEqual(cuts)
    for (const [index, entry] of roots.entries()) {
      if (!checkpoints || index % 16 === 0) expect(entry).toBeGreaterThan(0)
      else expect(-entry % 16).toBe(index % 16)
    }
    expect(cost.refs).toBeGreaterThan(0)
    probe.reset()
    const replay = await append(store, tools.at(-1)!)
    const repeated = probe.stats()
    expect(replay.changed).toBe(false)
    expect(repeated).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
    const reopened = new Store(path)
    probe.reset()
    for (const through of cuts) {
      const page = await read(reopened, replay.stream.epoch, through)
      expect(page.stream).toMatchObject({ sequence: through, epoch: replay.stream.epoch, gaps: [] })
      expect(page.more).toBe(false)
      expect(page.records.map(row => row.item)).toEqual(tools.slice(0, through).reverse())
      expect(page.records.map(row => row.firstSequence)).toEqual(cuts.slice(0, through).reverse())
    }
    const history = probe.stats()
    expect(history).toMatchObject({ failures: 0, writeBytes: 0 })
    expect(write.failures).toBe(0)
    expect(history.readBytes).toBeGreaterThan(0)
    expect(write.writeBytes).toBeGreaterThan(0)
    expect(snapshot(path).roots).toEqual(roots)
    expect(await retainedFileBytes(root)).toBe(retainedBytes)
    return { ...cost, cuts: roots.length, materialized: roots.filter(id => id > 0).length,
      initialBytes, retainedBytes, write, history, replayWriteBytes: repeated.writeBytes }
  }
  const reference = await measure(false), checkpoints = await measure(true)
  Object.assign(task.meta, { reference, checkpoints })
  expect(checkpoints.nodes).toBeLessThan(reference.nodes / 2)
  expect(checkpoints.treeBytes).toBeLessThan(reference.treeBytes)
  expect(checkpoints.retainedBytes).toBeLessThan(reference.retainedBytes)
  expect(checkpoints.write.writeBytes).toBeLessThan(reference.write.writeBytes)
  expect(checkpoints.write.readBytes).toBeLessThan(reference.write.readBytes)
  expect(checkpoints.history.readBytes).toBeLessThan(reference.history.readBytes * 1.2)
  expect(checkpoints.write.syncs).toBe(reference.write.syncs)
})

function alter(path: string, sql: string) {
  const db = new DatabaseSync(path)
  try { db.exec(sql) } finally { db.close() }
}

it('preserves late input lanes, frozen page cursors and every cut through backup and rollback', async ({ onTestFinished }) => {
  const { store, session, root, path, expectedIncarnation } = await fixture(onTestFinished)
  const items: AgentTimelineItem[] = tools.slice(0, 20)
  const inputs = capturedStorageRecords(26).filter(item => item.kind === 'user_message')
  for (let i = 0; i < 10; i++) {
    const input = inputs[25 - i]!
    items.push({ ...input, inputOrigin: { queueId: 'original', incarnation: 'journal', sequence: 26 - i },
      inputRef: { kind: 'prompt', agentSessionId: id, expectedRun: session.run, submissionId: input.id },
      inputSubmission: { status: 'waiting', observation: 'owned' } }, tools[20 + i]!)
  }
  // Clocks agree with each lane's original ordering, independent of arrival.
  const expected = (through: number) => items.slice(0, through).sort((a, b) => b.createdAt - a.createdAt)
  for (const item of items.slice(0, 31)) expect((await append(store, item)).changed).toBe(true)
  const epoch = (await store.readCapturedHistory(id, { limit: 1 })).stream.epoch
  const first = await read(store, epoch, 31, 3)
  expect(first.records.map(row => row.item)).toEqual(expected(31).slice(0, 3))
  expect(first.nextOrderBefore?.length).toBeGreaterThan(0)
  for (const item of items.slice(31)) expect((await append(store, item)).changed).toBe(true)
  const mixed = snapshot(path)
  expect(mixed.roots[30]).toBeLessThan(0)
  expect(mixed.roots[39]).toBeLessThan(0)
  expect(mixed.cost.refs).toBeGreaterThan(0)
  async function verify(file: string, portable: boolean) {
    const current = snapshot(file)
    expect(current.incarnation).toBe(expectedIncarnation)
    expect(current.sequence).toEqual(mixed.sequence)
    if (portable) {
      expect(current.app).toBe(0x414d5353)
      expect(current.roots.every(entry => entry > 0)).toBe(true)
      expect(current.cost.refs).toBe(0)
    }
    const reader = new Store(file)
    for (let through = 1; through <= items.length; through++) {
      const page = await read(reader, epoch, through)
      expect(page.stream).toMatchObject({ epoch, sequence: through, gaps: [] })
      expect(page.records.map(row => row.item)).toEqual(expected(through))
    }
    let before = first.nextOrderBefore!
    for (let offset = 3; offset < 31; offset += 3) {
      const page = await read(reader, epoch, 31, 3, before)
      expect(page.records.map(row => row.item)).toEqual(expected(31).slice(offset, offset + 3))
      expect(page.more).toBe(offset + 3 < 31)
      if (page.more) before = page.nextOrderBefore!
      else expect(page.nextOrderBefore).toBeNull()
    }
  }
  await verify(path, false)
  const capture = await store.captureRecovery(join(root, 'private'))
  expect(capture.gaps).toEqual([])
  expect(capture.revision).toBe(expectedIncarnation)
  const database = capture.members.find(member => member.kind === 'session-database')!
  expect(database.target).toBe(path)
  await verify(database.file, true)
  expect(snapshot(path)).toEqual(mixed)
  await expect(store.reconcileCapturedOrderFormat({ readers: downgrade, expectedIncarnation }))
    .resolves.toMatchObject({ mode: 'inline', writeMode: 'inline' })
  await verify(path, true)
})

it('materializes a revised member, a missing projection and an unadmitted writer without changing old cuts', async ({ onTestFinished }) => {
  const { store, path } = await fixture(onTestFinished)
  for (const item of tools.slice(0, 9)) await append(store, item)
  expect(snapshot(path).roots[8]).toBeLessThan(0)
  const original = tools[4]!
  const revision = await store.applyTimelineMutation({ type: 'update', agentSessionId: id, itemId: original.id,
    toolOutput: 'revised output', updatedAt: original.updatedAt + 1 })
  const epoch = revision.stream.epoch
  expect(revision.position).toMatchObject({ firstSequence: 5, sequence: 10 })
  expect(snapshot(path).roots.slice(8).every(entry => entry > 0)).toBe(true)
  for (const item of tools.slice(9, 11)) await append(store, item)
  expect(snapshot(path).roots.slice(10).map(entry => -entry % 16)).toEqual([1, 2])
  // The original commit is present but its optional projection was lost.
  alter(path, `DELETE FROM captured_order_roots WHERE through_sequence=12;
    DELETE FROM captured_order_witnesses WHERE sequence=12;
    UPDATE captured_order_cuts SET indexed_through=11`)
  expect((await append(store, tools[10]!)).changed).toBe(false)
  const caughtUp = snapshot(path)
  expect(caughtUp.roots).toHaveLength(12)
  expect(caughtUp.roots.slice(10).every(entry => entry > 0)).toBe(true)
  await append(store, tools[11]!)
  expect(snapshot(path).roots[12]).toBeLessThan(0)
  const reopened = new Store(path)
  const pending = await read(reopened, epoch, 13)
  // Sequence 10 revised item 5. It never became a new ordering member.
  expect(pending.records.map(row => row.firstSequence)).toEqual([13, 12, 11, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  expect(pending.records.find(row => row.firstSequence === 5)).toMatchObject({
    sequence: 10, item: { id: original.id, toolOutput: 'revised output' }
  })
  for (const item of tools.slice(12, 14)) await append(reopened, item)
  const live = snapshot(path)
  expect(live.roots).toHaveLength(15)
  expect(live.roots.slice(12).every(entry => entry > 0)).toBe(true)
  expect(live.roots[7]).toBeLessThan(0)
  expect(await read(new Store(path), epoch, 13)).toEqual(pending)
  const retired = await read(reopened, epoch, 8)
  expect(retired.records.map(row => row.firstSequence)).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
  expect(retired.records[3]).toMatchObject({ item: null, sequence: 5, recordId: original.id })
  expect(retired.stream.gaps).toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }))
})

it('withholds a cut on missing or mismatched evidence and keeps independent reads and the rollback retry', async ({ onTestFinished }) => {
  const { path, store, root, expectedIncarnation } = await fixture(onTestFinished)
  for (const item of tools.slice(0, 18)) await append(store, item)
  const epoch = (await store.readCapturedHistory(id, { limit: 1 })).stream.epoch
  const current = snapshot(path)
  const reader = new Store(path)
  const frozen = await read(reader, epoch, 15)
  alter(path, 'UPDATE captured_order_roots SET root_id=-4 WHERE through_sequence=15')
  await expect(read(reader, epoch, 15)).rejects.toMatchObject(unavailable)
  alter(path, `UPDATE captured_order_roots SET root_id=${current.roots[14]} WHERE through_sequence=15;
    UPDATE captured_order_witnesses SET lane='bogus' WHERE sequence=5`)
  await expect(read(reader, epoch, 15)).rejects.toMatchObject(unavailable)
  alter(path, "UPDATE captured_order_witnesses SET lane='',revision='wrong' WHERE sequence=5")
  await expect(read(reader, epoch, 15)).rejects.toMatchObject(unavailable)
  alter(path, 'DELETE FROM captured_order_witnesses WHERE sequence=5')
  await expect(read(reader, epoch, 15)).rejects.toMatchObject(unavailable)
  expect((await read(reader, epoch, 4)).records.map(row => row.item)).toEqual(tools.slice(0, 4).reverse())
  expect((await read(reader, epoch, 17)).records.map(row => row.item)).toEqual(tools.slice(0, 17).reverse())
  expect((await reader.readCapturedHistory(id, { recordId: tools[4]!.id })).records[0]!.item).toEqual(tools[4])
  await expect(reader.captureRecovery(join(root, 'damaged'))).rejects.toThrow(/checkpoint/)
  const request = { expectedIncarnation, readers: downgrade }
  await expect(store.reconcileCapturedOrderFormat(request)).rejects.toThrow(/checkpoint/)
  expect(snapshot(path)).toEqual(current)
  alter(path, `INSERT INTO captured_order_witnesses
    SELECT session_id,epoch,sequence,record_id,revision,'',sequence,${tools[4]!.createdAt}
    FROM captured_record_versions WHERE sequence=5`)
  expect(await read(reader, epoch, 15)).toEqual(frozen)
  await expect(store.reconcileCapturedOrderFormat(request)).resolves.toMatchObject({ mode: 'inline' })
  expect(snapshot(path).roots.every(entry => entry > 0)).toBe(true)
  expect(await read(new Store(path), epoch, 15)).toEqual(frozen)
})

it('rejects an inline header hiding deferred roots even when no ID uses a short reference', async ({ onTestFinished }) => {
  const { path, store, root, expectedIncarnation } = await fixture(onTestFinished)
  for (const item of tools.slice(0, 8)) await append(store, item)
  const current = snapshot(path)
  expect(current.cost.refs).toBe(0)
  expect(current.roots[7]).toBeLessThan(0)
  alter(path, 'ALTER TABLE identity DROP COLUMN order_activation; PRAGMA application_id=0x414d5353')
  await expect(store.captureRecovery(join(root, 'invalid'))).rejects.toThrow(/order|checkpoint/i)
  await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: downgrade })).rejects.toThrow(/order|checkpoint/i)
  expect(snapshot(path).roots).toEqual(current.roots)
})

it.for(['directory', 'nodes'])('keeps a neighboring Session recoverable during interrupted cleanup of %s', async (part, { onTestFinished }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-cleanup-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new Store(path)
  const session = capturedStorageSession(root), neighbor = capturedStorageSession(root, 'neighbor')
  await store.compareAndSwap(null, session)
  await store.compareAndSwap(null, neighbor)
  // Short IDs isolate deferred roots. The other fixture needs enough path
  // copies to cross the node deletion boundary with one-hop references.
  const checkpoints = part === 'directory'
  const items = checkpoints ? capturedStorageRecords(129).filter(item => item.kind === 'tool_call')
    .map((item, i) => ({ ...item, id: 't' + i })) : tools.slice(0, 64)
  for (const item of items.slice(0, 2)) await append(store, item)
  const expectedIncarnation = inspect(path, db => String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation))
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers, checkpoints })
  for (const item of items.slice(2)) await append(store, item)
  const original = snapshot(path)
  expect(original.roots).toHaveLength(items.length)
  if (checkpoints) {
    expect(original.roots.at(-1)).toBeLessThan(0)
    expect(original.cost.refs).toBe(0)
  } else {
    expect(original.cost.nodes).toBeGreaterThan(128)
    expect(original.cost.refs).toBeGreaterThan(0)
  }
  const otherId = neighbor.agentSessionId
  const peer = tools.slice(0, 19).map(item => ({ ...item, agentSessionId: otherId }))
  for (const item of peer) await store.applyTimelineMutation({ type: 'append', agentSessionId: otherId, item })
  const epoch = (await store.readCapturedHistory(otherId, { limit: 1 })).stream.epoch
  const verify = async (file: string) => {
    const reader = new Store(file)
    for (const through of [3, peer.length]) {
      const page = await reader.readCapturedHistory(otherId, { epoch, throughSequence: through, order: { through, before: [] } })
      expect(page.stream).toMatchObject({ epoch, sequence: through, gaps: [] })
      expect(page.records.map(row => row.item)).toEqual(peer.slice(0, through).reverse())
    }
  }
  const stop = { kind: 'stop' as const, reservationId: 'stop-original', ownerId: 'fixture', ownerPid: process.pid,
    agentSessionId: id, expectedRun: session.run, operationId: 'stop-original', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'isolated', operationKey: 'fixture', runId: session.run.runId } }
  await store.reserveLifecycle(stop)
  const retired = (await store.commitLifecycle(stop, null))!
  let pending = (await store.deleteRecord(retired, 'delete-original')).retirement
  const remaining = () => inspect(path, db => ({
    roots: db.prepare('SELECT through_sequence FROM captured_order_roots WHERE session_id=? ORDER BY through_sequence')
      .all(id).map(row => row.through_sequence),
    nodes: db.prepare('SELECT node_id FROM captured_order_tree_nodes WHERE session_id=? ORDER BY node_id')
      .all(id).map(row => row.node_id),
    facts: ['captured_record_versions', 'captured_record_heads', 'captured_order_witnesses']
      .map(table => db.prepare(`SELECT count(*) AS count FROM ${table} WHERE session_id=?`).get(id)!.count)
  }))
  const before = remaining()
  pending = await store.cleanRecord(pending)
  if (!checkpoints) pending = await store.cleanRecord(pending)
  const cancel = new Error('cancel between committed batches')
  await expect(store.cleanRecord(pending, AbortSignal.abort(cancel))).rejects.toBe(cancel)
  const reopened = new Store(path)
  const point = await reopened.captureRecovery(join(root, 'snapshot'))
  expect(point.gaps).toEqual([])
  expect(point.revision).toBe(expectedIncarnation)
  const copy = point.members.find(member => member.kind === 'session-database')!
  expect(copy.target).toBe(path)
  await verify(copy.file)
  expect(remaining()).toEqual({
    roots: before.roots.slice(0, -128), nodes: checkpoints ? before.nodes : before.nodes.slice(0, -128),
    facts: [items.length, items.length, items.length]
  })
  await expect(reopened.reconcileCapturedOrderFormat({ expectedIncarnation, readers: downgrade }))
    .resolves.toMatchObject({ mode: 'inline' })
  await verify(path)
  const resumed = new Store(path)
  pending = await resumed.confirmRecordDeletion(pending)
  for (let i = 0; i < 24 && pending.recordDeletion!.phase === 'pending'; i++) pending = await resumed.cleanRecord(pending)
  expect(pending.recordDeletion!.phase).toBe('complete')
  expect(remaining()).toEqual({ roots: [], nodes: [], facts: [0, 0, 0] })
  await verify(path)
})
