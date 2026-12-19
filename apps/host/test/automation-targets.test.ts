
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { AutomationQueue } from '@agentmux/cadence'
import { AgentMuxControlServer, AgentMuxError, ContinuousProgressScheduler, connectAgentMuxRpc, observeAgent } from '@agentmux/core'
import { moteScheduleInputOperationId, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { withAgentInputClaimLease } from '../../../packages/core/src/agent-input-claim-lease.js'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '../../../packages/core/src/agent-session-recovery/continuity-contract.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { createMoteScheduleThreads, type InternalScheduleThread } from '../src/mote-schedule-threads.js'
import { createAutomationAgentOwner } from '../src/automation-owner.js'
import { createGoalRuntime } from '../src/goal-runtime.js'
import { createGoalAutomationPause } from '../src/goal-automation-pause.js'

async function unexpectedDirectInput(): Promise<never> { throw Error('Expected an isolated Thread') }

async function scheduledAgent() {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const fixture = await rpcOwnerFixture(['worker', 'successor'], undefined, () => executor)
  const target = { providerId: executor.providerId, hostId: 'local', agentSessionId: 'worker', workspacePath: fixture.root }
  const planner = vi.spyOn(fixture.client.providers.get(executor.providerId), 'planPromptInput')
    .mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  const launch = vi.fn(async () => { throw Error('Unexpected replacement') })
  const threadsPath = join(fixture.root, 'threads.sqlite')
  const threads = createMoteScheduleThreads({ path: threadsPath, client: () => fixture.client,
    resource: async () => ({ path: fixture.root, executors: () => [] }), launch })
  const store = new ContinuousProgressLoopStore(join(fixture.root, 'loops.json'))
  const manager = new ContinuousProgressLoopManager(store, unexpectedDirectInput, () => 1, unexpectedDirectInput,
    createGoalRuntime({ clients: fixture.coreClients, checkIn: async () => { throw Error('Unexpected check-in') } }))
  manager.setAutomationAgentOwner(createAutomationAgentOwner(() => fixture.client))
  manager.setOriginalScheduleSpaceReader(async () => ({ spaceId: 'space', zoneId: 'zone',
    expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: fixture.root } }))
  manager.setMoteScheduleThreads(threads)
  const server = new AgentMuxControlServer({ socketPath: join(fixture.root, 'schedule.sock'), schedules: manager, coreClients: fixture.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  const close = async () => {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    planner.mockRestore()
    await fixture.close()
  }
  try {
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const cut = async (operationId: string) => {
      const receipt = await fixture.store.admitRecoveryInputCut({ operationId, sourceSHA256: 'a'.repeat(64) })
      if (receipt.state !== 'admitted') throw Error('Recovery cut missing')
      await fixture.inner.registry.refresh('worker', { runId: 'run-worker' })
      return receipt.inputEpoch
    }
    const create = async (operationId: string, inputEpoch?: string) => (await rpc!.call('schedule.create', {
      target, operationId, afterMs: 60_000, prompt: 'Check the original task', ...(inputEpoch && { inputEpoch })
    })).schedule
    const adopt = async (agentId: string) => {
      const successor = (await fixture.store.readMetadata('successor'))!
      const creationOperationId = 'same-agent'
      await fixture.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
      await fixture.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
      await fixture.inner.registry.load('local')
    }
    return { fixture, target, manager, threadsPath, store, rpc, endpoint: server.path, create, cut, adopt, launch, close }
  } catch (error) {
    await close()
    throw error
  }
}

it.each(['absent', 'earlier'] as const)('keeps a workspace schedule on its %s input epoch after recovery', async previous => {
  const owner = await scheduledAgent()
  try {
    const { fixture, create, cut, manager, launch } = owner
    const epoch = previous === 'earlier' ? await cut('first') : undefined
    const original = await create('original', epoch)
    expect(original.threadSpace).toBeDefined()
    const current = await cut('second')
    const submit = vi.spyOn(fixture.client, 'submitAgentPrompt')
    const resume = vi.spyOn(fixture.client, 'ensureAgentContinuity')
    await manager.check(original.nextCheckAt, original.loopId)
    expect(submit).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
    expect(manager.inspectLoop(original.loopId)).toMatchObject({ lastOutcome: 'unknown', lastDecision: expect.stringMatching(/input.*(epoch|storage)/i) })
    expect((await owner.store.load())[0]!.inputEpoch).toBe(epoch)
    await expect(create('stale', epoch)).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    const fresh = await create('fresh', current)
    await manager.check(fresh.nextCheckAt, fresh.loopId)
    await vi.waitFor(() => expect(fixture.inner.kernel.input).toHaveBeenCalledOnce())
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inputEpoch: current }), expect.anything())
  } finally { await owner.close() }
})

it.each(['confirmed', 'unobserved', 'rolled-back', 'missing-key', 'unreadable'] as const)('recovers the original Thread key after independent journal loss (%s)', async mode => {
  const owner = await scheduledAgent()
  try {
    const { fixture, manager, create, threadsPath, rpc } = owner
    const { loopId, nextCheckAt } = await create('retained')
    const key = { kind: 'prompt', agentSessionId: 'worker', expectedRun: { runId: 'run-worker' },
      submissionId: moteScheduleInputOperationId(loopId, nextCheckAt) } as const
    const confirmed = mode === 'confirmed' || mode === 'unreadable'
    const original = fixture.client.submitAgentPrompt.bind(fixture.client)
    const submit = vi.spyOn(fixture.client, 'submitAgentPrompt').mockImplementationOnce(async (input, context) => {
      if (confirmed) await original(input, context)
      throw Error('Original receipt unavailable')
    })
    await manager.check(nextCheckAt, loopId)
    expect(submit).toHaveBeenCalledOnce()
    if (confirmed) await vi.waitFor(async () =>
      expect(await fixture.client.inspectAgentInput({ key })).toMatchObject({ status: 'terminal-confirmed' }))
    const inspection = await rpc.call('schedule.inspect', { scheduleId: loopId })
    const held = inspection.schedule!
    expect(held.lastOutcome).toBe('unknown')
    expect(held.pendingCompletion?.threadInput).toEqual(key)
    const invalid = { ...held, pendingCompletion: { ...held.pendingCompletion, threadInput: { ...key, submissionId: 'another' } } }
    expect(() => validateScheduleRpcResult('schedule.inspect', { ...inspection, schedule: invalid }, { scheduleId: loopId }))
      .toThrow('The original Thread input must belong to this scheduled occurrence.')
    if (mode === 'confirmed') {
      const cli = await runSourceObjectCli(['--endpoint', 'unix:' + owner.endpoint, 'schedule', 'inspect', '--data', '-'],
        objectCliEnvironment(fixture.root), JSON.stringify({ scheduleId: loopId }))
      expect(cli.code, cli.stderr).toBe(0)
      expect(JSON.parse(cli.stdout).result.schedule.pendingCompletion.threadInput).toEqual(key)
    }
    await manager.stop()
    if (mode === 'missing-key') {
      const database = new DatabaseSync(join(fixture.root, 'loops.json'))
      try { database.prepare("UPDATE arrangements SET body=json_remove(body,'$.pendingCompletion.threadInput') WHERE id=?").run(loopId) }
      finally { database.close() }
    }
    if (mode === 'rolled-back' || mode === 'unreadable') {
      const database = new DatabaseSync(threadsPath)
      try { database.exec(mode === 'unreadable' ? 'ALTER TABLE inputs RENAME COLUMN body TO unavailable'
        : "UPDATE inputs SET body=json_remove(body,'$.submission')") }
      finally { database.close() }
    } else await rm(threadsPath)
    const old = (await fixture.store.readMetadata('worker'))!
    const { promptCompletionAdmission, terminalPromptSubmission, terminalPromptDelivery, ...rest } = old
    await fixture.store.compareAndSwap(old, { ...rest, retiredRuns: [old.run], run: { runId: 'next' }, updatedAt: old.updatedAt + 1 })
    await fixture.inner.registry.load('local')
    const reads = vi.spyOn(fixture.client, 'inspectAgentInput')
    const reopened = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(fixture.root, 'loops.json')),
      unexpectedDirectInput, () => 1, unexpectedDirectInput)
    reopened.setMoteScheduleThreads(createMoteScheduleThreads({ path: threadsPath, client: () => fixture.client,
      resource: async () => ({ path: fixture.root, executors: () => [] }), launch: owner.launch }))
    try {
      await reopened.start()
      await reopened.check(nextCheckAt + 5000, loopId)
      expect(submit).toHaveBeenCalledOnce()
      if (mode === 'missing-key') {
        expect(reads).not.toHaveBeenCalled()
        expect(reopened.inspectLoop(loopId)).toMatchObject({ lastOutcome: 'unknown', nextCheckAt })
        expect(fixture.inner.kernel.input).not.toHaveBeenCalled()
        return
      }
      expect(reads).toHaveBeenCalled()
      for (const [selector] of reads.mock.calls) expect(selector).toEqual({ key })
      expect(fixture.inner.kernel.input).toHaveBeenCalledTimes(confirmed ? 1 : 0)
      expect(reopened.inspectLoop(loopId)).toMatchObject(confirmed
        ? { lastOutcome: 'sent', lastMotePublication: { messageId: key.submissionId, runId: key.expectedRun.runId } }
        : { lastOutcome: 'unknown', pendingCompletion: { threadInput: key } })
    } finally { await reopened.stop() }
  } finally { await owner.close() }
})

