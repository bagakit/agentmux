import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ContinuousProgressScheduler, observeAgent, type ContinuousProgressLoop, type ContinuousProgressObservation } from '@agentmux/core'
import { ContinuousProgressLoopManager, type FutureProgressInputOwner, type LoopObservationProvider } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { createGoalAutomationPause } from '../src/goal-automation-pause.js'
import { deliverContinuousProgress } from '../src/continuous-progress-delivery.js'

const target = { hostId: 'local', agentSessionId: 'selected-session', providerId: 'fixture-provider', workspacePath: 'fixture-workspace' }
const person = { principal: { kind: 'user' as const, id: 'original-person' } }
const input = { agentSessionId: target.agentSessionId, expectedRun: { runId: 'original-run' }, ownerInstanceId: 'original-owner', operationId: 'original-pause' }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close() })

function record(loopId: string, patch: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop {
  return { ...target, loopId, intervalMs: 60_000, prompt: `Original ${loopId}`, status: 'active', nextCheckAt: 60_100, ...patch }
}
function schedules(): ContinuousProgressLoop[] {
  let next = 0
  const scheduler = new ContinuousProgressScheduler({ now: () => 100, id: () => `schedule-${++next}` })
  return [1, 2].map(index => scheduler.createSchedule({ ...target, afterMs: 60_000, nextDue: 60_100, prompt: `Original schedule ${index}`, operationId: `create-schedule-${index}` }))
}
const busyObservation: LoopObservationProvider = async (loop, tickId, now) => {
  const semanticStatus = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
  return { session: { ...loop, run: input.expectedRun, semanticStatus }, tickId, now, inputByte: 0, inputOccupied: false,
    observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now) } as ContinuousProgressObservation
}
async function fixture(records: ContinuousProgressLoop[], options: { observe?: LoopObservationProvider; future?: FutureProgressInputOwner['saveFutureIntent']; tick?: ConstructorParameters<typeof ContinuousProgressLoopManager>[1] } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'amux-manual-automation-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const store = new ContinuousProgressLoopStore(join(directory, 'loops.json'))
  await store.save(records)
  const future = vi.fn(options.future ?? (async () => {})), tick = vi.fn(options.tick ?? (async () => 'skipped' as const))
  const manager = new ContinuousProgressLoopManager(store, tick, () => 100, options.observe ?? busyObservation, { saveFutureIntent: future })
  cleanup.push(() => manager.stop())
  await manager.start()
  const save = vi.spyOn(store, 'save'), cancel = vi.fn()
  const owner = createGoalAutomationPause({ ownerInstanceId: () => input.ownerInstanceId, progress: manager, cancel, client: {
    agentSession: () => ({ agentSessionId: target.agentSessionId, run: input.expectedRun }),
    readAgentSession: async () => ({ agentSessionId: target.agentSessionId, run: input.expectedRun })
  } as never })
  return { manager, store, save, future, tick, owner, cancel }
}

it('exact target lookup and cancellation never enumerate unrelated loop records, preserving index order after replacement', async () => {
  const early = record('early', { hostId: 'foreign' }), later = record('later')
  const f = await fixture([early, later, ...Array.from({ length: 200 }, (_, index) => record(`other-${index}`, { agentSessionId: `other-${index}` }))])
  const scheduler = (f.manager as unknown as { scheduler: ContinuousProgressScheduler }).scheduler
  scheduler.replace(early.loopId, { ...early, hostId: target.hostId })
  const schedule = scheduler.createSchedule({ ...target, afterMs: 60_000, nextDue: 60_100, prompt: 'New original schedule', operationId: 'new-schedule' })
  const created = scheduler.create({ ...target, agentSessionId: 'new-session', prompt: 'New original loop', intervalMs: 60_000 })
  const values = vi.spyOn((scheduler as unknown as { loops: Map<string, ContinuousProgressLoop> }).loops, 'values')
  expect(f.manager.list(target).map(loop => loop.loopId)).toEqual([early.loopId, later.loopId, schedule.loopId])
  expect(f.manager.list({ ...target, agentSessionId: 'missing' })).toEqual([])
  expect(f.manager.list({ ...target, providerId: 'foreign-provider' })).toEqual([])
  expect(f.manager.list({ ...target, agentSessionId: created.agentSessionId }).map(loop => loop.loopId)).toEqual([created.loopId])
  f.manager.cancelTarget(target)
  expect(values).not.toHaveBeenCalled()
  expect(f.save).not.toHaveBeenCalled()
  const complete = f.manager.list({ hostId: 'local' })
  expect(values).toHaveBeenCalledOnce() // Partial targets legitimately inspect the original full record owner.
  expect(complete).toHaveLength(204)
  const detached = f.manager.list(target); detached[0]!.prompt = 'Caller mutation'
  expect(f.manager.list(target)[0]!.prompt).toBe(early.prompt)
  values.mockRestore()
})

