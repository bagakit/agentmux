import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { syncSessionDatabase } from '../src/agent-session-database.js'
import { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import { promptNativeResult } from '../src/prompt-native-result.js'
import type { AgentMuxStoredAgentSession, AgentNativePromptInputPlan } from '../src/types.js'

const io = vi.hoisted(() => ({
  database: '', opened: 0, file: 0, directory: 0, active: 0, peak: 0, overlaps: 0,
  pressure: '', afterSync: undefined as undefined | (() => void), beforeSync: undefined as undefined | ((target: 'file' | 'directory') => Promise<void>)
}))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: async (path: string, flags: string, mode?: number) => {
    const target = path === io.database ? 'file' : path === dirname(io.database) ? 'directory' : undefined
    if (!io.database || !target || flags !== 'r') return actual.open(path, flags, mode)
    if (target === 'directory' && io.opened && io.pressure) throw Object.assign(Error('One free descriptor'), { code: io.pressure })
    const handle = await actual.open(path, flags, mode)
    const sync = handle.sync.bind(handle), close = handle.close.bind(handle)
    io.opened++
    handle.close = async () => { await close(); io.opened-- }
    handle.sync = async () => {
      io[target]++
      if (++io.active === 2) io.overlaps++
      io.peak = Math.max(io.peak, io.active)
      try { await io.beforeSync?.(target); await sync() } finally { io.active--; io.afterSync?.() }
    }
    return handle
  } }
})

const roots: string[] = []
afterEach(async () => {
  Object.assign(io, { database: '', opened: 0, file: 0, directory: 0, active: 0, peak: 0, overlaps: 0, pressure: '', afterSync: undefined, beforeSync: undefined })
  vi.restoreAllMocks()
  const results = await Promise.allSettled(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Private Store cleanup failed')
})

function database<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try { return read(db) } finally { db.close() }
}
function writes(path: string) {
  return database(path, db => db.prepare('SELECT kind,event FROM admission_write_audit ORDER BY rowid').all())
}
function resetWrites(path: string) { database(path, db => db.exec('DELETE FROM admission_write_audit')) }
function recordCost(name: string, rows: ReturnType<typeof writes>): void {
  const directory = process.env.AGENTMUX_SESSION_ADMISSION_PROOF_DIR
  if (directory) appendFileSync(join(directory, 'cost.jsonl'), JSON.stringify({ name, rows }) + '\n')
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'am-admission-cost-')); roots.push(root)
  const path = join(root, 'sessions.json'), store = new AgentMuxFileAgentSessionStore(path)
  const initial: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original', providerId: 'fixture', executorId: 'fixture',
    hostId: 'local', workspacePath: root, run: { runId: 'original-run' }, retiredRuns: [],
    hookBindingId: 'original-hook', hookToken: 'private-token', createdAt: 100, updatedAt: 100 }
  await store.compareAndSwap(null, initial)
  // These triggers observe real SQL execution on this disposable fixture only.
  // Close the observer connection before the Store acquires its own transaction.
  database(path, db => db.exec(`
    CREATE TABLE admission_write_audit (kind TEXT, event TEXT);
    CREATE TRIGGER admission_insert AFTER INSERT ON prompt_admissions
      BEGIN INSERT INTO admission_write_audit VALUES ('admission','insert'); END;
    CREATE TRIGGER admission_update AFTER UPDATE ON prompt_admissions
      BEGIN INSERT INTO admission_write_audit VALUES ('admission','update'); END;
    CREATE TRIGGER metadata_update AFTER UPDATE ON sessions
      BEGIN INSERT INTO admission_write_audit VALUES ('metadata','update'); END;
  `))
  const registry = new AgentMuxAgentSessionRegistry(store); await registry.load('local')
  const admit = async (submissionId: string, prompt = 'Body ' + submissionId) => {
    const plan: AgentNativePromptInputPlan = { kind: 'native-rpc', operation: 'start-or-steer', protocolId: 'original-protocol',
      sourceId: 'original-source', actorId: 'original-actor', threadId: 'original-thread' }
    await registry.update(initial.agentSessionId, initial.run, current => ({ ...current, updatedAt: current.updatedAt + 1,
      promptCompletionAdmission: { transport: 'native', submissionId, operationId: submissionId,
        acknowledged: false, notApplied: false, native: { plan, outcome: 'claimed' },
        intent: { run: initial.run, ownerInstanceId: 'original-runtime', prompt, plan,
          execution: 'immediate', message: { userContent: prompt, authorHuman: true } } } }))
    const saved = await store.readPromptAdmission(initial.agentSessionId, initial.run, submissionId)
    expect(saved?.admission?.submissionId).toBe(submissionId)
    return saved!
  }
  return { path, store, registry, initial, admit, reopen: () => new AgentMuxFileAgentSessionStore(path) }
}