it.each(['worker', 'successor'].flatMap(agentSessionId =>
  ['save', 'identity', 'creation', 'continuity', 'inspection'].map(stage => ({ agentSessionId, stage }))))('yields only to manual input on the actual scheduled recipient ($agentSessionId during $stage)', async ({ agentSessionId, stage }) => {
  const owner = await scheduledAgent()
  try {
    const { fixture, manager, create } = owner
    const { loopId, nextCheckAt, targetAgentId } = await create('yield')
    await owner.adopt(targetAgentId!)
    const pause = createGoalAutomationPause({ ownerInstanceId: () => 'original', client: fixture.client, progress: manager, cancel: vi.fn() })
    const submit = vi.spyOn(fixture.client, 'submitAgentPrompt')
    const interrupt = vi.fn(async () => {
      const result = await pause.pause({ agentSessionId, expectedRun: { runId: 'run-' + agentSessionId },
        operationId: 'manual', ownerInstanceId: 'original' }, { principal: { kind: 'user', id: 'person' } })
      return result.receipt?.status
    })
    if (stage === 'save') {
      const save = owner.store.save.bind(owner.store)
      vi.spyOn(owner.store, 'save').mockImplementationOnce(async (...args) => {
        await save(...args)
        expect(args[0][0]?.pendingCompletion?.threadInput).toBeNull()
        await interrupt()
      })
    } else if (stage === 'identity') {
      const identity = fixture.client.readAgentIdentity.bind(fixture.client)
      vi.spyOn(fixture.client, 'readAgentIdentity').mockImplementationOnce(async id => {
        const binding = await identity(id)
        await interrupt()
        return binding
      })
    } else if (stage === 'creation') {
      const inspect = fixture.client.inspectAgentCreation.bind(fixture.client)
      vi.spyOn(fixture.client, 'inspectAgentCreation').mockImplementationOnce(async id => {
        await interrupt()
        return inspect(id)
      })
    } else if (stage === 'continuity') {
      const resume = fixture.client.ensureAgentContinuity.bind(fixture.client)
      vi.spyOn(fixture.client, 'ensureAgentContinuity').mockImplementationOnce(async (...args) => {
        await interrupt()
        return resume(...args)
      })
    } else vi.spyOn(fixture.client, 'inspectAgentInput').mockImplementationOnce(async () => { await interrupt(); return null })
    await manager.check(nextCheckAt, loopId)
    expect(interrupt).toHaveResolvedWith('confirmed')
    if (agentSessionId === 'successor') {
      expect(submit).not.toHaveBeenCalled()
      expect(fixture.inner.kernel.input).not.toHaveBeenCalled()
      expect(manager.inspectLoop(loopId)).toMatchObject({ status: 'active', nextCheckAt })
      expect((await owner.store.load())[0]?.pendingCompletion?.threadInput).toBeNull()
      await manager.check(nextCheckAt + 5000, loopId)
    }
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'successor',
      operationId: moteScheduleInputOperationId(loopId, nextCheckAt) }), expect.anything())
    await Reflect.get(fixture.client, 'inputWaitingRecipients').waitForIdle()
    expect(fixture.inner.kernel.input).toHaveBeenCalledExactlyOnceWith('run-successor', expect.anything())
  } finally { await owner.close() }
})

it.each(['worker', 'successor'])('resumes the same unsubmitted occurrence after a pause during the Thread checkpoint on %s', async recipient => {
  const owner = await scheduledAgent()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const { manager, store, create, rpc, fixture } = owner
  const submit = vi.spyOn(fixture.client, 'submitAgentPrompt')
  try {
    const { loopId, nextCheckAt, revision, targetAgentId } = await create('pause-checkpoint')
    const save = store.save.bind(store)
    const held = vi.spyOn(store, 'save').mockImplementation(async (...args) => {
      await save(...args)
      if (args[0][0]?.pendingCompletion?.threadInput) {
        held.mockRestore()
        entered.resolve()
        await release.promise
      }
    })
    const checking = manager.check(nextCheckAt, loopId)
    await Promise.race([entered.promise, checking.then(() => { throw Error('Missing input checkpoint') })])
    const paused = await rpc.call('schedule.pause', { scheduleId: loopId, expectedRevision: revision!, operationId: 'pause' })
    release.resolve()
    await checking
    expect(submit).not.toHaveBeenCalled()
    const disk = (await store.load())[0]!
    expect(disk.status).toBe('paused')
    expect(disk.pendingCompletion?.threadInput).toBeNull()
    if (recipient === 'successor') await owner.adopt(targetAgentId!)
    await rpc.call('schedule.resume', { scheduleId: loopId, expectedRevision: paused.schedule.revision!, operationId: 'resume' })
    await manager.check(nextCheckAt + 5000, loopId)
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentSessionId: recipient, operationId: moteScheduleInputOperationId(loopId, nextCheckAt)
    }), expect.anything())
  } finally { release.resolve(); await owner.close() }
})

it('yields during recovery on the new Run without rekeying the prepared input', async () => {
  const owner = await scheduledAgent()
  const { fixture, manager } = owner
  try {
    const { loopId, nextCheckAt } = await owner.create('yield-twice')
    const pause = createGoalAutomationPause({ ownerInstanceId: () => 'original', client: fixture.client, progress: manager, cancel: vi.fn() })
    const manual = async (runId: string) => pause.pause({ agentSessionId: 'worker', expectedRun: { runId },
      operationId: 'manual-' + runId, ownerInstanceId: 'original' }, { principal: { kind: 'user', id: 'person' } })
    const submit = vi.spyOn(fixture.client, 'submitAgentPrompt')
    vi.spyOn(fixture.client, 'inspectAgentInput').mockImplementationOnce(async () => { await manual('run-worker'); return null })
    await manager.check(nextCheckAt, loopId)
    expect(submit).not.toHaveBeenCalled()
    const prior = (await fixture.store.readMetadata('worker'))!
    const run = { runId: 'recovered-worker' }
    const nativeHandle = { kind: 'provider' as const, providerId: prior.providerId, sessionId: 'original-native' }
    const continuity: AgentMuxContinuityOperation = { operationId: 'resume', agentSessionId: 'worker', trigger: 'manual',
      policy: DEFAULT_AGENT_CONTINUITY_POLICY, previousRun: prior.run, newRun: run, nativeTarget: nativeHandle,
      admittedAt: nextCheckAt, observedAt: nextCheckAt, rechecks: 0, kind: 'resumed', reason: 'run-ended',
      evidence: { kind: 'run-ended', state: 'exited', observedAt: nextCheckAt } }
    await fixture.store.compareAndSwap(prior, { ...prior, run, nativeHandle, retiredRuns: [prior.run], updatedAt: Math.max(prior.updatedAt, nextCheckAt),
      nativeBinding: { source: 'native-hook', run, observedAt: nextCheckAt }, continuity,
      continuityOperations: { [continuity.operationId]: continuity },
      continuityExecutors: { [continuity.operationId]: { source: 'provider', providerId: prior.providerId, executorId: prior.executorId } } })
    await fixture.inner.registry.load('local')
    const resume = fixture.client.ensureAgentContinuity.bind(fixture.client)
    const entered = vi.spyOn(fixture.client, 'ensureAgentContinuity').mockImplementationOnce(async (...args) => {
      await manual(run.runId)
      return resume(...args)
    })
    await manager.check(nextCheckAt + 5000, loopId)
    expect(entered).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
    await manager.check(nextCheckAt + 15000, loopId)
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'worker',
      operationId: moteScheduleInputOperationId(loopId, nextCheckAt), expectedRun: prior.run }), expect.anything())
    await vi.waitFor(() => expect(fixture.inner.kernel.input).toHaveBeenCalledExactlyOnceWith(run.runId, expect.anything()))
  } finally { await owner.close() }
})