it('one input edge leaves ordinary continuation and saved arrangements in their original states', async () => {
  const savedSchedules = schedules(), foreign = record('foreign', { hostId: 'foreign' }), stopped = record('stopped', { status: 'stopped' })
  savedSchedules[1] = { ...savedSchedules[1]!, status: 'paused', pause: { reason: 'manual', pausedAt: 1, episodeId: 'original-explicit-pause' } }
  const records = [record('progress'), ...savedSchedules, foreign, stopped], f = await fixture(records)
  const result = await f.owner.pause(input, person)
  expect(result.receipt).toMatchObject({ status: 'confirmed', pausedLoopIds: [], disabledIntentIds: [], issues: [] })
  expect(f.save).not.toHaveBeenCalled()
  const persisted = await f.store.load()
  expect(persisted).toHaveLength(records.length)
  expect(persisted[0]?.status).toBe('active')
  expect(persisted.slice(1)).toEqual([...savedSchedules, foreign, stopped])
  expect(f.future).not.toHaveBeenCalled()
  expect(f.cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', hostId: 'local', agentSessionId: target.agentSessionId, run: input.expectedRun })
  expect(await f.owner.inspect(input, person)).toEqual(result)
  expect(await f.owner.pause(input, person)).toEqual(result)
  expect(f.save).not.toHaveBeenCalled(); expect(f.future).not.toHaveBeenCalled(); expect(f.tick).not.toHaveBeenCalled()
})

it('an input edge writes no schedule state and does not call the future intent owner', async () => {
  const originals = schedules()
  const f = await fixture(originals, { future: async () => { throw Error('Original intent save unavailable') } })
  const result = await f.owner.pause(input, person)
  expect(result.receipt).toMatchObject({ status: 'confirmed', pausedLoopIds: [], disabledIntentIds: [], issues: [] })
  expect(f.save).not.toHaveBeenCalled(); expect(f.future).not.toHaveBeenCalled()
  expect(await f.store.load()).toEqual(originals)
  expect(await f.owner.pause(input, person)).toEqual(result)
})

it('an input edge leaves a concurrently saved schedule and its future intent enabled', async () => {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  const f = await fixture([], { future: async () => { entered.resolve(); await released.promise } })
  const creating = f.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Original saved message', operationId: 'create-during-edit' })
  try {
    await entered.promise
    expect((await f.owner.pause(input, person)).receipt?.status).toBe('confirmed')
    released.resolve()
    const { schedule } = await creating
    expect(schedule).toMatchObject({ status: 'active', nextCheckAt: 60_100, creationOperationId: 'create-during-edit' })
    expect(f.future).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loopId: schedule.loopId }), true, undefined)
    expect(await f.store.load()).toEqual([schedule])
  } finally { released.resolve(); await creating.catch(() => {}) }
})