it.for([0, 8])('confirms claim and receipt with %i queued Session writes under the same Store lock', async (queued, { task }) => {
  const f = await fixture()
  const others = Array.from({ length: queued }, (_, i) => ({ ...f.initial, agentSessionId: 'other-' + i, run: { runId: 'run-' + i } }))
  for (const other of others) await f.store.compareAndSwap(null, other)
  io.database = f.path
  let transactionMs = 0, syncMs = 0, transactionStart = 0, syncStart = 0
  const commitEnds: number[] = [], syncEnds: number[] = []
  const exec = DatabaseSync.prototype.exec
  const commands = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
    if (sql === 'BEGIN IMMEDIATE') {
      expect(this.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('delete')
      expect(this.prepare('PRAGMA synchronous').get()?.synchronous).toBe(3)
      transactionStart = performance.now()
    }
    exec.call(this, sql)
    if (sql === 'COMMIT' && transactionStart) {
      const end = performance.now()
      transactionMs += end - transactionStart
      transactionStart = 0
      commitEnds.push(end)
    }
  })
  io.beforeSync = async () => {
    // Both confirmations start after SQLite has already retired its journal.
    expect(commitEnds.length).toBe(syncEnds.length + 1)
    expect(existsSync(f.path + '-journal')).toBe(false)
    if (io.active === 1) syncStart = performance.now()
  }
  io.afterSync = () => {
    if (!io.active) {
      const end = performance.now()
      syncMs += end - syncStart
      syncEnds.push(end)
    }
  }
  const started = performance.now()
  const background = others.map(other => f.store.compareAndSwapMetadata(other, { ...other, updatedAt: 500 }))
  const [claim] = await Promise.all([f.admit('A'), ...background] as const)
  const claimMs = performance.now() - started
  const next = structuredClone(claim)
  next.admission!.native = { ...next.admission!.native!, outcome: 'admitted', turnId: 'turn-A' }
  next.admission!.acknowledged = true
  const receiptStarted = performance.now()
  await f.store.settlePromptAdmission(claim, next)
  const receiptMs = performance.now() - receiptStarted
  commands.mockRestore()
  expect(commitEnds).toHaveLength(queued + 2)
  expect(syncEnds).toHaveLength(queued + 2)
  const queueMs = queued ? syncEnds[queued - 1]! - started : 0
  expect(io).toMatchObject({ file: queued + 2, directory: queued + 2, overlaps: queued + 2, peak: 2, opened: 0 })
  const reopened = f.reopen()
  expect(await reopened.readPromptAdmission('original', f.initial.run, 'A')).toEqual(next)
  for (const other of others) expect(await reopened.readMetadata(other.agentSessionId)).toEqual({ ...other, updatedAt: 500 })
  Object.assign(task.meta, { benchmark: { ['queued-' + queued]: {
    claimMs, receiptMs, queueMs, transactionMs, syncMs, fileSyncs: io.file, directorySyncs: io.directory, overlaps: io.overlaps
  } } })
})