it('executes unrelated Mote schedules while their neighbor is held', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-target-'))
  const now = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(directory, 'loops.json')), unexpectedDirectInput, () => now, unexpectedDirectInput)
  let release!: () => void
  let reachedSecond!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const secondEntered = new Promise<void>(resolve => { reachedSecond = resolve })
  function spaceId(work: InternalScheduleThread) {
    if (work.kind !== 'internal') throw Error('Expected a Mote')
    return work.mote.spaceId
  }
  const dispatch = vi.fn<ReturnType<typeof createMoteScheduleThreads>['dispatch']>(async (work, _body, tick) => {
    if (spaceId(work) === 'mote-a') await hold
    else reachedSecond()
    return { conversationId: spaceId(work), messageId: tick.operationId }
  })
  const threads = createMoteScheduleThreads({
    path: join(directory, 'threads.sqlite'), client: () => { throw Error('Unexpected client') },
    resource: async work => ({ path: join(directory, spaceId(work)), executors: () => [] }), launch: unexpectedDirectInput
  })
  manager.setMoteScheduleThreads({ ...threads, dispatch, readInputEpoch: async () => undefined })
  let running: Promise<void> | undefined
  try {
    await manager.start()
    for (const id of ['mote-a', 'mote-b']) {
      const workspacePath = join(directory, id)
      await manager.call('schedule.create', {
        operationId: id, afterMs: 60_000, prompt: 'scheduled work',
        mote: { target: { spaceId: id, zoneId: id + '-zone', expectedResource: { hostId: 'local', workspaceId: id, workspacePath } } }
      }, { principal: { kind: 'user', id: 'person' } })
    }
    running = manager.check(now + 60_000)
    await Promise.race([secondEntered, new Promise(resolve => setTimeout(resolve, 300))])
    expect(dispatch.mock.calls.map(([work]) => spaceId(work))).toEqual(['mote-a', 'mote-b'])
  } finally {
    release()
    await running?.catch(() => {});
    await manager.stop()
    await rm(directory, { recursive: true, force: true })
  }
})

it('serializes one destination across a cancelled waiter and lets other destinations run', async () => {
  const queue = new AutomationQueue(), calls: string[] = []
  const head = Promise.withResolvers<void>(), wait = new AbortController()
  const scope = ['session', 'one'] as const
  const first = queue.enqueue(scope, async () => { calls.push('first'); await head.promise })
  const second = queue.enqueue(scope, async () => { calls.push('cancelled') }, wait.signal)
  const third = queue.enqueue(scope, async () => { calls.push('third') })
  try {
    await queue.enqueue(['session', 'two'], async () => { calls.push('other') })
    wait.abort()
    await second
    expect(calls).toEqual(['first', 'other'])
  } finally { head.resolve(); await Promise.all([first, second, third]) }
  expect(calls).toEqual(['first', 'other', 'third'])
})

it.each(['resumed', 'unsaved', 'unproven', 'handed-off'] as const)('reconciles the original Thread occurrence after a %s Run change', async state => {
  const nativeHandle = { kind: 'provider' as const, providerId: 'grok', sessionId: 'original-native' }
  const executor = { providerId: 'grok', executorId: 'grok' }
  const f = await rpcOwnerFixture(['worker'], undefined, () => ({ ...executor, nativeHandle }))
  vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({ runtimeId: 'fixture-runtime', executors: [{ ...executor,
    label: 'Grok', command: 'grok', source: 'provider-default', configRevision: 'default', availability: 'available' }] })
  const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
  const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  let now = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')), async () => {
    throw Error('Thread work must use its saved input owner')
  }, () => now, unexpectedDirectInput)
  manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client,
    resource: async () => ({ path: f.root, executors: () => [executor.executorId] }), launch: async () => 'worker' }))
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'), schedules: manager })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const { schedule } = await rpc.call('schedule.create', { operationId: 'daily-work', everyMs: 60_000, prompt: 'Frozen scheduled work',
      mote: { target: { spaceId: 'mote', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } } })
    const originalRun = { runId: 'run-worker' }, due = schedule.nextCheckAt, scheduleId = schedule.loopId
    const operationId = `scheduled/${scheduleId}/${due}`
    const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: originalRun, submissionId: moteScheduleInputOperationId(scheduleId, due) }
    const submit = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce(async input => {
      // Stop at an actual durable Core boundary, as when a Host loses its original observer.
      expect(input).toMatchObject({ agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: key.submissionId })
      if (state === 'unsaved') throw Error('Host saved the occurrence before Core accepted custody')
      const entry = (await queue.savePromptInput({ key, admissionIntent: { kind: 'session-conversation', expectedRun: originalRun }, execution: 'immediate',
        environment: { ...executor, nativeHandle }, source: { kind: 'prompt', prompt: input.prompt, ...(input.agentMuxNote && { agentMuxNote: input.agentMuxNote }), authorHuman: false } }))!
      if (state === 'handed-off') expect(await queue.authorizeInputDispatch(entry.control.ref)).not.toBeNull()
      return (await f.client.inspectAgentInput({ key }))!
    })
    now = due
    await manager.check(now, scheduleId)
    const held = (await rpc.call('schedule.inspect', { operationId })).schedule
    expect(held).toMatchObject({ nextCheckAt: due, lastOutcome: 'unknown' })
    expect(submit, held?.lastDecision).toHaveBeenCalledOnce()
    const first = await f.client.inspectAgentInput({ key })
    if (state === 'unsaved') expect(first).toBeNull()
    else expect(first, held?.lastDecision).toMatchObject({ key, status: state === 'handed-off' ? 'unknown' : 'waiting' })
    expect(f.inner.kernel.input).not.toHaveBeenCalled()

    const old = (await f.store.readMetadata('worker'))!, run = { runId: 'recovered-worker' }
    const continuity: AgentMuxContinuityOperation = { operationId: 'semantic-resume-worker', agentSessionId: 'worker', trigger: 'manual',
      policy: DEFAULT_AGENT_CONTINUITY_POLICY, previousRun: old.run, newRun: run, nativeTarget: nativeHandle,
      admittedAt: now, observedAt: now, rechecks: 0, kind: 'resumed', reason: 'run-ended', evidence: { kind: 'run-ended', state: 'exited', observedAt: now } }
    await f.store.compareAndSwap(old, { ...old, run, retiredRuns: [...old.retiredRuns, old.run], updatedAt: Math.max(old.updatedAt, now),
      nativeBinding: { source: 'native-hook', run, observedAt: now }, ...(state === 'unproven' ? {} : { continuity,
        continuityOperations: { ...old.continuityOperations, [continuity.operationId]: continuity },
        continuityExecutors: { [continuity.operationId]: { source: 'provider', ...executor } } }) })
    await f.inner.registry.load('local')
    now += 5_000
    await manager.check(now, scheduleId)
    const rechecked = (await rpc.call('schedule.inspect', { scheduleId })).schedule
    if (state === 'unproven') await vi.waitFor(async () => expect((await f.client.inspectAgentInput({ key }))?.control.waiting, rechecked?.lastDecision).toMatchObject({ reason: 'session-resume-needed' }))
    if (state === 'unproven' || state === 'handed-off') {
      expect((await rpc.call('schedule.inspect', { scheduleId })).schedule).toMatchObject({ nextCheckAt: due, lastOutcome: 'unknown' })
      expect(f.inner.kernel.input).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledOnce()
      return
    }
    if (state === 'unsaved') {
      const reads = vi.spyOn(f.client, 'inspectAgentInput')
      try {
        await manager.check(now += 60_000, scheduleId)
        await manager.check(now += 60_000, scheduleId)
        expect(reads.mock.calls.map(([input]) => input)).toEqual([{ key }, { key }])
      } finally { reads.mockRestore() }
      expect((await rpc.call('schedule.inspect', { scheduleId })).schedule).toMatchObject({ nextCheckAt: due, lastOutcome: 'unknown' })
      expect(f.inner.kernel.input).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledOnce()
      return
    }
    await vi.waitFor(async () => {
      const receipt = await f.client.inspectAgentInput({ key })
      const waiting = receipt?.control.waiting
      expect(receipt, waiting && 'failure' in waiting ? waiting.failure?.message : rechecked?.lastDecision).toMatchObject({ key, status: 'terminal-confirmed' })
    })
    now += 5_000
    await manager.check(now, scheduleId)
    const result = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', 'inspect', '--data', '-'],
      objectCliEnvironment(f.root), JSON.stringify({ scheduleId }))
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result.schedule).toMatchObject({ lastOccurrenceAt: due, nextCheckAt: due + 60_000, lastOutcome: 'sent' })
    const history = await rpc.call('schedule.history', { scheduleId, from: due, to: now + 1 })
    expect(history.entries).toMatchObject([{ agentSessionId: 'worker', runId: run.runId, operationId: key.submissionId, delivery: 'terminal-confirmed' }])
    expect(f.inner.kernel.input).toHaveBeenCalledExactlyOnceWith(run.runId, expect.objectContaining({ data: expect.stringContaining('Frozen scheduled work') }))
    expect(submit).toHaveBeenCalledOnce()
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    plan.mockRestore()
    await f.close()
  }
})

