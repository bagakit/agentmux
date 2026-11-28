import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentMuxPendingInteraction, AgentMuxStoredAgentSession } from '../src/types.js'

const sessionId = 'original-saved-session'
const run = { runId: 'original-run' }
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

function oldDatabase(path: string, initial: AgentMuxStoredAgentSession, count: number) {
  const oldOperations = Object.fromEntries(Array.from({ length: count }, (_, index) => {
    const old = paused(`original-observation-${index}`)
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
    db.exec('DROP TABLE startup_observation_history')
    db.prepare('UPDATE sessions SET json=? WHERE id=?').run(JSON.stringify(embedded), sessionId)
  } finally { db.close() }
  return { oldOperations, scheduled, executor }
}

async function ordinaryReadWrite(path: string, pendingInteraction: AgentMuxPendingInteraction) {
  let sourceBytes = 0, savedBytes = 0, archivePayloadReads = 0
  const originalPrepare = DatabaseSync.prototype.prepare
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
    const stmt = originalPrepare.call(this, query)
    if (query === 'SELECT json FROM sessions WHERE id=?') {
      const get = stmt.get.bind(stmt)
      stmt.get = (...args: Parameters<typeof get>) => {
        const row = get(...args)
        if (typeof row?.json === 'string') sourceBytes += Buffer.byteLength(row.json)
        return row
      }
    }
    if (query.startsWith('INSERT INTO sessions VALUES')) {
      const run = stmt.run.bind(stmt)
      stmt.run = (...args: Parameters<typeof run>) => {
        savedBytes += Buffer.byteLength(String(args[1]))
        return run(...args)
      }
    }
    if (query.includes('SELECT operation_id,json FROM startup_observation_history')) archivePayloadReads++
    return stmt
  })
  try {
    const reader = new AgentMuxFileAgentSessionStore(path)
    const before = await reader.readMetadata(sessionId)
    expect(before?.run).toEqual(run)
    await reader.compareAndSwapMetadata(before, { ...before!, updatedAt: now + 2, pendingInteraction })
    const reopened = new AgentMuxFileAgentSessionStore(path)
    expect(await reopened.readMetadata(sessionId)).toMatchObject({ updatedAt: now + 2, pendingInteraction })
  } finally { spy.mockRestore() }
  return { sourceBytes, savedBytes, archivePayloadReads }
}

it('keeps original startup observations out of ordinary reads and writes after a real SQLite reopen', async () => {
  const pendingInteraction: AgentMuxPendingInteraction = { request: { kind: 'permission', id: 'original-bash-request', agentSessionId: sessionId,
    title: 'Allow Bash?', toolName: 'Bash', toolDescription: 'Verify the build before deployment',
    toolInput: JSON.stringify({ command: 'npm run check', description: 'Verify the build before deployment' }),
    options: [{ id: 'reject-once', label: 'Reject', kind: 'reject-once' }], evidence: { source: 'native-hook', hookReceiptId: 'original-bash-request', run, observedAt: now } } }
  const results = []
  for (const count of [4, 2048]) {
    const root = await mkdtemp(join(tmpdir(), 'amx-startup-observations-'))
    const path = join(root, 'sessions.json')
    try {
      const initial = seed(root)
      await new AgentMuxFileAgentSessionStore(path).compareAndSwap(null, initial)
      const { oldOperations, scheduled, executor } = oldDatabase(path, initial, count)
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
      expect(measurements.archivePayloadReads).toBe(0)
      expect(measurements.sourceBytes).toBeGreaterThan(0)
      expect(measurements.savedBytes).toBeGreaterThan(0)
      results.push(measurements)
    } finally { await rm(root, { recursive: true, force: true }) }
  }
  expect(Math.abs(results[1]!.sourceBytes - results[0]!.sourceBytes)).toBeLessThan(100)
  expect(Math.abs(results[1]!.savedBytes - results[0]!.savedBytes)).toBeLessThan(100)
})

it('keeps an acknowledged original write and the legacy receipts when the archive cannot be created', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-history-fault-')), path = join(root, 'sessions.json')
  try {
    const initial = seed(root)
    await new AgentMuxFileAgentSessionStore(path).compareAndSwap(null, initial)
    const { oldOperations } = oldDatabase(path, initial, 3)
    const originalExec = DatabaseSync.prototype.exec
    const failArchive = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, query: string) {
      if (query.startsWith('CREATE TABLE IF NOT EXISTS startup_observation_history')) throw new Error('private archive conversion fault')
      return originalExec.call(this, query)
    })
    const owner = new AgentMuxFileAgentSessionStore(path)
    const before = (await owner.readMetadata(sessionId))!
    try { await owner.compareAndSwapMetadata(before, { ...before, updatedAt: now + 1 }) }
    finally { failArchive.mockRestore() }
    const reopened = new AgentMuxFileAgentSessionStore(path)
    const committed = (await reopened.readMetadata(sessionId))!
    expect(committed).toMatchObject({ run, updatedAt: now + 1, continuityOperations: oldOperations })
    await reopened.compareAndSwapMetadata(committed, { ...committed, updatedAt: now + 2 })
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
    const { oldOperations } = oldDatabase(path, initial, 1)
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
        stmt.get = (...args: Parameters<typeof get>) => {
          const row = get(...args)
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