it('confirms a dispatch and idempotent mailbox recording without losing the original dispatch owner', async ({ task }) => {
  const root = await mkdtemp(join(tmpdir(), 'am-prompt-journal-')); roots.push(root)
  const queue = new DurableAgentMuxMessageQueue(join(root, 'messages.ndjson'))
  const expectedRun = { runId: 'original-run' }
  const key = { kind: 'prompt' as const, agentSessionId: 'original', expectedRun, submissionId: 'A' }
  const original = (await queue.savePromptInput({ key, execution: 'immediate',
    admissionIntent: { kind: 'manual-actor', expectedRun }, environment: { providerId: 'fixture', executorId: 'local' },
    source: { kind: 'prompt', prompt: 'original', authorHuman: true, recoveryAuthorization: 'local-human' } }))!
  io.database = queue.path
  const started = performance.now()
  const gate = await queue.authorizeInputDispatch(original.control.ref)
  expect(gate?.gateId).toBeTruthy()
  const dispatchMs = performance.now() - started
  const accepted = performance.now()
  const transactions = vi.spyOn(DatabaseSync.prototype, 'exec')
  await queue.recordInputSubmission(key, 100, true)
  const writes = transactions.mock.calls.filter(([sql]) => /BEGIN IMMEDIATE/i.test(sql)).length
  transactions.mockRestore()
  expect(writes).toBe(0)
  const recordingMs = performance.now() - accepted
  expect(io).toMatchObject({ file: 2, directory: 2, overlaps: 2, opened: 0 })
  const reopened = new DurableAgentMuxMessageQueue(queue.path)
  const retained = await reopened.inspectInput({ key })
  expect(retained?.sequence).toBe(original.sequence)
  expect(retained?.control).toMatchObject({ state: 'dispatch-authorized', ...gate })
  Object.assign(task.meta, { benchmark: { journal: { dispatchMs, recordingMs, writes, fileSyncs: io.file, directorySyncs: io.directory, overlaps: io.overlaps } } })
})

it('checks missing dispatch records again in the writer before publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'am-receipt-miss-')); roots.push(root)
  const queue = new DurableAgentMuxMessageQueue(join(root, 'messages.ndjson'))
  const key = { kind: 'prompt' as const, agentSessionId: 'original', expectedRun: { runId: 'original-run' }, submissionId: 'A' }
  const second = { ...key, submissionId: 'B' }
  await queue.recordInputSubmission(key, 100, true)
  await queue.recordInputSubmission(second, 101, true)
  const reopened = new DurableAgentMuxMessageQueue(queue.path)
  expect((await reopened.readConversationInputOrigin(key))?.sequence).toBe(1)
  expect((await reopened.readConversationInputOrigin(second))?.sequence).toBe(2)
})

it('confirms retained input even after a lost directory ACK and rejects an identity collision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'am-receipt-confirm-')); roots.push(root)
  const queue = new DurableAgentMuxMessageQueue(join(root, 'messages.ndjson'))
  const key = { kind: 'prompt' as const, agentSessionId: 'original', expectedRun: { runId: 'original-run' }, submissionId: 'A' }
  await queue.recordInputSubmission(key, 100)
  const before = await queue.readConversationInputOrigin(key)
  expect(before?.sequence).toBeGreaterThan(0)
  io.database = queue.path
  io.beforeSync = async target => { if (target === 'directory') throw Object.assign(Error('lost ACK'), { code: 'EIO' }) }
  await expect(queue.recordInputSubmission(key, 101, true)).rejects.toMatchObject({ storageFailure: { stage: 'finalize' } })
  io.beforeSync = undefined
  await queue.recordInputSubmission(key, 102, true)
  expect(io).toMatchObject({ file: 2, directory: 2, opened: 0 })
  await expect(queue.recordInputSubmission({ kind: 'message', agentSessionId: key.agentSessionId,
    expectedRun: key.expectedRun, messageId: key.submissionId }, 103, true)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(await new DurableAgentMuxMessageQueue(queue.path).readConversationInputOrigin(key)).toEqual(before)
})

it.each(['EMFILE', 'ENFILE'])('keeps publication and single-descriptor confirmation ordered under %s', async pressure => {
  const f = await fixture()
  io.database = f.path
  const order: string[] = []
  io.beforeSync = async target => { order.push(target) }
  await syncSessionDatabase(f.path)
  expect(order).toEqual(['file', 'directory'])
  expect(io).toMatchObject({ file: 1, directory: 1, peak: 1, opened: 0 })
  io.pressure = pressure
  const claim = await f.admit('A')
  expect(io).toMatchObject({ file: 2, directory: 2, peak: 1, opened: 0 })
  expect(order.slice(2)).toEqual(['file', 'directory'])
  expect(await f.reopen().readPromptAdmission('original', f.initial.run, 'A')).toEqual(claim)
})

