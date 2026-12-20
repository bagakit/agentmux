import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxError, connectAgentMuxRpc } from '@agentmux/core'
import type { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '../../../packages/core/src/agent-session-recovery/continuity-contract.js'
import { moteScheduleInputOperationId, validateScheduleRpcResult, type MoteInternalSchedule } from '@agentmux/core/schedule-rpc'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { AgentMuxHostExecutorOwner } from '../../../packages/core/src/executor-owner.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import type { MoteMainReader } from '@agentmux/core/mote-dialogue'
import { createAutomationAgentOwner } from '../src/automation-owner.js'
import { createMoteScheduleThreads } from '../src/mote-schedule-threads.js'
import { createGoalAutomationPause } from '../src/goal-automation-pause.js'
import { fixture as heartbeat, person, target } from './helpers/context-heartbeat.js'

const current = async () => {}
const occurrence = (scheduleId: string, occurrenceAt: number) =>
  ({ scheduleId, occurrenceAt, operationId: moteScheduleInputOperationId(scheduleId, occurrenceAt) })

async function fixture(priorities = ['grok']) {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const sessions = ['original', 'dedicated', 'other', 'successor', 'new']
  const f = await rpcOwnerFixture(sessions, undefined, () => executor)
  vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({ runtimeId: 'fixture-runtime', executors: [{ ...executor,
    label: 'Grok', command: 'grok', source: 'provider-default', configRevision: 'default', availability: 'available' }] })
  const plan = vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  const launch = vi.fn(async (_work: unknown, createOperationId: string, _executor: string) => {
    const id = sessions.shift()!
    const stored = (await f.store.readMetadata(id))!
    await f.store.compareAndSwap(stored, { ...stored, creation: { createOperationId, initialPrompt: 'not-requested' } })
    await f.inner.registry.load('local')
    return id
  })
  const path = join(f.root, 'threads.sqlite')
  const open = (moteId = 'stable',main?:MoteMainReader) => createMoteScheduleThreads({ path, client: () => f.client,
    ...(main ? { owners:{ main,agents:createAutomationAgentOwner(()=>f.client) } } : {}),
    resource: async () => ({ path: f.root, moteId, executors: () => priorities }), launch })
  const shared: MoteInternalSchedule = { kind: 'internal', thread: 'shared',
    mote: { spaceId: 'mote', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } }
  return { ...f, launch, path, open, shared, close: async () => { plan.mockRestore(); await f.close() } }
}

type Owner = ReturnType<typeof createMoteScheduleThreads>

// Core accepts custody before the asynchronous write. Observe the exact receipt
// before asking the original owner to record delivery.
async function delivered(owner: Owner, ...args: Parameters<Owner['dispatch']>) {
  const publish = async () => {
    const result = await owner.dispatch(...args)
    if ('advance' in result) throw new Error('Expected the requested occurrence to be delivered')
    return result
  }
  try { return await publish() }
  catch (error) {
    const { scheduleId, occurrenceAt, operationId } = args[2]
    if (!owner.inspectOccurrence(scheduleId, occurrenceAt)) throw error
    await vi.waitFor(async () => expect(await owner.reportingInput(scheduleId, occurrenceAt, operationId)).toBeTruthy(), { timeout: 4000 })
    return publish()
  }
}

it('keeps a rotating schedule Executor eligible before Core can select a profile, without retrying a shared Thread launch', async () => {
  const priorities = ['paused', 'unchecked']
  const f = await fixture(priorities)
  try {
    const base = { label: 'Schedule', providerId: 'grok', command: process.execPath, args: [], env: {}, injectAgentMuxGuide: false }
    const paused = { id: 'paused', label: 'Paused', disabled: true as const }
    const rotation = { strategy: 'priority' as const, fallback: true, profiles: [paused, { id: 'active', label: 'Active', command: process.execPath }] }
    const host = new AgentMuxHostExecutorOwner({ path: join(f.root, 'host-executors.json'), runtimeId: 'fixture-runtime',
      catalog: () => f.client.providers.catalog().filter(provider => provider.id === 'grok'),
      configurations: async () => ({
        paused: { ...base, rotation: { ...rotation, profiles: [paused] } },
        unchecked: { ...base, command: './relative-wrapper' },
        grok: { ...base, command: join(f.root, 'missing-base'), rotation },
        backup: base
      }) })
    const discover = vi.mocked(f.client.listHostExecutors).mockImplementation(options => host.list(options))
    const owner = f.open(), tick = occurrence('clock', 10)
    await expect(owner.dispatch(f.shared, 'First', tick, current, false, f.root))
      .rejects.toMatchObject({ code: 'MOTE_SCHEDULE_THREAD_UNCONFIRMED' })
    expect(f.launch).not.toHaveBeenCalled()
    priorities.push('grok', 'backup')
    const first = await delivered(owner, f.shared, 'First', tick, current, false, f.root)
    expect(f.launch.mock.calls[0]?.[2]).toBe('grok')
    expect(discover).toHaveBeenLastCalledWith({ refresh: true })
    discover.mockClear()
    const reopened = f.open()
    await expect(reopened.dispatch(f.shared, 'First', tick, current, false, f.root)).resolves.toEqual(first)
    const next = await delivered(reopened, f.shared, 'Next', occurrence('clock', 20), current, false, f.root)
    expect(next.agentSessionId).toBe(first.agentSessionId)
    expect(discover).not.toHaveBeenCalled()
    expect(f.launch).toHaveBeenCalledOnce()
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
  } finally { await f.close() }
}, 15_000)

it('creates shared work through the public CLI and keeps rule receipts separate when a Schedule is cancelled', async () => {
  const f = await fixture()
  let createdAt = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')),
    async () => { throw Error('Thread input required') }, () => createdAt, async () => { throw Error('Direct Agent inspection was unexpected') })
  const owner = f.open()
  manager.setMoteScheduleThreads(owner)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'schedule.sock'), schedules: manager })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await manager.start()
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const shared = { mote: { target: f.shared.mote, thread: 'shared' as const }, everyMs: 60_000, operationId: 'clock', prompt: 'Time to check' }
    const cli = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', 'create', '--data', '-'],
      objectCliEnvironment(f.root), JSON.stringify(shared))
    expect(cli.code, cli.stderr).toBe(0)
    const { schedule } = JSON.parse(cli.stdout).result
    expect(schedule.moteWork).toEqual(f.shared)
    const { schedule: other } = await rpc.call('schedule.create', { ...shared, operationId: 'other', prompt: 'Separate clock' })
    const { schedule: dedicated } = await rpc.call('schedule.create', { ...shared, mote: { target: f.shared.mote }, operationId: 'own', prompt: 'Independent' })
    expect(dedicated.moteWork).toMatchObject({ thread: 'reuse' })
    const definition = (await rpc.call('schedule.catalog', {})).definitions.find(entry => !entry.management)!
    const subscribed = await rpc.call('schedule.subscribe', { mote: shared.mote, definition: definition.reference, operationId: 'subscribe' })
    expect(subscribed.schedule.moteWork).toEqual(f.shared)
    await rpc.call('schedule.pause', { scheduleId: subscribed.schedule.loopId, expectedRevision: subscribed.schedule.revision!, operationId: 'pause' })
    await expect(rpc.call('schedule.create', { ...shared, mote: { target: f.shared.mote } })).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    expect(f.launch).not.toHaveBeenCalled()
    const from = schedule.nextCheckAt
    let now = createdAt
    const check = async (at: number, ...ids: string[]) => {
      now = at
      for (const id of ids) await manager.check(now, id)
      for (const id of ids) await vi.waitFor(async () => {
        expect(await owner.reportingInput(id, at, moteScheduleInputOperationId(id, at))).toBeTruthy()
      }, { timeout: 4000 })
      now += 5_000
      for (const id of ids) await manager.check(now, id)
    }
    const history = async (scheduleId: string) => (await rpc!.call('schedule.history', { scheduleId, from, to: now + 1 })).entries
    await check(from, schedule.loopId, dedicated.loopId, other.loopId)
    const first = (await history(schedule.loopId))[0]!
    expect(first, (await rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule?.lastDecision).toMatchObject({ agentSessionId: 'original', recap: { text: shared.prompt } })
    const own = (await history(dedicated.loopId))[0]!
    expect(own.threadId).not.toBe(first.threadId)
    expect((await history(other.loopId))[0]).toMatchObject({ threadId: first.threadId, recap: { text: 'Separate clock' } })
    await rpc.call('schedule.cancel', { scheduleId: schedule.loopId, expectedRevision: schedule.revision, operationId: 'stop-clock' })
    createdAt = now
    const changed = { scheduleId: other.loopId, expectedRevision: 1, operationId: 'edit-clock', prompt: 'One special clock' }
    await expect(rpc.call('schedule.update', { ...changed, originalAt: from })).rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_UNAVAILABLE' })
    await rpc.call('schedule.update', changed)
    await rpc.call('schedule.update', { ...changed, expectedRevision: 2, operationId: 'broad', scope: 'future', prompt: 'Future series' })
    await check(from + 60_000, other.loopId, dedicated.loopId)
    expect((await history(other.loopId)).map(entry => entry.recap?.text)).toEqual(['One special clock', 'Separate clock'])
    await manager.check(now, schedule.loopId)
    expect(await history(schedule.loopId)).toEqual([first])
    expect((await history(other.loopId)).map(entry => entry.threadId)).toEqual([first.threadId, first.threadId])
    expect((await history(dedicated.loopId)).map(entry => entry.threadId)).toEqual([own.threadId, own.threadId])
    expect(f.launch).toHaveBeenCalledTimes(2)
    const hook = await delivered(f.open(), f.shared, 'Event prompt', occurrence('hook-event', now), current, false, f.root)
    expect(hook).toMatchObject({ conversationId: first.threadId, agentSessionId: 'original' })
    expect((await history(other.loopId))).toHaveLength(2)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(6)
    await expect(f.open('replaced').dispatch(f.shared, 'Unrelated', occurrence('unrelated',now), current,false,f.root))
      .rejects.toThrow('another Mote identity')
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(6)
  } finally {
    rpc?.dispose()
    await server.stop()
    await manager.stop()
    await f.close()
  }
}, 30_000)

it('rejects an input cut during Mote resource lookup before saving an arrangement', async () => {
  const instance = await fixture()
  const store = new ContinuousProgressLoopStore(join(instance.root, 'loops.json'))
  const unexpected = async (): Promise<never> => { throw Error('Unexpected direct input') }
  const manager = new ContinuousProgressLoopManager(store, unexpected, () => 1, unexpected)
  const threads = instance.open()
  const read = threads.resource
  vi.spyOn(threads, 'resource').mockImplementationOnce(async work => {
    const recovery = await instance.store.admitRecoveryInputCut({ operationId: 'during-lookup', sourceSHA256: 'a'.repeat(64) })
    expect(recovery.state).toBe('admitted')
    return read(work)
  })
  manager.setMoteScheduleThreads(threads)
  try {
    await manager.start()
    await expect(manager.call('schedule.create', { operationId: 'before-lookup', mote: { target: instance.shared.mote },
      everyMs: 60_000, prompt: 'Check changes' }, { principal: { kind: 'user', id: 'person' } }))
      .rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    expect(await store.load()).toEqual([])
    expect(instance.launch).not.toHaveBeenCalled()
  } finally { await manager.stop(); await instance.close() }
})

