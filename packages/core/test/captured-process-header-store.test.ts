import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { commitCapturedMutation, readCapturedProcessHistory, readCapturedHistoryOpening } from '../src/captured-history.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'
import type { AgentTimelineItem } from '../src/types.js'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'captured-headers-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(path)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const db = new DatabaseSync(path)
  cleanup.push(() => db.close())
  const [message, step, state] = capturedStorageRecords(1, 64 * 1024, id) as [AgentTimelineItem, AgentTimelineItem, AgentTimelineItem]
  step.toolOutput = mixedToolOutput(step.id, 1536)
  const write = (item: AgentTimelineItem) => store.applyTimelineMutation({ type: 'upsert', agentSessionId: id, item })
  return { id, path, store, db, write, message, step, state, session }
}

/** Obtain actual SQL and bindings after execution through the FileStore's read connection. */
function traceOriginalReads() {
  const queries: string[] = []
  const prepare = DatabaseSync.prototype.prepare
  vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
    const stmt = prepare.call(this, sql)
    if (/^(?:SELECT|WITH)\b/.test(sql) && /FROM captured_(?:record|process)/.test(sql)) {
      for (const method of ['all', 'get'] as const) {
        const run = stmt[method].bind(stmt)
        Object.defineProperty(stmt, method, { value: (...args: []) => {
          const result = run(...args)
          queries.push(stmt.expandedSQL)
          return result
        } })
      }
    }
    return stmt
  })
  return queries
}

/** A new SQLite pager for each operation. The full read is a positive control for overflow pages. */
function cost(path: string, statements: string[]) {
  expect(statements.length).toBeGreaterThan(0)
  const report = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', path], {
    input: '.mode off\n.stats on\n' + statements.map(sql => sql + ';').join('\n'), encoding: 'utf8'
  })
  function total(label: string) {
    const values = [...report.matchAll(new RegExp('^' + label + ':\\s+(\\d+)', 'gm'))]
    expect(values).toHaveLength(statements.length)
    return values.reduce((sum, match) => sum + Number(match[1]), 0)
  }
  return { pageMisses: total('Page cache misses'), vmSteps: total('Virtual Machine Steps') }
}

it('opens and seeks eligible process versions without reading their overflow pages; later history cannot amplify a frozen physical cut', async () => {
  const f = await fixture()
  const first = await f.write(f.step)
  const selected = await f.write({ ...f.step, id: 'second-step' })
  const trace = traceOriginalReads()
  const open = await f.store[readCapturedHistoryOpening](f.id, 2, 'deferred')
  expect(open).toMatchObject({ page: { records: [{ recordId: 'second-step', processHeader: { fields: ['toolInput', 'toolOutput'] } }, { recordId: f.step.id }] } })
  const initial = cost(f.path, trace.splice(0))
  expect(initial.pageMisses).toBeLessThan(20)
  const read = { throughSequence: selected.stream.sequence, epoch: first.stream.epoch, limit: 2 }
  const originals = await f.store.readCapturedHistory(f.id, read)
  expect(originals.records).toEqual([
    { item: { ...f.step, id: 'second-step' }, firstSequence: 2, sequence: 2, revision: selected.position.revision },
    { item: f.step, firstSequence: 1, sequence: 1, revision: first.position.revision }
  ])
  const full = cost(f.path, trace.splice(0))
  expect(full.pageMisses).toBeGreaterThan(initial.pageMisses + 20)

  const recent = await f.store.loadTimeline(f.id, 'deferred')
  expect(recent.items).toMatchObject([{ kind: 'captured', item: { id: f.step.id } }, { kind: 'captured', item: { id: 'second-step' } }])
  const preview = cost(f.path, trace.splice(0))
  const timeline = await f.store.loadTimeline(f.id)
  expect(timeline.stream).toEqual(recent.stream)
  expect(timeline.items.map(item => item.toolOutput)).toEqual([f.step.toolOutput, f.step.toolOutput])
  const recentFull = cost(f.path, trace.splice(0))
  expect(preview.pageMisses).toBeLessThan(recentFull.pageMisses)

  f.db.exec('BEGIN')
  for (let i = 0; i < 800; i++) {
    commitCapturedMutation(f.db, { type: 'append', agentSessionId: f.id, item: { ...f.message, id: 'later-' + i, content: 'later' } })
  }
  f.db.exec('COMMIT')
  trace.length = 0
  const frozen = await f.store[readCapturedProcessHistory](f.id, read)
  expect(frozen.records.map(record => 'processHeader' in record && record.recordId)).toEqual(['second-step', f.step.id])
  const later = cost(f.path, trace.splice(0))
  expect(later.vmSteps).toBeLessThan(initial.vmSteps + 50)
  expect(later.pageMisses).toBeLessThan(initial.pageMisses + 8)
  console.info('Captured physical cut', JSON.stringify({ initial, full, preview, recentFull, after800: later }))
})