it.each(['file', 'directory'])('holds the writer lease after a %s sync failure until the other handle closes', async failed => {
  const f = await fixture(), claim = await f.admit('A'), next = structuredClone(claim)
  next.admission!.native!.outcome = 'unknown'
  const hold = Promise.withResolvers<void>()
  io.database = f.path
  io.beforeSync = async target => {
    if (target === failed) throw Object.assign(Error('Lost sync ACK'), { code: 'EIO' })
    await hold.promise
  }
  let finished = false
  const pending = f.store.settlePromptAdmission(claim, next).then(() => null, error => error).finally(() => { finished = true })
  try {
    await vi.waitFor(() => expect(io).toMatchObject({ active: 1, file: 1, directory: 1, opened: 1 }), { timeout: 1500 })
    const contender = await open(f.path + '.lock', 'a+')
    try { expect(createRequire(import.meta.url)('fs-native-extensions').tryLock(contender.fd)).toBe(false) }
    finally { await contender.close() }
    expect(finished).toBe(false)
  } finally { hold.resolve(); await pending }
  expect(await pending).toMatchObject({ code: 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' })
  expect(io.opened).toBe(0)
  io.beforeSync = undefined
  const reopened = f.reopen()
  expect(await reopened.readPromptAdmission('original', f.initial.run, 'A')).toEqual(next)
  await reopened.settlePromptAdmission(next, next)
  expect(io).toMatchObject({ file: 2, directory: 2, opened: 0 })
})

function observeRowReads(source: RegExp) {
  // Count rows actually returned by SQLite. VFS reads alone can hide repeated
  // materialization of the same page inside one transaction.
  const reads: number[] = []
  const record = (row?: Record<string, SQLOutputValue>) => {
    if (typeof row?.json === 'string') reads.push(Buffer.byteLength(row.json))
  }
  const prepare = DatabaseSync.prototype.prepare
  const statements = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql)
    if (source.test(sql)) {
      const get = statement.get.bind(statement), all = statement.all.bind(statement)
      statement.get = (...args) => { const row = get(...args as SQLInputValue[]); record(row); return row }
      statement.all = (...args) => { const rows = all(...args as SQLInputValue[]); rows.forEach(record); return rows }
    }
    return statement
  })
  return { reads, statements }
}

