import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore, type AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import { parsePromptSubmissionRecord, terminalPromptPhaseOperationIdentity, mergePtyPromptRecord } from '../src/prompt-submission-record.js'
import { agentPromptSubmissionOutcome } from '../src/agent-input-wait.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import type { AgentMuxStoredAgentSession, AgentPromptSubmissionRecord } from '../src/types.js'
import { inspectPromptInSecondProcess } from './helpers/prompt-receipt-process.js'

const body = 'Original body 原文'
function session(): AgentMuxStoredAgentSession {
  return { kind: 'agent', agentSessionId: 'original-session', run: { runId: 'original-run' }, providerId: 'codex',
    executorId: 'codex', hostId: 'local', workspacePath: tmpdir(), retiredRuns: [], hookBindingId: 'original-hook',
    hookToken: 'test-only', createdAt: 1, updatedAt: 1 }
}
function record(owner = session(), id = 'original-input', complete = true, text = body): AgentPromptSubmissionRecord {
  const plan = { kind: 'render-then-submit' as const, payload: text, renderedText: text, submit: '\r' }, start = 10
  const phase = (name: 'payload' | 'submit', data: string, offset: number, acknowledged: boolean) => ({
    operationId: terminalPromptPhaseOperationIdentity(owner, id, name, data),
    inputByteRange: { startByte: offset, endByte: offset + Buffer.byteLength(data) }, acknowledged })
  const payload = phase('payload', text, start, true), submit = phase('submit', '\r', payload.inputByteRange.endByte, complete)
  return { agentSessionId: owner.agentSessionId, run: owner.run, nativeResult: { state: 'unsupported', reason: 'uncorrelated-carrier' },
    admission: { operationId: payload.operationId, submissionId: id,
      inputKey: { kind: 'prompt', agentSessionId: owner.agentSessionId, expectedRun: owner.run, submissionId: id },
      inputDispatch: { ref: { key: { kind: 'prompt', agentSessionId: owner.agentSessionId, expectedRun: owner.run, submissionId: id }, waitGeneration: 1 }, gateId: 'original-gate' },
      startByte: start, endByte: submit.inputByteRange.endByte, acknowledged: complete,
      intent: { run: owner.run, ownerInstanceId: 'test-runtime', prompt: text, plan, message: { userContent: text }, execution: 'immediate' } },
    terminalPromptSubmission: { run: owner.run, submissionId: id, promptDigest: createHash('sha256').update(text).digest('base64url'),
      outputCursorBytes: 1, payload, submit } }
}
function project(owner: AgentMuxStoredAgentSession, value: AgentPromptSubmissionRecord): AgentMuxStoredAgentSession {
  return { ...owner, ...(value.admission ? { promptCompletionAdmission: value.admission } : {}),
    ...(value.terminalPromptSubmission ? { terminalPromptSubmission: value.terminalPromptSubmission } : {}) }
}
async function retire(store: AgentMuxAgentSessionStore, one: AgentMuxStoredAgentSession) {
  const reservation = { kind: 'stop' as const, agentSessionId: one.agentSessionId, expectedRun: one.run,
    reservationId: 'test-retirement', ownerId: 'test-owner', ownerPid: process.pid, expiresAt: Date.now() + 30_000,
    operationId: 'original-stop', stopOperation: { daemonInstance: 'test-no-runtime', operationKey: 'original-stop', runId: one.run.runId } }
  await store.reserveLifecycle(reservation)
  return (await store.commitLifecycle(reservation, null))!
}
async function fixture(kind: 'file' | 'memory') {
  const root = await mkdtemp(join(tmpdir(), 'amux-prompt-receipt-'))
  const store = kind === 'file' ? new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite')) : new AgentMuxMemoryAgentSessionStore()
  const read = (one = session(), id = 'original-input') => store.readPromptAdmission(one.agentSessionId, one.run, id)
  return { root, store, read, close: () => rm(root, { recursive: true, force: true }) }
}

