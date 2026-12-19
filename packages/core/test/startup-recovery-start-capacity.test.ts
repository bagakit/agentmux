import { backgroundWriteReserveBytes, idleStartupPressure } from '../src/background-resource-pressure.js'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import { AgentSessionContinuitySupervisor, startupBackgroundReceipt, startupStartDependency } from '../src/agent-session-recovery/supervisor.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxError } from '../src/errors.js'
import type { CtxmuxAdapterRun } from '../src/ctxmux-run-adapter.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Private Start capacity fixture cleanup failed')
})

async function capacityFixture(ids: string[], beforeStart: (id: string, operationId: string) => Promise<void>) {
  const fixture = await rpcOwnerFixture(ids)
  cleanup.push(fixture.close)
  const provider = fixture.client.providers.get('codex')
  const core = fixture.client as unknown as {
    registry: { update(id: string, run: { runId: string }, change: (session: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession): Promise<unknown> }
    recovery: { continuitySupervisor: { idleStartUnderPressure(): Promise<boolean>; readyStartupStarts: ReadonlyMap<string, unknown> } }
    kernel: {
      creationRuntimeIdentity(): unknown
      status(id: string): Promise<CtxmuxAdapterRun>
      list(): Promise<CtxmuxAdapterRun[]>
      inspectPreparedStart(spec: unknown, operation: string): Promise<CtxmuxAdapterRun | null>
      startPrepared(spec: { program: string; args: string[] }, operation: string): Promise<CtxmuxAdapterRun>
    }
    probePreparedAgent(): Promise<unknown>
    ensureTerminalHandshakeOrDegrade(value: unknown): Promise<unknown>
    hookServer: {
      isRunning(): boolean
      createBinding(session: string, provider: string, id: string): unknown
    }
  }
  const oldRun = (id: string) => ({ runId: 'run-' + id })
  for (const id of ids) {
    await core.registry.update(id, oldRun(id), session => {
      const at = Date.now(), nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-' + id,
        transcriptPath: join(fixture.root, id + '.jsonl') }
      return { ...session, updatedAt: at, nativeHandle,
        semanticStatus: { state: 'done', source: 'native-transcript', observedAt: at, nativeTurnId: 'original-turn' },
        nativeTurnEnds: { run: oldRun(id), providerId: 'codex', nativeHandle,
          turns: { 'original-turn': { recordId: 'original-end', nativeObservedAt: at, observedAt: at } } } }
    })
  }

  const starts: Array<{ id: string; operation: string }> = []
  const observations: string[] = []
  const replacements = new Map<string, CtxmuxAdapterRun>()
  core.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'fixture-runtime', instanceId: 'fixture-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
  core.kernel.status = async id => {
    const replacement = replacements.get(id)
    if (replacement) return replacement
    const original = fixture.run(id)
    return id === oldRun('healthy').runId ? original : { ...original, state: { type: 'interrupted', reason: 'daemon_restart' } }
  }
  core.kernel.list = async () => [...replacements.values()]
  core.kernel.inspectPreparedStart = async (_spec, operation) => { observations.push(operation); return null }
  core.kernel.startPrepared = async (spec, operation) => {
    const id = ids.find(value => spec.args.includes('native-' + value))
    if (id === undefined) throw new Error('Runtime Start did not name an original native Session')
    starts.push({ id, operation })
    await beforeStart(id, operation)
    const resumed: CtxmuxAdapterRun = { ...fixture.run('resumed-' + id), program: spec.program, args: spec.args, lifecycleOperationId: operation }
    replacements.set(resumed.runId, resumed)
    return resumed
  }
  core.probePreparedAgent = async () => ({ providerId: provider.id, executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities })
  core.ensureTerminalHandshakeOrDegrade = async value => value
  core.hookServer.isRunning = () => true
  core.hookServer.createBinding = (_session, _provider, bindingId) => ({ bindingId, endpoint: {
    url: 'http://127.0.0.1:0', token: 'token'.padEnd(43, 'T') }, bindRun: async () => {}, close: async () => {} })

  const hosted = await hostedTestClient(fixture.client)
  cleanup.push(hosted.dispose)
  const request = (id: string, trigger: 'startup' | 'manual' = 'startup') => ({
    agentSessionId: id, expectedRun: oldRun(id), operationId: trigger + '-' + id, trigger,
    policy: { reminderMode: 'off' as const, recheckMaxAttempts: 0, retryMaxAttempts: 0 }
  })
  const holdFirst = (release: () => void) => {
    const first = hosted.sdk.ensureAgentContinuity(request('first'))
    void first.catch(() => {})
    cleanup.push(async () => { release(); await first.catch(() => {}) })
    return first
  }
  const startedIds = () => starts.map(start => start.id)
  return { core, fixture, hosted, request, holdFirst, oldRun, starts, startedIds, observations }
}