it.each(['lost-ack', 'gate', 'cancel', 'live-delivery', 'handoff', 'waiting', 'stopped', 'refused', 'unproven'] as const)(
  'separates a retired delivery Run from the next independent Thread occurrence (%s)', async mode => {
    const executor = { providerId: 'grok', executorId: 'grok' }
    const f = await rpcOwnerFixture(['worker'], undefined, () => executor)
    const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
    const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
    vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({ runtimeId: 'fixture-runtime', executors: [{ ...executor,
      label: 'Grok', command: 'grok', source: 'provider-default', configRevision: 'default', availability: 'available' }] })
    let now = 10_000
    const open = () => createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client,
      resource: async () => ({ path: f.root, executors: () => ['grok'] }), launch: async () => 'worker' })
    const storage = () => new ContinuousProgressLoopStore(join(f.root, 'loops.json'))
    const store = storage()
    const scheduler = (disk = storage()) => new ContinuousProgressLoopManager(disk,
      unexpectedDirectInput, () => now, unexpectedDirectInput)
    const manager = scheduler(store)
    manager.setMoteScheduleThreads(open())
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'), schedules: manager })
    let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
    try {
      await manager.start()
      await server.start()
      rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
      const { schedule } = await rpc.call('schedule.create', { operationId: 'clock', everyMs: 60_000, prompt: 'Periodic check',
        mote: { target: { spaceId: 'home', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } } })
      const { loopId: scheduleId, nextCheckAt: due } = schedule
      const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: { runId: 'run-worker' },
        submissionId: moteScheduleInputOperationId(scheduleId, due) }
      const nextRun = { runId: 'next-run' }
      const submit = vi.spyOn(f.client, 'submitAgentPrompt')
      const write = vi.mocked(f.inner.kernel.input as (id: string, input: { operationId: string; data: string; expectedByte: number }) => Promise<unknown>)
      if (mode === 'refused') {
        write.mockRejectedValueOnce(new AgentMuxError('Runtime refused the entire input.', 'CTXMUX_input_cursor_mismatch',
          'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 }))
      } else if (mode === 'lost-ack') {
        const accept = write.getMockImplementation()!
        write.mockImplementationOnce(async (id, input) => { await accept(id, input); throw Error('Lost the original Runtime ACK') })
      } else {
        submit.mockImplementationOnce(async input => {
          const saved = (await queue.savePromptInput({ key, admissionIntent: { kind: 'session-conversation', expectedRun: key.expectedRun },
            execution: 'immediate', environment: executor, source: { kind: 'prompt', prompt: input.prompt, ...(input.agentMuxNote && { agentMuxNote: input.agentMuxNote }), authorHuman: false } }))!
          if (mode === 'stopped') await queue.stopInputWaiting(saved.control.ref, 'stop-original', false)
          else if (mode === 'handoff') {
            const journal = Reflect.get(f.client, 'messageQueue') as DurableAgentMuxMessageQueue
            await withAgentInputClaimLease(f.store, journal.queueId, key, lease =>
              journal.authorizeInputDispatch(saved.control.ref, undefined, undefined, { lease,
                carrier: { kind: 'pty', plan: { kind: 'single-phase', data: input.prompt + '\r' } } }))
          } else if (mode !== 'waiting') await queue.authorizeInputDispatch(saved.control.ref, undefined, mode === 'live-delivery'
            ? { key: { ...key, expectedRun: nextRun }, assertTarget: async () => {}, claimsAbsent: async () => true } : undefined)
          return (await f.client.inspectAgentInput({ key }))!
        })
      }
      await manager.check(now = due, scheduleId)
      const inspect = async () => (await rpc!.call('schedule.inspect', { scheduleId })).schedule!
      if (mode === 'refused' || mode === 'stopped') {
        if (mode === 'refused') {
          await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key })).toMatchObject({ status: 'not-applied' }), { timeout: 4_000 })
          await manager.check(now += 5_000, scheduleId)
        }
        expect(await inspect()).toMatchObject({ lastOutcome: 'skipped', nextCheckAt: due + 60_000 })
        expect(write).toHaveBeenCalledTimes(mode === 'refused' ? 1 : 0)
        expect(submit).toHaveBeenCalledOnce()
        return
      }
      await vi.waitFor(async () => {
        const receipt = await f.client.inspectAgentInput({ key })
        expect(receipt).toMatchObject({ key, status: mode === 'waiting' ? 'waiting' : 'unknown' })
        if (mode === 'handoff') expect(receipt?.continuation).toBe('continue-handoff')
        if (mode === 'lost-ack') {
          expect(receipt?.admission?.admission?.acknowledged).toBe(false)
          expect(f.client.isObservingAgentInput(receipt!.ref)).toBe(false)
          expect(write).toHaveBeenCalledOnce()
        }
      }, { timeout: 4_000 })
      const pending = { nextCheckAt: due, lastOutcome: 'unknown', pendingCompletion: { operationId: `scheduled/${scheduleId}/${due}` } }
      const latest = due + 96 * 60_000
      if (mode === 'lost-ack' || mode === 'gate') {
        await manager.check(now = latest, scheduleId)
        const before = await inspect()
        expect(before).toMatchObject(pending)
        const reads = vi.spyOn(f.client, 'inspectAgentInput')
        const claims = vi.spyOn(StatementSync.prototype, 'get')
        const saves = vi.spyOn(store, 'save')
        try {
          await manager.check(now += 5_000, scheduleId)
          expect({
            claims: claims.mock.calls.filter((parameters: unknown[]) => parameters[0] === scheduleId && parameters[1] === due).length,
            receipts: reads.mock.calls.map(([input]) => input),
            saves: saves.mock.calls.length
          }).toEqual({ claims: 1, receipts: [{ key }], saves: 0 })
          expect(await inspect()).toEqual(before)
          expect(submit).toHaveBeenCalledOnce()
        } finally {
          reads.mockRestore()
          claims.mockRestore()
          saves.mockRestore()
        }
      }
      const old = (await f.store.readMetadata('worker'))!
      const { promptCompletionAdmission: _, terminalPromptSubmission: __, terminalPromptDelivery: ___, ...session } = old
      await f.store.compareAndSwap(old, { ...session, run: nextRun, retiredRuns: mode === 'unproven' ? [] : [old.run], updatedAt: old.updatedAt + 1 })
      await f.inner.registry.load('local')
      manager.setMoteScheduleThreads(open())
      if (mode === 'cancel') {
        const original = f.client.inspectAgentCreation.bind(f.client)
        const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
        vi.spyOn(f.client, 'inspectAgentCreation').mockImplementationOnce(async id => {
          entered.resolve()
          await release.promise
          return original(id)
        })
        const checking = manager.check(now = latest, scheduleId)
        try {
          await entered.promise
          await rpc.call('schedule.cancel', { scheduleId, expectedRevision: schedule.revision!, operationId: 'cancel-clock' })
        } finally { release.resolve(); await checking }
        expect(await inspect()).toMatchObject({ ...pending, status: 'stopped' })
        expect(submit).toHaveBeenCalledOnce()
        expect(write).not.toHaveBeenCalled()
        return
      }
      if (mode === 'gate') {
        const saves = vi.spyOn(store, 'save').mockRejectedValueOnce(Error('Could not save the next occurrence'))
        try {
          await expect(manager.check(now = latest + 15_000, scheduleId)).rejects.toThrow('Could not save the next occurrence')
          expect(submit).toHaveBeenCalledOnce()
          expect(manager.inspectLoop(scheduleId)?.pendingCompletion).toBeUndefined()
          await manager.check(now, scheduleId)
          expect(saves.mock.calls[1]?.[0][0]?.pendingCompletion?.operationId).toBe(`scheduled/${scheduleId}/${latest}`)
          expect(saves.mock.invocationCallOrder[1]).toBeLessThan(submit.mock.invocationCallOrder[1]!)
        } finally { saves.mockRestore() }
      } else await manager.check(now = latest + 15_000, scheduleId)
      if (mode === 'waiting' || mode === 'live-delivery' || mode === 'handoff' || mode === 'unproven') {
        expect(await inspect()).toMatchObject(pending)
        expect(write).not.toHaveBeenCalled()
        expect(submit).toHaveBeenCalledOnce()
        return
      }
      const newer = { ...key, expectedRun: nextRun, submissionId: moteScheduleInputOperationId(scheduleId, latest) }
      expect((await inspect()).nextCheckAt).toBe(latest)
      await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key: newer })).toMatchObject({ status: 'terminal-confirmed' }),
        { timeout: 4_000 })
      await manager.check(now += 5_000, scheduleId)
      expect(await inspect()).toMatchObject({ lastOutcome: 'sent', lastOccurrenceAt: latest, nextCheckAt: latest + 60_000 })
      expect(submit.mock.calls.map(([input]) => input.operationId)).toEqual([key.submissionId, newer.submissionId])
      expect(write.mock.calls.map(([id]) => id)).toEqual(mode === 'lost-ack' ? [old.run.runId, nextRun.runId] : [nextRun.runId])
      expect(await f.client.inspectAgentInput({ key })).toMatchObject({ status: 'unknown', key })
      const window = { scheduleId, from: due, to: now + 1 }
      const history = await rpc.call('schedule.history', window)
      expect(history.entries).toMatchObject([
        { occurrenceAt: latest, operationId: newer.submissionId, runId: nextRun.runId, delivery: 'terminal-confirmed' },
        { occurrenceAt: due, operationId: key.submissionId, runId: old.run.runId, delivery: 'unconfirmed', nativeResult: { state: 'unknown' } }
      ])
      expect(history.entries[1]!.execution).toBeUndefined()
      await manager.check(now, scheduleId)
      expect(submit).toHaveBeenCalledTimes(2)
      if (mode === 'lost-ack') {
        await manager.stop()
        const reopened = scheduler()
        reopened.setMoteScheduleThreads(open())
        const person = { principal: { kind: 'user' as const, id: 'person' } }
        try {
          await reopened.start()
          expect((await reopened.call('schedule.history', window, person)).entries).toEqual(history.entries)
          const original = (await f.client.inspectAgentInput({ key }))!.admission!
          await f.store.settlePromptAdmission(original, { ...original, admission: { ...original.admission!, acknowledged: true } })
          const late = await reopened.call('schedule.history', window, person)
          expect(late.entries[1]).toMatchObject({ operationId: key.submissionId, runId: old.run.runId, delivery: 'terminal-confirmed' })
          await reopened.check(now, scheduleId)
          expect(reopened.inspectLoop(scheduleId)?.lastMotePublication?.messageId).toBe(newer.submissionId)
          expect(submit).toHaveBeenCalledTimes(2)
          expect(write).toHaveBeenCalledTimes(2)
        } finally { await reopened.stop() }
      }
      if (mode === 'gate') {
        const read = () => observeScopedAutomationReads(async () => Buffer.byteLength(JSON.stringify(await open().readHistory(window))))
        const before = await read()
        const db = new DatabaseSync(join(f.root, 'threads.sqlite'))
        try {
          db.exec('BEGIN')
          const copy = db.prepare('INSERT INTO inputs(schedule,occurrence,body) SELECT ?,occurrence,body FROM inputs WHERE schedule=? AND occurrence=?')
          for (let i = 0; i < 2_048; i++) copy.run('unrelated-' + i, scheduleId, due)
          db.exec('COMMIT')
        } finally { db.close() }
        expect(await read()).toEqual(before)
        expect(before.rows).toBeGreaterThanOrEqual(2)
        expect(before.sqlWrites).toBe(0)
      }
    } finally {
      rpc?.dispose()
      await server.stop()
      await manager.stop()
      plan.mockRestore()
      await f.close()
    }
  })