it('checks prior prompt claims in an unarchived latest slot without rewriting it', async () => {
  const f = await fixture('file'), one = session(), query = { hostId: one.hostId, agentSessionId: one.agentSessionId, submissionId: 'original-input' }
  try {
    await f.store.compareAndSwap(null, project(one, record(one)))
    const db = new DatabaseSync(join(f.root, 'sessions.sqlite'))
    try {
      db.prepare('DELETE FROM prompt_admissions WHERE session_id=?').run(one.agentSessionId)
      const before = db.prepare('SELECT json FROM sessions WHERE id=?').get(one.agentSessionId)
      expect(await f.store.hasPromptClaim(query)).toBe(true)
      expect(await f.store.hasPromptClaim({ ...query, submissionId: 'fresh' })).toBe(false)
      expect(db.prepare('SELECT json FROM sessions WHERE id=?').get(one.agentSessionId)).toEqual(before)
      expect(db.prepare('SELECT 1 FROM prompt_admissions').get()).toBeUndefined()
      db.exec('DROP TABLE prompt_admissions')
      expect(await f.store.hasPromptClaim(query)).toBe(true)
      await expect(f.store.hasPromptClaim({ ...query, submissionId: 'fresh' })).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='prompt_admissions'").get()).toBeUndefined()
      expect(db.prepare('SELECT json FROM sessions WHERE id=?').get(one.agentSessionId)).toEqual(before)
    } finally { db.close() }
  } finally { await f.close() }
})

it('does not confirm absence when both active and retired rows name the original Session', async () => {
  const f = await fixture('file'), one = session()
  try {
    await f.store.compareAndSwap(null, one)
    const db = new DatabaseSync(join(f.root, 'sessions.sqlite'))
    try {
      const active = db.prepare('SELECT * FROM sessions WHERE id=?').get(one.agentSessionId)!
      await retire(f.store, one)
      db.prepare(`INSERT INTO sessions (${Object.keys(active).join(',')}) VALUES (${Object.keys(active).map(() => '?').join(',')})`).run(...Object.values(active))
      await expect(f.store.hasPromptClaim({ hostId: one.hostId, agentSessionId: one.agentSessionId, submissionId: 'other' }))
        .rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_STORE' })
    } finally { db.close() }
  } finally { await f.close() }
})

it('seeks prior prompt claims without reading unrelated input history', async () => {
  const f = await fixture('file'), one = session(), query = { hostId: one.hostId, agentSessionId: one.agentSessionId, submissionId: 'original-input' }
  const measure = async () => {
    const reader = new AgentMuxFileAgentSessionStore(join(f.root, 'sessions.sqlite'))
    const prepare = DatabaseSync.prototype.prepare, plans: string[] = []
    let bytes = 0
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
      const statement = prepare.call(this, sql)
      if (!/FROM prompt_admissions/iu.test(sql)) return statement
      for (const method of ['get', 'all'] as const) {
        const execute = statement[method].bind(statement)
        vi.spyOn(statement, method).mockImplementation(((...args: SQLInputValue[]) => {
          const value = execute(...args)
          bytes += Buffer.byteLength(JSON.stringify(value) ?? '')
          plans.push(...prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => String(row.detail)))
          return value
        }) as typeof statement[typeof method])
      }
      return statement
    })
    try {
      expect(await reader.hasPromptClaim(query)).toBe(true)
      expect(await reader.hasPromptClaim({ ...query, submissionId: 'fresh' })).toBe(false)
      expect(plans).toContainEqual(expect.stringMatching(/session_id=\? AND run_id>\?/u))
      expect(plans).toContainEqual(expect.stringMatching(/session_id=\? AND run_id=\? AND record_id=\?/u))
      expect(plans.every(plan => plan.startsWith('SEARCH '))).toBe(true)
      return { plans, bytes }
    } finally { spy.mockRestore() }
  }
  try {
    await f.store.compareAndSwap(null, project(one, record(one)))
    const small = await measure()
    for (let i = 0; i < 16; i++) {
      const before = (await f.store.readMetadata(one.agentSessionId))!
      await f.store.compareAndSwapMetadata(before, project({ ...before, updatedAt: before.updatedAt + 1 }, record(one, 'other-' + i)))
    }
    expect(await measure()).toEqual(small)
    // Only a Run with its own ledger entries adds work. No unrelated prompt bodies cross the SQLite boundary.
    for (let i = 1; i <= 4; i++) {
      const previous = (await f.store.readMetadata(one.agentSessionId))!
      const resume = { kind: 'resume' as const, agentSessionId: one.agentSessionId, expectedRun: previous.run,
        reservationId: 'resume-' + i, operationId: 'resume-' + i, ownerId: 'test', ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
      await f.store.reserveLifecycle(resume)
      const next = { ...previous, run: { runId: 'successor-' + i }, retiredRuns: [...(previous.retiredRuns ?? []), previous.run],
        updatedAt: previous.updatedAt + 1 }
      await f.store.commitLifecycle(resume, project(next, record(next, 'more-' + i, true, body.repeat(256))))
    }
    const many = await measure()
    expect(many.plans.length).toBeLessThanOrEqual(small.plans.length + 4 * 2)
    expect(many.bytes - small.bytes).toBeLessThan(256)
    expect((await f.read())?.admission?.acknowledged).toBe(true)
  } finally { await f.close() }
})