async function pendingCapacitySessions(entries: Array<[id: string, executorRevision: string]>) {
  const fixture = await rpcOwnerFixture(entries.map(([id]) => id))
  cleanup.push(fixture.close)
  return await Promise.all(entries.map(async ([id, executorRevision]) => {
    const session = (await fixture.store.readMetadata(id))!
    const nativeHandle = { kind: 'provider' as const, providerId: session.providerId, sessionId: 'native-' + id }
    const observedAt = Date.now()
    const receipt: AgentMuxContinuityOperation = {
      agentSessionId: id, operationId: 'startup-' + id, kind: 'pending', reason: 'start-capacity', trigger: 'startup',
      previousRun: session.run, nativeTarget: nativeHandle, admittedAt: observedAt, observedAt, rechecks: 0,
      evidence: { kind: 'run-ended', state: 'interrupted', observedAt }, policy: normalizeAgentContinuityPolicy({}),
      supervision: { phase: 'paused', reason: 'start-capacity', activeAttemptOperationId: 'startup-' + id,
        attemptCount: 0, attemptLimit: 1, observedAt }
    }
    return { ...session, nativeHandle, creation: { createOperationId: 'create-' + id, executorRevision, initialPrompt: 'not-requested' as const },
      continuity: receipt, continuityOperations: { [receipt.operationId]: receipt } }
  }))
}

it.each([1, 32])('rebuilds observation order with %i unknown peers without treating a missing Runtime as an exit', async count => {
  const peers = Array.from({ length: count }, (_, i): [string, string] => ['unknown-' + i, 'a'])
  const records = await pendingCapacitySessions([['expired', 'a'], ...peers, ['active', 'a']])
  for (const session of records) {
    const receipt = session.continuity!
    receipt.reason = receipt.supervision!.reason = 'runtime-unverified'
    receipt.evidence = { kind: 'run-unknown', observedAt: receipt.observedAt, message: 'Runtime unavailable' }
    if (session.agentSessionId === 'active' || session.agentSessionId === 'expired') session.semanticStatus = {
      state: 'working', source: 'native-hook', observedAt: session.agentSessionId === 'active'
        ? receipt.observedAt : receipt.observedAt - receipt.policy.confirmedIdleWindowMs - 1
    }
  }
  const sessions = new Map(records.map(session => [session.agentSessionId, session]))
  const readStartup = vi.fn(async (id: string) => sessions.get(id) ?? null)
  const sampled: string[] = []
  const unused = vi.fn(async () => { throw new Error('No Start or other action is permitted while status is unknown') })
  const supervisor = new AgentSessionContinuitySupervisor({
    readStartup,
    status: async session => {
      sampled.push(session.agentSessionId)
      throw new AgentMuxError('Runtime unavailable', 'CTXMUX_DISCONNECTED')
    },
    perform: unused, read: unused, lifecycle: unused, watch: unused, update: unused, failed: vi.fn()
  })
  vi.useFakeTimers()
  try {
    supervisor.restore(records)
    for (let i = 0; i < 3; i++) await vi.advanceTimersToNextTimerAsync()
    expect(sampled).toEqual(['active', 'active', 'expired'])
    expect(readStartup).toHaveBeenCalledTimes(3)
    expect(unused).not.toHaveBeenCalled()
  } finally {
    try { await supervisor.dispose() } finally { vi.useRealTimers() }
  }
})

it('leaves the Start budget available while unrelated qualification reads are pending', async () => {
  const sessions = await pendingCapacitySessions([['slow-a', 'a'], ['slow-b', 'b']])
  const waiting = Promise.withResolvers<AgentMuxStoredAgentSession | null>()
  const readStartup = vi.fn((_id: string) => waiting.promise)
  const neverPerform = vi.fn(async () => { throw new Error('A qualification read has not returned') })
  const supervisor = new AgentSessionContinuitySupervisor({
    readStartup, perform: neverPerform, read: neverPerform, lifecycle: neverPerform, status: neverPerform,
    watch: neverPerform, update: neverPerform, failed: vi.fn()
  })
  cleanup.push(async () => { waiting.resolve(null); await supervisor.dispose() })
  supervisor.restore(sessions)
  await vi.waitFor(() => expect(readStartup.mock.calls).toEqual([['slow-a'], ['slow-b']]), { timeout: 2500 })
  const release = supervisor.tryStartupStart('independent-ready-executor')
  expect(release).toBeTypeOf('function')
  release?.('finished')
  expect(neverPerform).not.toHaveBeenCalled()
})