const dueSchedule = () => ({ ...schedules()[0]!, nextCheckAt: 100 })
const readySchedule: LoopObservationProvider = async (loop, tickId, now, signal) => {
  const base = await busyObservation(loop, tickId, now, signal)
  const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: now }
  return { ...base, session: { ...base.session, semanticStatus, futurePromptIntents: {
    [loop.futureIntentId!]: { operationId: loop.creationOperationId!, prompt: loop.prompt, message: { userContent: loop.prompt }, active: true }
  } }, observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now) }
}

it('yields the exact due check before dispatch and delivers the same occurrence on a later check', async () => {
  const schedule = dueSchedule(), entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  let first = true
  const f = await fixture([schedule], { observe: async (...args) => {
    if (first) { first = false; entered.resolve(); await released.promise }
    return readySchedule(...args)
  }, tick: async () => 'sent' })
  const firstCheck = f.manager.checkNow(schedule.loopId)
  try {
    await entered.promise
    expect((await f.owner.pause(input, person)).receipt?.status).toBe('confirmed')
    released.resolve()
    expect(await firstCheck).toEqual(schedule)
    expect(f.tick).not.toHaveBeenCalled()
    expect(await f.manager.checkNow(schedule.loopId)).toMatchObject({ lastOutcome: 'sent', lastOccurrenceAt: schedule.nextCheckAt, status: 'stopped' })
    expect(f.tick).toHaveBeenCalledOnce()
  } finally { released.resolve(); await firstCheck.catch(() => {}) }
})

it('yields a saved preparation during the production delivery preflight before calling Core', async () => {
  const schedule = dueSchedule(), entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  const submitPrompt = vi.fn(async () => {})
  const f = await fixture([schedule], { observe: readySchedule, tick: (...args) => deliverContinuousProgress({
    observeContinuousProgress: async (loop, op, now, signal) => {
      entered.resolve(); await released.promise
      return readySchedule(loop, op, now, signal!)
    }, submitPrompt,
  }, ...args) })
  const checking = f.manager.checkNow(schedule.loopId)
  try {
    await entered.promise
    expect((await f.store.load())[0]?.pendingCompletion).toBeDefined()
    expect((await f.owner.pause(input, person)).receipt?.status).toBe('confirmed')
    released.resolve()
    expect(await checking).toMatchObject({ status: 'active', nextCheckAt: schedule.nextCheckAt })
    expect((await f.store.load())[0]?.pendingCompletion).toBeUndefined()
    expect((await f.store.load())[0]?.lastInputRef).toBeUndefined()
    expect(submitPrompt).not.toHaveBeenCalled()
  } finally { released.resolve(); await checking.catch(() => {}) }
})

it.each(['schedule', 'progress'])('does not cancel due %s after its original input owner has started', async kind => {
  const loop = kind === 'schedule' ? dueSchedule() : record('progress', { nextCheckAt: 100 })
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  let originalSignal: AbortSignal | undefined
  const f = await fixture([loop], { observe: readySchedule, tick: async (_loop, _operation, _current, signal, onDispatch) => {
    onDispatch()
    originalSignal = signal
    entered.resolve(); await released.promise
    return 'sent'
  } })
  const checking = f.manager.checkNow(loop.loopId)
  try {
    await entered.promise
    const before = f.manager.list(target)[0]
    expect(before?.pendingCompletion).toBeTruthy()
    expect((await f.owner.pause(input, person)).receipt?.status).toBe('confirmed')
    expect(originalSignal?.aborted).toBe(false)
    expect(f.manager.list(target)[0]).toEqual(before)
    released.resolve()
    expect(await checking).toMatchObject({ lastOutcome: 'sent', status: kind === 'schedule' ? 'stopped' : 'active' })
  } finally { released.resolve(); await checking.catch(() => {}) }
})

