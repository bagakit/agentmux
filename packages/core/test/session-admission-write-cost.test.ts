import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import { promptNativeResult } from '../src/prompt-native-result.js'
import type { AgentMuxStoredAgentSession, AgentNativePromptInputPlan } from '../src/types.js'

const roots: string[] = []
afterEach(async () => {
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
  const admit = async (submissionId: string) => {
    const plan: AgentNativePromptInputPlan = { kind: 'native-rpc', operation: 'start-or-steer', protocolId: 'original-protocol',
      sourceId: 'original-source', actorId: 'original-actor', threadId: 'original-thread' }
    await registry.update(initial.agentSessionId, initial.run, current => ({ ...current, updatedAt: current.updatedAt + 1,
      promptCompletionAdmission: { transport: 'native', submissionId, operationId: submissionId,
        acknowledged: false, notApplied: false, native: { plan, outcome: 'claimed' },
        intent: { run: initial.run, ownerInstanceId: 'original-runtime', prompt: 'Body ' + submissionId, plan,
          execution: 'immediate', message: { userContent: 'Body ' + submissionId, authorHuman: true } } } }))
    const saved = await store.readPromptAdmission(initial.agentSessionId, initial.run, submissionId)
    expect(saved?.admission?.submissionId).toBe(submissionId)
    return saved!
  }
  return { path, store, registry, initial, admit, reopen: () => new AgentMuxFileAgentSessionStore(path) }
}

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
  // Count rows actually returned by SQLite. VFS reads alone can hide repeated
  // materialization of the same page inside one transaction.
  const reads: number[] = []
  const record = (row?: Record<string, SQLOutputValue>) => {
    if (typeof row?.json === 'string') reads.push(Buffer.byteLength(row.json))
  }
  const prepare = DatabaseSync.prototype.prepare
  const statements = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql)
    if (/\bFROM\s+sessions\b/i.test(sql)) {
      const get = statement.get.bind(statement), all = statement.all.bind(statement)
      statement.get = (...args) => { const row = get(...args as SQLInputValue[]); record(row); return row }
      statement.all = (...args) => { const rows = all(...args as SQLInputValue[]); rows.forEach(record); return rows }
    }
    return statement
  })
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