it.each(['live', 'reopened'] as const)('recovers a Thread wait on the unchanged Run with the %s scheduler', async mode => {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const f = await rpcOwnerFixture(['worker'], undefined, () => executor)
  const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({ runtimeId: 'fixture-runtime', executors: [{ ...executor,
    label: 'Grok', command: 'grok', source: 'provider-default', configRevision: 'default', availability: 'available' }] })
  const launch = vi.fn(async () => 'worker')
  const open = () => {
    const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')), async () => {
      throw Error('A Thread occurrence requires its saved input')
    }, () => 0, unexpectedDirectInput)
    manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client,
      resource: async () => ({ path: f.root, executors: () => [executor.executorId] }), launch }))
    return manager
  }
  let manager = open()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const submit = f.client.submitAgentPrompt.bind(f.client)
  const submitted = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce((input, context) => {
    vi.mocked(f.inner.kernel.status as (id: string) => Promise<unknown>).mockImplementationOnce(async () => {
      entered.resolve()
      await release.promise
      vi.spyOn(f.store, 'readMetadata').mockRejectedValueOnce(Error('Target read unavailable'))
      throw Error('Run read unavailable')
    })
    return submit(input, context)
  })
  const wake = vi.spyOn(f.client, 'rejoinAgentInputWaiting')
  try {
    await manager.start()
    const { schedule } = await manager.call('schedule.create', { operationId: 'retained-thread', everyMs: 60_000, prompt: 'Retained work',
      mote: { target: { spaceId: 'mote', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } } },
      { principal: { kind: 'user', id: 'person' } })
    const { loopId, nextCheckAt: due } = schedule
    const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: { runId: 'run-worker' },
      submissionId: moteScheduleInputOperationId(loopId, due) }
    await manager.check(due, loopId)
    await entered.promise
    const original = await f.client.inspectAgentInput({ key })
    expect(original).toMatchObject({ status: 'waiting', observation: 'owned' })
    if (mode === 'reopened') await manager.stop()
    release.resolve()
    const read = () => f.client.inspectAgentInput({ key })
    await vi.waitFor(async () => expect((await read())?.control.waiting?.reason).toBe('observation-failed'))
    if (mode === 'reopened') {
      await vi.waitFor(async () => expect(await read()).toMatchObject({ ref: original!.ref, observation: 'rejoin-needed',
        control: { waiting: { reason: 'author-authorization-needed' } } }), { timeout: 4_000 })
      expect(f.inner.kernel.input).not.toHaveBeenCalled()
      manager = open()
      await manager.start()
      await manager.check(due, loopId)
      expect(wake).toHaveBeenCalledWith({ ref: original!.ref, scope: 'wake-only' }, expect.anything())
    }
    await vi.waitFor(async () => expect(await read()).toMatchObject({ ref: original!.ref, status: 'terminal-confirmed' }), { timeout: 4_000 })
    await manager.check(due + 5_000, loopId)
    expect(manager.inspectLoop(loopId)).toMatchObject({ lastOccurrenceAt: due, lastOutcome: 'sent', nextCheckAt: due + 60_000 })
    expect(launch).toHaveBeenCalledOnce()
    expect(submitted).toHaveBeenCalledOnce()
    expect(wake).toHaveBeenCalledTimes(mode === 'reopened' ? 1 : 0)
    expect(f.inner.kernel.input).toHaveBeenCalledExactlyOnceWith(key.expectedRun.runId, expect.objectContaining({ data: expect.stringContaining('Retained work') }))
  } finally {
    release.resolve()
    await manager.stop()
    plan.mockRestore()
    await f.close()
  }
})

