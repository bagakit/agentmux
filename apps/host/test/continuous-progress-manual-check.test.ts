import { afterEach, expect, it, vi } from 'vitest'
import { readAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { AGENTMUX_AGENT_MESSAGING_ENTRY, agentPromptCondition, observeAgent, type AgentMuxRpcCallContext, type ContinuousProgressLoop, type ContinuousProgressObservation } from '@agentmux/core'
import { ContinuousProgressLoopManager, type GoalProgressOwner } from '../src/continuous-progress-loop-manager.js'

const person: AgentMuxRpcCallContext = { principal: { kind: 'user', id: 'original-person' } }
const cleanup: Array<() => Promise<void>> = []
const deferred = () => Promise.withResolvers<void>()
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0).reverse()) await dispose() })

function record(loopId: string, patch: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop {
  return { loopId, hostId: 'local', agentSessionId: loopId, providerId: 'fixture-provider', workspacePath: '/fixture/workspace',
    intervalMs: 60_000, prompt: `Original prompt for ${loopId}`, nextCheckAt: 60_100, status: 'active', ...patch }
}
function observation(loop: ContinuousProgressLoop, tickId: string, mode: 'done' | 'working' = 'done'): ContinuousProgressObservation {
  const status = { state: mode, source: 'native-hook' as const, observedAt: 1 }
  return { session: { ...loop, run: { runId: `original-run-${loop.loopId}` }, semanticStatus: status },
    observation: observeAgent({ process: 'running', status, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, 100),
    tickId, now: 100, inputByte: 0, inputOccupied: false }
}
async function fixture(records: ContinuousProgressLoop[], options: { goals?: GoalProgressOwner } = {}) {
  let saved = structuredClone(records)
  const store = { claimWriter: async () => {}, releaseWriter: async () => {}, flush: async () => [], load: async () => structuredClone(saved), save: vi.fn(async (next: readonly ContinuousProgressLoop[]) => { saved = [...new Map([...saved, ...structuredClone(next)].map(record => [record.loopId, record])).values()] }) }
  const observed: Array<{ loopId: string; tickId: string }> = []
  const submitted: Array<{ loop: ContinuousProgressLoop; operationId: string }> = []
  const modes = new Map<string, 'done' | 'working'>()
  const occupied = new Set<string>(), gates = new Map<string, { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }>()
  let outcome: 'sent' | 'unknown' = 'sent'
  const manager = new ContinuousProgressLoopManager(store as never, async (loop, operationId, isCurrent) => {
    expect(isCurrent()).toBe(true)
    expect(saved.find(value => value.loopId === loop.loopId)?.pendingCompletion?.operationId).toBe(operationId)
    submitted.push({ loop: structuredClone(loop), operationId }); return outcome
  }, () => 100, async (loop, tickId) => {
    observed.push({ loopId: loop.loopId, tickId })
    const gate = gates.get(loop.loopId)
    if (gate) { gates.delete(loop.loopId); gate.entered.resolve(); await gate.release.promise }
    return { ...observation(loop, tickId, modes.get(loop.loopId)), inputOccupied: occupied.has(loop.loopId) }
  }, undefined, options.goals)
  const releases: Array<() => void> = []
  cleanup.push(async () => { releases.forEach(release => release()); await manager.stop() })
  await manager.start()
  const exact = (id: string) => manager.list().find(loop => loop.loopId === id)!
  const request = (loopId: string, action: 'pause' | 'resume' | 'check' | 'stop', operationId: string) => {
    const expectedLoop = exact(loopId), { hostId, agentSessionId, providerId, workspacePath } = expectedLoop
    return { target: { hostId, agentSessionId, providerId, workspacePath }, loopId, action, operationId, expectedLoop }
  }
  return { manager, store, observed, submitted, modes, occupied, exact, request,
    saved: () => structuredClone(saved), outcome: (value: typeof outcome) => { outcome = value },
    action: (loopId: string, action: 'pause' | 'resume' | 'check' | 'stop', operationId: string, context = person) => manager.callProgress('agent.progress.action', request(loopId, action, operationId), context),
    hold: (loopId: string) => { const gate = { entered: deferred(), release: deferred() }; gates.set(loopId, gate); releases.push(() => gate.release.resolve()); return gate }
  }
}

it('returns the explicit action receipt while unrelated Mote maintenance remains pending', async () => {
  const f = await fixture([record('original')])
  const entered = deferred(), unrelated = deferred(), release = deferred()
  const maintain = vi.fn(async () => { unrelated.resolve(); await release.promise })
    .mockImplementationOnce(async () => { entered.resolve(); await release.promise })
  const detach = f.manager.setMaintenanceOwner({ maintain, qualify: async () => ({ action: 'continue' }) })
  const tick = f.manager.check(100)
  try {
    await entered.promise
    const action = f.action('original', 'check', 'explicit-check')
    await expect(Promise.race([action, unrelated.promise.then(() => 'unrelated maintenance')])).resolves.toMatchObject({ loop: { loopId: 'original' } })
    expect(maintain).toHaveBeenCalledTimes(1)
  } finally {
    release.resolve()
    await tick
    detach()
  }
})

it('skips copying an in-flight due schedule and still checks another target', async () => {
  const f = await fixture([
    record('held', { afterMs: 20, nextCheckAt: 100 }),
    record('another', { nextCheckAt: 200 }),
  ])
  const gate = f.hold('held')
  const checking = f.manager.check(100)
  await gate.entered.promise
  const copies = vi.spyOn(globalThis, 'structuredClone')
  try {
    for (let i = 0; i < 100; i++) await f.manager.check(101)
    const heldCopies = copies.mock.calls.filter(([value]) =>
      typeof value === 'object' && value !== null && 'loopId' in value && value.loopId === 'held')
    expect(heldCopies).toHaveLength(0)
    expect(f.observed.map(item => item.loopId)).toEqual(['held'])
    await f.manager.check(200)
    expect(f.observed.map(item => item.loopId)).toEqual(['held', 'another'])
  } finally {
    copies.mockRestore()
    gate.release.resolve()
    await checking
  }
})

it('keeps an active target ordered after cancelling a queued check', async () => {
  const target = { agentSessionId: 'original-shared' }
  const f = await fixture([
    record('first', { ...target, nextCheckAt: 100 }),
    record('middle', { ...target, nextCheckAt: 110 }),
    record('last', { ...target, nextCheckAt: 120 }),
    record('unrelated', { nextCheckAt: 120 }),
  ])
  const hold = f.hold('first')
  const first = f.manager.check(100, 'first')
  await hold.entered.promise
  const middle = f.manager.check(110, 'middle')
  let last: Promise<void> | undefined
  try {
    expect((await f.manager.stopLoop('middle')).status).toBe('stopped')
    await middle
    last = f.manager.check(120, 'last')
    await f.manager.check(120, 'unrelated')
    expect(f.observed.map(entry => entry.loopId)).toEqual(['first', 'unrelated'])
  } finally {
    hold.release.resolve()
    await Promise.all([first, middle, last])
  }
  expect(f.observed.map(entry => entry.loopId)).toEqual(['first', 'unrelated', 'last'])
  expect(f.submitted.every(entry => entry.loop.loopId !== 'middle')).toBe(true)
})

it.each([1, 100, 1000])('public list copies only the exact target with %i unrelated saved prompts', async count => {
  const original = record('selected'), target = { hostId: original.hostId, agentSessionId: original.agentSessionId,
    providerId: original.providerId, workspacePath: original.workspacePath }
  const sameTargetSchedule = record('same-target-schedule', { ...target, afterMs: 10 })
  const sameTargetGoal = record('same-target-goal', { ...target, taskSource: { kind: 'goal', goalId: 'original-goal', alignmentRevision: 1 } })
  const unrelated = Array.from({ length: count }, (_, index) => record(`unrelated-${index}`, {
    status: index % 2 ? 'paused' : 'stopped', prompt: 'Unrelated saved prompt. '.repeat(512)
  }))
  const f = await fixture([original, sameTargetSchedule, sameTargetGoal,
    record('other-host', { ...target, hostId: 'foreign' }),
    record('other-provider', { ...target, providerId: 'another-provider' }),
    record('other-workspace', { ...target, workspacePath: '/fixture/another-workspace' }), ...unrelated])
  f.store.save.mockClear()
  const copies = vi.spyOn(globalThis, 'structuredClone')
  const result = await f.manager.callProgress('agent.progress.list', { target }, person)
  expect(result.loops).toEqual([original, sameTargetGoal])
  expect(copies.mock.calls.map(([value]) => (value as ContinuousProgressLoop).loopId)).toEqual([
    original.loopId, sameTargetSchedule.loopId, sameTargetGoal.loopId
  ])
  copies.mockClear()
  expect((await f.manager.callProgress('agent.progress.list', { target: { ...target, agentSessionId: 'absent' } }, person)).loops).toEqual([])
  expect(copies).not.toHaveBeenCalled()
  expect(f.store.save).not.toHaveBeenCalled()
  expect(f.observed).toEqual([]); expect(f.submitted).toEqual([])
})

it('exact cancellation discovery copies only its original Host and Session, including an already paused loop', async () => {
  const local = record('local-loop', { agentSessionId: 'shared-session', status: 'paused' })
  const f = await fixture([local, record('foreign-loop', { hostId: 'foreign', agentSessionId: 'shared-session' }), record('unrelated')])
  f.store.save.mockClear()
  const copies = vi.spyOn(globalThis, 'structuredClone')
  f.manager.cancelTarget({ hostId: 'local', agentSessionId: 'shared-session' })
  expect(copies.mock.calls.map(([value]) => (value as ContinuousProgressLoop).loopId)).toEqual([local.loopId])
  expect(f.store.save).not.toHaveBeenCalled()
  expect(f.observed).toEqual([]); expect(f.submitted).toEqual([])
})

it('public resume checks the exact original loop immediately and reuses its operation without double submission', async () => {
  const f = await fixture([record('original', { status: 'paused' })])
  const input = f.request('original', 'resume', 'explicit-resume')
  const result = await f.manager.callProgress('agent.progress.action', input, person)
  expect(result.loop).toMatchObject({ status: 'active', lastOutcome: 'sent', lastTickAt: 100, prompt: input.expectedLoop.prompt })
  expect(f.submitted).toHaveLength(1)
  expect(f.submitted[0]!.loop.pendingCompletion).toMatchObject({ condition: { expectedRun: { runId: 'original-run-original' } }, prompt: input.expectedLoop.prompt })
  const trigger = readAmuxTriggerNote(f.submitted[0]!.loop.pendingCompletion!.agentMuxNote!)
  expect(trigger?.kind).toBe('automation')
  expect(trigger?.note).toContain(input.expectedLoop.loopId)
  expect(trigger?.note.split(AGENTMUX_AGENT_MESSAGING_ENTRY)).toHaveLength(2)
  expect(await f.manager.callProgress('agent.progress.action', input, person)).toEqual(result)
  const next = await f.action('original', 'check', 'explicit-check')
  expect(next.loop).toMatchObject({ lastOutcome: 'skipped', lastDecision: 'completion-consumed' })
  expect(f.submitted).toHaveLength(1)
})

it('resume reports a real busy check without forcing a prompt', async () => {
  const f = await fixture([record('original', { status: 'paused' })]); f.modes.set('original', 'working')
  expect((await f.action('original', 'resume', 'explicit-resume')).loop).toMatchObject({ status: 'active', lastOutcome: 'skipped', lastDecision: 'working', lastTickAt: 100 })
  expect(f.submitted).toEqual([])
})

it('unknown resumed delivery keeps its original operation and pauses without automatic replay', async () => {
  const f = await fixture([record('original', { status: 'paused' })]); f.outcome('unknown')
  const input = f.request('original', 'resume', 'explicit-resume')
  const result = await f.manager.callProgress('agent.progress.action', input, person)
  expect(result.loop).toMatchObject({ status: 'paused', lastOutcome: 'unknown', pendingCompletion: { operationId: f.submitted[0]!.operationId } })
  await f.manager.callProgress('agent.progress.action', input, person)
  await f.manager.check(100_000)
  expect(f.submitted).toHaveLength(1)
  expect(f.exact('original').pendingCompletion).toEqual(result.loop.pendingCompletion)
})

it('explicit resume saves the original loop and only its immediate check yields occupied input', async () => {
  const original = record('original', { status: 'paused' }), f = await fixture([original]); f.occupied.add('original')
  expect((await f.action('original', 'resume', 'explicit-resume')).loop).toMatchObject({ status: 'active', lastOutcome: 'skipped', lastDecision: 'user-input-changed' })
  expect(f.submitted).toEqual([])
  f.occupied.delete('original')
  await f.manager.check(f.exact('original').nextCheckAt)
  expect(f.exact('original')).toMatchObject({ status: 'active', lastOutcome: 'sent' })
  expect(f.submitted).toHaveLength(1)
})

it('concurrent public checks each evaluate their own exact target after an older timer check', async () => {
  const f = await fixture([record('old', { nextCheckAt: 0 }), record('a'), record('b')])
  const gate = f.hold('old'), old = f.manager.check(100, 'old'); await gate.entered.promise
  const a = f.action('a', 'check', 'explicit-a'), b = f.action('b', 'check', 'explicit-b')
  await vi.waitFor(() => expect(f.submitted.map(value => value.loop.loopId).sort()).toEqual(['a', 'b']), { interval: 1 })
  gate.release.resolve()
  const [, aResult, bResult] = await Promise.all([old, a, b])
  expect(aResult.loop).toMatchObject({ lastOutcome: 'sent', lastTickAt: 100 })
  expect(bResult.loop).toMatchObject({ lastOutcome: 'sent', lastTickAt: 100 })
  expect(f.submitted.map(value => value.loop.loopId).sort()).toEqual(['a', 'b', 'old'])
  expect(new Set(f.submitted.map(value => value.operationId)).size).toBe(3)
})

it.each(['check', 'resume'] as const)('preparing public %s yields the check without replacing the later lifecycle choice', async action => {
  const f = await fixture([record('original', { status: action === 'resume' ? 'paused' : 'active' })])
  const gate = f.hold('original')
  const pending = f.action('original', action, 'original-action').then(value => ({ value }), error => ({ error }))
  await gate.entered.promise
  f.manager.cancelTarget({ hostId: 'local', agentSessionId: 'original' })
  await f.manager.pause('original', 'Newer explicit input')
  await f.manager.resume('original')
  gate.release.resolve()
  expect(await pending).toMatchObject({ value: { loop: { status: 'active', lastOutcome: 'skipped' } } })
  expect(f.exact('original')).toMatchObject({ status: 'active' })
  expect(f.submitted.map(value => value.loop.loopId)).toEqual([])
})

it('a failed unrelated claim does not reject an explicit check of another healthy target', async () => {
  const f = await fixture([record('old', { nextCheckAt: 0 }), record('original')])
  const entered = deferred(), release = deferred()
  f.store.save.mockImplementationOnce(async () => { entered.resolve(); await release.promise; throw new Error('Original unrelated claim unavailable') })
  const old = f.manager.check(100, 'old').then(() => null, error => error)
  await entered.promise
  const checking = deferred(), originalCheck = f.manager.checkNow.bind(f.manager)
  vi.spyOn(f.manager, 'checkNow').mockImplementation((loopId, assertCurrent) => { const result = originalCheck(loopId, assertCurrent); checking.resolve(); return result })
  const next = f.action('original', 'check', 'explicit-check')
  await checking.promise
  release.resolve()
  expect(await old).toMatchObject({ message: 'Original unrelated claim unavailable' })
  expect((await next).loop).toMatchObject({ lastOutcome: 'sent', lastTickAt: 100 })
  expect(f.exact('old')).toMatchObject({ status: 'paused', lastDecision: expect.stringContaining('Original unrelated claim unavailable') })
  expect(f.submitted.map(value => value.loop.loopId)).toEqual(['original'])
})

it('paused check stays explicit and shared resume does not change Goal or schedule cadence', async () => {
  const f = await fixture([record('original', { status: 'paused' }), record('schedule', { status: 'paused', afterMs: 10, nextCheckAt: 500 })])
  await expect(f.manager.checkNow('original')).rejects.toThrow('Resume this loop before checking it.')
  expect(f.observed).toEqual([])
  expect(await f.manager.resume('original')).toMatchObject({ status: 'active', nextCheckAt: 60_100 })
  expect(await f.manager.resume('schedule')).toMatchObject({ status: 'active', nextCheckAt: 500 })
  expect(f.observed).toEqual([]); expect(f.submitted).toEqual([])
})

it('keeps workflow guidance on the automation note when the Goal has a continuation', async () => {
  const loop = record('goal', { revision: 1, taskSource: { kind: 'goal', goalId: 'goal', alignmentRevision: 1 } })
  loop.initialDelivery = { operationId: 'original-start', prompt: loop.prompt,
    condition: agentPromptCondition(observation(loop, 'initial').session), state: 'confirmed', startedAt: 0 }
  const guidance = 'Use the saved workflow budget for this occurrence.'
  const goals: GoalProgressOwner = {
    inspectInitial: async () => 'confirmed', workflowGuidance: async () => guidance,
    read: async () => ({ id: 'goal', title: 'Original goal', description: 'Original scope', status: 'in_progress',
      sessionIds: ['goal'], assigneeSessionIds: ['goal'], supervisorSessionId: 'goal',
      alignment: { revision: 1, confirmedAt: 1, criteria: [], boundaries: [{ id: 'proof', is: 'Keep the original', isNot: 'Replace it' }] } })
  }
  const f = await fixture([loop], { goals })
  await f.manager.goalAction('goal', 'goal', 'check', 1, 'goal-check', person)
  expect(f.submitted).toHaveLength(1)
  const pending = f.submitted[0]!.loop.pendingCompletion!
  expect(pending.prompt).toContain('Keep the original')
  expect(pending.prompt).not.toContain(guidance)
  const trigger = readAmuxTriggerNote(pending.agentMuxNote!)
  expect(trigger?.kind).toBe('automation')
  expect(trigger?.note).toContain(guidance)
  expect(trigger?.note).toContain(AGENTMUX_AGENT_MESSAGING_ENTRY)
})

it('a preparing Goal check retains its original activation fence and Goal resume keeps its interval', async () => {
  const goalLoop = record('goal', { revision: 1, taskSource: { kind: 'goal', goalId: 'goal', alignmentRevision: 1 } })
  goalLoop.initialDelivery = { operationId: 'original-start', prompt: goalLoop.prompt, condition: agentPromptCondition(observation(goalLoop, 'initial').session), state: 'confirmed', startedAt: 0 }
  const goals: GoalProgressOwner = { inspectInitial: async () => 'confirmed', read: async () => ({ id: 'goal', title: 'Original goal', description: 'Original scope', status: 'in_progress', sessionIds: ['goal'], assigneeSessionIds: ['goal'], supervisorSessionId: 'goal', alignment: { revision: 1, confirmedAt: 1, criteria: [] } }) }
  const f = await fixture([record('old', { nextCheckAt: 0 }), goalLoop], { goals })
  await f.manager.pause('goal')
  const resumed = await f.manager.goalAction('goal', 'goal', 'resume', 1, 'goal-resume', person)
  expect(resumed).toMatchObject({ status: 'active', nextCheckAt: 60_100, revision: 2 }); expect(f.submitted).toEqual([])
  const gate = f.hold('goal')
  const pending = f.manager.goalAction('goal', 'goal', 'check', 2, 'goal-check', person).then(value => ({ value }), error => ({ error }))
  await gate.entered.promise
  f.manager.cancelTarget({ hostId: 'local', agentSessionId: 'goal' })
  await f.manager.pause('goal'); await f.manager.resume('goal')
  gate.release.resolve()
  expect(await pending).toMatchObject({ error: { code: 'CONTROL_REQUEST_CONFLICT' } })
  expect(f.exact('goal').lastTickId).toBeUndefined()
  expect(f.submitted.map(value => value.loop.loopId)).toEqual([])
})
