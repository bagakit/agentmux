import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, observeAgent, type AgentMuxRpcCallContext, type ContinuousProgressLoop } from '@agentmux/core'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { createAutomationAgentOwner } from '../src/automation-owner.js'
import { createAutomationPort } from '../src/automation-workspace.js'
import { ContinuousProgressLoopManager, type LoopObservationProvider } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { arrangement } from './automation-workspace-fixture.js'

const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
const all = { scope: { kind: 'authorized' }, view: 'all' } as const
const activeAgent = { agentId: 'agent-original', retired: false, run: { runId: 'original-run' } } as const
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
  const future = { saveFutureIntent: vi.fn(async (_loop: ContinuousProgressLoop, _active: boolean) => {}) }
  const manager = new ContinuousProgressLoopManager(store, deliver, now, options.observe ?? deliver, future)
  const owner: ReturnType<typeof createAutomationAgentOwner> = options.owner ?? {
    async readScope(target) { return { target, agentId: 'agent-original' } },
    async resolve() { return { ...activeAgent, target: progressLoop('original') } },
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

it.each(['abort', 'revoke', 'succession'] as const)('refuses new progress when binding the original Agent ends with %s', async mode => {
  const f = await open([], { observe: async (loop, tickId, now) => {
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
    return { session: { ...loop, run: { runId: 'original-run' }, semanticStatus: status }, tickId, now, inputByte: 0,
      observation: observeAgent({ process: 'running', status, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now) }
  } })
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
  const request = { target, operationId: 'new-progress', intervalMs: 60_000, prompt: 'Original task' }
  const abort = new AbortController()
  let revoked = false
  vi.spyOn(f.owner, 'resolve').mockImplementation(async () => {
    if (mode === 'abort') abort.abort()
    else if (mode === 'revoke') revoked = true
    else vi.spyOn(f.owner, 'readScope').mockResolvedValue(undefined)
    return { ...activeAgent, target }
  })
  const assertCurrent = async () => { if (revoked) throw new AgentMuxError('Revoked', 'CONTROL_PERMISSION_DENIED') }
  const refusal = { abort: { name: 'AbortError' }, revoke: { code: 'CONTROL_PERMISSION_DENIED' }, succession: { code: 'AGENT_IDENTITY_UNCONFIRMED' } }
  await expect(f.service.call('agent.progress.create', request, { ...user, signal: abort.signal, assertCurrent })).rejects.toMatchObject(refusal[mode])
  expect(f.manager.list()).toEqual([])
  expect(await f.store.load()).toEqual([])
  expect(f.deliver).not.toHaveBeenCalled()
})

async function scheduleCreation() {
  const f = await open([])
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
  const space = { spaceId: 'space', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } }
  f.manager.setOriginalScheduleSpaceReader(async () => space)
  const resolve = vi.spyOn(f.owner, 'resolve').mockResolvedValue({ ...activeAgent, target })
  const { createMoteScheduleThreads } = await import('../src/mote-schedule-threads.js')
  const resource = vi.fn(async () => ({ path: f.root, executors: () => [] }))
  const threads = createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), resource,
    client: () => { throw new Error('No client') }, launch: async () => { throw new Error('No launch') } })
  f.manager.setMoteScheduleThreads({ ...threads, readInputEpoch: async () => undefined })
  return { ...f, target, space, resolve, resource }
}