it('dispatches an Agent arrangement to its acknowledged successor Session', async () => {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const f = await rpcOwnerFixture(['worker', 'successor', 'stranger'], undefined, () => executor)
  let now = 10_000
  const target = { providerId: executor.providerId, hostId: 'local', agentSessionId: 'worker', workspacePath: f.root }
  const current = { ...target, agentSessionId: 'successor' }
  const runtime = createGoalRuntime({ clients: f.coreClients, checkIn: async () => { throw Error('No Check-in was configured') } })
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')), async () => {
    throw Error('Thread work must use its saved input owner')
  }, () => now, unexpectedDirectInput, runtime)
  manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
  manager.setOriginalScheduleSpaceReader(async () => ({ spaceId: 'schedule-space', zoneId: 'schedule-zone',
    expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } }))
  const launch = vi.fn(async () => { throw Error('The Agent already has a confirmed Session') })
  manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client,
    resource: async () => ({ path: f.root, executors: () => [] }), launch }))
  const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'), schedules: manager, coreClients: f.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const { schedule } = await rpc.call('schedule.create', { target, operationId: 'agent-work', everyMs: 60_000, prompt: 'Work for the same Agent' })
    const agentId = schedule.targetAgentId!
    expect(agentId).toEqual(expect.any(String))
    expect(agentId).not.toBe('worker')
    const successor = (await f.store.readMetadata('successor'))!
    const creationOperationId = 'same-agent-successor'
    const creation = { createOperationId: creationOperationId, initialPrompt: 'not-requested' as const }
    await f.store.compareAndSwap(successor, { ...successor, workspacePath: join(f.root, 'other-execution'), creation })
    const change = { agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId }
    await expect(f.client.adoptAgentIdentitySession(change)).rejects.toMatchObject({ code: 'AGENT_IDENTITY_UNCONFIRMED' })
    expect(await f.client.readAgentIdentity(agentId)).toEqual({ agentId, currentSessionId: 'worker' })
    await f.store.compareAndSwap((await f.store.readMetadata('successor'))!, { ...successor, creation })
    await expect(f.client.adoptAgentIdentitySession({ ...change, creationOperationId: 'other-operation' })).rejects.toMatchObject({ code: 'AGENT_IDENTITY_UNCONFIRMED' })
    expect(await f.client.adoptAgentIdentitySession(change)).toEqual({ agentId, currentSessionId: 'successor' })
    expect(await f.client.adoptAgentIdentitySession(change)).toEqual({ agentId, currentSessionId: 'successor' })
    await f.inner.registry.load('local')

    const selected = await rpc.call('schedule.list', { target: current })
    expect(selected).toMatchObject({ agentScope: { agentId, target: current }, schedules: [{ loopId: schedule.loopId }] })
    expect(() => validateScheduleRpcResult('schedule.list', { ...selected, agentScope: { agentId: 'another-agent', target: current } }, { target: current })).toThrow()
    expect((await rpc.call('schedule.list', { target })).schedules).toEqual([])
    expect((await rpc.call('schedule.list', { target: { ...current, workspacePath: join(f.root, 'other') } })).schedules).toEqual([])
    expect((await rpc.call('schedule.list', { target: { ...target, agentSessionId: 'stranger' } })).schedules).toEqual([])
    expect(await f.client.readAgentIdentityForSession('stranger')).toBeNull()
    const cli = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', 'list', '--data', '-'],
      objectCliEnvironment(f.root), JSON.stringify({ target: current }))
    expect(cli.code, cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result).toMatchObject({ agentScope: { agentId, target: current }, schedules: [{ loopId: schedule.loopId }] })
    const successorCredentials = { credentials: { agentSessionId: 'successor', capability: f.capability } }
    expect((await rpc.call('schedule.list', { self: true }, successorCredentials)).schedules.map(item => item.loopId)).toEqual([schedule.loopId])
    expect((await rpc.call('schedule.list', { self: true }, { credentials: f.credentials })).schedules).toEqual([])
    const pause = { scheduleId: schedule.loopId, expectedRevision: schedule.revision!, operationId: 'pause-on-successor' }
    await expect(rpc.call('schedule.pause', pause, { credentials: f.credentials })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await expect(rpc.call('schedule.create', { target, operationId: 'stale-agent-target', everyMs: 60_000, prompt: 'Stale permission' },
      { credentials: f.credentials })).rejects.toMatchObject({ code: 'AGENT_IDENTITY_UNCONFIRMED' })
    const { schedule: paused } = await rpc.call('schedule.pause', pause, successorCredentials)
    expect(paused).toMatchObject({ loopId: schedule.loopId, status: 'paused' })
    await rpc.call('schedule.resume', { scheduleId: schedule.loopId, expectedRevision: paused.revision!, operationId: 'resume-on-successor' }, successorCredentials)
    now = schedule.nextCheckAt
    await manager.check(now, schedule.loopId)
    await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledExactlyOnceWith('run-successor', expect.objectContaining({ data: expect.stringContaining('Work for the same Agent') })))
    now += 5_000
    await manager.check(now, schedule.loopId)
    expect((await rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule).toMatchObject({ targetAgentId: agentId, lastOutcome: 'sent' })
    const recorded = await f.client.readAgentSessionHistory({ hostId: 'local', agentSessionId: 'successor', source: 'captured', kind: 'user-message' })
    expect(recorded.userMessages).toMatchObject([{ content: 'Work for the same Agent', declaredTrigger: 'calendar' }])
    const submissionId = moteScheduleInputOperationId(schedule.loopId, schedule.nextCheckAt)
    const original = await f.client.inspectAgentPromptSubmission({
      kind: 'prompt', agentSessionId: 'successor', expectedRun: { runId: 'run-successor' }, submissionId
    })
    expect(original?.admission?.intent?.message?.declaredTrigger).toBe('calendar')
    expect(launch).not.toHaveBeenCalled()
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    plan.mockRestore()
    await f.close()
  }
})

it.each(['prepared', 'retiring', 'admitting', 'submitted', 'unknown', 'missing'] as const)(
  'keeps the %s Agent occurrence on its authorized Session across adoption', async stage => {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const f = await rpcOwnerFixture(['worker', 'successor'], undefined, () => executor)
  const target = { providerId: executor.providerId, hostId: 'local', agentSessionId: 'worker', workspacePath: f.root }
  const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  const resource = vi.fn(async () => ({ path: f.root, executors: () => [] }))
  const launch = vi.fn(async () => { throw Error('Do not replace an existing Agent') })
  const open = () => createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client, resource, launch })
  let now = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')),
    unexpectedDirectInput, () => now, unexpectedDirectInput,
    createGoalRuntime({ clients: f.coreClients, checkIn: async () => { throw Error('No Check-in was configured') } }))
  manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
  manager.setOriginalScheduleSpaceReader(async () => ({ spaceId: 'space', zoneId: 'zone',
    expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } }))
  manager.setMoteScheduleThreads(open())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'), schedules: manager, coreClients: f.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const timing = stage === 'retiring' ? { afterMs: 60_000 } : { everyMs: 60_000 }
    const { schedule } = await rpc.call('schedule.create', { target, operationId: 'work', ...timing, prompt: 'One occurrence' })
    expect(schedule.threadSpace).toBeTruthy()
    const { loopId, nextCheckAt: due, targetAgentId } = schedule
    const operationId = moteScheduleInputOperationId(loopId, due)
    const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: { runId: 'run-worker' }, submissionId: operationId }
    const adopt = async () => {
      const successor = (await f.store.readMetadata('successor'))!
      const creationOperationId = 'adopt-while-due'
      await f.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
      await f.client.adoptAgentIdentitySession({ agentId: targetAgentId!, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
      await f.inner.registry.load('local')
    }
    const send = f.client.submitAgentPrompt.bind(f.client)
    const submit = vi.spyOn(f.client, 'submitAgentPrompt')
    const pending = stage === 'prepared' || stage === 'retiring'
    if (stage === 'retiring') {
      // Retirement inspection needs a confirmed original creation in the retained history.
      const worker = (await f.store.readMetadata('worker'))!
      await f.store.compareAndSwap(worker, { ...worker, creation: { createOperationId: 'create-worker', initialPrompt: 'not-requested' } })
      await f.inner.registry.load('local')
      vi.spyOn(f.client, 'inspectAgentInput').mockImplementationOnce(async () => {
        await adopt()
        f.inner.kernel.prepareStop = async (runId: string, operationKey: string) => ({ daemonInstance: 'fixture-runtime', operationKey, runId })
        f.inner.kernel.remove = async () => {}
        await f.client.stopAgent('worker', key.expectedRun, { operationId: 'retire-before-submit' })
        return null
      })
    } else if (stage === 'prepared') {
      vi.spyOn(f.client, 'inspectAgentInput').mockRejectedValueOnce(Error('Interrupted before submission'))
    } else {
      submit.mockImplementationOnce(async (input, context) => {
        if (stage === 'admitting') {
          await adopt()
          return send(input, context)
        }
        if (stage === 'submitted') await send(input, context)
        if (stage === 'unknown') {
          const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
          const entry = (await queue.savePromptInput({ key, admissionIntent: { kind: 'session-conversation', expectedRun: key.expectedRun },
            execution: 'immediate', environment: executor, source: { kind: 'prompt', prompt: input.prompt, ...(input.agentMuxNote && { agentMuxNote: input.agentMuxNote }), authorHuman: false } }))!
          expect(await queue.authorizeInputDispatch(entry.control.ref)).not.toBeNull()
        }
        throw Error('Submission acknowledgement unavailable')
      })
    }
    now = due
    await manager.check(now, loopId)
    expect(manager.inspectLoop(loopId)).toMatchObject({ lastOutcome: 'unknown', nextCheckAt: due })
    if (stage === 'retiring') expect(await f.client.inspectAgentCreation('worker')).toMatchObject({ kind: 'retired-agent' })
    const reopened = open(), prior = reopened.inspectOccurrence(loopId, due)!
    expect(prior).toMatchObject({ agentSessionId: 'worker', accepted: false })
    manager.setMoteScheduleThreads(reopened)
    if (stage === 'submitted') {
      await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key })).toMatchObject({ status: 'terminal-confirmed' }))
    } else {
      expect(f.inner.kernel.input).not.toHaveBeenCalled()
      const receipt = await f.client.inspectAgentInput({ key })
      if (stage === 'unknown') expect(receipt).toMatchObject({ status: 'unknown' })
      else expect(receipt).toBeNull()
    }
    expect(submit).toHaveBeenCalledTimes(pending ? 0 : 1)

    if (stage !== 'retiring' && stage !== 'admitting') await adopt()
    expect((await rpc.call('schedule.list', { target: { ...target, agentSessionId: 'successor' } })).schedules.map(s => s.loopId)).toEqual([loopId])
    const retry = async () => { now += 5_000; await manager.check(now, loopId) }
    if (stage === 'prepared') {
      resource.mockResolvedValueOnce({ path: join(f.root, 'different'), executors: () => [] })
      await retry()
      expect(submit).not.toHaveBeenCalled()
      expect(reopened.inspectOccurrence(loopId, due)).toEqual(prior)
      const attempt = (authorize?: () => Promise<void>) => open().dispatch(
        { kind: 'workspace', space: schedule.threadSpace!, thread: 'reuse' }, schedule.prompt,
        { scheduleId: loopId, occurrenceAt: due, operationId }, async () => {}, false, f.root, authorize, target.agentSessionId, targetAgentId)
      const inspect = () => observeScopedAutomationReads(async () => {
        await expect(attempt(async () => { throw Error('Authorization suspended') })).rejects.toThrow('Authorization suspended')
        return 0
      })
      const baseline = await inspect()
      const db = new DatabaseSync(join(f.root, 'threads.sqlite'))
      try {
        db.exec('BEGIN')
        const add = db.prepare('INSERT INTO inputs(schedule,occurrence,body) SELECT ?,occurrence,body FROM inputs WHERE schedule=?')
        for (let i = 0; i < 2_048; i++) add.run('unrelated-' + i, loopId)
        db.exec('COMMIT')
      } finally { db.close() }
      const after = await inspect()
      expect(after).toEqual(baseline)
      expect(after.rows).toBeGreaterThan(0)
      expect(after.sqlWrites).toBe(0)
      console.log(JSON.stringify({ probe: 'scheduled-agent-preparation', unrelated: 2048, baseline, after }))
      expect(submit).not.toHaveBeenCalled()

      // Two reopened owners read the same preparation and both see no Core receipt.
      // Let the scheduler consume the preparation before the stale reader can submit.
      const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
      const read = vi.mocked(f.client.inspectAgentInput)
      read.mockRestore()
      const inspectInput = f.client.inspectAgentInput.bind(f.client)
      const hold = vi.spyOn(f.client, 'inspectAgentInput').mockImplementation(async (selector, caller) => {
        const receipt = await inspectInput(selector, caller)
        if ('key' in selector && selector.key.agentSessionId === 'successor') {
          ready.resolve()
          await release.promise
        }
        return receipt
      })
      const stale = attempt().then(() => null, error => error)
      try {
        await Promise.race([ready.promise, stale.then(error => { throw error ?? Error('Early delivery') })])
        hold.mockRestore()
        await retry()
      } finally { release.resolve() }
      await expect(stale).resolves.toMatchObject({ code: 'MOTE_SCHEDULE_THREAD_UNCONFIRMED' })
    } else await retry()
    if (stage === 'unknown' || stage === 'missing' || stage === 'admitting') {
      expect(submit).toHaveBeenCalledOnce()
      expect(f.inner.kernel.input).not.toHaveBeenCalled()
      expect(reopened.inspectOccurrence(loopId, due)).toEqual(prior)
      expect(manager.inspectLoop(loopId)).toMatchObject({ lastOutcome: 'unknown', nextCheckAt: due })
      return
    }
    const recipient = pending ? 'successor' : 'worker'
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: recipient, operationId }), expect.anything())
    await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledExactlyOnceWith('run-' + recipient,
      expect.objectContaining({ data: expect.stringContaining('One occurrence') })))
    await retry()
    const { schedule: settled } = await rpc.call('schedule.inspect', { scheduleId: loopId })
    expect(settled).toMatchObject({ lastOutcome: 'sent', lastOccurrenceAt: due, lastMotePublication: { agentSessionId: recipient },
      ...(stage === 'retiring' ? { status: 'stopped' } : { nextCheckAt: due + 60_000 }) })
    const page = await rpc.call('schedule.history', { scheduleId: loopId, from: due, to: now + 1 })
    expect(page.entries).toMatchObject([{ threadId: prior.threadId, agentSessionId: recipient, operationId, delivery: 'terminal-confirmed' }])
    expect(launch).not.toHaveBeenCalled()
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    plan.mockRestore()
    await f.close()
  }
})