it.for([16, 262144])('reads a %i-byte prompt only once while settling its current and original records', async (bytes, { task }) => {
  const f = await fixture(), claim = await f.admit('A', 'a'.repeat(bytes))
  const next = structuredClone(claim)
  next.admission!.native = { ...next.admission!.native!, outcome: 'admitted', turnId: 'turn-A' }
  next.admission!.acknowledged = true
  const storedBytes = database(f.path, db => db.prepare('SELECT length(CAST(json AS BLOB)) AS bytes FROM prompt_admissions').get()!.bytes)
  resetWrites(f.path)
  const { reads, statements } = observeRowReads(/\bFROM\s+prompt_admissions\b/i)
  const started = performance.now()
  await f.store.settlePromptAdmission(claim, next)
  const receiptMs = performance.now() - started
  statements.mockRestore()
  expect(reads).toEqual([storedBytes])
  expect(writes(f.path)).toEqual([{ kind: 'admission', event: 'update' }, { kind: 'metadata', event: 'update' }])
  const reopened = f.reopen()
  expect(await reopened.readPromptAdmission('original', f.initial.run, 'A')).toEqual(next)
  expect((await reopened.readMetadata('original'))?.promptCompletionAdmission).toEqual(next.admission)
  await expect(reopened.settlePromptAdmission(claim, next)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  Object.assign(task.meta, { benchmark: { ['body-' + bytes]: { receiptMs, rows: reads.length, readBytes: reads[0] } } })
})

it.each([[1, 1], [256, 1], [256, 32]])('one Registry state change reads its original row once (%i prior turns, %i other Sessions)', async (turns, others) => {
  const f = await fixture(), { agentSessionId: id, run, providerId } = f.initial
  const nativeHandle = { kind: 'provider' as const, providerId, sessionId: 'original-native' }
  await f.registry.update(id, run, current => ({ ...current, nativeHandle,
    nativeTurnEnds: { run, providerId, nativeHandle, turns: Object.fromEntries(Array.from({ length: turns },
      (_, i) => ['turn-' + i, { observedAt: i + 1, recordId: 'prior-' + i }])) } }))
  const input = await f.admit('original-input')
  for (let i = 0; i < others; i++) await f.store.compareAndSwap(null, {
    ...f.initial, agentSessionId: 'other-' + i, run: { runId: 'other-run-' + i }, hookToken: 'x'.repeat(512)
  })
  const before = f.registry.get(id)
  resetWrites(f.path)
  database(f.path, db => db.exec(`
    CREATE TABLE state_cost (session_id TEXT, prior_bytes INTEGER, next_bytes INTEGER);
    CREATE TRIGGER state_cost_update AFTER UPDATE ON sessions BEGIN
      INSERT INTO state_cost VALUES (NEW.id, length(CAST(OLD.json AS BLOB)), length(CAST(NEW.json AS BLOB)));
    END;
  `))
  const { reads, statements } = observeRowReads(/\bFROM\s+sessions\b/i)
  const commands = vi.spyOn(DatabaseSync.prototype, 'exec')
  const saved = await f.registry.update(id, run, current => ({ ...current, updatedAt: 300,
    semanticStatus: { state: 'working', source: 'native-transcript', observedAt: 300, nativeTurnId: 'next' } }))
  const commits = commands.mock.calls.filter(([sql]) => sql === 'COMMIT').length
  commands.mockRestore(); statements.mockRestore()
  const changed = database(f.path, db => db.prepare('SELECT * FROM state_cost').all())
  console.log('SESSION_STATE_COST', JSON.stringify({ turns, others, reads, changed, commits }))
  expect(changed).toHaveLength(1)
  expect(changed[0]!.session_id).toBe(id)
  expect(changed[0]!.prior_bytes).toBeGreaterThan(0)
  expect(reads).toEqual([changed[0]!.prior_bytes])
  expect(changed[0]!.next_bytes).toBe(Buffer.byteLength(JSON.stringify(saved)))
  expect(writes(f.path)).toEqual([{ kind: 'metadata', event: 'update' }])
  expect(commits).toBe(1)
  const reopened = f.reopen()
  await expect(reopened.compareAndSwapMetadata(before, before)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(await reopened.readMetadata(id)).toEqual(saved)
  expect(Object.keys(saved.nativeTurnEnds!.turns)).toHaveLength(turns)
  expect(await reopened.readPromptAdmission(id, run, 'original-input')).toEqual(input)
})

it.each([1, 32])('reuses the original readiness without another row write with %i other Sessions', async others => {
  const f = await fixture(), { agentSessionId: id, run } = f.initial
  const input = await f.admit('original-input')
  for (let i = 0; i < others; i++) await f.store.compareAndSwap(null, {
    ...f.initial, agentSessionId: 'other-' + i, run: { runId: 'other-run-' + i }
  })
  const pending = { id: 'stop', source: 'native-stop' as const, run, observedAt: 120, outputCursorBytes: 71 }
  const before = await f.registry.update(id, run, current => ({ ...current, updatedAt: pending.observedAt, terminalPromptReadiness: pending }))
  const observe = (updatedAt: number) => f.store.compareAndSwapMetadata(before,
    { ...before, updatedAt, terminalPromptReadiness: { ...pending, readyThroughByte: 73 } },
    undefined, undefined, undefined, undefined, 'terminal-readiness')
  resetWrites(f.path)
  await observe(130)
  expect(writes(f.path)).toEqual([{ kind: 'metadata', event: 'update' }])
  resetWrites(f.path)
  await observe(140)
  expect(writes(f.path)).toEqual([])
  const reopened = f.reopen()
  expect(await reopened.readMetadata(id)).toMatchObject({ updatedAt: 130, terminalPromptReadiness: { ...pending, readyThroughByte: 73 } })
  expect(await reopened.readPromptAdmission(id, run, 'original-input')).toEqual(input)
})

it('does not rewrite equal admissions during a real Registry metadata update', async () => {
  const f = await fixture()
  const originalA = await f.admit('A'), originalB = await f.admit('B')
  // Positive control: the observer saw real new records before measuring zero writes.
  expect(writes(f.path).filter(row => row.kind === 'admission' && row.event === 'insert')).toHaveLength(2)
  resetWrites(f.path)
  const next = await f.registry.update(f.initial.agentSessionId, f.initial.run,
    current => ({ ...current, hookToken: 'changed-private-token', updatedAt: current.updatedAt + 1 }))
  const observed = writes(f.path); recordCost('registry-metadata', observed)
  expect(observed.filter(row => row.kind === 'metadata')).toHaveLength(1)
  expect(observed.filter(row => row.kind === 'admission'), 'Unchanged original admissions must execute zero SQL writes').toHaveLength(0)
  const reopened = f.reopen()
  expect(await reopened.readMetadata(f.initial.agentSessionId)).toEqual(next)
  expect(await reopened.readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(originalA)
  expect(await reopened.readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'B')).toEqual(originalB)
})

it.each([16, 32768])('retains the native source and settled result without rewriting a %i-byte input on a state change', async bytes => {
  const f = await fixture(), { agentSessionId, providerId, run } = f.initial
  const nativeHandle = { kind: 'provider' as const, providerId, sessionId: 'original-native' }
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'original-input' }
  const plan: AgentNativePromptInputPlan = { kind: 'native-rpc', operation: 'start-or-steer', protocolId: 'original-protocol',
    sourceId: nativeInputSourceId({ providerId, nativeSessionId: nativeHandle.sessionId }), actorId: 'original-actor',
    threadId: nativeHandle.sessionId, clientCorrelation: createNativeInputCorrelation(key) }
  const prompt = 'p'.repeat(bytes), turnId = 'original-turn'
  const current = await f.registry.update(agentSessionId, run, previous => ({ ...previous, nativeHandle,
    nativeTurnEnds: { run, providerId, nativeHandle, turns: { [turnId]: { observedAt: 120, recordId: 'original-end', endReason: 'completed', sequence: 1 } } },
    promptCompletionAdmission: { transport: 'native', submissionId: key.submissionId, inputKey: key, operationId: key.submissionId,
      acknowledged: true, native: { plan, outcome: 'admitted', turnId },
      intent: { run, ownerInstanceId: 'original-runtime', prompt, plan, execution: 'immediate', message: { userContent: prompt } } } }))
  const read = () => f.reopen().readPromptAdmission(agentSessionId, run, key.submissionId)
  const original = (await read())!
  expect(original.nativeSource).toEqual({ nativeHandle, actorId: plan.actorId })
  const settled = { ...original, nativeResult: promptNativeResult(original, current) }
  expect(settled.nativeResult).toMatchObject({ state: 'completed', nativeTurnId: turnId })
  await f.store.settlePromptAdmission(original, settled)
  expect(writes(f.path).filter(row => row.kind === 'admission').map(row => row.event)).toEqual(['insert', 'update'])
  expect(await read()).toEqual(settled)
  resetWrites(f.path)
  const changed = await f.registry.update(agentSessionId, run, previous => ({ ...previous, updatedAt: 300,
    semanticStatus: { state: 'working', source: 'native-transcript', observedAt: 300, nativeTurnId: 'next' } }))
  expect(await f.reopen().readMetadata(agentSessionId)).toEqual(changed)
  expect(await read()).toEqual(settled)
  expect(writes(f.path)).toEqual([{ kind: 'metadata', event: 'update' }])
})

it('persists exact unknown and final receipts while rejecting changed frozen claims', async () => {
  const f = await fixture(), claimed = await f.admit('A')
  const unknown = structuredClone(claimed)
  unknown.admission!.native!.outcome = 'unknown'
  resetWrites(f.path)
  await f.store.settlePromptAdmission(claimed, unknown)
  expect(writes(f.path).filter(row => row.kind === 'admission')).toHaveLength(1)
  expect(await f.reopen().readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(unknown)
  resetWrites(f.path)
  const commands = vi.spyOn(DatabaseSync.prototype, 'exec')
  await f.store.settlePromptAdmission(unknown, structuredClone(unknown))
  // Confirm the original transaction even when both stored rows are unchanged.
  expect(commands.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1)
  commands.mockRestore()
  expect(writes(f.path)).toEqual([])
  const final = structuredClone(unknown)
  final.admission!.native = { ...final.admission!.native!, outcome: 'admitted', turnId: 'original-turn' }
  final.admission!.acknowledged = true
  await f.store.settlePromptAdmission(unknown, final)
  expect(await f.reopen().readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(final)
  const changedFinal = structuredClone(final)
  changedFinal.admission!.native!.turnId = 'other-turn'
  await expect(f.store.settlePromptAdmission(final, changedFinal)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  const current = (await f.store.readMetadata(f.initial.agentSessionId))!, changed = structuredClone(current)
  changed.promptCompletionAdmission!.intent!.prompt = 'A different body'
  await expect(f.store.compareAndSwapMetadata(current, changed)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(await f.reopen().readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(final)
})

it('rejects a crossed Session row before settlement and keeps both original identities recoverable', async () => {
  const f = await fixture(), claim = await f.admit('A')
  const other = { ...f.initial, agentSessionId: 'other', run: { runId: 'other-run' } }
  await f.store.compareAndSwap(null, other)
  const original = f.registry.get(f.initial.agentSessionId)
  const replace = (value: AgentMuxStoredAgentSession) => database(f.path, db =>
    db.prepare('UPDATE sessions SET json=? WHERE id=?').run(JSON.stringify(value), f.initial.agentSessionId))
  // A torn row carries A's still-pending admission but B's otherwise valid binding.
  replace({ ...other, promptCompletionAdmission: claim.admission! })
  const rows = () => database(f.path, db => ({
    sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all(),
    admissions: db.prepare('SELECT * FROM prompt_admissions').all(),
    runs: db.prepare('SELECT * FROM run_bindings ORDER BY run_id').all()
  }))
  const before = rows(), next = structuredClone(claim)
  next.admission!.native!.outcome = 'unknown'
  await expect(f.store.settlePromptAdmission(claim, next)).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
  expect(rows()).toEqual(before)
  const reopened = f.reopen(), changed = { ...other, updatedAt: other.updatedAt + 1 }
  await reopened.compareAndSwapMetadata(other, changed)
  expect(await reopened.readMetadata(other.agentSessionId)).toEqual(changed)
  replace(original)
  await reopened.settlePromptAdmission(claim, next)
  expect(await f.reopen().readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(next)
  expect(await f.reopen().readMetadata(other.agentSessionId)).toEqual(changed)
})

it('preserves a missing original admission before replacement and keeps history after deletion', async () => {
  const f = await fixture(), originalA = await f.admit('A')
  // Model an original latest slot that has not yet been copied into its retained table.
  database(f.path, db => db.prepare('DELETE FROM prompt_admissions WHERE session_id=?').run(f.initial.agentSessionId))
  resetWrites(f.path)
  const originalB = await f.admit('B')
  expect(writes(f.path).filter(row => row.kind === 'admission' && row.event === 'insert')).toHaveLength(2)
  await f.registry.delete(f.initial.agentSessionId, f.initial.run)
  const reopened = f.reopen()
  expect(await reopened.readMetadata(f.initial.agentSessionId)).toBeNull()
  expect(await reopened.readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(originalA)
  expect(await reopened.readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'B')).toEqual(originalB)
})

it('uses deep equality when stored admission JSON property order differs', async () => {
  const f = await fixture(), original = await f.admit('A')
  database(f.path, db => {
    const row = db.prepare('SELECT json FROM prompt_admissions WHERE session_id=?').get(f.initial.agentSessionId)!
    const value = JSON.parse(String(row.json)) as Record<string, unknown>
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(value).reverse()))
    expect(reordered).not.toBe(String(row.json))
    db.prepare('UPDATE prompt_admissions SET json=? WHERE session_id=?').run(reordered, f.initial.agentSessionId)
  })
  resetWrites(f.path)
  await f.registry.update(f.initial.agentSessionId, f.initial.run, current => ({ ...current, updatedAt: current.updatedAt + 1 }))
  expect(writes(f.path).filter(row => row.kind === 'admission')).toHaveLength(0)
  expect(await f.reopen().readPromptAdmission(f.initial.agentSessionId, f.initial.run, 'A')).toEqual(original)
})