it('keeps the original and its summary when order maintenance rolls back, then catches up on replay', async () => {
  const f = await fixture()
  const first = await f.write(f.step)
  const cut = () => f.db.prepare('SELECT indexed_through FROM captured_order_cuts WHERE session_id=?').get(f.id)?.indexed_through
  f.db.exec("CREATE TRIGGER fail_order BEFORE UPDATE ON captured_order_cuts BEGIN SELECT RAISE(ROLLBACK,'order unavailable'); END")
  const item = { ...f.step, id: 'next' }
  const next = await f.write(item)
  expect(next.stream.sequence).toBe(first.stream.sequence + 1)
  expect(cut()).toBe(first.stream.sequence)
  expect(f.db.prepare('SELECT record_id FROM captured_process_headers WHERE session_id=? AND sequence=?').get(f.id, next.stream.sequence))
    .toEqual({ record_id: item.id })
  f.db.exec('DROP TRIGGER fail_order')
  expect(await f.write(item)).toMatchObject({ changed: false, stream: next.stream, position: next.position })
  expect(cut()).toBe(next.stream.sequence)
  expect((await f.store.readCapturedHistory(f.id, { recordId: item.id })).records[0]!.item).toEqual(item)
})

it('keeps mixed reads and older writers faithful to the exact original version, including retirement and damaged or missing projections', async () => {
  const f = await fixture()
  const original = await f.write(f.step)
  await f.write(f.message)
  await f.write(f.state)
  const mixed = await f.store[readCapturedProcessHistory](f.id, { afterSequence: 0 })
  expect(mixed.records).toMatchObject([
    { recordId: f.step.id, processHeader: { item: { kind: 'tool_call' } } },
    { item: { id: f.message.id, content: f.message.content } },
    { recordId: f.state.id, processHeader: { item: { kind: 'lifecycle' } } }
  ])
  const ref = { epoch: original.stream.epoch, throughSequence: original.stream.sequence, recordId: f.step.id, recordRevision: original.position.revision }
  const selected = () => f.store[readCapturedProcessHistory](f.id, ref)
  // Preserve the original header to model an older writer leaving stale derived rows.
  const stale = f.db.prepare('SELECT header_json,header_revision FROM captured_process_headers WHERE session_id=? AND sequence=1').get(f.id)!
  await f.write({ ...f.step, updatedAt: f.step.updatedAt + 1, toolOutput: 'later process result' })
  f.db.prepare('INSERT INTO captured_process_headers VALUES (?,?,?,?,?,?,?)')
    .run(f.id, original.stream.epoch, original.position.sequence, f.step.id, original.position.revision,
      stale.header_json!, stale.header_revision!)
  const retired = await selected()
  expect(retired.records).toEqual([{ item: null, recordId: f.step.id, firstSequence: 1, sequence: 1, revision: original.position.revision }])
  expect(retired.stream.gaps).toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }))
  // Legacy retirement still leaves a readable body gap with no replacement from the header.
  f.db.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND sequence=1").run(f.id)
  expect(await selected()).toEqual(retired)
  const state = () => f.store[readCapturedProcessHistory](f.id, { recordId: f.state.id })
  f.db.prepare("UPDATE captured_process_headers SET header_json='{}' WHERE session_id=? AND record_id=?").run(f.id, f.state.id)
  expect((await state()).records).toMatchObject([{ processHeader: { item: { id: f.state.id, activityState: f.state.activityState } } }])
  f.db.exec('DROP TABLE captured_process_headers')
  expect((await state()).records).toMatchObject([{ processHeader: { item: { id: f.state.id, activityState: f.state.activityState } } }])
  expect(f.db.prepare('SELECT record_id FROM captured_process_headers').all()).toEqual([{record_id: f.state.id}])
  const recent = await f.store.loadTimeline(f.id, 'deferred')
  expect(recent.items).toMatchObject([{ kind: 'captured', item: { id: f.step.id, updatedAt: f.step.updatedAt + 1 } },
    f.message, { kind: 'captured', item: { activityState: f.state.activityState } }])
  expect(f.db.prepare('SELECT sequence FROM captured_process_headers WHERE record_id=?').get(f.step.id))
    .toEqual({ sequence: recent.stream!.positions[0]!.sequence })
})

