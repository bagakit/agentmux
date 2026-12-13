import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AgentMuxRpcCallContext, type ContinuousProgressLoop } from '@agentmux/core'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { createAutomationAgentOwner } from '../src/automation-owner.js'
import { createAutomationPort } from '../src/automation-workspace.js'
import { ContinuousProgressLoopManager, type LoopObservationProvider } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { arrangement } from './automation-workspace-fixture.js'

const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
const all = { scope: { kind: 'authorized' }, view: 'all' } as const
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0).reverse()) await dispose() })

function progressLoop(id: string): ContinuousProgressLoop {
  const { everyMs, futureIntentId, ...progress } = arrangement(id)
  return progress
}

async function open(records: ContinuousProgressLoop[], options: {
  root?: string
  observe?: LoopObservationProvider
  owner?: ReturnType<typeof createAutomationAgentOwner>
} = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'automation-authority-'))
  if (!options.root) cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = ContinuousProgressLoopStore.forUserData(root)
  if (records.length) await store.save(records)
  const now = () => 100
  const deliver = vi.fn(async () => { throw new Error('No delivery endpoint') })
  const future = { saveFutureIntent: vi.fn(async () => {}) }
  const manager = new ContinuousProgressLoopManager(store, deliver, now, options.observe ?? deliver, future)
  const owner: ReturnType<typeof createAutomationAgentOwner> = options.owner ?? {
    async readScope(target) { return { target, agentId: 'agent-original' } },
    async resolve() { return { target: progressLoop('original'), agentId: 'agent-original' } },
    async readIdentity() { throw new Error('No identity lookup') }
  }
  manager.setAutomationAgentOwner(owner)
  await manager.start()
  const automation = createAutomationPort({ progress: manager, store, now })
  const service = new AgentMuxRpcService({ coreClients: () => [], automation, schedules: manager,
    progress: { call: manager.callProgress.bind(manager) } })
  const stop = async () => { await service.dispose(); await manager.stop() }
  cleanup.push(stop)
  const list = () => service.call('automation.list', all, user)
  const preview = async (batchId: string, action: 'pause' | 'resume-schedule' = 'pause') => {
    const items = (await list()).rows.map(({ ref, basis }, i) => ({ ref, basis, itemId: String(i) }))
    const plan = await service.call('automation.batch.preview', { batchId, action, items }, user)
    const ready = plan.items.filter(item => item.eligibility === 'ready').map(({ itemId }) => ({ itemId, operationId: batchId + '-' + itemId }))
    return { plan, apply: (context = user) => service.call('automation.batch.apply', { batchId, planId: plan.planId, items: ready }, context) }
  }
  const inspect = (batchId: string) => service.call('automation.batch.inspect', { batchId }, user)
  return { root, store, service, manager, owner, future, deliver, stop, preview, inspect, list }
}

it.each(['revoke', 'abort'] as const)('preserves an active check when the last Agent lookup ends with %s', async mode => {
  const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>()
  const f = await open([progressLoop('original')], { observe: async (_loop, _tick, _now, signal) => {
    entered.resolve(signal)
    await release.promise
    throw new Error('End this isolated check without input')
  } })
  const checking = f.manager.check(60100)
  try {
    const delivery = await entered.promise
    const batch = await f.preview(mode)
    const abort = new AbortController()
    let revoked = false, reads = 0
    const read = f.owner.readScope.bind(f.owner)
    vi.spyOn(f.owner, 'readScope').mockImplementation(async target => {
      const result = await read(target)
      if (++reads === 3) {
        if (mode === 'abort') abort.abort()
        else revoked = true
      }
      return result
    })
    const assertCurrent = async () => { if (revoked) throw new AgentMuxError('Revoked', 'CONTROL_PERMISSION_DENIED') }
    await expect(batch.apply({ ...user, signal: abort.signal, assertCurrent })).rejects.toThrow()
    expect(reads).toBe(3)
    expect((await f.inspect(mode))?.items[0]?.status).toBe(mode === 'revoke' ? 'denied' : 'unsubmitted')
    expect(delivery.aborted).toBe(false)
    expect(f.manager.list()[0]).toMatchObject({ status: 'active', revision: 1 })
    expect((await f.store.load())[0]).toMatchObject({ status: 'active', revision: 1 })
    expect(f.deliver).not.toHaveBeenCalled()
  } finally { release.resolve(); await checking }
})

it('keeps a committed pause when cancellation arrives after the transaction', async () => {
  const f = await open([progressLoop('original')])
  const batch = await f.preview('committed')
  const save = f.store.save.bind(f.store), abort = new AbortController()
  vi.spyOn(f.store, 'save').mockImplementation(async (...args) => {
    await save(...args)
    if (args[3]) abort.abort()
  })
  await expect(batch.apply({ ...user, signal: abort.signal })).rejects.toThrow()
  expect((await f.inspect('committed'))?.items[0]?.status).toBe('confirmed')
  expect((await f.store.load())[0]).toMatchObject({ status: 'paused', revision: 2, lastMutation: { phase: 'settled' } })
})