function qualificationFixture(records: AgentMuxStoredAgentSession[]) {
  const sessions = new Map(records.map(session => [session.agentSessionId, session]))
  const prepared: string[] = [], started: string[] = []
  const unused = async () => { throw new Error('Only the exact Start capacity path is expected') }
  const readStartup = vi.fn(async (id: string) => sessions.get(id) ?? null)
  const supervisor = new AgentSessionContinuitySupervisor({
    readStartup, read: unused, lifecycle: unused, status: unused,
    watch: unused, update: unused, failed: vi.fn(),
    async perform(_input, _intent, _source, _captured, observation) {
      const original = observation!.receipt
      expect(observation?.deferStart).toBeTypeOf('function')
      prepared.push(original.agentSessionId)
      const result = { kind: 'pending' as const, reason: 'start-capacity' as const, agentSessionId: original.agentSessionId,
        previousRun: original.previousRun, evidence: { kind: 'run-ended' as const, state: 'interrupted' as const, observedAt: original.observedAt } }
      observation!.deferStart!(async () => { started.push(original.agentSessionId); return result }, false)
      return { ...result, continuity: original }
    }
  })
  return { supervisor, readStartup, prepared, started }
}

it('lets another dependency reach Start when one dependency has an active Start and a backlog', async () => {
  const records = await pendingCapacitySessions([['a1', 'a'], ['a2', 'a'], ['other', 'b']])
  const [a1, a2, other] = records
  const { supervisor, readStartup, prepared, started } = qualificationFixture(records)
  const release = supervisor.tryStartupStart(startupStartDependency(a1!))!
  cleanup.push(async () => { release('finished'); await supervisor.dispose() })
  supervisor.restore([a1!, a2!])
  await vi.waitFor(() => expect(readStartup).toHaveBeenCalledWith('a2'), { timeout: 4000 })
  supervisor.restore([other!])
  await vi.waitFor(() => expect(started).toEqual(['other']), { timeout: 2500 })
  expect(prepared).toEqual(['a1', 'other'])
})

it('returns obsolete ready places when their original Sessions are busy', async () => {
  const records = await pendingCapacitySessions([['a', 'a'], ['b', 'b'], ['other', 'c']])
  const [a, b, other] = records
  const { supervisor, prepared, started } = qualificationFixture(records)
  const held = Promise.withResolvers<void>()
  const releaseA = supervisor.tryStartupStart(startupStartDependency(a!))!
  let releaseB: typeof releaseA | undefined
  cleanup.push(async () => { releaseA('finished'); releaseB?.('finished'); held.resolve(); await supervisor.dispose() })
  await vi.waitFor(() => {
    releaseB = supervisor.tryStartupStart(startupStartDependency(b!))
    expect(releaseB).toBeTypeOf('function')
  })
  supervisor.restore([a!, b!])
  await vi.waitFor(() => expect(prepared).toEqual(['a', 'b']))
  const busy = ['a', 'b'].map(id => supervisor.serialize(id, () => held.promise))
  releaseA('finished'); releaseB!('finished')
  supervisor.restore([other!])
  await vi.waitFor(() => expect(started).toEqual(['other']), { timeout: 7000 })
  held.resolve()
  await Promise.all(busy)
})

it('restores queued native work before older idle peers while keeping the prepared Start and all original identities', async () => {
  const held = Promise.withResolvers<void>()
  const { core, fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(
    ['first', 'prepared', 'idle', 'work'], async id => { if (id === 'first') await held.promise })
  // The retained activity of the original native writer survives a missing status projection.
  await core.registry.update('work', oldRun('work'), session => {
    const { semanticStatus: _status, ...saved } = session
    return { ...saved, recoveryActivity: { state: 'active', run: session.run, nativeSessionId: 'native-work',
      sourceId: 'original-source', sequence: 2, nativeTurnId: 'new-work', hookReceiptId: 'original-hook', observedAt: saved.updatedAt } }
  })
  const first = holdFirst(held.resolve)
  await vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  for (const id of ['prepared', 'idle', 'work']) {
    await expect(hosted.sdk.ensureAgentContinuity(request(id))).resolves.toMatchObject({
      kind: 'pending', reason: 'start-capacity', continuity: { operationId: 'startup-' + id, supervision: { attemptCount: 0 } }
    })
    if (id === 'prepared') await vi.waitFor(() => expect(core.recovery.continuitySupervisor.readyStartupStarts.has(id)).toBe(true))
  }
  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed' })
  await vi.waitFor(() => expect(startedIds()).toHaveLength(4), { timeout: 8000 })
  expect(startedIds()).toEqual(['first', 'prepared', 'work', 'idle'])
  for (const id of ['work', 'idle']) {
    await vi.waitFor(async () => expect((await fixture.store.readMetadata(id))?.continuityOperations?.['startup-' + id]).toMatchObject({
      kind: 'resumed', agentSessionId: id, previousRun: oldRun(id), newRun: { runId: 'resumed-' + id },
      nativeTarget: { sessionId: 'native-' + id }, supervision: { attemptCount: 1 }
    }))
  }
})

it('preserves the original operation if its idle window expires while checking host pressure', async () => {
  const { core, hosted, request, startedIds, oldRun } = await capacityFixture(['late'], async () => {})
  const original = { ...request('late'), policy: { confirmedIdleWindowMs: 30_000 } }
  const now = Date.now.bind(Date)
  const pressure = vi.spyOn(core.recovery.continuitySupervisor, 'idleStartUnderPressure').mockImplementation(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000)
    return false
  })
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({
    kind: 'pending', reason: 'idle-window-expired', previousRun: oldRun('late'),
    continuity: { operationId: original.operationId, supervision: { attemptCount: 0 } }
  })
  expect(pressure).toHaveBeenCalledOnce()
  expect(startedIds()).toEqual([])
})

