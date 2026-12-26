import { expect, it, onTestFinished } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openSessionDatabase } from '../src/agent-session-database.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { capturedStorageSession } from './helpers/captured-history-fixture.js'

it.each(['missing', 'owner', 'run', 'native', 'retirement', 'reservation', 'index', 'extra', 'oldRun', 'handleIndex', 'previous'])(
  'keeps the original file and retries through the real store after an incomplete %s import', async (fault) => {
    const root = await mkdtemp(join(tmpdir(), 'amux-migration-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'agent-sessions.json')
    const current = capturedStorageSession(root)
    current.retiredRuns = [{ runId: 'oldRun' }]
    current.nativeHandle = { kind: 'provider', providerId: current.providerId, sessionId: 'local-native' }
    const retired = { agentSessionId: 'previous', hostId: 'local', run: { runId: 'closed' }, source: 'user', observedAt: 15 }
    const pending = { kind: 'create', agentSessionId: 'next', operationId: 'once', ownerId: 'owner',
      ownerPid: process.pid, reservationId: 'reservation', expiresAt: 123 }
    const raw = Buffer.from(JSON.stringify({ version: 5, sessions: [current], reservations: [pending],
      retiredRuns: [retired.run], retiredAgentSessions: [retired] }))
    await writeFile(path, raw, { mode: 0o600 })
    const archive = path + '.original-' + createHash('sha256').update(raw).digest('hex')
    const attempt = openSessionDatabase(path, db => {
      const candidate = structuredClone(current)
      if (fault !== 'handleIndex') db.prepare('INSERT INTO native_bindings VALUES (?, ?)').run(
        JSON.stringify(['provider', current.providerId, 'local-native']), current.agentSessionId)
      if (fault === 'previous') candidate.retiredRuns = []
      if (fault !== 'oldRun') db.prepare('INSERT INTO run_bindings VALUES (?, ?)').run('oldRun', current.agentSessionId)
      if (fault === 'extra') db.prepare('INSERT INTO run_bindings VALUES (?, NULL)').run('unexpected')
      if (fault === 'owner') candidate.hostId = 'replacement'
      if (fault === 'run') candidate.run.runId = 'replacement'
      if (fault === 'native') delete candidate.nativeHandle
      if (fault !== 'missing') db.prepare('INSERT INTO sessions VALUES (?, ?, 0, NULL)').run(current.agentSessionId, JSON.stringify(candidate))
      db.prepare('INSERT INTO reservations VALUES (?, ?)').run(pending.agentSessionId, JSON.stringify({
        ...pending, operationId: fault === 'reservation' ? 'different' : pending.operationId }))
      db.prepare('INSERT INTO retired_runs VALUES (?, ?)').run('closed', JSON.stringify(retired.run))
      if (fault !== 'retirement') db.prepare('INSERT INTO retired_sessions VALUES (?, ?)').run(retired.agentSessionId, JSON.stringify(retired))
      db.prepare('INSERT INTO run_bindings VALUES (?, NULL)').run('closed')
      db.prepare('INSERT INTO run_bindings VALUES (?, ?)').run(current.run.runId, fault === 'index' ? 'replacement' : current.agentSessionId)
    })
    await expect(attempt).rejects.toMatchObject({ phase: 'before-replace', code: 'INVALID_AGENT_SESSION_STORE' })
    expect(await readFile(path)).toEqual(raw)
    expect(await readFile(archive)).toEqual(raw)
    expect((await readdir(root)).filter(n => n.endsWith('.tmp'))).toEqual([])
    const original = new AgentMuxFileAgentSessionStore(path)
    const rows = await original.load()
    expect((await readFile(path)).subarray(0, 15).toString()).toBe('SQLite format 3')
    expect(await new AgentMuxFileAgentSessionStore(path).load()).toEqual(rows)
    expect(rows).toMatchObject([{ agentSessionId: current.agentSessionId, run: current.run, nativeHandle: current.nativeHandle }])
    expect(await readFile(archive)).toEqual(raw)
  })
