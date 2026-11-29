import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { normalizeAgentSession } from '../src/agent-session-codec.js'
import { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { normalizeAgentContinuityOperation, normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentMuxPendingInteraction, AgentMuxStoredAgentSession } from '../src/types.js'

const sessionId = 'original-saved-session'
const run = { runId: 'original-run' }
const retiredRun = { runId: 'retired-run' }
const policy = normalizeAgentContinuityPolicy(undefined)
const now = 100

function paused(operationId: string): AgentMuxContinuityOperation {
  return {
    operationId, agentSessionId: sessionId, trigger: 'startup', previousRun: run,
    kind: 'pending', reason: 'idle-unknown', policy, admittedAt: now, observedAt: now,
    rechecks: 0, evidence: { kind: 'run-missing', observedAt: now },
    supervision: { phase: 'paused', attemptCount: 0, attemptLimit: 1, activeAttemptOperationId: operationId,
      reason: 'idle-unknown', observedAt: now }
  }
}

function seed(root: string): AgentMuxStoredAgentSession {
  const current = paused('current-paused-startup')
  return { kind: 'agent', agentSessionId: sessionId, providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: root, run, retiredRuns: [], createdAt: now, updatedAt: now,
    hookBindingId: 'original-hook-binding', hookToken: 'private-fixture-hook-token',
    continuity: current, continuityOperations: { [current.operationId]: current } }
}

function running(operationId: string, previousRun = retiredRun): AgentMuxContinuityOperation {
  return {
    operationId, agentSessionId: sessionId, trigger: 'startup', previousRun,
    kind: 'reattachable', reason: 'reattachable', policy, admittedAt: now, observedAt: now,
    rechecks: 0, evidence: { kind: 'run-running', observedAt: now }
  }
}

function seedInlineHistory(path: string, initial: AgentMuxStoredAgentSession, count: number, history: 'paused' | 'retired' = 'paused') {
  const observation = history === 'paused' ? paused : running
  const oldOperations = Object.fromEntries(Array.from({ length: count }, (_, index) => {
    const old = observation(`original-observation-${index}`)
    return [old.operationId, old]
  }))
  // Even at zero attempts, a pause with a scheduled next observation is not cold.
  const scheduled = { ...paused('scheduled-wait'), nextActionAt: now + 10 }
  const executor = { source: 'creation', providerId: 'codex', executorId: 'codex' }
  const executors = Object.fromEntries(Object.keys(oldOperations).map(id => [id, executor]))
  const embedded = { ...initial, continuityOperations: { ...oldOperations, [scheduled.operationId]: scheduled, ...initial.continuityOperations },
    continuityExecutors: { ...executors, [scheduled.operationId]: executor } }
  const db = new DatabaseSync(path)
  try {
    if (history === 'paused') db.exec('DROP TABLE startup_observation_history')
    db.prepare('UPDATE sessions SET json=? WHERE id=?').run(JSON.stringify(embedded), sessionId)
  } finally { db.close() }
  return { oldOperations, scheduled, executor }
}

function observeSessionStorage() {
  const cost = { sourceBytes: 0, savedBytes: 0, historyStatements: 0 }
  const originalPrepare = DatabaseSync.prototype.prepare
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
    const stmt = originalPrepare.call(this, query)
    if (/^SELECT json(?:,\s*future_present)? FROM sessions WHERE id=\?/i.test(query)) {
      const get = stmt.get.bind(stmt)
      stmt.get = (...args: unknown[]) => {
        const row = Reflect.apply(get, undefined, args)
        if (typeof row?.json === 'string') cost.sourceBytes += Buffer.byteLength(row.json)
        return row
      }
    }
    if (query.startsWith('INSERT INTO sessions VALUES')) {
      const run = stmt.run.bind(stmt)
      stmt.run = (...args: unknown[]) => {
        cost.savedBytes += Buffer.byteLength(String(args[1]))
        return Reflect.apply(run, undefined, args)
      }
    }
    if (/\b(?:FROM|INTO|UPDATE)\s+startup_observation_history\b/i.test(query)) cost.historyStatements++
    return stmt
  })
  return { cost, stop: () => spy.mockRestore() }
}