it('rechecks the original idle window when a ready recovery reaches Start', async () => {
  const held = Promise.withResolvers<void>()
  const { core, fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(['first', 'late'],
    async id => { if (id === 'first') await held.promise })
  const first = holdFirst(held.resolve)
  await vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  const original = { ...request('late'), policy: { confirmedIdleWindowMs: 30_000 } }
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({ kind: 'pending', reason: 'start-capacity' })
  await vi.waitFor(() => expect(core.recovery.continuitySupervisor.readyStartupStarts.has('late')).toBe(true))

  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000)
  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed' })
  await vi.waitFor(async () => expect(await fixture.store.readMetadata('late')).toMatchObject({
    run: oldRun('late'), continuity: { operationId: original.operationId, kind: 'pending', reason: 'idle-window-expired',
      supervision: { attemptCount: 0 } }
  }), { timeout: 6000 })
  expect(startedIds()).toEqual(['first'])
})

it.each(['temporarily unavailable', 'expired', 'automatic recheck disabled'] as const)(
  'requalifies a retained native predecessor at Start (%s)', async scenario => {
    const held = Promise.withResolvers<void>()
    const { core, fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(['first', 'late', 'other'],
      async id => { if (id === 'first') await held.promise })
    const observedAt = Date.now()
    await core.registry.update('late', oldRun('late'), session => {
      const previousRun = { runId: 'late-original-predecessor' }
      const nativeTarget = session.nativeHandle
      if (nativeTarget?.kind !== 'provider') throw new Error('The fixture has no native predecessor target')
      const predecessor: AgentMuxContinuityOperation = {
        operationId: 'late-original-resume', agentSessionId: 'late', trigger: 'startup',
        policy: normalizeAgentContinuityPolicy({}), kind: 'resumed', reason: 'confirmed-idle',
        admittedAt: observedAt, observedAt, rechecks: 0, previousRun, newRun: session.run, nativeTarget,
        evidence: { kind: 'run-ended', state: 'interrupted', observedAt },
        interruption: { support: 'provider', state: 'not-interrupted', source: 'native-protocol', previousRun,
          nativeTarget, observedAt, nativeObservedAt: observedAt, nativeTurnId: 'original-turn', reason: 'completed' },
        resumedInputBoundary: { initialInputByte: 0 }
      }
      const { semanticStatus: _status, nativeTurnEnds: _ends, ...record } = session
      return { ...record, updatedAt: observedAt,
        nativeBinding: { source: 'semantic-resume-target', run: session.run, observedAt },
        retiredRuns: [previousRun], continuityOperations: { [predecessor.operationId]: predecessor } }
    })
    let readable = true
    const provider = fixture.client.providers.get('codex')
    if (!provider.readPromptExecutionEvidence) throw Error('Missing native execution evidence reader')
    const available = provider as typeof provider & { readPromptExecutionEvidence: typeof provider.readPromptExecutionEvidence }
    const reads = vi.spyOn(available, 'readPromptExecutionEvidence').mockImplementation(async context => {
      if (context.nativeHandle?.sessionId !== 'native-late' || !readable) return null
      return { id: 'confirmed-completion', sourceId: 'original-source', state: 'ended',
        nativeTurnId: 'original-turn', endReason: 'completed', observedAt }
    })
    const predecessorReads = () => reads.mock.calls.filter(([context]) =>
      context.requireCompleteNativeSnapshot && context.nativeHandle?.sessionId === 'native-late').length
    const first = holdFirst(held.resolve)
    await vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
    const original = { ...request('late'), policy: { confirmedIdleWindowMs: 30_000, recheckMaxAttempts: scenario === 'automatic recheck disabled' ? 0 : 1 } }
    await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({ kind: 'pending', reason: 'start-capacity' })
    await vi.waitFor(() => expect(core.recovery.continuitySupervisor.readyStartupStarts.has('late')).toBe(true))

    readable = false
    const readsBeforeStart = predecessorReads()
    if (scenario === 'expired') {
      const now = Date.now.bind(Date)
      vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000)
    }
    held.resolve()
    await expect(first).resolves.toMatchObject({ kind: 'resumed' })
    const reason = scenario === 'expired' ? 'idle-window-expired' : 'provider-unverified'
    await vi.waitFor(async () => expect(await fixture.store.readMetadata('late')).toMatchObject({
      run: oldRun('late'), continuity: { operationId: original.operationId, kind: 'pending', reason,
        supervision: { phase: 'paused', attemptCount: 0 } }
    }), { timeout: 6000 })
    const parked = (await fixture.store.readMetadata('late'))!
    expect(parked.continuity?.nextActionAt).toBeUndefined()
    expect(parked.continuity?.recoveryInputs).toBeUndefined()
    if (scenario === 'expired') {
      expect(predecessorReads()).toBe(readsBeforeStart)
      expect(startupBackgroundReceipt(parked)).toBeUndefined()
      return
    }
    if (scenario === 'automatic recheck disabled') {
      expect(startupBackgroundReceipt(parked)).toBeUndefined()
      return
    }
    expect(startupBackgroundReceipt(parked)?.operationId).toBe(original.operationId)
    await hosted.sdk.ensureAgentContinuity(request('other'))
    await vi.waitFor(() => expect(startedIds()).toEqual(['first', 'other']), { timeout: 6000 })
    await vi.waitFor(() => expect(predecessorReads()).toBeGreaterThanOrEqual(readsBeforeStart + 3), { timeout: 14000 })
    expect((await fixture.store.readMetadata('late'))?.continuity).toEqual(parked.continuity)
    readable = true
    await vi.waitFor(async () => expect(await fixture.store.readMetadata('late')).toMatchObject({ continuity: {
      operationId: original.operationId, kind: 'resumed', supervision: { attemptCount: 1 }
    } }), { timeout: 9000 })
    expect(startedIds()).toEqual(['first', 'other', 'late'])
  }, 40000
)

