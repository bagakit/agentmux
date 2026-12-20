import { verifyPersistence } from '@agentmux/message-engine/conformance'
import { inputKeys } from '../src/agent-input-engine.js'
import { isDeepStrictEqual } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, readFile, realpath, writeFile, utimes } from 'node:fs/promises'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { agentInputJournalKey } from '../src/agent-input-wait.js'
import { messageJournalIo } from './helpers/message-journal-io.js'
import {
  DurableAgentMuxMessageQueue,
  validateAgentMuxMessageEnvelope,
  type AgentMuxMessageAppendInput
} from '../src/agent-global-message-queue.js'
import { defaultAgentMuxMessageQueuePath, defaultAgentMuxRuntimeDirectory } from '../src/runtime-paths.js'

const roots: string[] = []
const exec = promisify(execFile)
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })) ) })

function input(overrides: Partial<AgentMuxMessageAppendInput> = {}): AgentMuxMessageAppendInput {
  return {
    operationId: 'request-1',
    createdAt: 100,
    sender: { kind: 'agent-session', agentSessionId: 'sender' },
    recipient: { kind: 'agent-session', agentSessionId: 'recipient' },
    threadId: 'thread-1',
    correlationId: 'correlation-1',
    replyTo: null,
    workspaceId: 'workspace-1',
    senderSessionId: 'sender',
    senderRunId: 'run-sender',
    recipientSessionId: 'recipient',
    recipientRunId: 'run-recipient',
    body: '<amux from="sender">keep this exact body</amux>',
    ...overrides
  }
}

async function queue() {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-global-message-'))
  roots.push(root)
  return new DurableAgentMuxMessageQueue(join(root, 'state', 'messages.ndjson'))
}

function reopenProcess(path: string, side: string, payload?: string) {
  const loader = fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url))
  const worker = fileURLToPath(new URL('./fixtures/message-journal-reopen-worker.mjs', import.meta.url))
  return exec(process.execPath, ['--no-warnings', '--experimental-loader', loader, worker, path, side, ...(payload ? [payload] : [])],
    { timeout: 20_000, killSignal: 'SIGKILL', env: { HOME: dirname(path), AGENTMUX_STATE_DIRECTORY: dirname(path),
      AGENTMUX_RUNTIME_DIRECTORY: dirname(path), AGENTMUX_MESSAGE_QUEUE_PATH: path } })
}

async function simultaneousReopen(path: string, payload?: string) {
  const results = await Promise.allSettled(['0', '1'].map(side => reopenProcess(path, side, payload)))
  const owners = results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return JSON.parse(result.value.stdout)
  })
  expect(new Set([process.pid, ...owners.map(owner => owner.pid)]).size).toBe(3)
  return owners
}