it('manages ordinary Progress by its Agent before the successor runs a tick', async () => {
  const f = await rpcOwnerFixture(['worker', 'successor'])
  const now = 10_000
  const runtime = createGoalRuntime({ clients: f.coreClients, checkIn: async () => { throw Error('No Check-in was configured') } })
  const arrangementPath = join(f.root, 'loops.json')
  const arrangementStore = new ContinuousProgressLoopStore(arrangementPath)
  const createManager = () => {
    const manager = new ContinuousProgressLoopManager(arrangementStore, async () => {
      throw Error('A paused or future tick must not send input')
    }, () => now, (loop, tickId, observedAt, signal) => runtime.observeContinuousProgress(loop, tickId, observedAt, signal), runtime)
    manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
    return manager
  }
  let manager = createManager()
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'),
    progress: { call: (method, input, context) => manager.callProgress(method, input, context) }, coreClients: f.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
    const current = { ...target, agentSessionId: 'successor' }
    const create = { target, intervalMs: 60_000, prompt: 'Original instructions', operationId: 'start-an-agent-loop' }
    const created = await rpc.call('agent.progress.create', create)
    if (!('loop' in created)) throw Error('Expected a new loop')
    const { loop } = created
    const agentId = loop.targetAgentId!
    const successor = (await f.store.readMetadata('successor'))!
    const creationOperationId = 'progress-agent-successor'
    await f.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
    await f.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
    await f.inner.registry.load('local')
    expect((await rpc.call('agent.progress.list', { target })).loops).toEqual([])
    expect((await rpc.call('agent.progress.list', { target: current })).loops).toEqual([loop])
    expect((await rpc.call('agent.progress.list', { target: current, operationId: create.operationId })).loops).toEqual([loop])
    const lookup = async () => {
      const before = await Promise.all([stat(f.store.path), stat(arrangementPath)])
      const cost = await observeScopedAutomationReads(async () => {
        const live = await rpc!.call('agent.progress.list', { target: current })
        const durable = await rpc!.call('agent.progress.list', { target: current, operationId: create.operationId })
        expect(live.loops).toEqual([loop])
        expect(durable).toEqual(live)
        return Buffer.byteLength(JSON.stringify([live, durable]))
      })
      const after = await Promise.all([stat(f.store.path), stat(arrangementPath)])
      expect(after.map(file => [file.size, file.mtimeMs])).toEqual(before.map(file => [file.size, file.mtimeMs]))
      return cost
    }
    const baseline = await lookup()
    await manager.stop()
    const unrelated = 64
    const seed = (await f.store.readMetadata('worker'))!
    const extra = []
    for (let index = 0; index < unrelated; index++) {
      const sessionId = 'unrelated-' + index
      await f.store.compareAndSwap(null, { ...seed, agentSessionId: sessionId, run: { runId: 'run-' + sessionId } })
      const { agentId } = await f.client.retainAgentIdentity(sessionId)
      extra.push({ ...loop, loopId: 'loop-' + sessionId, agentSessionId: sessionId, targetAgentId: agentId,
        prompt: 'Large unrelated prompt '.repeat(300), creationOperationId: 'create-' + sessionId })
    }
    await arrangementStore.claimWriter()
    try { await arrangementStore.save(extra) } finally { await arrangementStore.releaseWriter() }
    manager = createManager()
    await manager.start()
    const after = await lookup()
    expect(after).toEqual(baseline)
    expect(after.yielded).toBe(2)
    expect(after.rows).toBeGreaterThan(0)
    expect(after.sqlWrites).toBe(0)
    console.log(JSON.stringify({ probe: 'agent-automation-scope', unrelated, baseline, after }))
    await expect(rpc.call('agent.progress.create', { ...create, target: current, operationId: 'new-independent-progress' })).rejects.toThrow('A loop already exists')
    const update = { target: current, loopId: loop.loopId, expectedLoop: loop, intervalMs: 120_000, prompt: 'Updated instructions', operationId: 'update-agent-loop' }
    const writes = vi.spyOn(arrangementStore, 'save')
    const { loop: updated } = await rpc.call('agent.progress.update', update)
    expect(writes.mock.calls.map(([records]) => records.map(record => record.loopId))).toEqual([[loop.loopId]])
    writes.mockRestore()
    expect(updated).toMatchObject({ revision: 2, prompt: 'Updated instructions', targetAgentId: agentId })
    expect((await rpc.call('agent.progress.list', { target: current, operationId: update.operationId })).loops).toEqual([updated])
    const { loop: paused } = await rpc.call('agent.progress.action', { target: current, expectedLoop: updated, loopId: updated.loopId,
      action: 'pause', operationId: 'pause-agent-loop' })
    expect(paused).toMatchObject({ status: 'paused', targetAgentId: agentId })
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    await f.close()
  }
})