it('retains an unstarted supervised retry through an outage and charges it only at Start', async () => {
  const probeEntered = Promise.withResolvers<void>(), releaseProbe = Promise.withResolvers<void>()
  let refused = false, providerUnavailable = true
  const { core, fixture, hosted, request, oldRun, starts, startedIds } = await capacityFixture(['retry'], async (_id, operationId) => {
    if (refused) return
    refused = true
    throw new AgentMuxError('The original Runtime explicitly refused the first Start', 'CTXMUX_backend_unavailable',
      undefined, undefined, undefined, { operationId, disposition: 'not_applied' })
  })
  const probe = core.probePreparedAgent.bind(core)
  vi.spyOn(core, 'probePreparedAgent').mockImplementation(async () => {
    if (refused) {
      probeEntered.resolve()
      await releaseProbe.promise
      if (providerUnavailable) throw new AgentMuxError('The original retry Provider probe is temporarily unavailable', 'CONTROL_UNAVAILABLE')
    }
    return await probe()
  })
  cleanup.push(async () => { releaseProbe.resolve() })
  const original = { ...request('retry'), policy: { recheckIntervalMs: 20, recheckMaxAttempts: 1,
    retryInitialDelayMs: 25, retryMaxDelayMs: 25, retryMaxAttempts: 1 } }
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({ kind: 'unavailable', reason: 'start-not-applied' })
  await probeEntered.promise
  const pending = (await fixture.store.readMetadata('retry'))!
  const staged = pending.continuityOperations?.[original.operationId]?.supervision
  expect(staged).toMatchObject({ attemptCount: 1, reason: 'attempt-preparing' })
  expect(pending.continuity).toMatchObject({ operationId: staged?.activeAttemptOperationId, intentOperationId: original.operationId,
    kind: 'pending', reason: 'start-capacity', previousRun: oldRun('retry') })
  expect(startedIds()).toEqual(['retry'])
  releaseProbe.resolve()
  await vi.waitFor(async () => expect(await fixture.store.readMetadata('retry')).toMatchObject({
    run: oldRun('retry'), continuity: { operationId: staged?.activeAttemptOperationId, reason: 'provider-unverified', rechecks: 1 },
    continuityOperations: { [original.operationId]: { supervision: { attemptCount: 1, reason: 'attempt-preparing' } } }
  }))
  const parked = (await fixture.store.readMetadata('retry'))!
  expect(parked.continuity?.nextActionAt).toBeUndefined()
  const disabled = structuredClone(parked)
  disabled.continuityOperations![original.operationId]!.policy.recheckMaxAttempts = 0
  expect(startupBackgroundReceipt(disabled)).toBeUndefined()
  const reopened = qualificationFixture([parked])
  cleanup.push(() => reopened.supervisor.dispose())
  reopened.supervisor.restore([parked])
  await vi.waitFor(() => expect(reopened.readStartup).toHaveBeenCalledWith('retry'))
  await vi.waitFor(() => expect(reopened.prepared).toEqual(['retry']))
  await reopened.supervisor.dispose()
  providerUnavailable = false
  await vi.waitFor(async () => expect(await fixture.store.readMetadata('retry')).toMatchObject({
    run: { runId: 'resumed-retry' },
    continuityOperations: { [original.operationId]: { supervision: { activeAttemptOperationId: staged?.activeAttemptOperationId, attemptCount: 2 } } }
  }), { timeout: 12_000 })
  expect(startedIds()).toEqual(['retry', 'retry'])
  expect(starts[1]!.operation).not.toBe(starts[0]!.operation)
})