it('an explicit schedule pause confirms the original operation after a failed save', async () => {
  const [schedule] = schedules(), ordinary = record('ordinary')
  const f = await fixture([schedule!, ordinary])
  const pause = { scheduleId: schedule!.loopId, operationId: 'pause-original-schedule', expectedRevision: schedule!.revision ?? 0 }
  f.save.mockRejectedValueOnce(Error('Original store unavailable'))

  await expect(f.manager.call('schedule.pause', pause, person)).rejects.toThrow('Original store unavailable')
  expect(await f.store.load()).toEqual([schedule, ordinary])
  expect(f.future).not.toHaveBeenCalled()

  const result = await f.manager.call('schedule.pause', pause, person)
  expect(result).toMatchObject({ diskDurability: 'confirmed', schedule: { status: 'paused', pause: { reason: 'manual' }, lastMutation: { operationId: pause.operationId, expectedRevision: pause.expectedRevision, phase: 'settled' } } })
  expect(await f.store.load()).toEqual([result.schedule, ordinary])
  expect(f.future).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loopId: schedule!.loopId }), false, person)
})

it('an input edge cannot invalidate an explicit resume saving the original loop', async () => {
  const saving = Promise.withResolvers<void>(), releaseSave = Promise.withResolvers<void>()
  const original = record('paused', { status: 'paused' }), f = await fixture([original])
  f.save.mockImplementationOnce(async loops => {
    saving.resolve(); await releaseSave.promise; await ContinuousProgressLoopStore.prototype.save.call(f.store, loops)
  })
  const resume = f.manager.callProgress('agent.progress.action', { target, loopId: original.loopId, action: 'resume', expectedLoop: original, operationId: 'explicit-resume' }, person)
  try {
    await saving.promise
    expect((await f.owner.pause(input, person)).receipt).toMatchObject({ status: 'confirmed', pausedLoopIds: [], deferredLoopIds: [] })
    expect(f.save).toHaveBeenCalledOnce()
    releaseSave.resolve()
    expect(await resume).toMatchObject({ loop: { status: 'active', lastOutcome: 'skipped', lastDecision: 'working' } })
    expect((await f.store.load())[0]?.status).toBe('active')
    expect(f.tick).not.toHaveBeenCalled()
  } finally { releaseSave.resolve(); await resume.catch(() => {}) }
})

it('a heartbeat only moves when its actual unclaimed check competes for input', async () => {
  const managedSource = { sourceId: 'mote-main:fixture', revision: 'role-1' }
  const heartbeat = schedules()[0]!, managed = { ...heartbeat, loopId: 'heartbeat', everyMs: 1_800_000, managedSource, nextCheckAt: 50 }
  delete (managed as Partial<ContinuousProgressLoop>).afterMs
  const f = await fixture([record('progress'), managed])
  const idle = await f.owner.pause({ ...input, operationId: 'no-competing-check' }, person)
  expect(idle.receipt).toMatchObject({ status: 'confirmed', deferredLoopIds: [] })
  expect(await f.store.load()).toEqual([record('progress'), managed])
  expect(f.save).not.toHaveBeenCalled()

  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  f.manager.setMaintenanceOwner({ maintain: async () => {}, qualify: async () => {
    entered.resolve(); await release.promise; return { action: 'continue' }
  } })
  const checking = f.manager.check(100, managed.loopId)
  try {
    await entered.promise
    const result = await f.owner.pause(input, person)
    expect(result.receipt).toMatchObject({ status: 'confirmed', pausedLoopIds: [], deferredLoopIds: ['heartbeat'], disabledIntentIds: [], issues: [] })
  } finally { release.resolve(); await checking }
  // The due occurrence now waits a full interval after the input (the fixture clock reads 100), saved durably.
  expect((await f.store.load()).find(loop => loop.loopId === 'heartbeat')).toMatchObject({ status: 'active', nextCheckAt: 100 + 1_800_000 })
  expect(f.future).not.toHaveBeenCalled()
  // A heartbeat already later than one interval keeps its own time.
  const later = await f.owner.pause({ ...input, operationId: 'second-pause' }, person)
  expect(later.receipt).toMatchObject({ deferredLoopIds: [] })
  expect((await f.store.load()).find(loop => loop.loopId === 'heartbeat')).toMatchObject({ status: 'active', nextCheckAt: 100 + 1_800_000 })
})