for (const kind of ['memory', 'file'] as const) describe(kind + ' original PTY receipts', () => {
  it('checks prior prompt claims by Session and producer until explicit record deletion', async () => {
    const f = await fixture(kind), one = session(), query = { hostId: one.hostId, agentSessionId: one.agentSessionId, submissionId: 'original-input' }
    try {
      await f.store.compareAndSwap(null, project(one, record(one, query.submissionId, false)))
      await expect(f.store.hasPromptClaim({ ...query, agentSessionId: 'unknown' })).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
      const other = { ...one, hostId: 'other-host', agentSessionId: 'another-session', run: { runId: 'another-run' } }
      await f.store.compareAndSwap(null, other)
      await expect(f.store.hasPromptClaim({ ...query, agentSessionId: other.agentSessionId })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
      expect(await f.store.hasPromptClaim({ ...query, hostId: other.hostId, agentSessionId: other.agentSessionId })).toBe(false)
      expect(await f.store.hasPromptClaim(query)).toBe(true)
      const retirement = await retire(f.store, (await f.store.readMetadata(one.agentSessionId))!)
      expect(await f.store.hasPromptClaim({ hostId: one.hostId, agentSessionId: one.agentSessionId, messageId: query.submissionId })).toBe(false)
      expect(await f.store.hasPromptClaim(query)).toBe(true)
      const deleted = await f.store.deleteRecord(retirement, 'original-delete')
      await f.store.cleanRecord(deleted.retirement)
      await expect(f.store.hasPromptClaim(query)).rejects.toMatchObject({ code: 'AGENT_SESSION_RECORD_DELETED' })
    } finally { await f.close() }
  })

  it('commits the observed position once across a newer input receipt without replacing that receipt', async () => {
    const f = await fixture(kind), one = session()
    try {
      const pending = { id: 'next-stop', source: 'native-stop' as const, run: one.run, observedAt: 4, outputCursorBytes: 71 }
      await f.store.compareAndSwap(null, { ...project(one, record(one, 'original-input', false)), updatedAt: 4, terminalPromptReadiness: pending })
      const before = (await f.store.readMetadata(one.agentSessionId))!
      const next = { ...before, updatedAt: 5, terminalPromptReadiness: { ...pending, readyThroughByte: 73 } }
      const confirmed = { ...project(before, record(one)), updatedAt: 9 }
      await f.store.compareAndSwapMetadata(before, confirmed)
      const publish = vi.fn()
      await f.store.compareAndSwapMetadata(before, next, undefined, undefined, undefined, publish, 'terminal-readiness')
      const persisted = await f.store.readMetadata(one.agentSessionId)
      expect(persisted).toEqual({ ...confirmed, terminalPromptReadiness: next.terminalPromptReadiness })
      expect(publish).toHaveBeenCalledWith(persisted)
      const repeated = vi.fn()
      await f.store.compareAndSwapMetadata(before, { ...next, updatedAt: 12 }, undefined, undefined, undefined, repeated, 'terminal-readiness')
      expect(repeated).toHaveBeenCalledExactlyOnceWith(persisted)
      const different = { ...next, terminalPromptReadiness: { ...pending, readyThroughByte: 74 } }
      await expect(f.store.compareAndSwapMetadata(before, different, undefined, undefined, undefined, undefined, 'terminal-readiness'))
        .rejects.toMatchObject({ code: 'AGENT_PROMPT_READINESS_CONFLICT' })
      for (const moved of [{ inputEpoch: 'new' }, { hookBindingId: 'new' }, { run: { runId: 'new' } }]) {
        await expect(f.store.compareAndSwapMetadata({ ...before, ...moved }, { ...next, ...moved },
          undefined, undefined, undefined, undefined, 'terminal-readiness')).rejects.toMatchObject({ code: 'AGENT_PROMPT_READINESS_CONFLICT' })
      }
      expect(await f.store.readMetadata(one.agentSessionId)).toEqual(persisted)
      expect((await f.read())?.admission?.acknowledged).toBe(true)
    } finally { await f.close() }
  })

  it('rejects stale, consumed or moved readiness without transferring the observation', async () => {
    const f = await fixture(kind), one = session()
    try {
      const pending = { id: 'current', source: 'native-stop' as const, run: one.run, observedAt: 4, outputCursorBytes: 71 }
      await f.store.compareAndSwap(null, { ...one, updatedAt: 4, terminalPromptReadiness: pending })
      const live = (await f.store.readMetadata(one.agentSessionId))!
      for (const before of [
        { ...live, inputEpoch: 'previous' }, { ...live, run: { runId: 'previous' } }, { ...live, hookBindingId: 'previous' },
        ...[{ id: 'previous' }, { outputCursorBytes: 69 }, { observedAt: 3 }, { consumedBySubmissionId: 'used' }].map(change =>
          ({ ...live, terminalPromptReadiness: { ...pending, ...change } }))
      ]) {
        const next = { ...before, terminalPromptReadiness: { ...before.terminalPromptReadiness!, readyThroughByte: 73 } }
        await expect(f.store.compareAndSwapMetadata(before, next, undefined, undefined, undefined, undefined, 'terminal-readiness'))
          .rejects.toMatchObject({ code: 'AGENT_PROMPT_READINESS_CONFLICT' })
      }
      const moved = { ...live, terminalPromptReadiness: { ...pending, outputCursorBytes: 70, readyThroughByte: 73 } }
      await expect(f.store.compareAndSwapMetadata(live, moved, undefined, undefined, undefined, undefined, 'terminal-readiness'))
        .rejects.toMatchObject({ code: 'AGENT_PROMPT_READINESS_CONFLICT' })
      const consumed = { ...live, terminalPromptReadiness: { ...pending, consumedBySubmissionId: 'used' } }
      await f.store.compareAndSwapMetadata(live, consumed)
      const next = { ...live, terminalPromptReadiness: { ...pending, readyThroughByte: 73 } }
      await expect(f.store.compareAndSwapMetadata(live, next, undefined, undefined, undefined, undefined, 'terminal-readiness'))
        .rejects.toMatchObject({ code: 'AGENT_PROMPT_READINESS_CONFLICT' })
      expect(await f.store.readMetadata(one.agentSessionId)).toEqual(consumed)
    } finally { await f.close() }
  })

  it('only a scoped receipt can settle across an observation and it preserves the newer row', async () => {
    const f = await fixture(kind), one = session()
    try {
      await f.store.compareAndSwap(null, project(one, record(one, 'original-input', false)))
      const expected = (await f.store.readMetadata(one.agentSessionId))!
      const next = project(expected, record(one))
      const observed = { ...expected, updatedAt: 4, terminalPromptReadiness: {
        id: 'next-stop', source: 'native-stop' as const, run: one.run, observedAt: 4, outputCursorBytes: 71, readyThroughByte: 73
      } }
      await f.store.compareAndSwapMetadata(expected, observed)
      await expect(f.store.compareAndSwapMetadata(expected, next)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
      const committed = vi.fn()
      await f.store.compareAndSwapMetadata(expected, next, undefined, undefined, undefined, committed, 'terminal-receipt')
      const saved = await f.store.readMetadata(one.agentSessionId)
      expect(saved).toMatchObject({ updatedAt: 4, terminalPromptReadiness: observed.terminalPromptReadiness,
        terminalPromptSubmission: { submit: { acknowledged: true } } })
      expect(committed).toHaveBeenCalledWith(saved)
      expect((await f.read())?.admission?.acknowledged).toBe(true)
    } finally { await f.close() }
  })

  it('rejects a receipt from a different input, owner, byte range, Run or restore epoch without touching its neighbour', async () => {
    const f = await fixture(kind), one = session()
    const neighbour = { ...session(), agentSessionId: 'neighbour', run: { runId: 'neighbour-run' } }
    try {
      await f.store.compareAndSwap(null, project(one, record(one, 'original-input', false)))
      await f.store.compareAndSwap(null, neighbour)
      const live = (await f.store.readMetadata(one.agentSessionId))!
      const other = (await f.store.readMetadata(neighbour.agentSessionId))!
      const changedRange = structuredClone(live)
      changedRange.terminalPromptSubmission!.submit.inputByteRange.endByte++
      const changedRuntime = structuredClone(live)
      changedRuntime.promptCompletionAdmission!.intent!.ownerInstanceId = 'other-runtime'
      const wrongRun = { ...one, run: { runId: 'prior-run' } }
      for (const expected of [
        project(one, record(one, 'other-input', false)), changedRange, changedRuntime,
        project(wrongRun, record(wrongRun, 'original-input', false)), { ...live, inputEpoch: 'prior-epoch' },
        { ...live, hookBindingId: 'other-hook' }, { ...live, hostId: 'other-host' }
      ]) {
        await expect(f.store.compareAndSwapMetadata(expected, project(expected, record(expected)), undefined, undefined,
          undefined, undefined, 'terminal-receipt')).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
      }
      await f.store.compareAndSwapMetadata(other, { ...other, updatedAt: 9 })
      expect((await f.store.readMetadata(neighbour.agentSessionId))?.updatedAt).toBe(9)
      expect(await f.store.readMetadata(one.agentSessionId)).toEqual(live)
      expect((await f.read())?.admission?.acknowledged).toBe(false)
    } finally { await f.close() }
  })

  it('retains exact phase ACKs when current cleanup weakens or removes the terminal projection', async () => {
    const f = await fixture(kind), one = session(), original = record(one)
    try {
      await f.store.compareAndSwap(null, project(one, original))
      const before = await f.read()
      const current = (await f.store.readMetadata(one.agentSessionId))!
      const weak = { ...current, updatedAt: 2, promptCompletionAdmission: { ...current.promptCompletionAdmission!, acknowledged: false } }
      delete weak.terminalPromptSubmission
      await f.store.compareAndSwapMetadata(current, weak)
      expect(await f.read()).toEqual(before)
      expect(agentPromptSubmissionOutcome(await f.read())).toBe('terminal-confirmed')
      expect((await f.store.readMetadata(one.agentSessionId))?.terminalPromptSubmission).toBeUndefined()
      await retire(f.store, weak)
      expect(await f.read()).toEqual(before)
    } finally { await f.close() }
  })

  it('settles the exact retired original row without reactivating or rewriting retirement', async () => {
    const f = await fixture(kind), one = session(), original = record(one)
    try {
      const damaged = project(one, original); delete damaged.terminalPromptSubmission
      await f.store.compareAndSwap(null, damaged)
      const retirement = await retire(f.store, damaged), expected = (await f.read())!
      await f.store.settlePromptAdmission(expected, original)
      expect(await f.read()).toEqual(original)
      expect(agentPromptSubmissionOutcome(await f.read())).toBe('terminal-confirmed')
      expect(await f.store.readMetadata(one.agentSessionId)).toBeNull()
      expect(await f.store.readRetiredAgentSession(one.agentSessionId)).toEqual(retirement)
      expect(parseRpcNativeResult('agent.input.inspect', { record: await f.read() }, { key: original.admission!.inputKey! })).toEqual({ record: original })
    } finally { await f.close() }
  })

  it('historical settlement cannot move another current Run or input slot backwards', async () => {
    const f = await fixture(kind), one = session(), original = record(one)
    try {
      const damaged = project(one, original); delete damaged.terminalPromptSubmission
      await f.store.compareAndSwap(null, damaged)
      const current = project({ ...one, run: { runId: 'new-run' }, retiredRuns: [one.run], updatedAt: 2 },
        record({ ...one, run: { runId: 'new-run' } }, 'new-input'))
      await f.store.compareAndSwapMetadata(damaged, current)
      const expected = (await f.read())!, latest = await f.store.readMetadata(one.agentSessionId)
      await f.store.settlePromptAdmission(expected, original)
      expect(await f.read()).toEqual(original)
      expect(await f.store.readMetadata(one.agentSessionId)).toEqual(latest)
    } finally { await f.close() }
  })

  it('PTY settlement adds only independent receipt evidence and never rewrites the matching current projection', async () => {
    const f = await fixture(kind), one = session(), original = record(one)
    try {
      const damaged = project(one, original); delete damaged.terminalPromptSubmission
      await f.store.compareAndSwap(null, damaged)
      const latest = await f.store.readMetadata(one.agentSessionId), expected = (await f.read())!
      await f.store.settlePromptAdmission(expected, original)
      expect(await f.read()).toEqual(original)
      expect(await f.store.readMetadata(one.agentSessionId)).toEqual(latest)
    } finally { await f.close() }
  })

  it.each(['digest', 'phase-operation', 'phase-bytes'] as const)('rejects newly supplied terminal evidence with a different %s', async field => {
    const f = await fixture(kind), one = session(), original = record(one)
    try {
      const damaged = project(one, original); delete damaged.terminalPromptSubmission
      await f.store.compareAndSwap(null, damaged)
      const before = (await f.read())!, conflicting = structuredClone(original)
      if (field === 'digest') conflicting.terminalPromptSubmission!.promptDigest = 'different-source-prompt'
      if (field === 'phase-operation') conflicting.terminalPromptSubmission!.submit.operationId = 'other-phase'
      if (field === 'phase-bytes') {
        conflicting.terminalPromptSubmission!.payload.inputByteRange.endByte--
        conflicting.terminalPromptSubmission!.submit.inputByteRange.startByte--
      }
      await expect(f.store.settlePromptAdmission(before, conflicting)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
      expect(await f.read()).toEqual(before)
    } finally { await f.close() }
  })

  it.each(['body', 'key', 'gate', 'run', 'range', 'operation', 'refusal'] as const)('rejects conflicting %s and preserves the original independently', async field => {
    const f = await fixture(kind), original = record(), owner = project(session(), original)
    try {
      await f.store.compareAndSwap(null, owner)
      const before = await f.read(), next = structuredClone(original)
      if (field === 'body') next.admission!.intent!.prompt = 'different original content'
      if (field === 'key') Object.assign(next, record(session(), 'other-input'))
      if (field === 'gate') next.admission!.inputDispatch!.gateId = 'other-gate'
      if (field === 'run') Object.assign(next, record({ ...session(), run: { runId: 'foreign-run' } }))
      if (field === 'range') next.terminalPromptSubmission!.submit.inputByteRange.endByte++
      if (field === 'operation') next.terminalPromptSubmission!.submit.operationId = 'other-operation'
      if (field === 'refusal') { next.terminalPromptSubmission!.submit.acknowledged = false; next.terminalPromptSubmission!.submit.notApplied = true }
      await expect(f.store.settlePromptAdmission(before!, next)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
      expect(await f.read()).toEqual(before)
    } finally { await f.close() }
  })

  it('preserves partial chunks and allows only matching prefix ACK advancement', async () => {
    const f = await fixture(kind), one = session(), original = record(one), claim = original.admission!
    try {
      claim.intent!.plan = { kind: 'single-phase', data: 'abcdefgh' }
      Object.assign(claim, { operationId: 'single-phase', startByte: 0, endByte: 8, acknowledged: false,
        chunks: [{ operationId: 'chunk-a', inputByteRange: { startByte: 0, endByte: 4 }, acknowledged: true },
          { operationId: 'chunk-b', inputByteRange: { startByte: 4, endByte: 8 }, acknowledged: false }] })
      delete original.terminalPromptSubmission
      await f.store.compareAndSwap(null, project(one, original))
      const weaker = structuredClone(original); weaker.admission!.chunks![0]!.acknowledged = false
      await f.store.settlePromptAdmission((await f.read())!, weaker)
      expect((await f.read())?.admission?.chunks).toEqual(claim.chunks)
      const completed = structuredClone(original); completed.admission!.chunks![1]!.acknowledged = true; completed.admission!.acknowledged = true
      await f.store.settlePromptAdmission((await f.read())!, completed)
      expect(agentPromptSubmissionOutcome(await f.read())).toBe('terminal-confirmed')
      const conflict = structuredClone(completed); conflict.admission!.chunks![1]!.operationId = 'foreign-chunk'
      await expect(f.store.settlePromptAdmission((await f.read())!, conflict)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    } finally { await f.close() }
  })

  it('keeps explicit record deletion terminal and stale settlement fenced', async () => {
    const f = await fixture(kind), one = session(), partial = record(one, 'original-input', false)
    try {
      await f.store.compareAndSwap(null, project(one, partial))
      const before = (await f.read())!, next = record(one)
      await f.store.settlePromptAdmission(before, next)
      await expect(f.store.settlePromptAdmission(before, next)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
      const retirement = await retire(f.store, (await f.store.readMetadata(one.agentSessionId))!)
      await f.store.deleteRecord(retirement, 'original-delete')
      await expect(f.store.settlePromptAdmission(next, next)).rejects.toMatchObject({ code: 'AGENT_SESSION_RECORD_DELETED' })
    } finally { await f.close() }
  })

  it('restores exact redraw history through settlement and preserves it through parser, public codec and later projection', async () => {
    const f = await fixture(kind), one = session(), original = record(one), sourceId = 'original-native-source'
    const plan = original.admission!.intent!.plan
    if (plan.kind !== 'render-then-submit') throw Error('Fixture carrier changed')
    plan.prepare = { interrupt: '\x1b', endEvent: 'Interrupt', refresh: '\x1b[I' }
    const refresh = (revision: number) => ({ operationId: terminalPromptPhaseOperationIdentity(one, 'original-input', 'refresh',
      JSON.stringify([plan.prepare!.refresh, sourceId, revision])), inputByteRange: { startByte: revision * 3, endByte: revision * 3 + 3 },
      acknowledged: true, nativeSourceId: sourceId, resizeRevision: revision, outputCursorBytes: revision })
    original.admission!.frameRefresh = refresh(2)
    original.ptyRefreshHistory = [refresh(0), refresh(1)]
    try {
      // A pre-upgrade source can lack this history while retaining the exact main claim.
      await f.store.compareAndSwap(null, project(one, original))
      const expected = (await f.read())!
      expect(expected).not.toHaveProperty('ptyRefreshHistory')
      await f.store.settlePromptAdmission(expected, original)
      expect(await f.read()).toEqual(original)
      expect(parsePromptSubmissionRecord(await f.read())).toEqual(original)
      expect(parseRpcNativeResult('agent.input.inspect', { record: await f.read() }, { key: original.admission!.inputKey! })).toEqual({ record: original })
      const current = (await f.store.readMetadata(one.agentSessionId))!, next = { ...current, updatedAt: 2 }
      delete next.terminalPromptSubmission
      await f.store.compareAndSwapMetadata(current, next)
      expect(await f.read()).toEqual(original)
      if (kind === 'file') {
        const cold = await inspectPromptInSecondProcess(f.root, original.admission!.inputKey!, join(f.root, 'sessions.sqlite'))
        expect(cold.readback.pid).not.toBe(process.pid)
        expect(cold.readback.record).toEqual(original)
        expect(cold.cli).toMatchObject({ ok: true, result: { record: original } })
      }
      const conflicting = structuredClone(original); conflicting.ptyRefreshHistory![0]!.outputCursorBytes++
      await expect(f.store.settlePromptAdmission(original, conflicting)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    } finally { await f.close() }
  })
})

it('keeps legacy absent refresh history absent through the original record decoder', () => {
  const original = record()
  expect(parsePromptSubmissionRecord(original)).toEqual(original)
  expect(parsePromptSubmissionRecord(original)).not.toHaveProperty('ptyRefreshHistory')
})

it.each(['plain text', '原文 🙂', 'lone surrogate \ud800', 'x'.repeat(4096)])('decodes original PTY receipts without Node globals for %s', text => {
  const original = record(session(), 'portable-original-input', true, text)
  const prepared = record(session(), 'portable-original-input', false, text)
  const expected = createHash('sha256').update(JSON.stringify(['agentmux-terminal-prompt-v1', original.agentSessionId,
    original.run.runId, original.terminalPromptSubmission!.submissionId, 'payload', text])).digest('base64url')
  expect(original.terminalPromptSubmission!.payload.operationId).toBe(expected)
  vi.stubGlobal('Buffer', undefined)
  try {
    expect(parsePromptSubmissionRecord(original)).toMatchObject(original)
    expect(mergePtyPromptRecord(prepared, original, true)).toMatchObject(original)
  }
  finally { vi.unstubAllGlobals() }
})