it('shares the local pressure sample and fails open when a counter is unavailable or stalled', async () => {
  const volume = vi.fn(async () => ({ bavail: backgroundWriteReserveBytes, bsize: 1n }))
  const unavailable = () => { throw new Error('No system counter') }
  const healthy = idleStartupPressure('state', 250, unavailable, volume)
  expect(await Promise.all(Array.from({ length: 32 }, healthy))).toEqual(Array(32).fill(false))
  expect(volume).toHaveBeenCalledTimes(1)
  expect(volume).toHaveBeenCalledWith('state', { bigint: true })
  expect(await idleStartupPressure('state', 250, () => 1, async () => ({ bavail: backgroundWriteReserveBytes - 1n, bsize: 1n }))()).toBe(true)
  expect(await idleStartupPressure('state', 250, () => 2, volume)()).toBe(true)
  expect(await idleStartupPressure('state', 250, () => 4, volume)()).toBe(true)
  expect(volume).toHaveBeenCalledTimes(1)
  expect(await idleStartupPressure('state', 250, () => undefined, unavailable)()).toBe(false)
  const slow = vi.fn(() => new Promise<never>(() => {}))
  const delayed = idleStartupPressure('state', 10, () => 1, slow)
  expect(await delayed()).toBe(false)
  expect(await delayed()).toBe(false)
  expect(slow).toHaveBeenCalledTimes(1)
})

it('yields idle startup under pressure without occupying slots or spending attempts on the original operation', async () => {
  const { core, fixture, hosted, request, startedIds, oldRun } = await capacityFixture(
    ['idle', 'cancelled', 'manual', 'healthy', 'work'], async () => {})
  await core.registry.update('work', oldRun('work'), session => ({ ...session,
    semanticStatus: { state: 'working', source: 'native-hook', observedAt: session.updatedAt } }))
  const status = vi.spyOn(core.kernel, 'status')
  let pressured = true
  const pressure = vi.spyOn(core.recovery.continuitySupervisor, 'idleStartUnderPressure').mockImplementation(async () => pressured)
  for (const id of ['idle', 'cancelled']) {
    await expect(hosted.sdk.ensureAgentContinuity(request(id))).resolves.toMatchObject({
      kind: 'pending', reason: 'start-capacity', previousRun: oldRun(id), continuity: { supervision: { attemptCount: 0 } }
    })
  }
  await vi.waitFor(() => expect(pressure.mock.calls.length).toBeGreaterThan(2), { timeout: 3000 })
  expect(status.mock.calls.map(([run]) => run)).toEqual(['run-idle', 'run-cancelled'])
  expect(core.recovery.continuitySupervisor.readyStartupStarts.size).toBe(0)
  expect(startedIds()).toEqual([])
  await expect(hosted.sdk.controlAgentContinuity({ agentSessionId: 'cancelled', expectedRun: oldRun('cancelled'),
    operationId: 'cancel-while-waiting', intentOperationId: 'startup-cancelled', action: 'cancel' }))
    .resolves.toMatchObject({ receipt: { outcome: 'cancelled' } })
  await expect(hosted.sdk.ensureAgentContinuity(request('healthy'))).resolves.toMatchObject({ kind: 'reattachable', run: oldRun('healthy') })
  await expect(hosted.sdk.ensureAgentContinuity(request('manual', 'manual'))).resolves.toMatchObject({ kind: 'resumed' })
  await expect(hosted.sdk.ensureAgentContinuity(request('work'))).resolves.toMatchObject({ kind: 'resumed' })
  expect(startedIds()).toEqual(['manual', 'work'])
  pressured = false
  await vi.waitFor(async () => expect((await fixture.store.readMetadata('idle'))?.continuityOperations?.['startup-idle']).toMatchObject({
    kind: 'resumed', previousRun: oldRun('idle'), newRun: { runId: 'resumed-idle' },
    nativeTarget: { sessionId: 'native-idle' }, supervision: { attemptCount: 1 }
  }), { timeout: 9000 })
  expect(startedIds()).toEqual(['manual', 'work', 'idle'])
})

it('releases a prepared idle slot if pressure begins before dispatch and requalifies after relief', async () => {
  const held = Promise.withResolvers<void>()
  const { core, hosted, request, holdFirst, startedIds } = await capacityFixture(
    ['first', 'idle'], async id => { if (id === 'first') await held.promise })
  const pressure = vi.spyOn(core.recovery.continuitySupervisor, 'idleStartUnderPressure').mockResolvedValue(false)
  const first = holdFirst(held.resolve)
  await vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  await expect(hosted.sdk.ensureAgentContinuity(request('idle'))).resolves.toMatchObject({ kind: 'pending', reason: 'start-capacity' })
  await vi.waitFor(() => expect(core.recovery.continuitySupervisor.readyStartupStarts.has('idle')).toBe(true), { timeout: 3000 })
  pressure.mockClear().mockResolvedValue(true)
  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed' })
  await vi.waitFor(() => expect(pressure).toHaveBeenCalled(), { timeout: 3000 })
  expect(core.recovery.continuitySupervisor.readyStartupStarts.size).toBe(0)
  expect(startedIds()).toEqual(['first'])
  pressure.mockResolvedValue(false)
  await vi.waitFor(() => expect(startedIds()).toEqual(['first', 'idle']), { timeout: 9000 })
})