it.each(['schedule', 'progress'] as const)('preserves the settled %s receipt after a lost reply, late write and Host recreation', async kind => {
  const f = await open([kind === 'schedule' ? arrangement('original') : progressLoop('original')])
  const batch = await f.preview('original')
  const save = f.store.save.bind(f.store)
  const fault = vi.spyOn(f.store, 'save').mockImplementation(async (...args) => {
    await save(...args)
    if (args[3]) throw new Error('Commit succeeded but its acknowledgement was lost')
  })
  expect((await batch.apply()).items[0]?.status).toBe('confirmed')
  fault.mockRestore()
  const live = f.manager.list()[0]!
  const expected = { status: 'paused', revision: 2, lastMutation: { operationId: 'original-0', phase: 'settled' } }
  expect(live).toMatchObject(expected)
  if (kind === 'schedule') expect((await f.preview('reverse', 'resume-schedule')).plan.items[0]?.eligibility).toBe('ready')
  const mutation = live.lastMutation!
  if (mutation.action === 'update') throw new Error('Expected a pause')
  // A tick captured this exact preparation earlier. Its independent result must survive too.
  await f.store.save([{ ...live, lastMutation: { ...mutation, phase: 'prepared' }, lastDecision: 'Tick finished' }])
  expect((await f.store.load())[0]).toMatchObject({ ...expected, lastDecision: 'Tick finished' })
  await f.stop()
  cleanup.pop()
  const reopened = await open([], { root: f.root })
  expect((await reopened.inspect('original'))?.items[0]?.status).toBe('confirmed')
  expect(reopened.manager.list()[0]).toMatchObject(expected)
  if (kind === 'schedule') expect((await reopened.preview('again', 'resume-schedule')).plan.items[0]?.eligibility).toBe('ready')
  expect(reopened.deliver).not.toHaveBeenCalled()
})

it('keeps preparation unknown when settlement never committed', async () => {
  const f = await open([arrangement('original')])
  const batch = await f.preview('fault')
  const save = f.store.save.bind(f.store)
  vi.spyOn(f.store, 'save').mockImplementation(async (...args) => {
    if (args[3]) throw new Error('No commit')
    return save(...args)
  })
  expect((await batch.apply()).items[0]?.status).toBe('unknown')
  expect((await f.preview('reverse', 'resume-schedule')).plan.items[0]).toMatchObject({ eligibility: 'unknown', reasonCode: 'unsettled' })
  expect((await f.store.load())[0]?.lastMutation).toMatchObject({ operationId: 'fault-0', phase: 'prepared' })
})

it('controls the same Agent after confirmed succession without granting the predecessor or following a different Agent', async () => {
  const core = await rpcOwnerFixture(['worker', 'successor', 'other'])
  cleanup.push(core.close)
  const { agentId } = await core.client.retainAgentIdentity('worker')
  const other = await core.client.retainAgentIdentity('other')
  const owner = createAutomationAgentOwner(() => core.client)
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: core.root }
  const previous = { ...target, targetAgentId: agentId }
  const f = await open([arrangement('schedule', previous), { ...progressLoop('loop'), ...previous },
    arrangement('different', { ...previous, targetAgentId: other.agentId }),
    arrangement('moved', { ...previous, workspacePath: join(core.root, 'another-workspace') })], { root: core.root, owner })
  const pause = await f.preview('pause')
  const successor = (await core.store.readMetadata('successor'))!
  const creationOperationId = 'new-session'
  await core.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
  await core.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
  expect(await owner.readScope(target)).toBeUndefined()
  expect((await owner.readScope({ ...target, agentSessionId: 'successor' }))?.agentId).toBe(agentId)
  expect((await pause.apply()).items.map(item => item.status)).toEqual(['confirmed', 'confirmed', 'unknown', 'unknown'])
  expect(f.manager.list().map(loop => [loop.agentSessionId, loop.status])).toEqual([
    ['worker', 'paused'], ['worker', 'paused'], ['worker', 'active'], ['worker', 'active']
  ])
  const resume = await f.preview('resume', 'resume-schedule')
  expect((await resume.apply()).items.map(item => item.status)).toEqual(['confirmed'])
  expect((await f.store.load()).map(loop => loop.status)).toEqual(['active', 'paused', 'active', 'active'])
  expect(f.deliver).not.toHaveBeenCalled()
  expect(core.inner.kernel.input).not.toHaveBeenCalled()
})

it('rejects unrepresentable one-time delays before admitting direct or Mote work', async () => {
  const f = await open([])
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
  const request = { afterMs: 8_640_000_000_000_000 - 99, prompt: 'No execution', operationId: 'too-late' }
  await expect(f.service.call('schedule.create', { ...request, target }, user)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(f.future.saveFutureIntent).not.toHaveBeenCalled()
  const { createMoteScheduleThreads } = await import('../src/mote-schedule-threads.js')
  f.manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'),
    resource: async () => ({ path: f.root, executors: () => [] }),
    client: () => { throw new Error('No client') }, launch: async () => { throw new Error('No launch') } }))
  const mote = { target: { spaceId: 'space', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } }
  await expect(f.service.call('schedule.create', { ...request, mote }, user)).rejects.toMatchObject({ code: 'SCHEDULE_NO_FUTURE_OCCURRENCE' })
  expect(await f.store.load()).toEqual([])
  const due = await f.service.call('schedule.create', { ...request, afterMs: request.afterMs - 1, target }, user)
  expect(due.schedule.nextCheckAt).toBe(8_640_000_000_000_000)
  expect((await f.list()).rows.map(row => row.nextEligibleAt)).toEqual([due.schedule.nextCheckAt])
})