it.each(['worker', 'successor', 'other-run'].flatMap(recipient =>
  ['identity', 'creation', 'bound', 'run-change'].map(stage => ({ recipient, stage }))))(
  'yields ordinary Progress only on its receiving Run ($recipient during $stage)', async ({ recipient, stage }) => {
    const fixture = await rpcOwnerFixture(['worker', 'successor'])
    const store = new ContinuousProgressLoopStore(join(fixture.root, 'progress.json'))
    const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: fixture.root }
    const tick = vi.fn(async () => 'sent' as const)
    const manager = new ContinuousProgressLoopManager(store, tick, () => 1, async (loop, tickId, now) => {
      if (stage === 'run-change' && !interrupt.mock.calls.length) {
        const previous = (await fixture.store.readMetadata(loop.agentSessionId))!
        await fixture.store.compareAndSwap(previous, { ...previous, run: { runId: 'next-run' },
          retiredRuns: [previous.run], updatedAt: previous.updatedAt + 1 })
        await fixture.inner.registry.load('local')
        await interrupt()
      }
      const session = fixture.client.agentSession(loop.agentSessionId)
      const status = { state: 'done' as const, source: 'native-hook' as const, observedAt: 1 }
      if (stage === 'bound' && !interrupt.mock.calls.length) await interrupt()
      return { session: { ...session, semanticStatus: status }, tickId, now, inputByte: 0, inputOccupied: false,
        observation: observeAgent({ process: 'running', status, timelineCapability: 'complete-events', awaitingRequest: false,
          terminalCapabilityUnverified: false }, now) }
    })
    manager.setAutomationAgentOwner(createAutomationAgentOwner(() => fixture.client))
    const pause = createGoalAutomationPause({ ownerInstanceId: () => 'owner', client: fixture.client, progress: manager, cancel: vi.fn() })
    const interrupt = vi.fn(async () => {
      if (recipient === 'other-run') {
        manager.cancelTarget({ hostId: 'local', agentSessionId: 'successor' }, { runId: stage === 'run-change' ? 'run-successor' : 'unrelated' })
        return
      }
      const result = await pause.pause({ agentSessionId: recipient, expectedRun: fixture.client.agentSession(recipient).run,
        operationId: 'manual', ownerInstanceId: 'owner' }, { principal: { kind: 'user', id: 'human' } })
      expect(result.receipt?.status).toBe('confirmed')
    })
    try {
      const { agentId } = await fixture.client.retainAgentIdentity('worker')
      const record = new ContinuousProgressScheduler({ now: () => 1 }).create({ ...target, prompt: 'Follow through',
        targetAgentId: agentId, intervalMs: 60_000, operationId: 'ordinary' })
      await store.claimWriter()
      try { await store.save([record]) } finally { await store.releaseWriter() }
      const successor = (await fixture.store.readMetadata('successor'))!
      const creationOperationId = 'same-agent'
      await fixture.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
      await fixture.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
      await fixture.inner.registry.load('local')
      await manager.start()
      if (stage === 'creation') {
        const inspect = fixture.client.inspectAgentCreation.bind(fixture.client)
        vi.spyOn(fixture.client, 'inspectAgentCreation').mockImplementationOnce(async sessionId => {
          await interrupt()
          return inspect(sessionId)
        })
      } else if (stage === 'identity') {
        const identity = fixture.client.readAgentIdentity.bind(fixture.client)
        vi.spyOn(fixture.client, 'readAgentIdentity').mockImplementationOnce(async id => {
          const binding = await identity(id)
          await interrupt()
          return binding
        })
      }
      await manager.check(record.nextCheckAt, record.loopId)
      expect(interrupt).toHaveBeenCalledOnce()
      if (recipient === 'successor') {
        expect(tick).not.toHaveBeenCalled()
        expect(manager.inspectLoop(record.loopId)?.status).toBe('active')
        await manager.check(record.nextCheckAt + record.intervalMs, record.loopId)
      }
      expect(tick).toHaveBeenCalledOnce()
      expect(tick.mock.calls[0]?.at(0)).toMatchObject({ agentSessionId: 'successor', targetAgentId: agentId })
      if (stage === 'run-change') expect(tick.mock.calls[0]?.at(0)).toMatchObject({
        pendingCompletion: { condition: { expectedRun: { runId: 'next-run' } } }
      })
    } finally { await manager.stop(); await fixture.close() }
  })

it.each(['current', 'successor'] as const)('converges an old ordinary Progress for its %s Agent Session', async mode => {
  const f = await rpcOwnerFixture(['worker', 'successor'])
  let now = 10_000
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
  const current = { ...target, agentSessionId: mode === 'successor' ? 'successor' : 'worker' }
  const arrangementPath = join(f.root, 'loops.json')
  const store = new ContinuousProgressLoopStore(arrangementPath)
  const legacy = new ContinuousProgressScheduler({ now: () => now }).create({ ...target, prompt: 'Original instructions',
    intervalMs: 60_000, operationId: 'legacy-progress', ...(mode === 'current' ? { inputEpoch: 'legacy-input-cut' } : {}) })
  await store.claimWriter()
  try { await store.save([legacy]) } finally { await store.releaseWriter() }
  const runtime = createGoalRuntime({ clients: f.coreClients, checkIn: async () => { throw Error('No Check-in was configured') } })
  const observe = vi.fn(runtime.observeContinuousProgress)
  const manager = new ContinuousProgressLoopManager(store, async () => {
    throw Error('The fixture has no newly completed native turn')
  }, () => now, observe, runtime)
  manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'),
    progress: { call: (method, input, context) => manager.callProgress(method, input, context) }, coreClients: f.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    let agentId: string | undefined
    if (mode === 'successor') {
      const binding = await f.client.retainAgentIdentity('worker')
      agentId = binding.agentId
      const successor = (await f.store.readMetadata('successor'))!
      const creationOperationId = 'legacy-progress-successor'
      await f.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
      await f.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
      await f.inner.registry.load('local')
    }
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    if (mode === 'current') {
      expect((await rpc.call('agent.progress.list', { target })).loops).toEqual([legacy])
      expect(await f.client.readAgentIdentityForSession('worker')).toBeNull()
    }
    now = legacy.nextCheckAt
    await manager.check(now, legacy.loopId)
    expect(observe.mock.calls[0]?.[0]).toMatchObject({ ...current, loopId: legacy.loopId, targetAgentId: agentId ?? expect.any(String) })
    const { loops } = await rpc.call('agent.progress.list', { target: current, operationId: 'legacy-progress' })
    expect(loops).toHaveLength(1)
    expect(loops[0]).toMatchObject({ ...current, loopId: legacy.loopId, creationOperationId: 'legacy-progress',
      prompt: legacy.prompt, intervalMs: legacy.intervalMs, targetAgentId: agentId ?? expect.any(String) })
    if (mode === 'current') expect(loops[0]).toMatchObject({ inputEpoch: legacy.inputEpoch })
    else expect((await rpc.call('agent.progress.list', { target })).loops).toEqual([])
    await manager.stop()
    expect(await new ContinuousProgressLoopStore(arrangementPath).load([legacy.loopId])).toEqual(loops)
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    await f.close()
  }
})

async function observeScopedAutomationReads(probe: () => Promise<number>) {
  const statements = new Map<StatementSync, string>()
  const cost = { yielded: 0, rows: 0, rowBytes: 0, sqlWrites: 0, responseBytes: 0 }
  const prepare = DatabaseSync.prototype.prepare
  const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql)
    statements.set(statement, sql)
    return statement
  })
  const record = (statement: StatementSync, rows: unknown[]) => {
    const sql = statements.get(statement)
    if (!sql || !/\b(sessions|retired_sessions|agent_identity_sessions|arrangements|inputs|threads)\b/u.test(sql)) return
    cost.rows += rows.length
    cost.rowBytes += Buffer.byteLength(JSON.stringify(rows))
  }
  const get = StatementSync.prototype.get
  const getSpy = vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function (this: StatementSync, ...args) {
    const row = Reflect.apply(get, this, args) as ReturnType<typeof get>
    record(this, row ? [row] : [])
    return row
  })
  const all = StatementSync.prototype.all
  const allSpy = vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    const rows = Reflect.apply(all, this, args) as ReturnType<typeof all>
    record(this, rows)
    return rows
  })
  const run = StatementSync.prototype.run
  const runSpy = vi.spyOn(StatementSync.prototype, 'run').mockImplementation(function (this: StatementSync, ...args) {
    cost.sqlWrites++
    return Reflect.apply(run, this, args)
  })
  const candidates = ContinuousProgressScheduler.prototype.scheduleCandidates
  const candidateSpy = vi.spyOn(ContinuousProgressScheduler.prototype, 'scheduleCandidates').mockImplementation(function* (this: ContinuousProgressScheduler, ...args) {
    for (const candidate of candidates.apply(this, args)) {
      cost.yielded++
      yield candidate
    }
  })
  try {
    cost.responseBytes = await probe()
    return cost
  } finally {
    candidateSpy.mockRestore()
    runSpy.mockRestore()
    allSpy.mockRestore()
    getSpy.mockRestore()
    prepareSpy.mockRestore()
  }
}