it('paces same-dependency automatic Starts, preserving original operations and independent manual and healthy paths', async () => {
  const held = Promise.withResolvers<void>()
  const { core, fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(
    ['first', 'queued', 'cancelled', 'manual', 'healthy'],
    async id => { if (id === 'first') await held.promise }
  )
  const first = holdFirst(held.resolve)
  await Promise.race([
    first.then(result => { throw new Error('The first Start returned before reaching the held Runtime: ' + JSON.stringify(result)) }),
    vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  ])

  for (const id of ['cancelled', 'queued'] as const) {
    await expect(hosted.sdk.ensureAgentContinuity(request(id))).resolves.toMatchObject({
      kind: 'pending', reason: 'start-capacity', previousRun: oldRun(id),
      continuity: { operationId: 'startup-' + id, supervision: { attemptCount: 0 } }
    })
    expect((await fixture.store.readMetadata(id))?.continuityOperations?.['startup-' + id]).toMatchObject({
      kind: 'pending', reason: 'start-capacity', supervision: { attemptCount: 0 }
    })
  }
  await vi.waitFor(() => expect(core.recovery.continuitySupervisor.readyStartupStarts.has('cancelled')).toBe(true))
  await expect(hosted.sdk.controlAgentContinuity({ agentSessionId: 'cancelled', expectedRun: oldRun('cancelled'),
    operationId: 'cancel-start-capacity', intentOperationId: 'startup-cancelled', action: 'cancel' }))
    .resolves.toMatchObject({ receipt: { outcome: 'cancelled' } })
  await expect(hosted.sdk.ensureAgentContinuity(request('manual', 'manual'))).resolves.toMatchObject({
    kind: 'resumed', continuity: { operationId: 'manual-manual' }
  })
  await expect(hosted.sdk.ensureAgentContinuity(request('healthy'))).resolves.toMatchObject({
    kind: 'reattachable', run: oldRun('healthy')
  })
  expect(startedIds()).toEqual(['first', 'manual'])

  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed', continuity: { operationId: 'startup-first' } })
  await vi.waitFor(async () => expect((await fixture.store.readMetadata('queued'))?.continuityOperations?.['startup-queued']).toMatchObject({
    kind: 'resumed', previousRun: oldRun('queued'), newRun: { runId: 'resumed-queued' }, supervision: { attemptCount: 1 }
  }), { timeout: 5000 })
  expect((await fixture.store.readMetadata('cancelled'))?.continuityOperations?.['startup-cancelled']).toMatchObject({
    previousRun: oldRun('cancelled'), supervision: { phase: 'cancelled', attemptCount: 0 }
  })
  expect(startedIds()).toEqual(['first', 'manual', 'queued'])
})

it('observes the original dispatched Start when its acknowledgement is unknown', async () => {
  const held = Promise.withResolvers<void>()
  const { core, fixture, hosted, request, holdFirst, oldRun, starts, startedIds, observations } = await capacityFixture(
    ['first', 'unknown'],
    async id => {
      if (id === 'first') await held.promise
      if (id === 'unknown') throw new AgentMuxError('The original Start acknowledgement was lost', 'CONTROL_UNAVAILABLE')
    }
  )
  const first = holdFirst(held.resolve)
  await Promise.race([
    first.then(result => { throw new Error('The first Start returned before reaching the held Runtime: ' + JSON.stringify(result)) }),
    vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  ])
  const original = { ...request('unknown'),
    policy: { reminderMode: 'off' as const, recheckMaxAttempts: 3, recheckIntervalMs: 15, retryMaxAttempts: 3 } }
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({
    kind: 'pending', reason: 'start-capacity',
    continuity: { operationId: original.operationId, supervision: { attemptCount: 0 } }
  })

  const status = core.kernel.status
  const staleStatus = vi.fn()
  core.kernel.status = async id => {
    if (id === oldRun('unknown').runId && startedIds().includes('unknown')) {
      staleStatus()
      throw new AgentMuxError('The old Run status wire is unavailable after Start dispatch', 'CTXMUX_DISCONNECTED')
    }
    return await status(id)
  }
  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed' })
  const current = () => fixture.store.readMetadata('unknown')
  await vi.waitFor(async () => expect((await current())?.continuityOperations?.[original.operationId]).toMatchObject({
    kind: 'pending', reason: 'operation-unconfirmed', rechecks: 3,
    supervision: { phase: 'paused', attemptCount: 1, reason: 'original-operation-unconfirmed' }
  }), { timeout: 5000 })
  expect(startedIds()).toEqual(['first', 'unknown'])
  const operation = starts[1]!.operation
  expect(staleStatus).not.toHaveBeenCalled()
  expect(observations).toEqual([operation, operation, operation])
  expect((await current())?.run).toEqual(oldRun('unknown'))
  expect(Object.keys((await current())?.continuityOperations ?? {})).toEqual([original.operationId])
  expect(await fixture.store.readLifecycleReservation('unknown')).toMatchObject({
    kind: 'resume', operationId: operation, expectedRun: oldRun('unknown'),
    preparedSession: { continuity: { operationId: original.operationId } }
  })
})

it('keeps observing the same live frontend before it has a reconnect admission', async () => {
  const { core, fixture, hosted, request, oldRun, startedIds } = await capacityFixture(['healthy'], async () => {})
  const provider = fixture.client.providers.get('codex')
  provider.reconnectTerminalFrontend = async () => { throw new Error('A frontend with no original observation cannot reconnect') }
  await core.registry.update('healthy', oldRun('healthy'), session => ({ ...session,
    nativeActor: { protocolId: 'fixture', actorId: 'healthy-actor', lifecycleOperationId: 'healthy-original',
      token: 'a'.repeat(64), frontendControl: true, initializationControl: true, launch: { command: 'codex', args: [] } }
  }))
  const original = request('healthy')
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({
    kind: 'pending', reason: 'operation-unconfirmed', continuity: { evidence: { kind: 'run-running' } }
  })
  expect((await fixture.store.readMetadata('healthy'))?.continuity?.initializationRecovery).toBeUndefined()

  const status = core.kernel.status
  const restored = vi.spyOn(core.kernel, 'status').mockImplementation(async id => ({ ...await status(id), pid: 1234 }))
  await expect(hosted.sdk.ensureAgentContinuity(original)).resolves.toMatchObject({
    kind: 'pending', reason: 'provider-unverified', continuity: { evidence: { kind: 'run-running' } }
  })
  expect(restored).toHaveBeenCalledWith(oldRun('healthy').runId, expect.any(AbortSignal))
  expect(startedIds()).toEqual([])
})

it('preserves a competing owner’s Start result when an older preflight reaches capacity waiting', async () => {
  const held = Promise.withResolvers<void>(), heldProbe = Promise.withResolvers<void>()
  const { core, fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(
    ['first', 'competing'],
    async id => { if (id === 'first') await held.promise }
  )
  const first = holdFirst(held.resolve)
  await Promise.race([
    first.then(result => { throw new Error('The first Start returned before reaching the held Runtime: ' + JSON.stringify(result)) }),
    vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  ])
  const actualProbe = core.probePreparedAgent.bind(core)
  const probe = vi.spyOn(core, 'probePreparedAgent').mockImplementationOnce(async () => {
    await heldProbe.promise
    return await actualProbe()
  })
  const original = request('competing')
  const older = hosted.sdk.ensureAgentContinuity(original)
  void older.catch(() => {})
  cleanup.push(async () => { heldProbe.resolve(); await older.catch(() => {}) })
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1))

  const otherStore = new AgentMuxFileAgentSessionStore(fixture.store.path)
  const previous = (await otherStore.readMetadata(original.agentSessionId))!
  expect(previous.continuityOperations?.[original.operationId]).toBeUndefined()
  const at = Math.max(previous.updatedAt + 1, Date.now())
  if (previous.nativeHandle?.kind !== 'provider') throw Error('Missing original native target')
  const terminal: AgentMuxContinuityOperation = {
    operationId: original.operationId,
    agentSessionId: original.agentSessionId,
    trigger: original.trigger,
    policy: normalizeAgentContinuityPolicy(original.policy),
    previousRun: original.expectedRun,
    nativeTarget: previous.nativeHandle,
    admittedAt: at,
    observedAt: at,
    rechecks: 0,
    kind: 'unavailable',
    reason: 'start-not-applied',
    evidence: { kind: 'run-ended', state: 'interrupted', observedAt: at },
    supervision: { phase: 'paused', reason: 'start-not-applied', activeAttemptOperationId: original.operationId,
      attemptCount: 1, attemptLimit: 1, observedAt: at }
  }
  await otherStore.compareAndSwap(previous, { ...previous, updatedAt: at, continuity: terminal,
    continuityOperations: { ...previous.continuityOperations, [original.operationId]: terminal } })

  heldProbe.resolve()
  await older.catch(() => {})
  const retained = await otherStore.readMetadata(original.agentSessionId)
  expect(retained?.continuity).toEqual(terminal)
  expect(retained?.continuityOperations?.[original.operationId]).toEqual(terminal)
  expect(retained?.run).toEqual(oldRun('competing'))
  await expect(older).rejects.toMatchObject({ code: 'AGENT_CONTINUITY_SUPERSEDED' })
  held.resolve()
  await expect(first).resolves.toMatchObject({ kind: 'resumed' })
  expect(startedIds()).toEqual(['first'])
})