it.each(['create', 'subscribe'] as const)('freezes Mote schedule %s authority before a Thread exists and preserves retries', async action => {
  const instance = await fixture()
  const store = new ContinuousProgressLoopStore(join(instance.root, 'loops.json'))
  const unexpected = async (): Promise<never> => { throw Error('Unexpected direct input') }
  const manager = new ContinuousProgressLoopManager(store, unexpected, () => 1, unexpected)
  manager.setMoteScheduleThreads(instance.open())
  const server = new AgentMuxControlServer({ socketPath: join(instance.root, 'mote.sock'), schedules: manager, coreClients: instance.coreClients })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await manager.start()
    await server.start()
    const connection = rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const definition = (await connection.call('schedule.catalog', {})).definitions.find(entry => !entry.management)!.reference
    const mote = { target: instance.shared.mote, thread: 'shared' as const }
    const create = async (operationId: string, inputEpoch?: string) => {
      const common = { mote, operationId, ...(inputEpoch && { inputEpoch }) }
      const method = `schedule.${action}` as const
      const request = action === 'create' ? { ...common, prompt: 'Check changes', everyMs: 60_000 }
        : { ...common, definition, timing: { everyMs: 60_000 } }
      const result = await connection.call(method, request)
      expect(() => validateScheduleRpcResult(method, { ...result, schedule: { ...result.schedule, inputEpoch: 'wrong' } }, request)).toThrow()
      return result.schedule
    }
    const cut = async (operationId: string) => {
      const result = await instance.store.admitRecoveryInputCut({ operationId, sourceSHA256: 'a'.repeat(64) })
      if (result.state !== 'admitted') throw Error('Expected admitted recovery')
      await instance.inner.registry.load('local')
      return (await connection.call('agent.input.epoch', { hostId: 'local' })).inputEpoch!
    }
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    const before = await create('before-cut')
    const first = await cut('first')
    await manager.check(before.nextCheckAt, before.loopId)
    expect(instance.launch).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
    expect(manager.inspectLoop(before.loopId)).toMatchObject({ lastOutcome: 'unknown', lastDecision: expect.stringMatching(/epoch/) })
    await expect(create('stale')).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    expect((await create('before-cut')).loopId).toBe(before.loopId)
    const retained = await create('first', first)
    const next = await cut('next')
    await expect(create('first', next)).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    expect((await create('first', first)).inputEpoch).toBe(first)
    const fresh = await create('next', next)
    const cli = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', action, '--data', '-'],
      objectCliEnvironment(instance.root), JSON.stringify({ mote, operationId: 'next', inputEpoch: next,
        ...(action === 'create' ? { prompt: 'Check changes', everyMs: 60_000 } : { definition, timing: { everyMs: 60_000 } }) }))
    expect(cli.code, cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result.schedule).toMatchObject({ loopId: fresh.loopId, inputEpoch: next })
    await manager.check(fresh.nextCheckAt, fresh.loopId)
    await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
    const resume = vi.spyOn(instance.client, 'ensureAgentContinuity')
    await manager.check(retained.nextCheckAt, retained.loopId)
    expect(resume).not.toHaveBeenCalled()
    expect(instance.launch).toHaveBeenCalledExactlyOnceWith(instance.shared, expect.any(String), 'grok', expect.any(Function), next)
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inputEpoch: next }), expect.anything())
    expect((await store.load()).find(loop => loop.loopId === retained.loopId)?.inputEpoch).toBe(first)
  } finally { rpc?.dispose(); await server.stop(); await manager.stop(); await instance.close() }
})

it.each(['before-dispatch', 'after-submission-start'] as const)('settles Mote cancellation at the %s boundary', async mode => {
  const f = await fixture()
  let now = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')),
    async () => { throw Error('Unexpected generic input') }, () => now, async () => { throw Error('Unexpected Agent inspection') })
  const owner = f.open()
  manager.setMoteScheduleThreads(owner)
  const release = Promise.withResolvers<void>()
  try {
    await manager.start()
    const { schedule } = await manager.call('schedule.create', {
      mote: { target: f.shared.mote, thread: 'shared' }, everyMs: 60_000, operationId: `cancel-${mode}`, prompt: 'Cancel this occurrence'
    }, { principal: { kind: 'user', id: 'test-user' } })
    const entered = Promise.withResolvers<void>()
    const originalDispatch = owner.dispatch.bind(owner)
    if (mode === 'before-dispatch') {
      vi.spyOn(owner, 'dispatch').mockImplementation(async (...args) => {
        entered.resolve()
        await release.promise
        return originalDispatch(...args)
      })
    } else {
      const originalSubmit = f.client.submitAgentPrompt.bind(f.client)
      vi.spyOn(f.client, 'submitAgentPrompt').mockImplementation(async (input, context) => {
        const receipt = await originalSubmit(input, context)
        entered.resolve()
        await release.promise
        throw Error('Core submission receipt is unknown.')
      })
    }
    const checking = manager.check(schedule.nextCheckAt, schedule.loopId)
    await entered.promise
    await manager.stopLoop(schedule.loopId)
    release.resolve()
    await checking
    const settled = manager.inspectLoop(schedule.loopId)!
    if (mode === 'before-dispatch') {
      expect(settled).toMatchObject({ status: 'stopped', lastOutcome: 'skipped',
        lastDecision: 'The original Mote occurrence was cancelled before Core submission.' })
      expect(settled.pendingCompletion).toBeUndefined()
    } else {
      expect(settled).toMatchObject({ status: 'stopped', lastOutcome: 'unknown',
        lastDecision: 'Core submission receipt is unknown.',
        pendingCompletion: { operationId: `scheduled/${schedule.loopId}/${schedule.nextCheckAt}` } })
    }
    if (mode === 'before-dispatch') expect(owner.dispatch).toHaveBeenCalledOnce()
    else expect(f.client.submitAgentPrompt).toHaveBeenCalledOnce()
  } finally {
    release.resolve()
    await manager.stop()
    await f.close()
  }
}, 30_000)

it('keeps the original occurrence when a sibling owner submitted it before the manager cancellation', async () => {
  const f = await fixture()
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')),
    async () => { throw Error('Unexpected generic input') }, () => 10_000, async () => { throw Error('Unexpected Agent inspection') })
  const owner = f.open()
  manager.setMoteScheduleThreads(owner)
  const release = Promise.withResolvers<void>()
  try {
    await manager.start()
    const { schedule } = await manager.call('schedule.create', {
      mote: { target: f.shared.mote, thread: 'shared' }, everyMs: 60_000, operationId: 'cancel-submitted-sibling', prompt: 'Check original'
    }, { principal: { kind: 'user', id: 'test-user' } })
    const id = schedule.loopId, at = schedule.nextCheckAt, tick = occurrence(id, at), sibling = f.open()
    const originalSubmit = f.client.submitAgentPrompt.bind(f.client)
    const writes = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce(async (input, context) => {
      await originalSubmit(input, context)
      throw Error('Lost sibling ACK')
    })
    await expect(sibling.dispatch(f.shared, 'Check original', tick, current, false, f.root)).rejects.toThrow('Lost sibling ACK')
    await vi.waitFor(async () => expect(await sibling.reportingInput(id, at, tick.operationId)).toBeTruthy(), { timeout: 5000 })
    expect(owner.inspectOccurrence(id, at)).toMatchObject({ accepted: false })
    const inspect = f.client.inspectAgentInput.bind(f.client)
    const entered = Promise.withResolvers<void>()
    vi.spyOn(f.client, 'inspectAgentInput').mockImplementationOnce(async params => {
      const receipt = await inspect(params)
      entered.resolve()
      await release.promise
      return receipt
    })
    const checking = manager.check(at, id)
    await Promise.race([entered.promise, checking.then(() => { throw Error('Expected an inspection of the original receipt') })])
    await manager.stopLoop(id)
    release.resolve()
    await checking
    const after = manager.inspectLoop(id)!, recovered = await owner.reconcileOccurrence(id, at)
    expect(recovered?.accepted).toBe(true)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(after).toMatchObject({ status: 'stopped', lastOutcome: 'unknown',
      pendingCompletion: { operationId: `scheduled/${id}/${at}` },
      lastDecision: expect.stringContaining('original Mote occurrence') })
  } finally {
    release.resolve()
    await manager.stop()
    await f.close()
  }
}, 30_000)

it.each(['unclaimed', 'refused'] as const)('public cancellation preserves a later cancel during %s reconciliation', async mode => {
  const f = await fixture()
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'loops.json')),
    async () => { throw Error('Unexpected generic input') }, () => 10_000, async () => { throw Error('Unexpected Agent inspection') })
  const owner = f.open()
  manager.setMoteScheduleThreads(owner)
  const release = Promise.withResolvers<void>(), resumeReceipt = Promise.withResolvers<void>()
  try {
    await manager.start()
    const context = { principal: { kind: 'user' as const, id: 'test-user' } }
    const { schedule } = await manager.call('schedule.create', {
      mote: { target: f.shared.mote, thread: 'shared' }, everyMs: 60_000, operationId: 'pause-then-stop-test', prompt: 'No submission'
    }, context)
    const id = schedule.loopId, at = schedule.nextCheckAt
    const start = Promise.withResolvers<void>(), reading = Promise.withResolvers<void>()
    const dispatch = owner.dispatch.bind(owner)
    vi.spyOn(owner, 'dispatch').mockImplementation(async (...args) => {
      start.resolve()
      await release.promise
      return dispatch(...args)
    })
    const reconcile = owner.reconcileOccurrence.bind(owner)
    vi.spyOn(owner, 'reconcileOccurrence').mockImplementation(async (...args) => {
      const value = await reconcile(...args)
      reading.resolve()
      await resumeReceipt.promise
      return mode === 'refused' ? { agentSessionId: 'original', accepted: false, refused: true } : value
    })
    const submit = vi.spyOn(f.client, 'submitAgentPrompt')
    const checking = manager.check(at, id)
    await Promise.race([start.promise, checking.then(() => { throw Error('No dispatch') })])
    const pause = await manager.call('schedule.pause', { scheduleId: id, expectedRevision: schedule.revision!, operationId: 'pause-prior' }, context)
    release.resolve()
    await Promise.race([reading.promise, checking.then(() => { throw Error('No reconciliation') })])
    const cancel = await manager.call('schedule.cancel', {
      scheduleId: id, expectedRevision: pause.schedule.revision!, operationId: 'later-cancel'
    }, context)
    const stopped = cancel.schedule
    const before = (await manager.call('schedule.inspect', { scheduleId: id }, context)).schedule!
    resumeReceipt.resolve()
    await checking
    const after = (await manager.call('schedule.inspect', { scheduleId: id }, context)).schedule!
    const [saved] = await new ContinuousProgressLoopStore(join(f.root, 'loops.json')).load([id])
    expect(cancel.diskDurability).toBe('confirmed')
    expect(before.status).toBe('stopped')
    expect(after).toMatchObject({ status: 'stopped', revision: stopped.revision,
      lastMutation: { action: 'cancel', operationId: 'later-cancel', phase: 'settled' } })
    expect(saved).toMatchObject({ status: 'stopped', revision: stopped.revision,
      lastMutation: { action: 'cancel', operationId: 'later-cancel', phase: 'settled' } })
    await expect(manager.call('schedule.resume', { scheduleId: id, expectedRevision: stopped.revision!, operationId: 'resume-ended' }, context))
      .rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
    expect(submit).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    resumeReceipt.resolve()
    await manager.stop()
    await f.close()
  }
}, 30_000)

