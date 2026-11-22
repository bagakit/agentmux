import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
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

async function capacityFixture(ids: string[], beforeStart: (id: string) => Promise<void>) {
  const fixture = await rpcOwnerFixture(ids)
  cleanup.push(fixture.close)
  const provider = fixture.client.providers.get('codex')
  const core = fixture.client as unknown as {
    registry: { update(id: string, run: { runId: string }, change: (session: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession): Promise<unknown> }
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
    await beforeStart(id)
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

it('paces same-dependency automatic Starts, preserving original operations and independent manual and healthy paths', async () => {
  const held = Promise.withResolvers<void>()
  const { fixture, hosted, request, holdFirst, oldRun, startedIds } = await capacityFixture(
    ['first', 'queued', 'cancelled', 'manual', 'healthy'],
    async id => { if (id === 'first') await held.promise }
  )
  const first = holdFirst(held.resolve)
  await Promise.race([
    first.then(result => { throw new Error('The first Start returned before reaching the held Runtime: ' + JSON.stringify(result)) }),
    vi.waitFor(() => expect(startedIds()).toEqual(['first']), { timeout: 5000 })
  ])

  for (const id of ['queued', 'cancelled'] as const) {
    await expect(hosted.sdk.ensureAgentContinuity(request(id))).resolves.toMatchObject({
      kind: 'pending', reason: 'start-capacity', previousRun: oldRun(id),
      continuity: { operationId: 'startup-' + id, supervision: { attemptCount: 0 } }
    })
    expect((await fixture.store.readMetadata(id))?.continuityOperations?.['startup-' + id]).toMatchObject({
      kind: 'pending', reason: 'start-capacity', supervision: { attemptCount: 0 }
    })
  }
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
  core.kernel.status = async id => {
    if (id === oldRun('unknown').runId && startedIds().includes('unknown')) {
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
  expect(observations).toEqual([operation, operation, operation])
  expect((await current())?.run).toEqual(oldRun('unknown'))
  expect(Object.keys((await current())?.continuityOperations ?? {})).toEqual([original.operationId])
  expect(await fixture.store.readLifecycleReservation('unknown')).toMatchObject({
    kind: 'resume', operationId: operation, expectedRun: oldRun('unknown'),
    preparedSession: { continuity: { operationId: original.operationId } }
  })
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
  const terminal: AgentMuxContinuityOperation = {
    operationId: original.operationId,
    agentSessionId: original.agentSessionId,
    trigger: original.trigger,
    policy: normalizeAgentContinuityPolicy(original.policy),
    previousRun: original.expectedRun,
    nativeTarget: previous.nativeHandle!,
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