async function ordinaryReadWrite(path: string, pendingInteraction: AgentMuxPendingInteraction) {
  const storage = observeSessionStorage()
  try {
    const reader = new AgentMuxFileAgentSessionStore(path)
    const before = await reader.readMetadata(sessionId)
    expect(before?.run).toEqual(run)
    await reader.compareAndSwapMetadata(before, { ...before!, updatedAt: now + 2, pendingInteraction })
    const reopened = new AgentMuxFileAgentSessionStore(path)
    expect(await reopened.readMetadata(sessionId)).toMatchObject({ updatedAt: now + 2, pendingInteraction })
  } finally { storage.stop() }
  return storage.cost
}

it.each([4, 1024])('reads %i active operations once without copying the decoded row', async count => {
  const root = await mkdtemp(join(tmpdir(), 'amx-live-metadata-'))
  try {
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
    const operations = Array.from({ length: count }, (_, i) => running(`active-${i}`, run))
    const executors = Object.fromEntries(operations.map(op => [op.operationId, { args: [op.operationId] }]))
    await store.compareAndSwap(null, { ...seed(root), continuity: operations[0]!,
      continuityOperations: Object.fromEntries(operations.map(op => [op.operationId, op])),
      continuityExecutors: executors, executorInvocation: { args: ['original'] } })
    const db = new DatabaseSync(store.path)
    let rowBytes: number
    try { rowBytes = Number(db.prepare('SELECT length(CAST(json AS BLOB)) AS bytes FROM sessions WHERE id=?').get(sessionId)!.bytes) }
    finally { db.close() }
    const storage = observeSessionStorage(), clones = vi.spyOn(globalThis, 'structuredClone')
    let first: AgentMuxStoredAgentSession, copiedBytes: number
    try {
      first = (await store.readMetadata(sessionId))!
      copiedBytes = clones.mock.calls.reduce((sum, [value]) => sum + Buffer.byteLength(JSON.stringify(value) ?? ''), 0)
    } finally { clones.mockRestore(); storage.stop() }
    expect(rowBytes).toBeGreaterThan(Buffer.byteLength(JSON.stringify(operations)))
    expect(storage.cost).toEqual({ sourceBytes: rowBytes, savedBytes: 0, historyStatements: 0 })
    expect(Object.values(first.continuityOperations!)).toEqual(operations)
    expect(first.continuityExecutors).toEqual(executors)
    first.continuityOperations!['active-0']!.previousRun.runId = 'modified'
    const firstExecutors = first.continuityExecutors as typeof executors
    firstExecutors['active-0']!.args[0] = 'modified'
    expect(first.continuity).toEqual(operations[0])
    const reopened = await new AgentMuxFileAgentSessionStore(store.path).readMetadata(sessionId)
    expect(reopened?.continuityOperations?.['active-0']).toEqual(operations[0])
    expect(reopened?.continuityExecutors).toEqual(executors)
    expect(copiedBytes).toBe(0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps caller objects and both snapshots of a real metadata write independent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-metadata-owner-'))
  try {
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
    const initial = { ...seed(root), continuityExecutors: { active: { args: ['original'] } }, executorInvocation: { args: ['original'] } }
    const stored = normalizeStoredAgentSession(initial), caller = normalizeAgentSession(initial)
    const operation = normalizeAgentContinuityOperation(initial.continuity)
    initial.continuity!.supervision!.attemptCount++
    initial.continuityExecutors.active.args.push('caller')
    initial.executorInvocation.args.push('caller')
    expect(operation.supervision!.attemptCount).toBe(0)
    for (const session of [stored, caller]) {
      expect(session.continuity!.supervision!.attemptCount).toBe(0)
      expect(session.continuityOperations!['current-paused-startup']!.supervision!.attemptCount).toBe(0)
    }
    expect(stored.continuityExecutors).toEqual({ active: { args: ['original'] } })
    expect(stored.executorInvocation).toEqual({ args: ['original'] })
    await store.compareAndSwap(null, stored)
    type Snapshots = { original: AgentMuxStoredAgentSession; current: AgentMuxStoredAgentSession }
    const rows = vi.spyOn(store as unknown as { sessionWriteRow(): Snapshots }, 'sessionWriteRow')
    try {
      await store.compareAndSwapMetadata(stored, { ...stored, updatedAt: now + 1 })
      const { original, current } = rows.mock.results[0]!.value as Snapshots
      expect(current.continuity!.evidence).not.toBe(original.continuity!.evidence)
      expect(current.continuityOperations!['current-paused-startup']!.previousRun)
        .not.toBe(original.continuityOperations!['current-paused-startup']!.previousRun)
      expect(current.continuityExecutors).not.toBe(original.continuityExecutors)
      expect(current.executorInvocation).not.toBe(original.executorInvocation)
    } finally { rows.mockRestore() }
    expect((await store.readMetadata(sessionId))?.updatedAt).toBe(now + 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('checks operation identity and supervision on every freshly decoded row', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-metadata-identity-'))
  try {
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
    const initial = seed(root)
    await store.compareAndSwap(null, initial)
    const db = new DatabaseSync(store.path)
    try {
      const save = db.prepare('UPDATE sessions SET json=? WHERE id=?')
      const original = initial.continuity!
      for (const wrong of [{ ...original, agentSessionId: 'foreign' }, paused('another')]) {
        save.run(JSON.stringify({ ...initial, continuityOperations: { [original.operationId]: wrong } }), sessionId)
        await expect(store.readMetadata(sessionId)).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
      }
      save.run(JSON.stringify({ ...initial, continuity: { ...original, supervision: { ...original.supervision, attemptCount: -1 } } }), sessionId)
      await expect(store.readMetadata(sessionId)).rejects.toMatchObject({
        code: 'AGENT_SESSION_STORE_UNAVAILABLE', cause: { message: expect.stringContaining('supervision') }
      })
      save.run(JSON.stringify(initial), sessionId)
      expect(await store.readMetadata(sessionId)).toEqual(initial)
    } finally { db.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['paused', 'retired'] as const)('keeps %s startup observations out of ordinary reads and writes after a real SQLite reopen', async history => {
  const pendingInteraction: AgentMuxPendingInteraction = { request: { kind: 'permission', id: 'original-bash-request', agentSessionId: sessionId,
    title: 'Allow Bash?', toolName: 'Bash', toolDescription: 'Verify the build before deployment',
    toolInput: JSON.stringify({ command: 'npm run check', description: 'Verify the build before deployment' }),
    options: [{ id: 'reject-once', label: 'Reject', kind: 'reject-once' }], evidence: { source: 'native-hook', hookReceiptId: 'original-bash-request', run, observedAt: now } } }
  const results = []
  for (const count of [4, 2048]) {
    const root = await mkdtemp(join(tmpdir(), 'amx-startup-observations-'))
    const path = join(root, 'sessions.json')
    try {
      const initial = { ...seed(root), retiredRuns: [retiredRun] }
      await new AgentMuxFileAgentSessionStore(path).compareAndSwap(null, initial)
      const { oldOperations, scheduled, executor } = seedInlineHistory(path, initial, count, history)
      const owner = new AgentMuxFileAgentSessionStore(path)
      const expected = (await owner.readMetadata(sessionId))!
      expect(Object.keys(expected.continuityOperations!)).toHaveLength(count + 2)
      await expect(owner.compareAndSwapMetadata({ ...expected, updatedAt: 1 }, { ...expected, updatedAt: now + 1 }))
        .rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
      expect(Object.keys((await owner.readMetadata(sessionId))!.continuityOperations!)).toHaveLength(count + 2)
      await owner.compareAndSwapMetadata(expected, { ...expected, updatedAt: now + 1 })
      const reopened = new AgentMuxFileAgentSessionStore(path)
      const live = (await reopened.readMetadata(sessionId))!
      expect(Object.keys(live.continuityOperations!).sort()).toEqual(['current-paused-startup', 'scheduled-wait'])
      expect(live.continuityOperations!['scheduled-wait']).toEqual(scheduled)
      expect(live.continuityExecutors).toEqual({ 'scheduled-wait': executor })
      expect(live.continuity).toEqual(initial.continuity)
      const oldId = `original-observation-${count - 1}`
      expect((await reopened.readMetadataForContinuity(sessionId, oldId)).archivedObservation).toEqual(oldOperations[oldId])
      expect((await reopened.readMetadata(sessionId, { includeArchivedStartupObservations: true }))?.continuityOperations)
        .toMatchObject(oldOperations)
      expect((await reopened.load())[0]).toMatchObject({ continuityOperations: { [oldId]: oldOperations[oldId] },
        continuityExecutors: { [oldId]: executor } })
      await reopened.compareAndSwapMetadata(live, { ...live, continuityOperations: { ...live.continuityOperations, [oldId]: oldOperations[oldId]! },
        continuityExecutors: { 'scheduled-wait': executor, [oldId]: executor } })
      expect((await reopened.readMetadata(sessionId))?.continuityOperations?.[oldId]).toBeUndefined()
      const measurements = await ordinaryReadWrite(path, pendingInteraction)
      expect(measurements.historyStatements).toBe(0)
      expect(measurements.sourceBytes).toBeGreaterThan(0)
      expect(measurements.savedBytes).toBeGreaterThan(0)
      results.push(measurements)
    } finally { await rm(root, { recursive: true, force: true }) }
  }
  expect(Math.abs(results[1]!.sourceBytes - results[0]!.sourceBytes)).toBeLessThan(100)
  expect(Math.abs(results[1]!.savedBytes - results[0]!.savedBytes)).toBeLessThan(100)
})

it('keeps current, referenced, actionable and unconfirmed Run observations active', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-retirement-'))
  try {
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
    const current = running('pointed')
    const operations = [
      current, running('live', run), running('unknown', { runId: 'unconfirmed' }),
      running('referenced'), { ...running('dependent'), intentOperationId: 'referenced' },
      { ...running('action'), nextActionAt: now + 1 },
      { ...running('manual'), trigger: 'manual' as const }
    ]
    const active = Object.fromEntries(operations.map(op => [op.operationId, op]))
    await store.compareAndSwap(null, { ...seed(root), retiredRuns: [retiredRun], continuity: current,
      continuityOperations: { ...active, cold: running('cold') } })
    expect((await store.readMetadata(sessionId))?.continuityOperations).toEqual(active)
    expect((await store.readMetadataForContinuity(sessionId, 'cold')).archivedObservation).toEqual(running('cold'))
    const inline = (await store.readMetadata(sessionId))!
    const pointer = { ...running('independent-pointer'), intentOperationId: 'pointed' }
    await store.compareAndSwapMetadata(inline, { ...inline, continuity: pointer, updatedAt: now + 1 })
    expect((await store.readMetadata(sessionId))?.continuityOperations?.pointed).toEqual(current)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps the acknowledged write when retirement fails mid-batch and retries on the next save', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-retirement-write-')), path = join(root, 'sessions.json')
  try {
    const owner = new AgentMuxFileAgentSessionStore(path)
    const initial = { ...seed(root), retiredRuns: [retiredRun] }
    await owner.compareAndSwap(null, initial)
    const { oldOperations } = seedInlineHistory(path, initial, 3, 'retired')
    const before = (await owner.readMetadata(sessionId))!
    const db = new DatabaseSync(path)
    try {
      db.exec(`CREATE TRIGGER fail_retirement BEFORE INSERT ON startup_observation_history
        WHEN (SELECT count(*) FROM startup_observation_history) = 1
        BEGIN SELECT RAISE(ROLLBACK, 'private archive failure'); END`)
      await owner.compareAndSwapMetadata(before, { ...before, updatedAt: now + 1 })
      expect(db.prepare('SELECT count(*) AS n FROM startup_observation_history').get()?.n).toBe(0)
      db.exec('DROP TRIGGER fail_retirement')
    } finally { db.close() }
    const reopened = new AgentMuxFileAgentSessionStore(path)
    const received = (await reopened.readMetadata(sessionId))!
    expect(received).toMatchObject({ run, updatedAt: now + 1, continuityOperations: oldOperations })
    const committed = vi.fn()
    await owner.compareAndSwapMetadata(received, { ...received, updatedAt: now + 2 }, undefined, undefined, undefined, committed)
    const compact = await reopened.readMetadata(sessionId)
    expect(compact?.continuityOperations?.['original-observation-0']).toBeUndefined()
    expect(committed).toHaveBeenCalledWith(compact)
    expect((await reopened.readMetadata(sessionId, { includeArchivedStartupObservations: true }))?.continuityOperations)
      .toMatchObject(oldOperations)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('retains original receipts by key through a Run rollback and rejoins only the exact requested observation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-retirement-rollback-')), path = join(root, 'sessions.json')
  try {
    const store = new AgentMuxFileAgentSessionStore(path)
    const before = seed(root)
    const observation = running('concurrent-observer', run)
    const executor = { source: 'creation', providerId: 'codex', executorId: 'codex' }
    const replacement = { runId: 'replacement' }
    await store.compareAndSwap(null, { ...before, run: replacement, retiredRuns: [run, retiredRun],
      continuityOperations: { ...before.continuityOperations, [observation.operationId]: observation, unrelated: running('unrelated') },
      continuityExecutors: { [observation.operationId]: executor } })
    const replaced = (await store.readMetadata(sessionId))!
    expect(replaced.continuityOperations?.[observation.operationId]).toBeUndefined()
    const original = await store.readMetadataForContinuity(sessionId, observation.operationId)
    expect(original).toMatchObject({ archivedObservation: observation, archivedExecutor: executor })
    const rejoin = { continuityOperations: { ...before.continuityOperations, [observation.operationId]: observation },
      continuityExecutors: { [observation.operationId]: executor } }
    // The duplicate is itself cold so checking active promotions alone would miss this collision.
    await expect(store.compareAndSwapMetadata(replaced, { ...replaced, ...rejoin, updatedAt: now + 1,
      continuityOperations: { ...rejoin.continuityOperations, [observation.operationId]: { ...observation, observedAt: now + 1 } } }))
      .rejects.toMatchObject({ code: 'AGENT_CONTINUITY_OPERATION_CONFLICT' })
    expect(await store.readMetadataForContinuity(sessionId, observation.operationId)).toEqual(original)
    await store.compareAndSwapMetadata(replaced, { ...before, retiredRuns: [replacement, retiredRun], updatedAt: now + 1 })
    const reopened = new AgentMuxFileAgentSessionStore(path)
    const restored = await reopened.readMetadataForContinuity(sessionId, observation.operationId)
    expect(restored).toMatchObject({ session: { run }, archivedObservation: observation, archivedExecutor: executor })
    await expect(reopened.compareAndSwapMetadata(restored.session, { ...restored.session!, ...rejoin, updatedAt: now + 2,
      continuityExecutors: { [observation.operationId]: { ...executor, source: 'host' } } }))
      .rejects.toMatchObject({ code: 'AGENT_CONTINUITY_OPERATION_CONFLICT' })
    expect(await reopened.readMetadataForContinuity(sessionId, observation.operationId)).toEqual(restored)
    await reopened.compareAndSwapMetadata(restored.session, { ...restored.session!, ...rejoin, updatedAt: now + 2 })
    const active = await reopened.readMetadataForContinuity(sessionId, observation.operationId)
    expect(active).toMatchObject({ session: { run, ...rejoin }, archivedObservation: null })
    expect((await reopened.readMetadataForContinuity(sessionId, 'unrelated')).archivedObservation).toEqual(running('unrelated'))
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps an acknowledged write and does not retry a failed full archive scan on every save', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-history-fault-')), path = join(root, 'sessions.json')
  try {
    const initial = seed(root)
    await new AgentMuxFileAgentSessionStore(path).compareAndSwap(null, initial)
    const { oldOperations } = seedInlineHistory(path, initial, 3)
    const originalPrepare = DatabaseSync.prototype.prepare
    let scans = 0
    const failArchive = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
      const statement = originalPrepare.call(this, query)
      if (query.startsWith('SELECT id,json FROM sessions WHERE id>?')) {
        const page = statement.all.bind(statement)
        statement.all = (...args: unknown[]) => {
          const rows = Reflect.apply(page, undefined, args)
          if (rows.length) scans++
          else throw new Error('archive failure after the last page')
          return rows
        }
      }
      return statement
    })
    const owner = new AgentMuxFileAgentSessionStore(path)
    const before = (await owner.readMetadata(sessionId))!
    try {
      await owner.compareAndSwapMetadata(before, { ...before, updatedAt: now + 1 })
      const saved = (await owner.readMetadata(sessionId))!
      await owner.compareAndSwapMetadata(saved, { ...saved, updatedAt: now + 2 })
      expect(scans).toBe(1)
    }
    finally { failArchive.mockRestore() }
    const reopened = new AgentMuxFileAgentSessionStore(path)
    const committed = (await reopened.readMetadata(sessionId))!
    expect(committed).toMatchObject({ run, updatedAt: now + 2, continuityOperations: oldOperations })
    await reopened.compareAndSwapMetadata(committed, { ...committed, updatedAt: now + 3 })
    expect((await reopened.readMetadata(sessionId))?.continuityOperations?.['original-observation-0']).toBeUndefined()
    expect((await reopened.readMetadata(sessionId, { includeArchivedStartupObservations: true }))?.continuityOperations)
      .toMatchObject(oldOperations)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('publishes the exact committed hot Session to a long-lived Registry across consecutive writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-history-registry-'))
  try {
    const p = join(root, 'sessions.json'), store = new AgentMuxFileAgentSessionStore(p)
    const registry = new AgentMuxAgentSessionRegistry(store)
    const initial = seed(root)
    await registry.put(initial)
    const replacement = paused('new-current-observation')
    const first = await registry.update(sessionId, run, current => ({ ...current, updatedAt: now + 1,
      continuity: replacement, continuityOperations: { ...current.continuityOperations, [replacement.operationId]: replacement } }))
    expect(Object.keys(first.continuityOperations!)).toEqual([replacement.operationId])
    expect(first).toEqual(await store.readMetadata(sessionId))
    const second = await registry.update(sessionId, run, current => ({ ...current, updatedAt: now + 2 }))
    expect(second.updatedAt).toBe(now + 2)
    expect(await registry.confirmDurability(sessionId, run)).toEqual(second)
    expect((await store.readMetadataForContinuity(sessionId, initial.continuity!.operationId)).archivedObservation).toEqual(initial.continuity)
    const independent = new AgentMuxFileAgentSessionStore(p)
    await independent.compareAndSwapMetadata(second, { ...second, updatedAt: now + 3 })
    await expect(registry.update(sessionId, run, current => ({ ...current, updatedAt: now + 4 })))
      .rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('reads one durable Session snapshot while a peer moves a receipt from history back into active metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-history-snapshot-')), path = join(root, 'sessions.json')
  try {
    const store = new AgentMuxFileAgentSessionStore(path), initial = seed(root)
    await store.compareAndSwap(null, initial)
    const { oldOperations } = seedInlineHistory(path, initial, 1)
    const [operationId, archived] = Object.entries(oldOperations)[0]!
    const owner = new AgentMuxFileAgentSessionStore(path), before = (await owner.readMetadata(sessionId))!
    await owner.compareAndSwapMetadata(before, { ...before, updatedAt: now + 1 })
    const active = (await owner.readMetadata(sessionId))!
    expect(active.continuityOperations?.[operationId]).toBeUndefined()
    const promoted = { ...archived, supervision: { ...archived.supervision!, phase: 'cancelled', reason: 'explicit-user-cancelled',
      observedAt: now + 2 } }
    const peer = new DatabaseSync(path)
    // Allow a real peer to commit while this reader still holds its SQLite snapshot.
    peer.exec('PRAGMA journal_mode=WAL')
    const promote = peer.prepare('UPDATE sessions SET json=? WHERE id=?')
    const removeCold = peer.prepare('DELETE FROM startup_observation_history WHERE session_id=? AND operation_id=?')
    const originalPrepare = DatabaseSync.prototype.prepare
    let committed = false
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
      const stmt = originalPrepare.call(this, query)
      if (query === 'SELECT json FROM sessions WHERE id=?') {
        const get = stmt.get.bind(stmt)
        stmt.get = (...args: unknown[]) => {
          const row = Reflect.apply(get, undefined, args)
          if (!committed && args[0] === sessionId) {
            peer.exec('BEGIN IMMEDIATE')
            promote.run(JSON.stringify({ ...active, updatedAt: now + 2,
              continuityOperations: { ...active.continuityOperations, [operationId]: promoted } }), sessionId)
            removeCold.run(sessionId, operationId)
            peer.exec('COMMIT')
            committed = true
          }
          return row
        }
      }
      return stmt
    })
    try {
      const snapshot = await new AgentMuxFileAgentSessionStore(path).readMetadata(sessionId, { includeArchivedStartupObservations: true })
      expect(committed).toBe(true)
      expect(snapshot?.continuityOperations?.[operationId]).toEqual(archived)
    } finally { spy.mockRestore(); peer.close() }
    expect((await owner.readMetadata(sessionId, { includeArchivedStartupObservations: true }))?.continuityOperations?.[operationId]).toEqual(promoted)
  } finally { await rm(root, { recursive: true, force: true }) }
})