it('serializes one Home, revalidates a queued rule and permits independent targets before release', async () => {
  const f = await fixture()
  const owner = f.open()
  let entered!: () => void, release!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve }), hold = new Promise<void>(resolve => { release = resolve })
  const first = delivered(owner, f.shared, 'First', occurrence('clock', 10), async () => {
    entered()
    await hold
  }, false, f.root)
  await ready
  expect(owner.isDispatching(f.shared, 'hook-private', 10)).toBe(true)
  expect(owner.isDispatching({ ...f.shared, thread: 'reuse' }, 'hook-private', 10)).toBe(false)
  let revoked = false
  const verify = vi.fn(async () => { if (revoked) throw Error('Membership revoked') })
  const waiting = Promise.allSettled([owner.dispatch(f.shared, 'Private', occurrence('hook-private', 10), current, false, f.root,
    undefined, undefined, undefined, verify)])
  try {
    const other = { ...f.shared, mote: { ...f.shared.mote, expectedResource: { ...f.shared.mote.expectedResource, workspaceId: 'another' } } }
    const separate = await delivered(owner, other, 'Other Home', occurrence('other', 10), current, false, f.root)
    expect(owner.inspectOccurrence('hook-private', 10)).toBeUndefined()
    expect(f.launch).toHaveBeenCalledOnce()
    expect(verify).not.toHaveBeenCalled()
    revoked = true
    release()
    expect(await waiting).toMatchObject([{ status: 'rejected', reason: { message: 'Membership revoked' } }])
    const shared = await first
    expect(separate.conversationId).not.toBe(shared.conversationId)
    expect(verify).toHaveBeenCalledWith(shared.agentSessionId)
    await expect(owner.dispatch(f.shared, 'Private', { ...occurrence('hook-private', 10), recheck: 'overdue' }, current, false, f.root))
      .resolves.toEqual({ advance: 'unprepared' })
    const third = await delivered(owner, f.shared, 'Next', occurrence('hook-next', 10), current, false, f.root)
    expect(third).toMatchObject({ conversationId: shared.conversationId, agentSessionId: shared.agentSessionId })
    expect(f.launch).toHaveBeenCalledTimes(2)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(3)
    expect(owner.isDispatching(f.shared, 'clock', 10)).toBe(false)
  } finally {
    release()
    await Promise.allSettled([first, waiting])
    await f.close()
  }
}, 15_000)

it('reconciles a lost ACK on reopen and continues only new input on the confirmed successor', async () => {
  const f = await fixture()
  try {
    const owner = f.open(), tick = occurrence('hook', 20)
    const submit = f.client.submitAgentPrompt.bind(f.client)
    const beforeSubmit = vi.fn().mockImplementationOnce(() => { throw Error('Hook marker not persisted') })
    const writes = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce(async (input, context) => {
      expect(beforeSubmit).toHaveBeenCalledTimes(2)
      await submit(input, context)
      throw Error('Lost ACK')
    })
    const originalInput = (threads: Owner) => threads.dispatch(f.shared, 'First', tick, current, false, f.root,
      undefined, undefined, undefined, undefined, beforeSubmit)
    await expect(originalInput(owner)).rejects.toThrow('Hook marker not persisted')
    expect(writes).not.toHaveBeenCalled()
    await expect(originalInput(owner)).rejects.toThrow('Lost ACK')
    const opened = f.open(), pending = opened.inspectOccurrence('hook', 20)!
    expect(pending).toMatchObject({ agentSessionId: 'original', accepted: false })
    expect(beforeSubmit).toHaveBeenLastCalledWith({ threadId: pending.threadId, inputKey: expect.objectContaining({ agentSessionId: pending.agentSessionId }) })
    await vi.waitFor(async () => expect(await opened.reportingInput('hook', 20, tick.operationId)).toBeTruthy(), { timeout: 4000 })
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    const cold = async () => JSON.parse((await promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, 'hook', '20'],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })).stdout)
    const reconciled = await cold(), restarted = await cold()
    expect(reconciled).toMatchObject({ before: pending, after: { ...pending, accepted: true } })
    expect(restarted.pid).not.toBe(reconciled.pid)
    expect(restarted).toMatchObject({ before: reconciled.after, after: reconciled.after })
    f.inner.kernel.prepareStop = async (runId: string, operationKey: string) => ({ daemonInstance: 'fixture-runtime', operationKey, runId })
    f.inner.kernel.remove = async () => {}
    await f.client.stopAgent('original', { runId: 'run-original' }, { operationId: 'retire-executor' })
    const reopened = f.open()
    const next = await delivered(reopened, f.shared, 'Second', occurrence('clock', 21), current, false, f.root)
    expect(next.conversationId).toBe(pending.threadId)
    expect(next.agentSessionId).not.toBe(pending.agentSessionId)
    expect(writes.mock.calls[1]![0].agentMuxNote).toContain(tick.operationId)
    const original = await originalInput(reopened)
    expect(beforeSubmit).toHaveBeenCalledTimes(2)
    expect(original).toMatchObject({ conversationId: pending.threadId, agentSessionId: 'original', runId: 'run-original' })
    expect((await reopened.readHistory({ scheduleId: 'hook', from: 0, to: 100 })).entries).toMatchObject([
      { threadId: pending.threadId, operationId: tick.operationId, agentSessionId: 'original' }])
    expect(writes).toHaveBeenCalledTimes(2)
    expect(f.launch).toHaveBeenCalledTimes(2)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
  } finally { await f.close() }
}, 40_000)

it('coordinates concurrent Host processes without duplicating Thread creation or Core submission', async () => {
  const f = await fixture()
  try {
    const releaseLaunch = join(f.root, 'release-launch')
    const releaseSubmit = join(f.root, 'release-submit')
    const eventsPath = join(f.root, 'dispatch-events.ndjson')
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-dispatch-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    const child = () => promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, releaseLaunch, releaseSubmit, eventsPath],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })
    const events = () => readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string })
    const first = child()
    const children = [first]
    let exited = false
    void Promise.allSettled([first]).then(() => { exited = true })
    const waitForPhase = async (kind: string) => {
      while (!exited && (!existsSync(eventsPath) || !events().some(event => event.kind === kind))) await delay(25)
      if (exited) await first
      expect(events().filter(event => event.kind === kind)).toHaveLength(1)
    }
    try {
      await waitForPhase('launch-start')
      writeFileSync(releaseLaunch, '')
      await waitForPhase('submit-start')
      children.push(child())
      writeFileSync(releaseSubmit, '')
    } catch (error) {
      await Promise.allSettled(children)
      throw error
    }
    const results = await Promise.allSettled(children)
    expect(results.every(result => result.status === 'fulfilled'), JSON.stringify(results)).toBe(true)
    const outputs = results.map(result => result.status === 'fulfilled' ? JSON.parse(result.value.stdout) : null)
    expect(outputs).toHaveLength(2)
    expect(outputs[0]).toMatchObject({ conversationId: expect.any(String), agentSessionId: 'session-original', runId: 'run-original' })
    expect(outputs[1]).toMatchObject({ conversationId: outputs[0].conversationId, agentSessionId: 'session-original', runId: 'run-original' })
    const recorded = events()
    expect(recorded.filter(item => item.kind === 'launch-start')).toHaveLength(1)
    expect(recorded.filter(item => item.kind === 'submit-start')).toHaveLength(1)
  } finally { await f.close() }
}, 30_000)

it('keeps pre-submit and post-reservation exits on the original operation until explicit recovery', async () => {
  const runProcess = async (f: Awaited<ReturnType<typeof fixture>>, mode: string, releaseSubmit: string) => {
    const releaseLaunch = join(f.root, 'release-launch')
    const eventsPath = join(f.root, 'dispatch-events.ndjson')
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-dispatch-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    return promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, releaseLaunch, releaseSubmit, eventsPath, mode],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })
  }
  const events = (root: string) => readFileSync(join(root, 'dispatch-events.ndjson'), 'utf8').trim().split('\n')
    .filter(Boolean).map(line => JSON.parse(line) as { kind: string })

  const before = await fixture()
  try {
    const releaseSubmit = join(before.root, 'release-submit')
    const crashed = runProcess(before, 'crash-before-submit-marker', releaseSubmit)
    await vi.waitFor(() => expect(events(before.root).some(item => item.kind === 'launch-start')).toBe(true), { timeout: 4000 })
    writeFileSync(join(before.root, 'release-launch'), '')
    await vi.waitFor(() => expect(events(before.root).some(item => item.kind === 'before-submit')).toBe(true), { timeout: 4000 })
    await crashed
    const pending = JSON.parse((await runProcess(before, 'reconcile', releaseSubmit)).stdout)
    expect(pending).toMatchObject({ threadId: expect.any(String), agentSessionId: 'session-original', accepted: false })
    expect(events(before.root).filter(item => item.kind === 'submit-start')).toHaveLength(0)
    writeFileSync(releaseSubmit, '')
    const recovered = JSON.parse((await runProcess(before, 'dispatch', releaseSubmit)).stdout)
    expect(recovered).toMatchObject({ conversationId: pending.threadId, agentSessionId: 'session-original', runId: 'run-original' })
    expect(recovered.messageId).toBe(moteScheduleInputOperationId('clock', 10))
    expect(events(before.root).filter(item => item.kind === 'submit-start')).toHaveLength(1)
  } finally { await before.close() }

  const after = await fixture()
  try {
    const releaseSubmit = join(after.root, 'release-submit')
    const crashed = runProcess(after, 'crash-after-submit-marker', releaseSubmit)
    await vi.waitFor(() => expect(events(after.root).some(item => item.kind === 'launch-start')).toBe(true), { timeout: 4000 })
    writeFileSync(join(after.root, 'release-launch'), '')
    await vi.waitFor(() => expect(events(after.root).some(item => item.kind === 'submit-start')).toBe(true), { timeout: 4000 })
    await crashed
    const pending = JSON.parse((await runProcess(after, 'reconcile', releaseSubmit)).stdout)
    expect(pending).toMatchObject({ threadId: expect.any(String), agentSessionId: 'session-original', accepted: false })
    expect(events(after.root).filter(item => item.kind === 'submit-start')).toHaveLength(1)
    writeFileSync(releaseSubmit, '')
    await expect(runProcess(after, 'dispatch', releaseSubmit)).rejects.toMatchObject({
      stderr: expect.stringContaining('MOTE_SCHEDULE_THREAD_UNCONFIRMED')
    })
    expect(events(after.root).filter(item => item.kind === 'submit-start')).toHaveLength(1)
  } finally { await after.close() }
}, 30_000)