describe('Core-owned durable A2A global message queue', () => {
  it('seeks the original direct message and prompt keys without scanning other inputs or taking Inbox custody', async () => {
    const q = await queue(), expectedRun = { runId: 'run-recipient' }, owner = { hostId: 'local', agentSessionId: 'recipient' }
    const append = (operationId: string) => q.append(input({ operationId, execution: 'immediate',
      admissionIntent: { kind: 'manual-actor', expectedRun } }), { inputEnvironment: { providerId: 'fixture', executorId: 'local' } })
    const prompt = (agentSessionId: string, runId: string, submissionId: string) => q.savePromptInput({
      key: { kind: 'prompt', agentSessionId, expectedRun: { runId }, submissionId },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun: { runId } },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'Unrelated content '.repeat(500), authorHuman: true, recoveryAuthorization: 'local-human' }
    })
    const original = await append('direct'), reference = await q.append(input({ operationId: 'reference' }), { deliveryMode: 'reference' })
    const pending = await prompt(owner.agentSessionId, expectedRun.runId, '!prompt')
    expect(original.input?.control.state).toBe('enabled')
    expect(await q.hasInputClaim({ ...owner, messageId: original.messageId })).toBe(true)
    expect(await q.hasInputClaim({ ...owner, submissionId: '!prompt' })).toBe(true)
    expect(await q.hasInputClaim({ ...owner, agentSessionId: 'other', messageId: original.messageId })).toBe(false)
    expect(await q.hasInputClaim({ ...owner, submissionId: original.messageId, messageId: '!prompt' })).toBe(false)
    expect(await q.hasInputClaim({ ...owner, messageId: reference.messageId })).toBe(false)
    const measure = async () => {
      const reader = new DurableAgentMuxMessageQueue(q.path), plans: string[] = []
      const prepare = DatabaseSync.prototype.prepare
      let calls = 0, bytes = 0
      const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
        const statement = prepare.call(this, sql)
        if (!/FROM input_intents /iu.test(sql)) return statement
        for (const method of ['get', 'all'] as const) {
          const execute = statement[method].bind(statement)
          vi.spyOn(statement, method).mockImplementation(((...args: SQLInputValue[]) => {
            const value = execute(...args)
            calls++
            bytes += Buffer.byteLength(JSON.stringify(value) ?? '')
            plans.push(...prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => String(row.detail)))
            return value
          }) as typeof statement[typeof method])
        }
        return statement
      })
      try {
        expect(await reader.hasInputClaim({ ...owner, submissionId: 'new', messageId: 'new-message' })).toBe(false)
        expect(plans.some(plan => plan.includes('input_id>? AND input_id<?'))).toBe(true)
        expect(plans.some(plan => plan.includes('input_id=?'))).toBe(true)
        expect(plans.every(plan => plan.startsWith('SEARCH '))).toBe(true)
        return { calls, bytes }
      } finally { spy.mockRestore() }
    }
    const small = await measure()
    for (let i = 0; i < 16; i++) await append('other-' + i)
    const neighbor = 'recipient",]\\临近'
    await prompt(neighbor, 'a', 'new')
    expect(await q.hasInputClaim({ ...owner, agentSessionId: neighbor, submissionId: 'new' })).toBe(true)
    expect(await measure()).toEqual(small)
    const runs = ['a', 'a",]\\', 'run-recipient-2', '非 ASCII']
    for (const run of runs) await prompt(owner.agentSessionId, run, run)
    const many = await measure()
    expect(many.calls).toBeLessThanOrEqual(small.calls + 2 * runs.length)
    expect(many.bytes - small.bytes).toBeLessThan(400)
    for (const run of runs) expect(await q.hasInputClaim({ ...owner, submissionId: run })).toBe(true)
    expect(await q.inspectInput({ key: original.input!.intent.key })).toEqual(original.input)
    expect(await q.inspectInput({ key: pending!.intent.key })).toEqual(pending)
  })

  it('satisfies the public delivery persistence contract with independent SQLite clients', async () => {
    const original = await queue()
    const expectedRun = { runId: 'run-recipient' }
    const saved = await original.savePromptInput({
      key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId: 'contract' },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'disposable journal', authorHuman: true, recoveryAuthorization: 'local-human' }
    })
    await verifyPersistence({
      keys: inputKeys, ref: saved!.control.ref, sameWaiting: isDeepStrictEqual,
      waiting: { phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored' },
      open: () => new DurableAgentMuxMessageQueue(original.path)['inputPersistence']()
    })
    const reopened = new DurableAgentMuxMessageQueue(original.path)
    const final = await reopened.inspectInput({ key: saved!.intent.key })
    expect(final!.control.ref.waitGeneration).toBe(3)
    expect(await reopened.resolveInputOwnerKey(final!.control.deliveryKey!)).toEqual(saved!.intent.key)
  })

  it.each([false, true])('reserves a pending retry across stops and a second SQLite owner, rebuild=%s', async rebuild => {
    const original = await queue(), peer = new DurableAgentMuxMessageQueue(original.path)
    const expectedRun = { runId: 'run-recipient' }
    const save = (owner: DurableAgentMuxMessageQueue, submissionId: string) => owner.savePromptInput({
      key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'pending attempt', authorHuman: true, recoveryAuthorization: 'local-human' }
    })
    const saved = (await save(original, 'original'))!, { ref } = saved.control
    const gate = await original.authorizeInputDispatch(ref)
    const next = (await original.retryInputWaiting(ref, async (_, id) => gate!.gateId === id))!
    const pending = (await peer.inspectInput({ key: ref.key }))!.control
    const physical = { ...ref.key, attemptId: pending.retry!.attemptId }
    expect(pending.ref).toEqual(next)
    await peer.stopInputWaiting(next, 'pause', false)
    if (rebuild) {
      const db = new DatabaseSync(original.path)
      try { db.exec('DROP TABLE IF EXISTS input_retry_slots') } finally { db.close() }
    }
    await expect(save(peer, physical.attemptId)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    const reopened = new DurableAgentMuxMessageQueue(original.path)
    const resumed = await reopened.reenableInputWaiting(next)
    await expect(save(peer, physical.attemptId)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    const link = await reopened.authorizeInputDispatch(resumed, undefined, {
      key: physical, claimsAbsent: async () => true, assertTarget: async () => {}
    })
    expect(link).toMatchObject({ ref: resumed, deliveryKey: physical })
    expect(await peer.resolveInputOwnerKey(physical)).toEqual(ref.key)
    await expect(save(peer, physical.attemptId)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  })

  it('rebuilds pending retries on simultaneous process reopen and grants each original gate at most once', async () => {
    const original = await queue()
    const expectedRun = { runId: 'run-recipient' }
    const pending = async (submissionId: string) => {
      const saved = (await original.savePromptInput({
        key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId },
        execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
        environment: { providerId: 'fixture', executorId: 'local' },
        source: { kind: 'prompt', prompt: submissionId, authorHuman: true, recoveryAuthorization: 'local-human' }
      }))!
      const gate = (await original.authorizeInputDispatch(saved.control.ref))!
      await original.retryInputWaiting(saved.control.ref, async (_, id) => gate.gateId === id)
      return (await original.inspectInput({ key: saved.intent.key }))!
    }
    const first = await pending('first'), second = await pending('second')
    const physical = (entry: typeof first) => ({ ...entry.intent.key, attemptId: entry.control.retry!.attemptId })
    const collision = { ...first.intent, key: { ...first.intent.key, submissionId: physical(first).attemptId } }
    const db = new DatabaseSync(original.path)
    try { db.exec('DROP TABLE input_retry_slots; DROP TABLE input_waiting') } finally { db.close() }
    const [left, right] = await simultaneousReopen(original.path, JSON.stringify({ collision, first: first.control, second: second.control }))
    for (const owner of [left, right]) expect(owner.refs).toEqual([first.control.ref, second.control.ref])
    const winners = [left.gate, right.gate].filter(Boolean)
    expect(winners).toHaveLength(1)
    expect(winners[0]).toMatchObject({ ref: first.control.ref, deliveryKey: physical(first) })
    expect(left.checks + right.checks).toBe(right.race ? 2 : 1)
    const reopened = new DurableAgentMuxMessageQueue(original.path)
    const current = await reopened.inspectInput({ key: first.intent.key })
    expect(current).toMatchObject({ intent: first.intent, control: { ...winners[0], state: 'dispatch-authorized' } })
    expect(await reopened.resolveInputOwnerKey(physical(first))).toEqual(first.intent.key)
    expect(left.race.outcome).toBe(right.race ? 'observation-stopped' : 'stopped-before-dispatch')
    expect(await reopened.stopInputWaiting(second.control.ref, 'stop-once', true)).toEqual(left.race)
    const other = await reopened.inspectInput({ key: second.intent.key })
    expect(other?.control).toMatchObject(right.race
      ? { ref: second.control.ref, state: 'dispatch-authorized', gateId: right.race.gateId, deliveryKey: physical(second) }
      : { ref: second.control.ref, state: 'stopped-before-dispatch' })
    expect(await reopened.readRestorablePromptInputs()).toEqual([])
  }, 30_000)

  it('recovers one native handoff in two new Core processes with one claim and one writer call', async () => {
    const { path } = await queue()
    await reopenProcess(path, 'seed')
    const gate = JSON.parse(await readFile(path + '.gate', 'utf8'))
    const owners = await simultaneousReopen(path)
    expect(owners.map(owner => owner.lease).sort()).toEqual(['acquired', 'busy'])
    for (const { before, after } of owners) {
      expect(before).toMatchObject({ ref: gate.ref, control: { gateId: gate.gateId }, admission: null, continuation: 'continue-handoff' })
      expect(after).toMatchObject({ ref: gate.ref, control: before.control, status: 'admitted',
        admission: { admission: { inputDispatch: gate, native: { outcome: 'admitted', turnId: 'original-turn' } } } })
    }
    const writes = (await readFile(path + '.effects', 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(writes).toEqual([{ pid: owners.find(owner => owner.lease === 'acquired').pid,
      prompt: expect.stringContaining('Original claim once'), plan: owners[0].before.control.handoff.carrier.plan }])
  }, 45_000)

  it('retains independent inputs when importing a historical conflict with a pending retry', async () => {
    const original = await queue(), expectedRun = { runId: 'original-run' }
    const saved = (await original.savePromptInput({
      key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId: 'original' },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'historical retry', authorHuman: true, recoveryAuthorization: 'local-human' }
    }))!
    const { ref } = saved.control, gate = await original.authorizeInputDispatch(ref)
    const next = (await original.retryInputWaiting(ref, async (_, id) => gate!.gateId === id))!
    const pending = (await original.inspectInput({ key: ref.key }))!.control
    const records = await original.readJournal()
    // Before reservations, another original could use the retry ID between issuance and dispatch.
    if (ref.key.kind !== 'prompt') throw new Error('Expected the original prompt')
    const other = { ...ref.key, submissionId: pending.retry!.attemptId }
    const conflict = { kind: 'input-intent', sequence: records.length + 1, at: saved.recordedAt,
      intent: { ...saved.intent, key: other } }
    const legacy = new DurableAgentMuxMessageQueue(join(dirname(original.path), 'prior.ndjson'))
    await writeFile(legacy.path, [...records, conflict].map(record => JSON.stringify(record)).join('\n') + '\n')
    expect(await legacy.readJournal()).toEqual([...records, conflict])
    expect((await legacy.inspectInput({ key: other }))?.intent.key).toEqual(other)
    expect((await legacy.inspectInput({ key: ref.key }))?.control).toEqual(pending)
    await expect(legacy.authorizeInputDispatch(next, undefined, {
      key: { ...ref.key, attemptId: other.submissionId }, claimsAbsent: async () => true, assertTarget: async () => {}
    })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    expect(await legacy.readJournal()).toEqual([...records, conflict])
    const independent = await legacy.savePromptInput({ ...saved.intent, key: { ...ref.key, submissionId: 'independent' } })
    expect(await legacy.authorizeInputDispatch(independent!.control.ref)).toBeTruthy()
  })

  it('seeks past isolated history on a cold waiting page and retries the same cut after a failed read', async () => {
    const original = await queue()
    const save = (submissionId: string, agentSessionId = 'recipient') => {
      const expectedRun = { runId: 'run-' + agentSessionId }
      return original.savePromptInput({
        key: { kind: 'prompt', agentSessionId, expectedRun, submissionId },
        execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
        environment: { providerId: 'fixture', executorId: 'local' },
        source: { kind: 'prompt', prompt: submissionId, authorHuman: true, recoveryAuthorization: 'local-human' }
      })
    }
    const seed = (await save('original'))!
    // Populate the disposable journal in one transaction so the probe measures
    // actual SQLite reads without thousands of durable fixture commits.
    const db = new DatabaseSync(original.path)
    try {
      db.exec('BEGIN')
      const record = db.prepare('INSERT INTO records VALUES (?, ?)')
      const intent = db.prepare('INSERT INTO input_intents VALUES (?, ?, ?, ?)')
      const waiting = db.prepare('INSERT INTO input_waiting VALUES (?, ?, ?)')
      for (let i = 1; i <= 8192; i++) {
        const sequence = seed.sequence + i
        const key = { ...seed.intent.key, submissionId: 'held-' + i }
        const id = agentInputJournalKey(key)
        record.run(sequence, JSON.stringify({ kind: 'input-intent', sequence, intent: { ...seed.intent, key }, at: seed.recordedAt }))
        intent.run(id, key.agentSessionId, sequence, sequence)
        waiting.run(id, key.agentSessionId, sequence)
      }
      db.exec('COMMIT')
    } finally { db.close() }
    const frontier = await original['holdRestoredInputs']('restore', 'a'.repeat(64), 'b'.repeat(64))
    const first = (await save('first'))!, other = (await save('neighbor', 'other'))!, last = (await save('last'))!
    const reader = new DurableAgentMuxMessageQueue(original.path)
    const io = await messageJournalIo()
    try {
      io.target(await realpath(original.path))
      io.reset()
      io.fault('read')
      await expect(reader.readRestorablePromptInputs(0, 1)).rejects.toThrow()
      expect(io.stats().failures).toBeGreaterThan(0)
      for (const recipient of [undefined, 'recipient']) {
        io.reset()
        expect(await reader.readRestorablePromptInputs(frontier, 1, recipient)).toEqual([first])
        const direct = io.stats()
        io.reset()
        expect(await reader.readRestorablePromptInputs(0, 1, recipient)).toEqual([first])
        const cold = io.stats()
        expect(cold.writes).toBe(0)
        expect(direct.readBytes).toBeGreaterThan(0)
        expect(cold.readBytes).toBeLessThanOrEqual(direct.readBytes + 16_384)
        expect(await reader.readRestorablePromptInputs(first.sequence, 1, recipient)).toEqual([recipient ? last : other])
        expect(await reader.readRestorablePromptInputs(last.sequence, 1, recipient)).toEqual([])
      }
    } finally { await io.close() }
    expect(await reader.inspectInput({ key: seed.intent.key })).toEqual(seed)
  })

  it('rolls back a stopped control if its SQLite receipt fails, then commits the same stop once after reopen', async () => {
    const original = await queue()
    const expectedRun = { runId: 'run-recipient' }
    const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun, submissionId: 'saved' }
    const saved = await original.savePromptInput({
      key, execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'keep this input', authorHuman: true, recoveryAuthorization: 'local-human' }
    })
    const ref = saved!.control.ref
    const before = await original.readJournal()
    const changeFixture = (sql: string) => {
      const db = new DatabaseSync(original.path)
      try { db.exec(sql) } finally { db.close() }
    }
    changeFixture(`CREATE TRIGGER fail_receipt BEFORE INSERT ON input_stops
      WHEN EXISTS (SELECT 1 FROM input_intents WHERE input_id = NEW.input_id AND control_sequence > intent_sequence)
      BEGIN SELECT RAISE(ABORT, 'stop receipt unavailable'); END`)
    try {
      await expect(original.stopInputWaiting(ref, 'stop-once', false)).rejects.toMatchObject({
        code: 'MESSAGE_QUEUE_UNAVAILABLE', storageFailure: { stage: 'append', transactionOutcome: 'not_committed' },
        cause: { message: 'stop receipt unavailable' }
      })
    } finally { changeFixture('DROP TRIGGER fail_receipt') }
    const reopened = new DurableAgentMuxMessageQueue(original.path)
    expect(await reopened.readJournal()).toEqual(before)
    expect(await reopened.readRestorablePromptInputs()).toMatchObject([{ control: { state: 'enabled', ref } }])
    const receipt = await reopened.stopInputWaiting(ref, 'stop-once', false)
    expect(receipt).toMatchObject({ ref, outcome: 'stopped-before-dispatch' })
    const reader = new DurableAgentMuxMessageQueue(original.path)
    expect(await reader.stopInputWaiting(ref, 'stop-once', true)).toEqual(receipt)
    expect(await reader.readRestorablePromptInputs()).toEqual([])
    expect((await reader.readJournal()).slice(before.length)).toMatchObject([
      { kind: 'input-control', control: { state: 'stopped-before-dispatch', ref } },
      { kind: 'input-stop', receipt }
    ])
  })

  it('saves one first prompt condition in the existing journal across competing instances and restart', async () => {
    const first = await queue()
    const message = await first.append(input({ messageId: 'prompt-intent' }))
    expect(message.promptCondition).toBeNull()
    const capture = vi.fn(async () => ({ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'predecessor' }))
    const other = new DurableAgentMuxMessageQueue(first.path)
    const later = vi.fn(async () => ({ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'later-admission' }))
    expect(await Promise.all([first.preparePrompt(message.messageId, capture), other.preparePrompt(message.messageId, later)]))
      .toEqual([{ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'predecessor' },
        { expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'predecessor' }])
    expect(capture).toHaveBeenCalledOnce()
    expect(later).toHaveBeenCalledOnce()
    later.mockClear()
    await first.recordDeliveryIssue(message.messageId, 'Control ACK lost', 200)
    const reopened = new DurableAgentMuxMessageQueue(first.path)
    expect(await reopened.preparePrompt(message.messageId, later)).toEqual({
      expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'predecessor' })
    expect(later).not.toHaveBeenCalled()
    const journal = await reopened.readJournal()
    expect(journal.map(record => record.kind)).toEqual(['message', 'prompt-condition', 'delivery-issue'])
    expect((await reopened.listAfter())[0]).toMatchObject({ envelope: message.envelope,
      promptCondition: { expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'predecessor' } })
  })

  it('does not prepare a historical message with no proof that it preceded the first RPC', async () => {
    const durable = await queue()
    const message = await durable.append(input({ messageId: 'historical' }))
    const records = await durable.readJournal()
    const first = records[0]
    expect(first?.kind).toBe('message')
    if (first?.kind !== 'message') throw new Error('Expected the actual original message record')
    const { promptCondition: _condition, ...historical } = first
    const historicalPath = join(dirname(durable.path), 'original-history.ndjson')
    await writeFile(historicalPath, JSON.stringify(historical) + '\n')
    const reopened = new DurableAgentMuxMessageQueue(historicalPath)
    const capture = vi.fn(async () => ({ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: null }))
    await expect(reopened.preparePrompt(message.messageId, capture)).rejects.toMatchObject({
      code: 'AGENT_PROMPT_INPUT_UNCONFIRMED', detail: 'unknown' })
    expect(capture).not.toHaveBeenCalled()
    await expect(reopened.readJournal()).resolves.toEqual([historical])
    expect((await reopened.listAfter())[0]?.envelope).toEqual(message.envelope)
  })

  it('retains an unprepared message when capture fails before any possible RPC', async () => {
    const durable = await queue()
    const message = await durable.append(input({ messageId: 'not-dispatched' }))
    await expect(durable.preparePrompt(message.messageId, async () => { throw new Error('Snapshot unavailable') }))
      .rejects.toThrow('Snapshot unavailable')
    expect((await durable.listAfter())[0]?.promptCondition).toBeNull()
    expect(await durable.readJournal()).toHaveLength(1)
    expect(await durable.preparePrompt(message.messageId, async () => ({
      expectedRun: { runId: 'run-recipient' }, afterSubmissionId: null
    }))).toEqual({ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: null })
    expect((await durable.readJournal()).map(record => record.kind)).toEqual(['message', 'prompt-condition'])
  })

  it('keeps unrelated writes available during observation and preserves the first saved condition', async () => {
    const durable = await queue(), peer = new DurableAgentMuxMessageQueue(durable.path)
    const message = await durable.append(input({ messageId: 'slow-target' }))
    let release!: () => void, observed!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { observed = resolve })
    const first = durable.preparePrompt(message.messageId, async () => {
      observed(); await gate
      return { expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'earlier-read' }
    })
    await started
    let accepted = false
    const other = peer.append(input({ messageId: 'unrelated-message', operationId: 'unrelated-operation' })).then(receipt => {
      accepted = true; return receipt
    })
    try {
      await vi.waitFor(() => expect(accepted).toBe(true))
      const winner = { expectedRun: { runId: 'run-recipient' }, afterSubmissionId: 'first-saved' }
      expect(await peer.preparePrompt(message.messageId, async () => winner)).toEqual(winner)
      release()
      expect(await first).toEqual(winner)
      const records = await durable.readJournal()
      expect(records.filter(record => record.kind === 'prompt-condition')).toEqual([
        expect.objectContaining({ messageId: message.messageId, condition: winner })])
      expect((await durable.listAfter()).map(record => record.envelope.messageId)).toEqual(['slow-target', 'unrelated-message'])
    } finally { release(); await Promise.allSettled([first, other]) }
  })

  it('freezes channel and device on the existing journal without rewriting old origin facts', async () => {
    const durable = await queue()
    const sourceDevice = { hostId: 'host', deviceId: 'device', name: 'Approved device' }
    const original = input({ messageId: 'frozen-origin', sourceChannel: 'cli', sourceDevice })
    const receipt = await durable.append(original)
    sourceDevice.name = 'Edited outside the queue'
    const reopened = new DurableAgentMuxMessageQueue(durable.path)
    const restored = (await reopened.listAfter())[0]!
    expect(restored.sourceChannel).toBe('cli')
    expect(restored.sourceDevice).toEqual({ hostId: 'host', deviceId: 'device', name: 'Approved device' })
    expect(receipt.sourceDevice).toEqual(restored.sourceDevice)
    await expect(reopened.append({ ...original, sourceChannel: 'api' })).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })
    expect(await reopened.listAfter()).toHaveLength(1)
  })

  it('preserves original intent and the last proven state across unknown Control outcomes', async () => {
    const durable = await queue()
    const message = await durable.append(input({ messageId: 'control-uncertain' }))
    const condition = await durable.preparePrompt(message.messageId, async () => ({ expectedRun: { runId: 'run-recipient' }, afterSubmissionId: null }))
    await durable.recordDeliveryIssue(message.messageId, 'Control ACK missing', 100)
    await durable.recordDeliveryIssue(message.messageId, 'Retry result unknown\nControl reply closed', 200)
    const reopened = new DurableAgentMuxMessageQueue(durable.path)
    expect(await reopened.listAfter()).toEqual([{ sequence: message.sequence, envelope: message.envelope,
      promptCondition: condition, execution: 'default', delivery: { state: 'queued', at: message.envelope.createdAt, reason: 'Retry result unknown\nControl reply closed' } }])
    expect((await reopened.readJournal()).filter(record => record.kind === 'delivery-issue')).toEqual([
      { kind: 'delivery-issue', sequence: 3, messageId: message.messageId, at: 100, reason: 'Control ACK missing' },
      { kind: 'delivery-issue', sequence: 4, messageId: message.messageId, at: 200, reason: 'Retry result unknown\nControl reply closed' }
    ])
    const queuedBytes = await readFile(durable.path, 'utf8')
    await expect(reopened.recordDeliveryIssue(message.messageId, 'Invalid diagnostic time', Number.NaN)).rejects.toMatchObject({
      code: 'MESSAGE_ENVELOPE_INVALID' })
    expect(await readFile(durable.path, 'utf8')).toBe(queuedBytes)
    const delivered = await reopened.recordDelivery(message.messageId, 'delivered', 300)
    expect(delivered.delivery).toEqual({ state: 'delivered', at: 300 })
    const before = await readFile(durable.path, 'utf8')
    expect(await durable.recordDeliveryIssue(message.messageId, 'Late failed Control response', 400)).toEqual(delivered)
    expect(await durable.recordDelivery(message.messageId, 'delivered', 500)).toEqual(delivered)
    expect(await readFile(durable.path, 'utf8')).toBe(before)
    expect((await durable.listAfter())[0]?.promptCondition).toEqual(condition)
  })

  it('refuses an invalid delivery transition before changing the durable journal', async () => {
    const durable = await queue()
    const message = await durable.append(input({ messageId: 'terminal-delivery' }))
    await durable.recordDelivery(message.messageId, 'failed', 100, 'A proven terminal failure')
    const before = await readFile(durable.path, 'utf8')
    await expect(durable.recordDelivery(message.messageId, 'delivered', 200)).rejects.toMatchObject({
      code: 'AGENT_DELIVERY_STATE_INVALID' })
    expect(await readFile(durable.path, 'utf8')).toBe(before)
    expect(await new DurableAgentMuxMessageQueue(durable.path).listAfter()).toEqual(await durable.listAfter())
  })

  it('uses a durable Core state location separate from the ctxmux artifact endpoint by default', () => {
    expect(defaultAgentMuxMessageQueuePath()).not.toContain(defaultAgentMuxRuntimeDirectory())
    expect(defaultAgentMuxMessageQueuePath()).toMatch(/global-messages\.ndjson$/u)
  })

  it('keeps sender and recipient facts directional, distinct from requestId, and preserves body on reopen', async () => {
    const first = await queue()
    const left = await first.append(input())
    const right = await first.append(input({ operationId: 'request-2', sender: { kind: 'agent-session', agentSessionId: 'recipient' }, recipient: { kind: 'agent-session', agentSessionId: 'sender' } }))

    expect(left.messageId).not.toBe(left.envelope.operationId)
    expect(left.envelope.sender).toEqual({ kind: 'agent-session', agentSessionId: 'sender' })
    expect(left.envelope.recipient).toEqual({ kind: 'agent-session', agentSessionId: 'recipient' })
    expect(right.envelope.sender).toEqual({ kind: 'agent-session', agentSessionId: 'recipient' })
    expect(right.envelope.recipient).toEqual({ kind: 'agent-session', agentSessionId: 'sender' })
    expect(left.envelope.body).toBe('<amux from="sender">keep this exact body</amux>')

    const reopened = new DurableAgentMuxMessageQueue(first.path)
    const replay = await reopened.listAfter(0)
    expect(replay).toHaveLength(2)
    expect(replay.map((item) => item.sequence)).toEqual([1, 2])
    expect(replay[0]!.envelope.body).toBe(left.envelope.body)
  })

  it('is idempotent for the same operation and rejects a conflicting message id', async () => {
    const durable = await queue()
    const first = await durable.append(input({ messageId: 'message-1' }))
    const retry = await durable.append(input({ messageId: 'message-1' }))
    expect(retry).toMatchObject({ queueId: first.queueId, receiptId: first.receiptId, messageId: 'message-1', sequence: 1 })
    await expect(durable.append(input({ messageId: 'message-2' }))).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })
    expect(await durable.listAfter(0)).toHaveLength(1)
  })

  it('reopens the original receipt when a retry uses a new operation and timestamp', async () => {
    const durable = await queue()
    const first = await durable.append(input({ messageId: 'stable-message', operationId: 'first-op', createdAt: 100 }))
    const retry = await durable.append(input({ messageId: 'stable-message', operationId: 'retry-op', createdAt: 999 }))
    expect(retry.receiptId).toBe(first.receiptId)
    expect(await durable.readJournal()).toHaveLength(1)
  })

  it('reclaims a malformed stale lock after a writer crash', async () => {
    const durable = await queue()
    const lockPath = `${durable.path}.lock`
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(lockPath, 'dead writer metadata')
    const old = new Date(Date.now() - 60_000)
    await utimes(lockPath, old, old)
    await expect(durable.append(input({ messageId: 'after-crash' }))).resolves.toMatchObject({ sequence: 1 })
  })

  it('replays an unacked non-empty batch and fences stale acknowledgements', async () => {
    const durable = await queue()
    await durable.append(input({ messageId: 'message-1' }))
    await durable.append(input({ operationId: 'request-2', messageId: 'message-2', body: 'second' }))
    const reader = { consumerId: 'recipient', readerRun: { runId: 'reader-run' } }
    const authorize = async () => {}
    const batch = await durable.check({ ...reader, limit: 1 }, authorize)
    expect(batch.messages).toHaveLength(1)
    expect(batch.generation).toBe(1)
    const reopened = new DurableAgentMuxMessageQueue(durable.path)
    const replay = await reopened.check({ ...reader, limit: 99 }, authorize)
    expect(replay.messages.map((item) => item.envelope.messageId)).toEqual(['message-1'])
    await expect(reopened.ack({ ...reader, generation: replay.generation + 1 }, authorize)).rejects.toMatchObject({ code: 'AGENT_DELIVERY_GENERATION_STALE' })
    await reopened.ack({ ...reader, generation: replay.generation }, authorize)
    await expect(reopened.ack({ ...reader, generation: replay.generation }, authorize)).rejects.toMatchObject({ code: 'AGENT_DELIVERY_GENERATION_STALE' })
    const next = await reopened.check({ ...reader, limit: 99 }, authorize)
    expect(next.messages.map((item) => item.envelope.messageId)).toEqual(['message-2'])
  })

  it('keeps delivery failures and their reasons in the append-only audit after reopen', async () => {
    const durable = await queue()
    const appended = await durable.append(input())
    await durable.recordDelivery(appended.messageId, 'failed', 120, 'recipient session stopped')
    const reopened = new DurableAgentMuxMessageQueue(durable.path)
    const journal = await reopened.readJournal()
    expect(journal.map((record) => record.sequence)).toEqual([1, 2])
    expect(journal[1]).toMatchObject({ kind: 'delivery', messageId: appended.messageId, state: 'failed', reason: 'recipient session stopped' })
    expect((await reopened.listAfter(0))[0]!.delivery).toMatchObject({ state: 'failed', reason: 'recipient session stopped' })
  })

  it('serializes concurrent queue instances on one durable path with one global sequence', async () => {
    const first = await queue()
    const second = new DurableAgentMuxMessageQueue(first.path)
    const [left, right] = await Promise.all([
      first.append(input({ operationId: 'concurrent-left-op', messageId: 'concurrent-left' })),
      second.append(input({ operationId: 'concurrent-right-op', messageId: 'concurrent-right' }))
    ])
    expect(new Set([left.sequence, right.sequence])).toEqual(new Set([1, 2]))
    const reopened = new DurableAgentMuxMessageQueue(first.path)
    expect((await reopened.listAfter(0)).map((item) => item.sequence)).toEqual([1, 2])
  })


  it('serializes concurrent OS processes on one durable path', async () => {
    const first = await queue()
    const modulePath = fileURLToPath(new URL('../src/agent-global-message-queue.ts', import.meta.url))
    const script = `import { DurableAgentMuxMessageQueue } from ${JSON.stringify(modulePath)}; const q = new DurableAgentMuxMessageQueue(process.env.QUEUE_PATH); const original = JSON.parse(process.env.QUEUE_INPUT); for (let attempt = 0; ; attempt++) { try { await q.append(original); break } catch (error) { if (error.code !== 'MESSAGE_QUEUE_BACKPRESSURE' || attempt >= 199) throw error; await new Promise(resolve => setTimeout(resolve, 5)) } }`
    const launch = (suffix: string) => exec(process.execPath, ['--experimental-loader', fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url)), '--input-type=module', '--eval', script], {
      env: { ...process.env, QUEUE_PATH: first.path, QUEUE_INPUT: JSON.stringify(input({ operationId: `process-${suffix}-op`, messageId: `process-${suffix}` })) }
    })
    await Promise.all([launch('left'), launch('right')])
    expect((await new DurableAgentMuxMessageQueue(first.path).listAfter(0)).map((item) => item.sequence)).toEqual([1, 2])
  })

  it('reclaims one stale lock safely before sixteen independent writers append', async () => {
    const first = await queue()
    const lockPath = `${first.path}.lock`
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(lockPath, JSON.stringify({ pid: 99_999_999, acquiredAt: Date.now() - 60_000 }))
    const modulePath = fileURLToPath(new URL('../src/agent-global-message-queue.ts', import.meta.url))
    const script = `import { DurableAgentMuxMessageQueue } from ${JSON.stringify(modulePath)}; const q = new DurableAgentMuxMessageQueue(process.env.QUEUE_PATH); const original = JSON.parse(process.env.QUEUE_INPUT); for (let attempt = 0; ; attempt++) { try { await q.append(original); break } catch (error) { if (error.code !== 'MESSAGE_QUEUE_BACKPRESSURE' || attempt >= 199) throw error; await new Promise(resolve => setTimeout(resolve, 5)) } }`
    const launch = (index: number) => exec(process.execPath, ['--experimental-loader', fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url)), '--input-type=module', '--eval', script], {
      env: { ...process.env, QUEUE_PATH: first.path, QUEUE_INPUT: JSON.stringify(input({ operationId: `stale-${index}-op`, messageId: `stale-${index}`, sender: { kind: 'agent-session', agentSessionId: `sender-${index}` } })) }
    })
    await Promise.all(Array.from({ length: 16 }, (_, index) => launch(index)))
    const records = await new DurableAgentMuxMessageQueue(first.path).listAfter(0)
    expect(records).toHaveLength(16)
    expect(records.map((item) => item.sequence)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1))
    expect(new Set(records.map((item) => item.envelope.sender.kind === 'agent-session' ? item.envelope.sender.agentSessionId : '')).size).toBe(16)
  })

  it('rejects requestId masquerading as messageId and malformed envelope fields', () => {
    expect(() => validateAgentMuxMessageEnvelope({ ...input(), schema: 'agentmux.a2a.v1', messageId: 'request-1' })).toThrow('Control request id')
    expect(() => validateAgentMuxMessageEnvelope({ ...input(), schema: 'agentmux.a2a.v1', messageId: 'message-2', body: undefined })).toThrow('Message body')
  })
})