it.each(['schedule.create', 'schedule.subscribe', 'mote'] as const)('refuses %s cancelled during the final authorization', async route => {
  const f = await scheduleCreation()
  const { target, space } = f
  const abort = new AbortController()
  const context = { ...user, signal: abort.signal, assertCurrent: async () => { if (f.resource.mock.calls.length) abort.abort() } }
  const operationId = 'new-schedule'
  const creating = route === 'schedule.subscribe'
    ? f.service.call(route, { operationId, target, timing: { everyMs: 60_000 },
        definition: (await f.service.call('schedule.catalog', {}, user)).definitions.find(entry => entry.management !== 'mote-heartbeat')!.reference }, context)
    : f.service.call('schedule.create', { operationId, prompt: 'Original task', everyMs: 60_000,
        ...(route === 'mote' ? { mote: { target: space } } : { target }) }, context)
  await expect(creating).rejects.toMatchObject({ name: 'AbortError' })
  expect(abort.signal.aborted).toBe(true)
  expect(f.manager.list()).toEqual([])
  expect(await f.store.load()).toEqual([])
  expect(f.future.saveFutureIntent).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('rejects a predecessor Session after succession while preparing its Thread', async () => {
  const f = await scheduleCreation()
  f.resolve.mockImplementation(async () => f.resource.mock.calls.length
    ? { ...activeAgent, target: { ...f.target, agentSessionId: 'successor' }, run: { runId: 'successor-run' } }
    : { ...activeAgent, target: f.target })
  const request = { operationId: 'predecessor', target: f.target, prompt: 'Original task', everyMs: 60_000 }
  await expect(f.service.call('schedule.create', request, user)).rejects.toMatchObject({ code: 'AGENT_IDENTITY_UNCONFIRMED' })
  expect(f.manager.list()).toEqual([])
  expect(await f.store.load()).toEqual([])
})

it('keeps the original schedule when cancellation follows its commit', async () => {
  const f = await scheduleCreation()
  const request = { operationId: 'committed', target: f.target, prompt: 'Original task', everyMs: 60_000 }
  const save = f.store.save.bind(f.store), abort = new AbortController()
  vi.spyOn(f.store, 'save').mockImplementationOnce(async (...args) => { await save(...args); abort.abort() })
  const { schedule } = await f.service.call('schedule.create', request, { ...user, signal: abort.signal })
  expect(abort.signal.aborted).toBe(true)
  expect((await f.service.call('schedule.create', request, user)).schedule).toEqual(schedule)
  expect(await f.store.load()).toEqual([schedule])
  expect(f.deliver).not.toHaveBeenCalled()
})

it('keeps the catalog title until renamed, without editing the subscription definition', async () => {
  const f = await scheduleCreation()
  const definition = (await f.service.call('schedule.catalog', {}, user)).definitions.find(entry => entry.management !== 'mote-heartbeat')!
  const { schedule } = await f.service.call('schedule.subscribe', { operationId: 'subscribe', definition: definition.reference,
    target: f.target, timing: { everyMs: 60_000 } }, user)
  const [row] = (await f.list()).rows
  expect(row).toMatchObject({ title: definition.title, origin: 'subscription' })
  await f.service.call('automation.rename', { ref: row!.ref, basis: row!.basis, expectedTitle: row!.title,
    title: 'Personal review', operationId: 'rename' }, user)
  expect((await f.list()).rows[0]?.title).toBe('Personal review')
  expect(await f.store.load()).toEqual([schedule])
  expect(f.deliver).not.toHaveBeenCalled()
})

it.each(['agent', 'mote'])('keeps the explicit public %s title across reload, without exposing the instruction or accepting renamed retries', async route => {
  const f = await scheduleCreation()
  const prompt = 'Private first line\nPrivate instructions'
  const title = '每日复盘 ' + '🌙'.repeat(75)
  const create = { operationId: 'public-name', prompt, everyMs: 60_000,
    ...(route === 'mote' ? { mote: { target: f.space } } : { target: f.target }) }
  const { schedule } = await f.service.call('schedule.create', { ...create, displayTitle: '  ' + title + '  ' }, user)
  expect(schedule).toMatchObject({ displayTitle: title, prompt })
  await f.stop()
  cleanup.pop()
  const reopened = await open([], { root: f.root })
  const page = await reopened.service.call('automation.list', { ...all, query: '每日复盘' }, user)
  expect(page.rows.map(row => row.title)).toEqual([title])
  expect(JSON.stringify(page)).not.toContain('Private')
  const { ref, basis } = page.rows[0]!
  await reopened.service.call('automation.rename', { ref, basis, operationId: 'rename', expectedTitle: title, title: '回顾' }, user)
  expect((await reopened.list()).rows[0]).toMatchObject({ title: '回顾', basis, ref })
  expect((await reopened.service.call('schedule.create', { ...create, displayTitle: title }, user)).schedule).toEqual(schedule)
  for (const retry of [create, { ...create, displayTitle: 'Other title' }])
    await expect(reopened.service.call('schedule.create', retry, user)).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  expect(await reopened.store.load()).toEqual([schedule])
  expect(reopened.deliver).not.toHaveBeenCalled()
})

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

async function succession() {
  const core = await rpcOwnerFixture(['worker', 'successor', 'other'])
  cleanup.push(core.close)
  const { agentId } = await core.client.retainAgentIdentity('worker')
  const other = await core.client.retainAgentIdentity('other')
  const owner = createAutomationAgentOwner(() => core.client)
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: core.root }
  const previous = { ...target, targetAgentId: agentId }
  const adopt = async () => {
    const successor = (await core.store.readMetadata('successor'))!
    const creationOperationId = 'new-session'
    await core.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
    await core.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
  }
  return { core, owner, target, previous, adopt, agentId, other }
}

it('controls the same Agent after confirmed succession without granting the predecessor or following a different Agent', async () => {
  const { core, owner, target, previous, adopt, agentId, other } = await succession()
  const f = await open([arrangement('schedule', previous), { ...progressLoop('loop'), ...previous },
    arrangement('different', { ...previous, targetAgentId: other.agentId }),
    arrangement('moved', { ...previous, workspacePath: join(core.root, 'another-workspace') })], { root: core.root, owner })
  const pause = await f.preview('pause')
  await adopt()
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

it.each(['progress', 'legacy'] as const)('retains a renamed %s loop across handoff, restart and return without extending authority', async kind => {
  const { core, owner, target, previous, adopt, agentId, other } = await succession()
  const loop: ContinuousProgressLoop = { ...progressLoop('loop'), ...previous }
  if (kind === 'legacy') delete loop.targetAgentId
  const f = await open([loop], { root: core.root, owner })
  const [initial] = (await f.list()).rows
  expect(initial!.ref.kind).toBe(kind)
  const request = { ref: initial!.ref, basis: initial!.basis, expectedTitle: initial!.title, title: 'Inspect release', operationId: 'rename' }
  const receipt = await f.service.call('automation.rename', request, user)
  const sourceSessionId = kind === 'legacy' ? target.agentSessionId : 'successor'
  if (kind === 'progress') await adopt()
  const recipientSessionId = 'other'
  const advance = { assertCurrent: async () => {} }
  await expect(f.manager.takeoverAutomation({ sourceSessionId, recipientSessionId, operationId: 'handoff' }, advance))
    .resolves.toMatchObject({ arrangementIds: ['loop'] })
  const [moved] = (await f.list()).rows
  expect(moved).toMatchObject({ title: request.title, ref: { kind: 'progress', loopId: 'loop', agentId: other.agentId } })
  await f.stop()
  cleanup.pop()
  const reopened = await open([], { root: core.root, owner })
  expect((await reopened.list()).rows).toEqual([moved])
  const edit = (input: typeof request) => reopened.service.call('automation.rename', input, user)
  expect(await edit(request)).toEqual(receipt)
  await expect(edit({ ...request, ref: moved!.ref })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const second = { ref: moved!.ref, basis: moved!.basis, expectedTitle: request.title, title: 'Record release', operationId: 'second' }
  await expect(edit({ ...second, ref: initial!.ref })).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  await edit(second)
  await reopened.manager.takeoverAutomation({ sourceSessionId: recipientSessionId, recipientSessionId: sourceSessionId,
    operationId: 'return' }, advance)
  expect((await reopened.list()).rows).toMatchObject([{ title: second.title, ref: { kind: 'progress', loopId: 'loop', agentId } }])
  expect(core.inner.kernel.input).not.toHaveBeenCalled()
})

it('reads only an exact pre-release owner title until a stable loop title supersedes it', async () => {
  const f = await open([progressLoop('original'), progressLoop('other')])
  await f.store.writeBatch(db => {
    db.exec('CREATE TABLE automation_titles (ref TEXT PRIMARY KEY, title TEXT NOT NULL)')
    const save = db.prepare('INSERT INTO automation_titles VALUES (?, ?)')
    save.run(JSON.stringify(['local', 'progress', 'agent-original', 'original']), 'Existing')
    save.run(JSON.stringify(['local', 'progress', 'agent-original', 'other']), 'Different owner')
  })
  const [row, other] = (await f.list()).rows
  expect(row!.title).toBe('Existing')
  expect(other!.title).not.toBe('Different owner')
  const edit = { ref: row!.ref, basis: row!.basis, expectedTitle: row!.title, title: 'Updated', operationId: 'update' }
  await f.service.call('automation.rename', edit, user)
  expect((await f.list()).rows[0]!.title).toBe(edit.title)
  await f.stop()
  cleanup.pop()
  const reopened = await open([], { root: f.root })
  expect((await reopened.list()).rows[0]!.title).toBe(edit.title)
  await expect(reopened.service.call('automation.rename', { ...edit, operationId: 'stale' }, user))
    .rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
})

it('keeps a batch pause and a simultaneous transfer on the same loop after Session succession', async () => {
  const { core, owner, previous, adopt, other } = await succession()
  const f = await open([{ ...progressLoop('loop'), ...previous }], { root: core.root, owner })
  const batch = await f.preview('pause')
  await adopt()
  const checking = Promise.withResolvers<void>(), finishCheck = Promise.withResolvers<void>()
  const committed = Promise.withResolvers<void>(), acknowledge = Promise.withResolvers<void>()
  const read = owner.readScope.bind(owner), save = f.store.save.bind(f.store)
  let reads = 0
  vi.spyOn(owner, 'readScope').mockImplementation(async (...args) => {
    const scope = await read(...args)
    if (++reads === 3) { checking.resolve(); await finishCheck.promise }
    return scope
  })
  vi.spyOn(f.store, 'save').mockImplementation(async (...args) => {
    await save(...args)
    // The previous Session can still appear to own the loop until this reply.
    if (args[2]) { committed.resolve(); await acknowledge.promise }
  })
  const move = () => f.manager.takeoverAutomation({
    sourceSessionId: 'successor', recipientSessionId: 'other', operationId: 'move'
  }, { assertCurrent: async () => {} })
  const applying = batch.apply()
  await checking.promise
  const transfer = move().catch((error: AgentMuxError) => error)
  try {
    await Promise.race([committed.promise, transfer])
    finishCheck.resolve()
    expect((await applying).items[0]?.status).toBe('confirmed')
  } finally { finishCheck.resolve(); acknowledge.resolve() }
  const result = await transfer
  expect.soft(await f.store.load()).toEqual(f.manager.list())
  expect(result).toMatchObject({ code: 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED' })
  expect(await move()).toMatchObject({ arrangementIds: ['loop'] })
  expect(await f.store.load()).toMatchObject([{ status: 'paused', targetAgentId: other.agentId, revision: 3 }])
  expect((await f.inspect('pause'))?.items[0]?.status).toBe('confirmed')
  expect(core.inner.kernel.input).not.toHaveBeenCalled()
})

it.each(['confirmed', 'unknown'])('keeps the pause if cancelled during resume and reversal is %s', async reversal => {
  const f = await open([arrangement('original')])
  await (await f.preview('pause')).apply()
  const paused = await f.store.load()
  const resume = await f.preview('resume', 'resume-schedule')
  const abort = new AbortController()
  let activating = false
  f.future.saveFutureIntent.mockClear().mockImplementationOnce(async (_loop, active) => { activating = active })
  if (reversal === 'unknown') f.future.saveFutureIntent.mockRejectedValueOnce(new Error('Lost reversal receipt'))
  const assertCurrent = async () => { if (activating) abort.abort() }
  await expect(resume.apply({ ...user, signal: abort.signal, assertCurrent })).rejects.toThrow()
  expect(abort.signal.aborted).toBe(true)
  expect(await f.store.load()).toEqual(paused)
  expect(f.future.saveFutureIntent.mock.calls.map(([, active]) => active)).toEqual([true, false])
  expect((await f.inspect('resume'))?.items[0]?.status).toBe('unknown')
  const retry = await f.preview('retry', 'resume-schedule')
  if (reversal === 'unknown') {
    expect(f.manager.list()).toMatchObject([{ status: 'paused', lastMutation: { operationId: 'resume-0', phase: 'prepared' } }])
    expect(retry.plan.items[0]).toMatchObject({ eligibility: 'unknown', reasonCode: 'unsettled' })
  } else {
    expect(f.manager.list()).toEqual(paused)
    expect((await retry.apply()).items[0]?.status).toBe('confirmed')
  }
  expect(f.deliver).not.toHaveBeenCalled()
})

it('rejects unrepresentable one-time delays before admitting direct or Mote work', async () => {
  const f = await open([])
  const target = { hostId: 'local', agentSessionId: 'worker', providerId: 'codex', workspacePath: f.root }
  const request = { afterMs: 8_640_000_000_000_000 - 99, prompt: 'No execution', operationId: 'too-late' }
  await expect(f.service.call('schedule.create', { ...request, target }, user)).rejects.toMatchObject({ code: 'SCHEDULE_NO_FUTURE_OCCURRENCE' })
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
  // An earlier creation may have lost its reply. A changed request is a
  // conflict, never a pre-write refusal that could unlock that original draft.
  await expect(f.service.call('schedule.create', { ...request, target }, user)).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  expect((await f.list()).rows.map(row => row.nextEligibleAt)).toEqual([due.schedule.nextCheckAt])
})