it('retains a submitted marker when Core accepted before its receipt becomes visible', async () => {
  const f = await fixture()
  try {
    const releaseSubmit = join(f.root, 'release-submit')
    const releaseReceipt = join(f.root, 'release-receipt')
    const eventsPath = join(f.root, 'dispatch-events.ndjson')
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-dispatch-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    const runProcess = (mode: string) => promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, join(f.root, 'release-launch'), releaseSubmit, eventsPath, mode],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })
    const events = () => readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { kind: string })
    const crashed = runProcess('crash-after-core-accept')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'launch-start')).toBe(true), { timeout: 4000 })
    writeFileSync(join(f.root, 'release-launch'), '')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'submit-call')).toBe(true), { timeout: 4000 })
    writeFileSync(releaseSubmit, '')
    await crashed

    const pending = JSON.parse((await runProcess('reconcile')).stdout)
    expect(pending).toMatchObject({ threadId: expect.any(String), agentSessionId: 'session-original', accepted: false })
    expect(events().filter(item => item.kind === 'submit-call')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'core-accepted')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'business-action')).toHaveLength(1)

    writeFileSync(releaseReceipt, '')
    const accepted = JSON.parse((await runProcess('reconcile')).stdout)
    expect(accepted).toMatchObject({ threadId: pending.threadId, agentSessionId: 'session-original', accepted: true })
    const restarted = JSON.parse((await runProcess('dispatch')).stdout)
    expect(restarted).toMatchObject({ conversationId: pending.threadId, agentSessionId: 'session-original', runId: 'run-original' })
    expect(events().filter(item => item.kind === 'submit-call')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'core-accepted')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'business-action')).toHaveLength(1)
  } finally { await f.close() }
}, 30_000)

it('retains the submitted marker after a submit exception with an empty receipt', async () => {
  const f = await fixture()
  try {
    const releaseSubmit = join(f.root, 'release-submit')
    const eventsPath = join(f.root, 'dispatch-events.ndjson')
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-dispatch-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    const runProcess = (mode: string) => promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, join(f.root, 'release-launch'), releaseSubmit, eventsPath, mode],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })
    const events = () => readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { kind: string })
    const failed = runProcess('submit-throw-empty')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'launch-start')).toBe(true), { timeout: 4000 })
    writeFileSync(join(f.root, 'release-launch'), '')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'submit-call')).toBe(true), { timeout: 4000 })
    writeFileSync(releaseSubmit, '')
    await expect(failed).rejects.toBeDefined()

    const pending = JSON.parse((await runProcess('reconcile')).stdout)
    expect(pending).toMatchObject({ threadId: expect.any(String), agentSessionId: 'session-original', accepted: false })
    expect(events().filter(item => item.kind === 'submit-call')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'core-accepted')).toHaveLength(0)
    expect(events().filter(item => item.kind === 'business-action')).toHaveLength(0)

    await expect(runProcess('dispatch')).rejects.toMatchObject({
      stderr: expect.stringContaining('MOTE_SCHEDULE_THREAD_UNCONFIRMED')
    })
    expect(events().filter(item => item.kind === 'submit-call')).toHaveLength(1)
  } finally { await f.close() }
}, 30_000)