it('publishes headers only for committed originals and keeps a derived failure isolated', async () => {
  const f = await fixture()
  const original = await f.write(f.step)
  f.db.exec("CREATE TRIGGER fail_header BEFORE INSERT ON captured_process_headers BEGIN SELECT RAISE(ABORT,'derived write'); END")
  const changed = await f.write({ ...f.step, toolOutput: 'changed original', updatedAt: f.step.updatedAt + 1 })
  const frozen = await f.store[readCapturedProcessHistory](f.id, { throughSequence: original.stream.sequence })
  expect(frozen.records).toMatchObject([{ item: null, revision: original.position.revision }])
  const latest = await f.store[readCapturedProcessHistory](f.id, { throughSequence: changed.stream.sequence })
  expect(latest.records).toMatchObject([{ processHeader: { item: { id: f.step.id } }, revision: changed.position.revision }])
  f.db.exec('DROP TRIGGER fail_header; BEGIN')
  const pending = commitCapturedMutation(f.db, { type: 'append', agentSessionId: f.id, item: f.state })
  expect(f.db.prepare('SELECT 1 FROM captured_process_headers WHERE session_id=? AND sequence=?').get(f.id, pending.stream.sequence)).toBeUndefined()
  f.db.exec('ROLLBACK')
  const reopened = new AgentMuxFileAgentSessionStore(f.path)
  expect((await reopened[readCapturedProcessHistory](f.id, {})).records).toEqual(latest.records)
  expect(f.db.prepare('SELECT 1 FROM captured_process_headers WHERE session_id=? AND sequence=?').get(f.id, pending.stream.sequence)).toBeUndefined()
})


it('removes derived versions only with the confirmed deletion of their exact Session', async () => {
  const f = await fixture()
  await f.write(f.step)
  const neighbor = { ...f.session, agentSessionId: 'neighbor', run: { runId: 'neighbor-run' } }
  await f.store.compareAndSwap(null, neighbor)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: neighbor.agentSessionId,
    item: { ...f.step, agentSessionId: neighbor.agentSessionId } })
  const stop = { kind: 'stop' as const, reservationId: 'stop-original', ownerId: 'fixture', ownerPid: process.pid,
    agentSessionId: f.id, expectedRun: f.session.run, operationId: 'stop-original', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'isolated', operationKey: 'fixture', runId: f.session.run.runId } }
  await f.store.reserveLifecycle(stop)
  const retired = (await f.store.commitLifecycle(stop, null))!
  let record = (await f.store.deleteRecord(retired, 'delete-original')).retirement
  for (let i = 0; record.recordDeletion!.phase === 'pending' && i < 20; i++) record = await f.store.cleanRecord(record)
  expect(record.recordDeletion!.phase).toBe('complete')
  expect(f.db.prepare('SELECT session_id FROM captured_process_headers').all()).toEqual([{ session_id: neighbor.agentSessionId }])
  expect(f.db.prepare('SELECT session_id FROM captured_tool_frames').all()).toEqual([{ session_id: neighbor.agentSessionId }])
})

it('reads an ordinary page in one original statement with an index, without member headers, and on an old database', async () => {
  const f = await fixture()
  const process = await f.write(f.step)
  for (let i = 0; i < 12; i++) await f.write({ ...f.message, id: 'message-' + i, content: 'public content ' + i })
  const trace = traceOriginalReads()
  for (const hasTable of [true, false]) {
    if (!hasTable) f.db.exec('DROP TABLE captured_process_headers')
    const page = await f.store[readCapturedProcessHistory](f.id, { limit: 8 })
    expect(page.records.map(record => 'item' in record && record.item?.content))
      .toEqual([11, 10, 9, 8, 7, 6, 5, 4].map(i => 'public content ' + i))
    expect(trace.splice(0), 'one original statement per ordinary page').toHaveLength(1)
    const mixed = await f.store[readCapturedProcessHistory](f.id, { afterSequence: 0, limit: 8 })
    expect(mixed.records[0]).toMatchObject(hasTable ? { processHeader: { item: { id: f.step.id } } }
      : { recordId: f.step.id, bodyBytes: expect.any(Number) })
    expect(mixed.records).toHaveLength(8)
    expect(trace.splice(0), 'one original statement per mixed page').toHaveLength(1)
    const exact = await f.store[readCapturedProcessHistory](f.id, { recordId: f.step.id, recordRevision: process.position.revision })
    expect(exact.records[0]).toMatchObject({ revision: process.position.revision })
    expect(trace.splice(0), 'one original statement per exact read').toHaveLength(1)
  }
})