it('does not submit after a cross-process markSubmissionStarted CAS loss', async () => {
  const f = await fixture()
  try {
    const releaseSubmit = join(f.root, 'release-submit')
    const releaseBeforeSubmit = join(f.root, 'release-before-submit')
    const eventsPath = join(f.root, 'dispatch-events.ndjson')
    const entry = fileURLToPath(new URL('./fixtures/mote-schedule-thread-dispatch-process.ts', import.meta.url))
    const loader = new URL('./helpers/continuous-progress-source-loader.mjs', import.meta.url)
    const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader.href)},import.meta.url)`
    const runProcess = (mode: string) => promisify(execFile)(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(registration), entry, f.root, join(f.root, 'release-launch'), releaseSubmit, eventsPath, mode],
      { env: objectCliEnvironment(f.root), timeout: 15_000 })
    const events = () => readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { kind: string })
    const dispatch = runProcess('cas-miss')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'launch-start')).toBe(true), { timeout: 4000 })
    writeFileSync(join(f.root, 'release-launch'), '')
    await vi.waitFor(() => expect(events().some(item => item.kind === 'before-submit')).toBe(true), { timeout: 4000 })
    await runProcess('mutate-claim')
    writeFileSync(releaseBeforeSubmit, '')
    await expect(dispatch).rejects.toMatchObject({
      stderr: expect.stringContaining('MOTE_SCHEDULE_THREAD_UNCONFIRMED')
    })
    expect(events().filter(item => item.kind === 'cas-mutation')).toHaveLength(1)
    expect(events().filter(item => item.kind === 'submit-call')).toHaveLength(0)
    expect(events().filter(item => item.kind === 'core-accepted')).toHaveLength(0)
    expect(events().filter(item => item.kind === 'business-action')).toHaveLength(0)
  } finally { await f.close() }
}, 30_000)

it('keeps a same-process owner instance from taking a live preparation', async () => {
  const f = await fixture()
  let entered!: () => void
  let release!: () => void
  const enteredPromise = new Promise<void>(resolve => { entered = resolve })
  const releasePromise = new Promise<void>(resolve => { release = resolve })
  const launch = f.launch.getMockImplementation()!
  f.launch.mockImplementationOnce(async (...args) => {
    entered()
    await releasePromise
    return launch(...args)
  })
  try {
    const first = delivered(f.open(), f.shared, 'First', occurrence('clock', 10), current, false, f.root)
    await enteredPromise
    const secondOwner = f.open()
    const second = delivered(secondOwner, f.shared, 'Second', occurrence('clock', 10), current, false, f.root)
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(f.launch).toHaveBeenCalledOnce()
    release()
    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(secondResult).toMatchObject({ conversationId: firstResult.conversationId, agentSessionId: firstResult.agentSessionId })
  } finally { release(); await f.close() }
}, 15_000)

it('keeps exact receipt reads and retries local when unrelated Home and input history grows', async () => {
  const f = await fixture()
  try {
    const tick = occurrence('clock', 200)
    const accepted = await delivered(f.open(), f.shared, 'Check', tick, current, false, f.root)
    const measure = async () => {
      const owner = f.open()
      const get = vi.spyOn(StatementSync.prototype, 'get'), all = vi.spyOn(StatementSync.prototype, 'all')
      const run = vi.spyOn(StatementSync.prototype, 'run')
      try {
        expect(owner.inspectOccurrence('clock', 200)).toMatchObject({ accepted: true })
        expect((await owner.reconcileOccurrence('clock', 200))?.threadId).toBe(accepted.conversationId)
        expect(await owner.dispatch(f.shared, 'Check', tick, current, false, f.root)).toEqual(accepted)
        const rows = [...get.mock.results, ...all.mock.results].flatMap(result => result.value ? [result.value].flat() : [])
        return { rows: rows.length, bytes: Buffer.byteLength(JSON.stringify(rows)), writes: run.mock.calls.length }
      } finally { get.mockRestore(); all.mockRestore(); run.mockRestore() }
    }
    const baseline = await measure()
    expect(baseline.rows).toBeGreaterThan(0)
    expect(baseline.writes).toBe(0)
    const db = new DatabaseSync(f.path)
    try {
      db.exec('BEGIN')
      const thread = db.prepare('INSERT INTO threads(id,body) SELECT ?,body FROM threads WHERE id=?')
      const input = db.prepare('INSERT INTO inputs(schedule,occurrence,body,accepted) SELECT ?,occurrence,body,accepted FROM inputs WHERE schedule=?')
      for (let i = 0; i < 5000; i++) {
        thread.run('other-' + i, accepted.conversationId)
        input.run('rule-' + i, 'clock')
      }
      db.exec('COMMIT')
    } finally { db.close() }
    expect(await measure()).toEqual(baseline)
    expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  } finally { await f.close() }
})

it('checks the exact private Session again inside Core, without mistaking a retained claim for acceptance', async () => {
  const f = await fixture()
  try {
    const owner = f.open(), tick = occurrence('hook-private', 300)
    let allowed = true
    const verify = vi.fn(async (id: string) => {
      if (!allowed || id !== 'original') throw Error('Private permission revoked')
    })
    const submit = f.client.submitAgentPrompt.bind(f.client)
    vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce(async (input, context) => {
      allowed = false
      return submit(input, context)
    })
    await expect(owner.dispatch(f.shared, 'Private event', tick, current, false, f.root, undefined, undefined, undefined, verify))
      .rejects.toThrow('Private permission revoked')
    const ref = owner.inspectOccurrence(tick.scheduleId, tick.occurrenceAt)
    expect(ref).toMatchObject({ agentSessionId: 'original', accepted: false })
    expect(await f.open().reconcileOccurrence(tick.scheduleId, tick.occurrenceAt)).toEqual(ref)
    await expect(owner.dispatch({ ...f.shared, thread: 'reuse' }, 'Wrong scope', tick, current, false, f.root))
      .rejects.toMatchObject({ code: 'MOTE_SCHEDULE_THREAD_UNCONFIRMED' })
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
  } finally { await f.close() }
})

async function liveThread() {
  const instance = await fixture()
  const context = heartbeat(true)
  const close = async () => { context.host.runner.close(); await instance.close() }
  const start = () => context.host.runner.start({ threads: instance.open(), resource: async () => ({ path: instance.root }) })
  const reopen = () => { context.reopen(); start() }
  const poll = async () => { await context.host.runner.poll() }
  const collect = async (id: string) => {
    context.collect.mockResolvedValueOnce({ cursor: id, more: false, events: [
      { id, senderId: 'other', kind: 'text', text: 'arrival', automationEvent: 'group', at: Date.now() }
    ] })
    await poll()
  }
  const row = () => {
    const database = new DatabaseSync(context.path, { readOnly: true })
    try { return database.prepare(`SELECT b.*,r.submission,r.at,i.inputEpoch,i.inputKey FROM hook_batches b
      JOIN context_ready r USING(id) LEFT JOIN hook_inputs i USING(id) ORDER BY b.id DESC LIMIT 1`).get()! }
    finally { database.close() }
  }
  try {
    await context.grant()
    await context.host.automationHooks.call('automation.hook', { target, subscriptionId: 'first', enabled: true,
      rule: { event: 'group', prompt: 'Read changes', thread: 'shared', debounceMs: 0, maxWaitMs: 10000, revision: 0 } }, person)
    start()
    return { instance, context, poll, reopen, collect, row, close }
  } catch (error) { await close(); throw error }
}

it('keeps the event input epoch through a storage cut before Thread preparation', async () => {
  const { instance, collect, reopen, poll, row, close } = await liveThread()
  try {
    const original = await instance.store.admitRecoveryInputCut({ operationId: 'original', sourceSHA256: 'a'.repeat(64) })
    await instance.inner.registry.load('local')
    await collect('old')
    const next = await instance.store.admitRecoveryInputCut({ operationId: 'next', sourceSHA256: 'b'.repeat(64) })
    await instance.inner.registry.load('local')
    if (original.state !== 'admitted' || next.state !== 'admitted') throw Error('Expected admitted recovery')
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    reopen()
    await poll()
    expect(instance.launch).not.toHaveBeenCalled()
    expect(row()).toMatchObject({ status: 'unknown', inputEpoch: original.inputEpoch })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
    await collect('new')
    await poll()
    await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inputEpoch: next.inputEpoch, operationId: row().submission }), expect.anything())
  } finally { await close() }
})

it('recovers the original shared Thread creation for new work after a cut without repeating Start', async () => {
  const instance = await fixture()
  try {
    const submit = vi.spyOn(instance.client,'submitAgentPrompt')
    const inspect = vi.spyOn(instance.client,'inspectAgentCreation').mockRejectedValueOnce(Error('Lost creation response'))
    const previous = occurrence('first',10)
    const original = () => instance.open().dispatch(instance.shared,'Old input',previous,current,false,instance.root)
    await expect(original()).rejects.toThrow('Lost creation response')
    expect(instance.launch).toHaveBeenCalledOnce()
    const createOperationId = instance.launch.mock.calls[0]![1]
    const cut = await instance.store.admitRecoveryInputCut({ operationId:'restore', sourceSHA256:'a'.repeat(64) })
    if (cut.state !== 'admitted') throw Error('Expected admitted recovery')
    await instance.inner.registry.load('local')
    await expect(original()).rejects.toMatchObject({ code:'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    const fresh = { ...occurrence('fresh',20), inputEpoch:cut.inputEpoch }
    const attempt = () => delivered(instance.open(),instance.shared,'New input',fresh,current,false,instance.root)
    const session = instance.client.agentSession('original')
    inspect.mockResolvedValueOnce({ ...session, creation: { ...session.creation!, createOperationId:'another' } })
    await expect(attempt()).rejects.toThrow()
    expect(submit).not.toHaveBeenCalled()
    expect(await attempt()).toMatchObject({ agentSessionId:'original', messageId:fresh.operationId })
    expect(inspect).toHaveBeenCalledWith({createOperationId})
    await expect(original()).rejects.toMatchObject({ code:'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    expect(instance.launch).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({operationId:fresh.operationId,inputEpoch:cut.inputEpoch}),expect.anything())
    expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
  } finally { await instance.close() }
})

it('does not repeat an incomplete Thread launch across a storage cut', async () => {
  const instance = await fixture()
  try {
    const threads = instance.open()
    const attempt = () => threads.dispatch(instance.shared, 'Check changes', occurrence('incomplete', 12), current, false, instance.root)
    instance.launch.mockRejectedValueOnce(Error('Interrupted launch'))
    await expect(attempt()).rejects.toThrow('Interrupted launch')
    const recovery = await instance.store.admitRecoveryInputCut({ operationId: 'before-retry', sourceSHA256: 'b'.repeat(64) })
    expect(recovery.state).toBe('admitted')
    await instance.inner.registry.load('local')
    await expect(attempt()).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    expect(instance.launch).toHaveBeenCalledOnce()
    expect(instance.inner.kernel.input).not.toHaveBeenCalled()
  } finally { await instance.close() }
})

it.each(['exited', 'live', 'unknown', 'submitted'] as const)('polls the original Hook preparation with owner state %s without opening history', async mode => {
  const { instance, collect, reopen, poll, row, close } = await liveThread()
  try {
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    await collect('preparation')
    const original = row()
    vi.spyOn(instance.client, 'inspectAgentInput').mockRejectedValueOnce(Error('Interrupted before reservation'))
    await poll()
    expect(row()).toMatchObject({ status: 'unknown', due: expect.any(Number) })
    expect(Number(row().due)).toBeLessThan(0)
    const pid = mode === 'live' ? process.pid : mode === 'unknown' ? Number.MAX_SAFE_INTEGER
      : Number((await promisify(execFile)(process.execPath, ['-p', 'process.pid'])).stdout)
    const journal = new DatabaseSync(instance.path)
    try {
      const submission = { owner: 'previous', pid, phase: mode === 'submitted' ? 'submitted' : 'authorizing' }
      expect(journal.prepare("UPDATE inputs SET body=json_set(body,'$.submission',json(?)) WHERE schedule=? AND occurrence=?")
        .run(JSON.stringify(submission), original.rule!, original.at!).changes).toBe(1)
    } finally { journal.close() }
    reopen()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
    await poll()
    if (mode === 'exited') {
      expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId: original.submission }), expect.anything())
      await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
      expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
      clock.mockReturnValue(Date.now() + 60000)
      await poll()
      expect(row()).toMatchObject({ status: 'accepted', submission: original.submission })
      expect(submit).toHaveBeenCalledOnce()
    } else {
      expect(submit).not.toHaveBeenCalled()
      expect(instance.inner.kernel.input).not.toHaveBeenCalled()
      expect(row()).toMatchObject({ status: 'unknown', submission: original.submission })
    }
  } finally { await close() }
})

it.each(['poll', 'history', 'conflict', 'no-receipt', 'legacy', 'unreadable', 'disabled'] as const)('reconciles only the independently saved Hook key after Thread loss via %s', async mode => {
  const { instance, context, collect, reopen, poll, row, close } = await liveThread()
  try {
    await collect('event')
    const original = row()
    const key = { kind: 'prompt' as const, agentSessionId: 'original', expectedRun: { runId: 'run-original' }, submissionId: String(original.submission) }
    const deliver = instance.client.submitAgentPrompt.bind(instance.client)
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt').mockImplementationOnce(async (...args) => {
      if (mode !== 'no-receipt') await deliver(...args)
      throw Error('Missing submission result')
    })
    await poll()
    expect(submit).toHaveBeenCalledOnce()
    await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    if (mode !== 'no-receipt') await vi.waitFor(async () =>
      expect(await instance.client.inspectAgentInput({ key })).toMatchObject({ status: 'terminal-confirmed' }))
    const journal = new DatabaseSync(instance.path)
    try {
      if (mode === 'conflict') journal.exec(`UPDATE inputs SET body=json_set(body,'$.run.runId','different')`)
      else if (mode === 'unreadable') journal.exec('ALTER TABLE inputs RENAME COLUMN body TO unavailable')
      else journal.exec('DELETE FROM inputs')
    } finally { journal.close() }
    if (mode === 'legacy') {
      const database = new DatabaseSync(context.path)
      try { database.exec('DROP TABLE hook_inputs') } finally { database.close() }
    }
    if (mode === 'disabled') await context.host.automationHooks.call('automation.hook', { target, subscriptionId: 'first', enabled: false,
      rule: { event: 'group', prompt: 'Read changes', thread: 'shared', debounceMs: 0, maxWaitMs: 10000, revision: 1 } }, person)
    const inspect = vi.spyOn(instance.client, 'inspectAgentInput')
    const wake = vi.spyOn(instance.client, 'rejoinAgentInputWaiting')
    reopen()
    if (mode === 'history') await context.history()
    else await poll()
    if (mode === 'legacy') expect(inspect).not.toHaveBeenCalled()
    else {
      expect(inspect.mock.calls.map(([query]) => query)).toEqual([{ key }])
      expect(JSON.parse(String(row().inputKey))).toEqual(key)
    }
    expect(row().status).toBe(mode === 'no-receipt' || mode === 'legacy' ? 'unknown' : 'accepted')
    expect(wake).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledOnce()
    expect(instance.inner.kernel.input).toHaveBeenCalledTimes(mode === 'no-receipt' ? 0 : 1)
  } finally { await close() }
})

it.each(['permitted', 'denied', 'wrong-ref', 'missing-marker', 'authorizing'] as const)('only wakes a %s frozen Hook handoff through the original Core gate', async mode => {
  const { instance, context, collect, reopen, poll, row, close } = await liveThread()
  try {
    await collect('frozen')
    const key = { kind: 'prompt' as const, agentSessionId: 'original', expectedRun: { runId: 'run-original' }, submissionId: String(row().submission) }
    const queue = Reflect.get(instance.client, 'messageQueue') as DurableAgentMuxMessageQueue
    const authorize = queue.authorizeInputDispatch.bind(queue)
    const authorizeOnce = vi.spyOn(queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
      await authorize(...args)
      throw new AgentMuxError('Interrupted before the Session claim', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    })
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    const wake = vi.spyOn(instance.client, 'rejoinAgentInputWaiting')
    await poll()
    await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    const frozen = (await instance.client.inspectAgentInput({ key }))!
    expect(frozen).toMatchObject({ key, status: 'unknown', admission: null, continuation: 'continue-handoff' })
    expect(instance.inner.kernel.input).not.toHaveBeenCalled()
    if (mode === 'missing-marker' || mode === 'authorizing') {
      const journal = new DatabaseSync(instance.path)
      try {
        const patch = mode === 'missing-marker' ? "json_remove(body,'$.submission')" : "json_set(body,'$.submission.phase','authorizing')"
        expect(journal.prepare(`UPDATE inputs SET body=${patch} WHERE json_extract(body,'$.submission.phase')='submitted'`).run().changes).toBe(1)
      } finally { journal.close() }
    }
    const inspect = vi.spyOn(instance.client, 'inspectAgentInput')
    reopen()
    if (mode === 'denied') context.assertOwnAgent.mockRejectedValue(new AgentMuxError('Lost access', 'CONTROL_PERMISSION_DENIED'))
    if (mode === 'wrong-ref') inspect.mockResolvedValueOnce({
      ...frozen, ref: { ...frozen.ref, waitGeneration: frozen.ref.waitGeneration + 1 }
    })
    await poll()
    if (mode === 'permitted') {
      expect(wake).toHaveBeenCalledExactlyOnceWith({ ref: frozen.ref, scope: 'wake-only' }, expect.anything())
      await vi.waitFor(async () => expect(await instance.client.inspectAgentInput({ key })).toMatchObject({
        status: 'terminal-confirmed', ref: frozen.ref, control: { gateId: frozen.control.gateId } }))
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
      await poll()
      expect(row().status).toBe('accepted')
      expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
    } else {
      expect(wake).not.toHaveBeenCalled()
      expect(inspect).toHaveBeenCalledExactlyOnceWith({key})
      expect(instance.inner.kernel.input).not.toHaveBeenCalled()
      expect(row().status).toBe('unknown')
    }
    expect(authorizeOnce.mock.calls.map(([ref,,,owner]) => [ref, owner?.continueOriginalGate])).toEqual(
      mode === 'permitted' ? [[frozen.ref, undefined], [frozen.ref, frozen.control.gateId]] : [[frozen.ref, undefined]])
    expect(submit).toHaveBeenCalledOnce()
  } finally { await close() }
})

it.each(['schedule','hook'] as const)('restores a Core-owned %s wait after Run exit without another submission', async kind => {
  const { instance, collect, poll, row, close } = await liveThread()
  const unexpected = async (): Promise<never> => { throw Error('Unexpected direct input') }
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(instance.root,'loops.json')),unexpected,()=>1,unexpected)
  manager.setMoteScheduleThreads(instance.open())
  try {
    const nativeHandle = { kind:'provider' as const, providerId:'grok', sessionId:'existing-native' }
    const original = (await instance.store.readMetadata('original'))!
    await instance.store.compareAndSwapMetadata(original,{...original,nativeHandle})
    await instance.inner.registry.load('local')
    const schedule = kind === 'schedule' ? (await manager.call('schedule.create',{
      mote:{ target:instance.shared.mote }, operationId:'timer', afterMs:60000, prompt:'Check progress'
    },{principal:{kind:'user',id:'person'}})).schedule : undefined
    if (!schedule) await collect('owned')
    const key = { kind:'prompt' as const, agentSessionId:original.agentSessionId, expectedRun:original.run,
      submissionId:schedule ? moteScheduleInputOperationId(schedule.loopId,schedule.nextCheckAt) : String(row().submission) }
    const check = async (elapsed:number) => {
      if (schedule) await manager.check(schedule.nextCheckAt+elapsed,schedule.loopId)
      else await poll()
      await Reflect.get(instance.client,'inputWaitingRecipients').waitForIdle()
    }
    const send = instance.client.submitAgentPrompt.bind(instance.client)
    const submit = vi.spyOn(instance.client,'submitAgentPrompt').mockImplementationOnce((input,context) => {
      const status = vi.mocked(instance.inner.kernel.status as (id:string)=>Promise<ReturnType<typeof instance.run>>)
      status.mockResolvedValueOnce(instance.run(original.run.runId)).mockImplementation(async id => id === original.run.runId
        ? {...instance.run(id),state:{type:'exited',code:0,signal:null}} : instance.run(id))
      return send(input,context)
    })
    await check(0)
    const waiting = await instance.client.inspectAgentInput({key})
    expect(waiting).toMatchObject({key,observation:'owned',status:'waiting',admission:null,
      control:{state:'enabled',waiting:{reason:'session-resume-needed'}}})
    expect(waiting?.continuation).toBeUndefined()
    const wake = vi.spyOn(instance.client,'rejoinAgentInputWaiting')
    const run = {runId:'resumed'}
    const resume = vi.spyOn(instance.client,'ensureAgentContinuity').mockImplementationOnce(async input => {
      const previous = (await instance.store.readMetadata(original.agentSessionId))!
      const evidence = {kind:'run-ended' as const,state:'exited' as const,observedAt:1}
      const continuity: AgentMuxContinuityOperation = { operationId:input.operationId,agentSessionId:input.agentSessionId,trigger:'input',
        policy:DEFAULT_AGENT_CONTINUITY_POLICY,previousRun:previous.run,newRun:run,nativeTarget:nativeHandle,
        admittedAt:1,observedAt:1,rechecks:0,kind:'resumed',reason:'run-ended',evidence }
      await instance.store.compareAndSwap(previous,{...previous,run,retiredRuns:[previous.run],
        nativeBinding:{source:'native-hook',run,observedAt:1},continuity,continuityOperations:{[input.operationId]:continuity},
        continuityExecutors:{[input.operationId]:{source:'provider',providerId:previous.providerId,executorId:previous.executorId}}})
      await instance.inner.registry.load('local')
      const session = instance.client.agentSession(original.agentSessionId)
      Reflect.get(instance.client,'publisher').publish({type:'agent-session',session})
      return {kind:'resumed',session,previousRun:previous.run,run,
        evidence:{kind:'provider-native',providerId:previous.providerId,nativeSessionId:nativeHandle.sessionId,previousRun:evidence}}
    })
    const clock = vi.spyOn(Date,'now').mockReturnValue(Date.now()+60000)
    await check(60000)
    expect(resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({trigger:'input',agentSessionId:original.agentSessionId,expectedRun:original.run}),expect.anything())
    await expect(resume.mock.results[0]!.value).resolves.toMatchObject({kind:'resumed',run})
    expect(wake).not.toHaveBeenCalled()
    const received = await instance.client.inspectAgentInput({key})
    expect(received,JSON.stringify(received?.control.waiting)).toMatchObject({key,ref:waiting!.ref,status:'terminal-confirmed',admission:{run}})
    clock.mockReturnValue(Date.now()+60000)
    await check(120000)
    if (schedule) expect(manager.inspectLoop(schedule.loopId)).toMatchObject({lastOutcome:'sent',lastMotePublication:{runId:run.runId}})
    else expect(row().status).toBe('accepted')
    expect(submit).toHaveBeenCalledOnce()
    expect(instance.inner.kernel.input).toHaveBeenCalledExactlyOnceWith(run.runId,expect.anything())
  } finally { await manager.stop(); await close() }
})

it.each(['inspection','version-check'] as const)('keeps the original Hook batch pending when its receiving Run gets manual input during %s', async stage => {
  const original = await fixture()
  const threads = original.open()
  const unexpected = async (): Promise<never> => { throw Error('Unexpected timer') }
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(original.root, 'loops.json')), unexpected, Date.now, unexpected)
  manager.setMoteScheduleThreads(threads)
  const pause = createGoalAutomationPause({ ownerInstanceId: () => 'original', client: original.client, progress: manager, cancel: vi.fn() })
  const interrupt = vi.fn(async () => {
    const result = await pause.pause({ agentSessionId: 'original', expectedRun: { runId: 'run-original' },
      operationId: 'manual', ownerInstanceId: 'original' }, { principal: { kind: 'user', id: 'person' } })
    expect(result.receipt?.status).toBe('confirmed')
  })
  const event = { id: 'entry', senderId: 'other', kind: 'text' as const, text: 'arrival', at: 0 }
  const context = heartbeat(true,undefined,undefined,stage === 'inspection' ? undefined : [{
    adapterId:'fixture',account:async ()=>'person',capabilities:['automation','range','edits'],openWindow:()=> 'window',
    async collect(_source,_cursor,check,_signal,options) {
      await check()
      if (options?.automation) return {cursor:'next',more:false,events:[{ ...event,automationEvent:'group' as const }]}
      if (!interrupt.mock.calls.length) await interrupt()
      return {cursor:'end',more:false,events:[event]}
    }
  }])
  try {
    await manager.start()
    await context.grant()
    const subscriptionId = 'first'
    await context.host.automationHooks.call('automation.hook', { target, subscriptionId, enabled: true,
      rule: { event: 'group', prompt: 'Read changes', thread: 'shared', debounceMs: 0, maxWaitMs: 10000, revision: 0 } }, person)
    event.at = Date.now()
    context.collect.mockResolvedValueOnce({ cursor: 'next', more: false, events: [{...event,automationEvent:'group'}] })
    const submit = vi.spyOn(original.client, 'submitAgentPrompt')
    if (stage === 'inspection') vi.spyOn(original.client, 'inspectAgentInput').mockImplementationOnce(async () => {
      await interrupt()
      return null
    })
    context.host.runner.start({ threads, resource: async () => ({ path: original.root }) })
    await context.host.runner.poll()
    await context.host.runner.poll()
    expect(interrupt).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
    const pending = (await context.history()).events[0]!
    expect(pending.execution?.status).toBe('unknown')
    const later = Date.now() + 60000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await context.host.runner.poll()
    await vi.waitFor(() => expect(original.inner.kernel.input).toHaveBeenCalledOnce())
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId: pending.submissionId }), expect.anything())
  } finally { context.host.runner.close(); await manager.stop(); await original.close() }
})

it('delivers native Hook hits without a Main to the same durable Thread as a clock and reconciles the exact Core input', async () => {
  const { createHostContext } = await import('../src/context/index.js')
  const f = await fixture()
  const owner = f.open(), target = f.shared.mote, subscriptionId = 'native'
  const source = { adapterId:'test',accountId:'private-account-136',channelId:'private-chat-025' }
  const incoming = {id:'private-id-146',kind:'text',text:'Sensitive content',senderId:'private-sender-198',automationEvent:'mention'} as const
  const person = {assertCurrent:current}
  const assertOwnAgent = vi.fn(async () => {})
  const context = createHostContext({path:join(f.root,'live.sqlite'),configurationPath:join(f.root,'settings.json'),
    agentAudience:async()=>({assertOwnAgent}), main:{
      readCurrentMoteMain:async()=>({target,identity:{hostId:'local',moteId:'local-mote'},current:null,status:'ready',
        roleRevision:null,resource:null,documentRevision:null,issue:null}),assertCurrent:current
    },channels:[{adapterId:'test',capabilities:['automation'],account:async()=>source.accountId,
      collect:async(_,cursor,check,_signal,options)=>{
        await check()
        expect(options?.automation).toBe(true)
        return {events:[{...incoming,at:Date.now()}],
          cursor:String(Number(cursor)+1),more:false}
      }}]})
  const server = new AgentMuxControlServer({socketPath:join(f.root,'hooks.sock'),automationHooks:context.automationHooks})
  try {
    await server.start()
    await context.owner.call('context.subscribe',{source,target,userId:'local',subscriptionId},person)
    const config = {target,subscriptionId,enabled:true,rule:{thread:'shared',event:'mention',prompt:'Check my notification',
      debounceMs:0,maxWaitMs:10000,revision:0}}
    const saved = await runSourceObjectCli(['--endpoint','unix:'+server.path,'automation','hook','--input','-'],
      objectCliEnvironment(f.root),JSON.stringify(config))
    expect(saved.code,saved.stderr).toBe(0)
    expect(f.launch).not.toHaveBeenCalled()
    const time = await delivered(owner,f.shared,'Clock',occurrence('clock',Date.now()),current,false,f.root)
    context.runner.start({threads:owner,resource:async()=>({path:f.root})})
    await context.runner.poll()
    await context.runner.poll()
    const history = async() => (await context.automationHooks.call('automation.history',
      {target,from:0,to:Date.now()+1},person)).events[0]!
    await vi.waitFor(async()=>expect((await history()).execution).toMatchObject({event:'mention',status:'accepted',
      threadId:time.conversationId,agentSessionId:time.agentSessionId}),{timeout:5000})
    expect(f.launch).toHaveBeenCalledTimes(1)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
    const inputs = JSON.stringify(vi.mocked(f.inner.kernel.input as (...args:unknown[])=>void).mock.calls)
    expect(inputs).toContain(config.rule.prompt)
    const receipt = JSON.stringify(await history())
    for (const marker of [source.accountId,source.channelId,incoming.id,incoming.text,incoming.senderId]) {
      expect(inputs).not.toContain(marker)
      expect(receipt).not.toContain(marker)
    }
    expect(assertOwnAgent).toHaveBeenCalledWith(target,expect.objectContaining({actor:{kind:'agent',id:time.agentSessionId}}))
  } finally {context.close();await server.stop();await f.close()}
},30000)

it('reads a private Thread’s exact hits through the compiled CLI after a lost ACK without opening the calendar',async()=>{
  const { createHostContext } = await import('../src/context/index.js')
  const { runCompiledObjectCli } = await import('../../../packages/core/test/helpers/object-cli-rpc.js')
  const f = await fixture()
  const owner=f.open(), target=f.shared.mote, subscriptionId='verified'
  const source={adapterId:'test',accountId:'user',channelId:'room'}
  const person={assertCurrent:current}
  const manager=new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root,'loops.json')),
    async()=>{throw Error('Unexpected schedule')},Date.now,async()=>{throw Error('Unexpected inspection')})
  manager.setMoteScheduleThreads(owner)
  let followUp=false
  const context=createHostContext({path:join(f.root,'events.sqlite'),configurationPath:join(f.root,'settings.json'),
    agentAudience:async()=>({assertOwnAgent:current}), main:{
      readCurrentMoteMain:async()=>({target,identity:{hostId:'local',moteId:'stable'},current:null,status:'ready',
        roleRevision:null,resource:null,documentRevision:null,issue:null}),assertCurrent:current
    },channels:[{adapterId:'test',capabilities:['automation'],account:async()=>source.accountId,
      collect:async(_,cursor,check)=>{
        await check()
        return {events:cursor ? (followUp ? [{id:'update',kind:'text' as const,at:Date.now(),text:'resolved',senderId:'other',automationEvent:'mention' as const}] : []) : ['first','middle','last'].map((id,i)=>({id,kind:'text' as const,text:'note-'+id,
          senderId:'other',automationEvent:i===1?'group' as const:'mention' as const,at:Date.now()})),
          cursor:String(Number(cursor)+1),more:false}
      }}]})
  const server=new AgentMuxControlServer({socketPath:join(f.root,'events.sock'),automationHooks:context.automationHooks,
    coreClients:f.coreClients,userContext:context.owner,schedules:manager})
  try {
    await manager.start()
    await server.start()
    await context.owner.call('context.subscribe',{source,target,userId:'local',subscriptionId},person)
    const config={target,subscriptionId,enabled:true,rule:{thread:'reuse',event:'mention',prompt:'Private mention review. Leave a private suggestion only.',access:'hits',
      debounceMs:0,maxWaitMs:10000,revision:0}} as const
    await context.automationHooks.call('automation.hook',config,person)
    const submit = f.client.submitAgentPrompt.bind(f.client)
    const submissions = vi.spyOn(f.client,'submitAgentPrompt').mockImplementationOnce(async (input,authority) => {
      await submit(input,authority)
      throw Error('Lost ACK')
    })
    // The sharing inventory reads the saved address without reconciling delivery.
    const receipt=async()=>(await context.owner.call('context.sharing',{source},person)).items[0]!.latest!
    const deliver=async()=>{
      await context.runner.poll()
      await context.runner.poll()
      const saved=await receipt()
      await vi.waitFor(async()=>expect(await owner.reportingInput(saved.scheduleId,saved.at,saved.submissionId))
        .toMatchObject({agentSessionId:f.credentials.agentSessionId}),{timeout:5000})
      return saved
    }
    context.runner.start({threads:owner,resource:async()=>({path:f.root})})
    await new Promise(resolve=>setTimeout(resolve,5))
    const first=await deliver()
    expect(first.execution?.status).toBe('unknown')
    const request={target,receiptId:first.id}
    const env=objectCliEnvironment(f.root,{AGENTMUX_AGENT_SESSION_ID:f.credentials.agentSessionId,AGENTMUX_AGENT_CAPABILITY:f.capability})
    const calls=vi.mocked(f.inner.kernel.input as (...args:unknown[])=>void).mock.calls
    expect(JSON.stringify(calls)).toContain('amux automation --skill')
    expect(JSON.stringify(calls)).not.toContain('note-middle')
    const guide=await runCompiledObjectCli(['automation','--skill'],env)
    expect(guide.stdout).toContain('Private mention review')
    const list=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'schedule','list','--self'],env)
    expect(list.code,list.stderr+list.stdout).toBe(0)
    expect(JSON.parse(list.stdout).result.selfScope.target.agentSessionId).toBe(f.credentials.agentSessionId)
    const page=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'automation','hits','--input','-'],env,JSON.stringify(request))
    expect(page.code,page.stdout+page.stderr).toBe(0)
    expect(JSON.parse(page.stdout).result.items.map((i:{sequence:number})=>i.sequence)).toEqual([1,3])
    const rpc=await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path},credentials:f.credentials})
    try {
      const exact={...request,sequence:3}
      expect((await rpc.call('automation.hit',exact)).event?.text).toBe('note-last')
      await expect(rpc.call('automation.hit',{...exact,sequence:2})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      await expect(rpc.call('automation.hit',{...exact,before:1})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      await expect(rpc.call('context.events',{subscriptionId})).rejects.toThrow()
      expect((await context.owner.call('context.events',{subscriptionId},person)).subscription.reviewed).toBe(0)
      const initial=(await receipt()).execution!
      expect(initial.status).toBe('accepted')
      expect(submissions).toHaveBeenCalledTimes(1)
      followUp=true
      const db=new DatabaseSync(join(f.root,'events.sqlite'))
      try { db.exec('UPDATE hook_watches SET due=0') } finally {db.close()}
      const latest=await deliver()
      expect(latest.id).not.toBe(request.receiptId)
      const next={target,receiptId:latest.id,sequence:4}
      await expect(rpc.call('automation.hit',exact)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      expect((await rpc.call('automation.hit',next)).event?.text).toBe('resolved')
      expect((await receipt()).execution).toMatchObject({status:'accepted',threadId:initial.threadId,count:1})
      expect(f.launch).toHaveBeenCalledTimes(1)
      expect(submissions).toHaveBeenCalledTimes(2)
      expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
      expect((await context.owner.call('context.events',{subscriptionId},person)).subscription.reviewed).toBe(0)
      await context.owner.call('context.revoke',{subscriptionId},person)
      await expect(rpc.call('automation.hit',next)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
    } finally {rpc.dispose()}
  } finally {manager.stop();context.close();await server.stop();await f.close()}
},30000)

it.each(['absent', 'changed', 'same', 'submitted'] as const)('preserves the original Hook input epoch across Main succession with %s evidence', async mode => {
  const instance = await fixture()
  let sessionId = 'original'
  const main: MoteMainReader = {
    readCurrentMoteMain: async target => ({ target, identity: { hostId: 'local', moteId: 'stable' }, status: 'ready',
      resource: null, documentRevision: null, roleRevision: sessionId, issue: null,
      current: { hostId: 'local', sessionId, displayWorkspaceId: 'work', groupId: 'group', tabId: 'tab', regionId: 'region' } }),
    assertCurrent: async saved => { if (saved.current?.sessionId !== sessionId) throw Error('Role changed') }
  }
  const open = () => instance.open('stable', main)
  const work = { kind: 'internal', mote: instance.shared.mote, destination: { kind: 'mote' } } as const
  const cut = async (operationId: string) => {
    const result = await instance.store.admitRecoveryInputCut({ operationId, sourceSHA256: 'a'.repeat(64) })
    if (result.state !== 'admitted') throw Error('Expected admitted recovery')
    await instance.inner.registry.load('local')
    return result.inputEpoch
  }
  try {
    const inputEpoch = mode === 'absent' ? undefined : await cut('original-cut')
    const tick = { ...occurrence('hook-restore', 12), ...(inputEpoch && { inputEpoch }) }
    const marker = vi.fn()
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    const attempt = () => open().dispatch(work, 'Check changes', tick, current, false, instance.root,
      undefined, undefined, undefined, current, marker)
    const confirm = () => delivered(open(), work, 'Check changes', tick, current, false, instance.root,
      undefined, undefined, undefined, current, marker)
    if (mode === 'submitted') {
      await confirm()
      expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
    } else {
      marker.mockImplementationOnce(() => { throw Error('Before submission') })
      await expect(attempt()).rejects.toThrow('Before submission')
      expect(submit).not.toHaveBeenCalled()
    }
    sessionId = 'successor'
    if (mode !== 'same') await cut('next-cut')
    if (mode === 'changed' || mode === 'absent') {
      await expect(attempt()).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      expect(open().inspectOccurrence(tick.scheduleId, tick.occurrenceAt)).toMatchObject({ agentSessionId: 'original', accepted: false })
      expect(marker).toHaveBeenCalledOnce()
      expect(submit).not.toHaveBeenCalled()
      expect(instance.inner.kernel.input).not.toHaveBeenCalled()
    } else {
      const expected = mode === 'same' ? 'successor' : 'original'
      expect(await confirm()).toMatchObject({ agentSessionId: expected })
      expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        agentSessionId: expected, inputEpoch, operationId: tick.operationId
      }), expect.anything())
      expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
    }
  } finally { await instance.close() }
})

it.each(['original', 'successor', 'other-run'] as const)('checks manual input on %s during a retained Hook recipient lookup', async recipient => {
  const instance = await fixture()
  const threads = instance.open('stable', {
    readCurrentMoteMain: async () => { throw Error('Unexpected Main lookup') },
    assertCurrent: current
  })
  try {
    const { agentId } = await instance.client.retainAgentIdentity('original')
    const work = { kind: 'internal', mote: instance.shared.mote, destination: { kind: 'agent', agentId } } as const
    const tick = occurrence('manual-handoff', 10)
    const marker = vi.fn().mockImplementationOnce(() => { throw Error('Interrupted before marker') })
    const attempt = () => threads.dispatch(work, 'Read changes', tick, current, false, instance.root,
      undefined, undefined, undefined, current, marker)
    const submit = vi.spyOn(instance.client, 'submitAgentPrompt')
    await expect(attempt()).rejects.toThrow('Interrupted before marker')
    const successor = (await instance.store.readMetadata('successor'))!
    const creationOperationId = 'successor-adoption'
    await instance.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
    await instance.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'original', successorSessionId: 'successor', creationOperationId })
    await instance.inner.registry.load('local')
    const inspect = instance.client.inspectAgentCreation.bind(instance.client)
    const read = vi.spyOn(instance.client, 'inspectAgentCreation').mockImplementationOnce(async id => {
      threads.yieldToInput(recipient === 'original' ? recipient : 'successor', { runId: 'run-' + recipient })
      return inspect(id)
    })
    if (recipient === 'successor') {
      await expect(attempt()).rejects.toThrow('Manual input took priority')
      expect(submit).not.toHaveBeenCalled()
      expect(marker).toHaveBeenCalledOnce()
    }
    await delivered(threads, work, 'Read changes', tick, current, false, instance.root, undefined, undefined, undefined, current, marker)
    expect(read.mock.calls[0]?.[0]).toBe('successor')
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'successor', operationId: tick.operationId }), expect.anything())
    expect(instance.inner.kernel.input).toHaveBeenCalledOnce()
  } finally { await instance.close() }
})

it.each(['mote','agent'] as const)('follows a private %s across Sessions without relaunching or reassigning a receipt',async kind=>{
  const f = await fixture()
  let sessionId:string | undefined = 'original'
  const main:MoteMainReader = {
    readCurrentMoteMain: async target => ({target,identity:{hostId:'local',moteId:'stable'},status:'ready',
      resource:null,documentRevision:null,roleRevision:'role-'+sessionId,issue:null,current:sessionId ?
        {hostId:'local',sessionId,displayWorkspaceId:'work',groupId:'g',tabId:'t',regionId:'r'} : null}),
    assertCurrent:async saved=>{if (saved.current?.sessionId !== sessionId) throw Error('Role changed')}
  }
  const open = () => f.open('stable',main)
  try {
    const {agentId} = await f.client.retainAgentIdentity('original')
    const destination = kind === 'agent' ? {kind,agentId} : {kind}
    const work = {kind:'internal' as const,mote:f.shared.mote,destination}
    const verify = vi.fn(async (_session:string)=>{})
    await open().validateDestination(work,verify)
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    const send = (at:number) => delivered(open(),work,'Check changes',occurrence('hook-'+kind,at),current,false,f.root,
      undefined,undefined,undefined,verify)
    const marker = vi.fn().mockImplementationOnce(()=>{ throw Error('Before submit') })
    const interrupted = occurrence('hook-'+kind,10)
    await expect(open().dispatch(work,'Check changes',interrupted,current,false,f.root,undefined,undefined,undefined,
      verify,marker)).rejects.toThrow('Before submit')
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    expect(open().inspectOccurrence(interrupted.scheduleId,10)).toEqual({agentSessionId:'original',accepted:false})
    const first = await delivered(open(),work,'Check changes',interrupted,current,false,f.root,undefined,undefined,undefined,verify,marker)
    expect(marker).toHaveBeenCalledTimes(2)
    expect(marker).toHaveBeenLastCalledWith({inputKey:{ kind:'prompt', agentSessionId:'original', expectedRun:{runId:'run-original'}, submissionId:interrupted.operationId }})
    expect(first.agentSessionId).toBe('original')
    const unsubmitted = occurrence('hook-'+kind,12)
    marker.mockImplementationOnce(()=>{throw Error('Before submit')})
    await expect(open().dispatch(work,'Check changes',unsubmitted,current,false,f.root,undefined,undefined,undefined,
      verify,marker)).rejects.toThrow('Before submit')
    const successor = (await f.store.readMetadata('successor'))!
    const creationOperationId = 'continue-work'
    await f.store.compareAndSwap(successor,{...successor,creation:{createOperationId:creationOperationId,initialPrompt:'not-requested'}})
    if (kind === 'agent') {
      await f.client.adoptAgentIdentitySession({agentId,previousSessionId:'original',successorSessionId:'successor',creationOperationId})
      await f.inner.registry.load('local')
    } else {
      sessionId = undefined
      await expect(send(11)).rejects.toMatchObject({code:'AUTOMATION_RECIPIENT_UNCONFIRMED'})
      expect(open().inspectOccurrence('hook-mote',11)).toBeUndefined()
      sessionId = 'successor'
    }
    const second = await send(11)
    expect(second).toMatchObject({agentSessionId:'successor',conversationId:first.conversationId})
    expect(await send(10)).toEqual(first)
    const resumed = await delivered(open(),work,'Check changes',unsubmitted,current,false,f.root,undefined,undefined,undefined,verify,marker)
    expect(resumed).toMatchObject({agentSessionId:'successor',conversationId:first.conversationId})
    expect(marker).toHaveBeenLastCalledWith({inputKey:{ kind:'prompt', agentSessionId:'successor', expectedRun:{runId:'run-successor'}, submissionId:unsubmitted.operationId }})
    expect(verify).toHaveBeenCalledWith('successor')
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(3)
    expect(f.launch).not.toHaveBeenCalled()
  } finally {await f.close()}
},30000)

it('joins an existing clock Thread by exact local receipt through the Hook CLI and keeps private matches separate',async()=>{
  const {createHostContext} = await import('../src/context/index.js')
  const f = await fixture(), target = f.shared.mote
  const owner = f.open()
  const person = {assertCurrent:current}
  const ref = {subscriptionId:'chat',target}
  const context = createHostContext({path:join(f.root,'join.sqlite'),configurationPath:join(f.root,'settings.json'),
    agentAudience:async()=>({assertOwnAgent:vi.fn()}),main:{
      readCurrentMoteMain:async()=>({target,identity:{hostId:'local',moteId:'stable'},current:null,status:'ready',
        roleRevision:null,resource:null,documentRevision:null,issue:null}),assertCurrent:current
    },channels:[{adapterId:'test',capabilities:['automation'],account:async()=>'me',collect:async()=>({
      events:[{id:'native',kind:'text',text:'hidden',senderId:'another',automationEvent:'group',at:Date.now()}],
      cursor:'new',more:false})}]})
  const server = new AgentMuxControlServer({socketPath:join(f.root,'target.sock'),automationHooks:context.automationHooks})
  try {
    await server.start()
    const work = {...f.shared,thread:'reuse' as const}
    const first = await delivered(owner,work,'Clock',occurrence('clock-join',10),current,false,f.root)
    const threadId = first.conversationId
    const destination = {kind:'thread' as const,threadId}
    const linked = {kind:'internal' as const,mote:target,destination}
    await expect(f.open('another').validateDestination(linked,current)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
    await expect(owner.validateDestination({...linked,mote:{...target,spaceId:'changed'}},current)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
    const privateInput = await delivered(owner,{...work,readsMessages:true},'Private',occurrence('private',30),current,false,f.root)
    await expect(owner.validateDestination({...linked,destination:{...destination,threadId:privateInput.conversationId}},current))
      .rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
    await context.owner.call('context.subscribe',{...ref,userId:'local',source:{adapterId:'test',channelId:'group',accountId:'me'}},person)
    context.runner.start({threads:f.open(),resource:async()=>({path:f.root})})
    const input = {...ref,enabled:true,rule:{destination,event:'group',prompt:'Check only the count',debounceMs:0,maxWaitMs:10000,revision:0}}
    const saved = await runSourceObjectCli(['--endpoint','unix:'+server.path,'automation','hook','--input','-'],
      objectCliEnvironment(f.root),JSON.stringify(input))
    expect(saved.code,saved.stderr).toBe(0)
    expect(JSON.parse(saved.stdout).result.rules[0].destination).toEqual(destination)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
    await context.runner.poll()
    await context.runner.poll()
    await vi.waitFor(async()=>{
      const page = await context.automationHooks.call('automation.history',{target,from:0,to:Number.MAX_SAFE_INTEGER},person)
      expect(page.events[0]?.execution).toMatchObject({destination,threadId,agentSessionId:first.agentSessionId,status:'accepted'})
      const recheck = (at: number) => owner.dispatch(work, 'Clock', { ...occurrence('clock-join', at), recheck: 'overdue' }, current, false, f.root)
      await expect(recheck(page.events[0]!.at)).resolves.toEqual({ advance: 'unprepared' })
      await expect(recheck(10)).resolves.toEqual(first)
    },{timeout:5000})
    expect(f.launch).toHaveBeenCalledTimes(2)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(3)
  } finally {context.close(); await server.stop(); await f.close()}
},30000)

it.each([false, true])('retains an original event across a real Thread deferral race (epoch changed: %s)', async changed => {
  const { instance, context, collect, row, poll, reopen, close } = await liveThread()
  const ack = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<boolean>(), resume = Promise.withResolvers<void>()
  const input = vi.mocked(instance.inner.kernel.input as (...args: unknown[]) => Promise<unknown>)
  const write = input.getMockImplementation()!
  input.mockImplementationOnce(async (...args) => {
    const applied = await write(...args)
    await ack.promise
    return applied
  })
  try {
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now()+5)
    await collect('first')
    const original = row()
    const cut = changed ? await instance.store.admitRecoveryInputCut({ operationId: 'new-epoch', sourceSHA256:'c'.repeat(64) }) : undefined
    if (cut && cut.state !== 'admitted') throw Error('Expected admitted recovery')
    await instance.inner.registry.load('local')
    const threads = instance.open()
    context.host.runner.start({ threads, resource: async () => ({ path: instance.root }) })
    const scheduled = { ...occurrence('sibling', Date.now()), ...(cut && {inputEpoch:cut.inputEpoch}) }
    const sibling = threads.dispatch({ ...instance.shared, mote:target }, 'Scheduled task', scheduled, current, false, instance.root)
    await expect(sibling).rejects.toMatchObject({code:'MOTE_SCHEDULE_THREAD_UNCONFIRMED'})
    await vi.waitFor(()=>expect(input).toHaveBeenCalledOnce(),{timeout:4000})
    const waiting = threads.waitingForInput.bind(threads)
    vi.spyOn(threads,'waitingForInput').mockImplementationOnce(async (...args) => {
      const answer = await waiting(...args)
      entered.resolve(answer)
      await resume.promise
      return answer
    })
    const deferring = poll()
    try {
      await expect(Promise.race([entered.promise, deferring.then(() => { throw Error('Missing recipient wait') })])).resolves.toBe(true)
      time.mockReturnValue(Date.now()+17000)
      await collect('second')
    } finally {
      resume.resolve()
      await deferring
    }
    const latest = row()
    expect(latest.size).toBe(changed ? 1 : 2)
    expect(input).toHaveBeenCalledOnce()
    ack.resolve()
    await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    reopen()
    const submit = vi.spyOn(instance.client,'submitAgentPrompt')
    for (let i=0;i<3;i++) {
      time.mockReturnValue(Date.now()+60000)
      await poll()
      await Reflect.get(instance.client, 'inputWaitingRecipients').waitForIdle()
    }
    const history = (await context.history()).events
    expect(input).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId:latest.submission }), expect.anything())
    expect(history.find(event => event.id===latest.id)?.execution).toMatchObject({status:'accepted',count:changed ? 1 : 2})
    if (changed) expect(history.find(event => event.id===original.id)).toMatchObject({
      submissionId:original.submission,execution:{status:'unknown',count:1,issue:expect.stringMatching(/epoch/)}
    })
  } finally {
    resume.resolve()
    ack.resolve()
    vi.restoreAllMocks()
    await close()
  }
}, 45000)
