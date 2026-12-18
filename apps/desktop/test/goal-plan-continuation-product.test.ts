import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { observeAgent, parseGoalContinuationLoop, type ContinuousProgressLoop } from '@agentmux/core'
import { GOAL_IDLE_GRACE_MS, observeGoalExecution, type GoalResponsibilityObservation } from '@agentmux/core/goal-responsibility'
import { demandExecutionReferences, demandResponsibilityScope } from '@agentmux/demand/responsibility'
import type { DemandDelegationIntent } from '@agentmux/demand/delegations'
import type { GoalPlanNodeInput } from '@agentmux/demand/goal-plan'
import { goalTickets } from '../../../packages/demand/test/helpers/goal-tickets.js'
import { ContinuousProgressLoopManager } from '../../host/src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../../host/src/continuous-progress-loop-store.js'
import { deliverContinuousProgress } from '../../host/src/continuous-progress-delivery.js'
import { createGoalRuntime } from '../../host/src/goal-runtime.js'
import { injectedContextCore } from './helpers/injected-context-core.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const supervisor = { kind: 'agent' as const, id: 'supervisor' }
const criteria = [{ id: 'accepted', text: 'The original criterion' }]
const node = (id: string, patch: Partial<GoalPlanNodeInput> = {}): GoalPlanNodeInput => ({ id, title: id, outcome: `Read the original body of ${id}`, check: `check ${id}`,
  criterionIds: ['accepted'], dependsOn: [], executor: { hostId: 'worker-host', agentSessionId: 'worker' }, ...patch })
const task = (nodeId: string): DemandDelegationIntent => ({ operationId: `delegate-${nodeId}`, sourceMessageId: `source-${nodeId}`, threadId: `thread-${nodeId}`,
  hostId: 'local', workerHostId: 'worker-host', ownerAgentSessionId: 'supervisor', ownerRunId: 'original-run', workerAgentSessionId: 'worker', workerRunId: 'worker-run',
  text: `Original task body ${nodeId}`, alignmentRevision: 1, criterionIds: ['accepted'], planNodeId: nodeId })

async function startWithManualTicks(manager: ContinuousProgressLoopManager) {
  vi.spyOn(manager.automation, 'wake').mockImplementation(() => {})
  cleanup.push(() => manager.stop())
  await manager.start()
}

async function fixture(route = 'local') {
  const root = await mkdtemp(join(tmpdir(), 'amux-plan-continuation-'))
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  let observation: GoalResponsibilityObservation | undefined
  let now = Date.now(), beforeObserve: (() => Promise<void>) | undefined
  const native = await injectedContextCore(root, { kind: 'agent', agentSessionId: 'supervisor', providerId: 'codex', executorId: 'fixture', hostId: 'local', workspacePath: root,
    run: { runId: 'original-run' }, retiredRuns: [], hookBindingId: 'binding', hookToken: 'token', createdAt: now - 1000, updatedAt: now - 1000,
    semanticStatus: { state: 'done', source: 'native-hook', observedAt: now - 1000 },
    terminalPromptReadiness: { source: 'native-stop', id: 'original-completion', run: { runId: 'original-run' }, observedAt: now - 1000, outputCursorBytes: 0, readyThroughByte: 0 } })
  cleanup.push(native.dispose)
  vi.spyOn((native.core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  const runtime = createGoalRuntime({ clients: () => [{ hostId: route, client: native.core }], inputOccupied: async () => false,
    checkIn: async () => ({ known: false, reason: 'This original Goal is not a check-in schedule.' }) })
  const tickets = goalTickets(join(root, 'goals')), goals = tickets.store
  await seedStoredDemand(goals, { id: 'goal', title: 'Original Goal', status: 'in_progress', sessionIds: ['supervisor', 'worker', 'reviewer'], assigneeSessionIds: ['supervisor', 'worker', 'reviewer'], supervisorSessionId: 'supervisor' })
  await goals.proposeAlignment('goal', { summary: 'Original scope', criteria, openQuestions: [] }); await goals.confirmAlignment('goal', 1)
  const loops = new ContinuousProgressLoopStore(join(root, 'loops.json'))
  const loop: ContinuousProgressLoop = { loopId: 'original-loop', creationOperationId: 'original-start', revision: 1, hostId: route, agentSessionId: 'supervisor', providerId: 'codex', workspacePath: root,
    intervalMs: 60_000, nextCheckAt: now, status: 'active', prompt: 'Original no-plan continuation body\r\n ', taskSource: { kind: 'goal', goalId: 'goal', alignmentRevision: 1 },
    initialDelivery: { operationId: 'original-start', startedAt: now - 1000, state: 'confirmed', prompt: 'Original first input', condition: { expectedRun: { runId: 'original-run' }, afterSubmissionId: null } } }
  await loops.save([loop])
  const read = vi.fn((id: string) => goals.get(id)), originalSubmit = runtime.submitPrompt, submitted = vi.spyOn(runtime, 'submitPrompt')
  const manager = new ContinuousProgressLoopManager(loops, (...args) => deliverContinuousProgress(runtime, ...args), () => now,
    async (saved, tickId, at, signal) => { const action = beforeObserve; beforeObserve = undefined; await action?.(); return runtime.observeContinuousProgress(saved, tickId, at, signal) },
    undefined, { read, responsibility: () => observation, inspectInitial: async () => 'confirmed',
      subscribe: listener => goals.subscribe((snapshot, _ids, changes) => listener(changes, snapshot.revision, snapshot.demands)) })
  await startWithManualTicks(manager)
  const revise = async (nodes: GoalPlanNodeInput[]) => { const original = await goals.get('goal'); return tickets.revise('goal', { operationId: `plan-${(original!.plan?.revision ?? 0) + 1}`, expectedRevision: original!.plan?.revision ?? 0, alignmentRevision: 1, nodes }, supervisor) }
  const report = async (id: string, verdict?: 'pass' | 'changes', outcome: 'met' | 'unknown' = 'met') => {
    const original = task(id)
    const submitted = await tickets.submit('goal', original.operationId, { operationId: `report-${id}`, replyMessageId: `reply-${id}`, authorAgentSessionId: 'worker',
      grounding: { alignmentRevision: 1, summary: `Delivered ${id}`, checks: [{ criterionId: 'accepted', outcome, evidence: [`logs/${id}.log`], note: '' }] } }, 'worker')
    const deliveryHash = submitted.demand.delegations?.find(entry => entry.operationId === original.operationId)?.report?.delivery?.hash
    if (verdict) await tickets.review('goal', { operationId: `review-${id}`, nodeId: id, delegationOperationId: original.operationId, verdict, ...(deliveryHash ? { deliveryHash } : {}),
      check: { command: `check ${id}`, result: 'Actual result', evidence: [`checks/${id}.log`] }, note: verdict === 'changes' ? 'Return this change on the original thread.' : '' }, { kind: 'agent', id: 'reviewer' })
    return deliveryHash
  }
  const delegate = async (id: string, linked = true) => { const original = { ...task(id), planNodeId: tickets.id(id) }; await goals.prepareDelegation('goal', original, 'supervisor'); if (linked) await goals.linkDelegation('goal', original.operationId, original.sourceMessageId, 'supervisor') }
  return { native, runtime, goals, loops, manager, read, submitted,
    observeExecution: (value: GoalResponsibilityObservation) => { observation = value; manager.reconsiderGoalWait('goal') }, originalSubmit, loop, revise, delegate, report, ticketId: tickets.id, observeAfter: (action: () => Promise<void>) => { beforeObserve = action }, advance: () => { now += 60_000 } }
}
function handoff(prompt: string) {
  const payload = prompt.split('\n').find(line => line.startsWith('{"schema":"agentmux.goal-'))
  expect(payload, 'input includes the frozen Goal handoff').toBeDefined()
  return JSON.parse(payload!)
}

it.each(['local', 'remote-route'])('keeps the original %s service route and manager identity on a Goal continuation', async route => {
  const f = await fixture(route)
  await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  const [target, prompt, operationId, , , , , note] = f.submitted.mock.calls[0]!
  expect(target).toMatchObject({ hostId: route, agentSessionId: 'supervisor', run: { runId: 'original-run' } })
  expect(prompt).toContain('Goal: amux://goal/goal')
  expect(prompt).toContain('Confirmed proposal: 1')
  expect(note).toBeDefined()
  expect(note).toContain('Goal role: manager')
  expect(note).toContain('"kind":"goal-native-continuation"')
  expect(note).toContain('"operationId":' + JSON.stringify(operationId))
  const claim = await f.native.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: 'supervisor',
    expectedRun: { runId: 'original-run' }, submissionId: operationId })
  expect(claim?.admission).toMatchObject({ acknowledged: true, intent: { message: { systemContext: note, userContent: prompt } } })
  expect(f.native.writes.length).toBeGreaterThan(0)
  expect(f.native.start).not.toHaveBeenCalled()
  expect(f.native.stop).not.toHaveBeenCalled()
})

it('a real planned tick reaches Core as a manager with every open node and its original thread', async () => {
  const f = await fixture(), ready = Array.from({ length: 40 }, (_, i) => node(`ready-${i}`))
  await f.revise([...ready, node('working'), node('review'), node('changes'), node('unknown'), node('done'), node('waiting', { dependsOn: ['working'] }), node('cancelled', { cancelled: true })])
  for (const id of ['working', 'review', 'changes', 'done']) await f.delegate(id)
  await f.delegate('unknown', false); const deliveryHash = await f.report('review'); await f.report('changes', 'changes'); await f.report('done', 'pass')
  await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ lastOutcome: 'sent', lastCompletionId: expect.any(String) })
  expect(f.read).toHaveBeenCalledWith('goal'); expect(f.read.mock.calls.every(([id]) => id === 'goal')).toBe(true); expect(f.submitted).toHaveBeenCalledOnce()
  const [target, prompt, operationId, , , , , guidance] = f.submitted.mock.calls[0]!
  expect(target).toMatchObject({ agentSessionId: 'supervisor', run: { runId: 'original-run' } })
  expect(guidance).toContain('Goal role: manager'); expect(guidance).toContain('"operationId":' + JSON.stringify(operationId))
  expect(prompt).toContain('Reconcile existing work in amux goal --skill')
  expect(prompt).toContain('Advance independent ready Tickets while a blocker is being resolved')
  expect(prompt).not.toContain('Read the original body of')
  const frozen = handoff(prompt)
  expect(frozen).toMatchObject({ schema: 'agentmux.goal-plan-continuation.v1', goalId: 'goal', alignmentRevision: 1, planRevision: 1 })
  expect(frozen.nodes.map((item: { id: string; state: string }) => [item.id, item.state])).toEqual([...ready.map(item => [f.ticketId(item.id), 'ready']), ...['working', 'review', 'changes', 'unknown'].map(id => [f.ticketId(id), id])])
  expect(frozen.nodes.at(-1)).toEqual({ id: f.ticketId('unknown'), state: 'unknown', executor: { hostId: 'worker-host', agentSessionId: 'worker' }, unknown: ['dispatch-link'],
    next: { kind: 'reconcile', reasons: ['dispatch-link'] },
    attempt: { delegationOperationId: 'delegate-unknown', sourceMessageId: 'source-unknown', threadId: 'thread-unknown', workerHostId: 'worker-host', workerAgentSessionId: 'worker' } })
  expect(deliveryHash).toMatch(/^[a-f0-9]{64}$/u)
  expect(frozen.nodes.find((node: { id: string }) => node.id === f.ticketId('review'))?.next,
    'an uncollected report names its exact reply and delivery').toEqual({ kind: 'collect', delegationOperationId: 'delegate-review', replyMessageId: 'reply-review', deliveryHash })
  expect(frozen.first, 'delivery takes precedence over opening another branch').toEqual({ id: f.ticketId('review'), kind: 'collect' })
  expect(frozen.nodes.find((item: { id: string }) => item.id === f.ticketId('changes'))?.next).toEqual({ kind: 'rework' })
  expect(frozen.nodes.find((item: { id: string }) => item.id === f.ticketId('working'))?.next).toEqual({ kind: 'observe' })
  expect(frozen.nodes[0]?.next).toEqual({ kind: 'dispatch', executor: ready[0]!.executor, predecessors: [] })
  const original = await f.native.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: 'supervisor', expectedRun: { runId: 'original-run' }, submissionId: operationId })
  expect(original?.admission).toMatchObject({ acknowledged: true, intent: { message: { userContent: prompt, systemContext: guidance } } })
  expect(f.native.writes.length).toBeGreaterThan(0); expect(f.native.start).not.toHaveBeenCalled(); expect(f.native.stop).not.toHaveBeenCalled()
})

it('a collected delivery goes to independent review before new assignments', async () => {
  const f = await fixture()
  await f.revise([node('unassigned', { executor: null }), node('reported')])
  await f.delegate('reported')
  const deliveryHash = await f.report('reported')
  await f.goals.collectDelegationReport('goal', 'delegate-reported', { operationId: 'collect', replyMessageId: 'reply-reported' }, supervisor)
  await f.manager.check()
  const frozen = handoff(f.submitted.mock.calls[0]![1])
  expect(frozen.first).toEqual({ id: f.ticketId('reported'), kind: 'review' })
  expect(frozen.nodes[0].next).toEqual({ kind: 'assign' })
  expect(frozen.nodes[1].next).toEqual({ kind: 'review', deliveryHash, delegationOperationId: 'delegate-reported' })
})

it('new authorization freezes the original plan together with the first request and never replaces it on retry', async () => {
  const f = await fixture()
  await f.manager.stop()
  await f.revise([node('unassigned', { executor: null })])
  const store = new ContinuousProgressLoopStore(join(f.loop.workspacePath, 'new-loops.json'))
  const owner = new ContinuousProgressLoopManager(store, async () => 'sent', Date.now,
    (loop, tick, now, signal) => f.runtime.observeContinuousProgress(loop, tick, now, signal), undefined,
    { read: f.read, inspectInitial: async () => 'confirmed' })
  cleanup.push(() => owner.stop())
  const request = { hostId: 'local', agentSessionId: 'supervisor', providerId: 'codex', workspacePath: f.loop.workspacePath,
    goalId: 'goal', alignmentRevision: 1, prompt: 'Original Goal', intervalMs: 60_000, operationId: 'explicit-start', goalInstruction: 'My exact instruction' }
  const prepared = await owner.prepareGoal(request)
  const prompt = prepared.initialDelivery!.prompt
  expect(prompt).toContain('Original Goal')
  expect(prompt).toContain(request.goalInstruction)
  expect(handoff(prompt).first, 'first input carries an actionable original Ticket').toEqual({ id: f.ticketId('unassigned'), kind: 'assign' })
  await f.revise([node('unassigned', { executor: null }), node('additional')])
  expect((await owner.prepareGoal(request)).initialDelivery).toEqual(prepared.initialDelivery)
})

it.each([false, true])('one evidence check survives restart and receipt recovery without repeated input (lost ACK %s)', async lost => {
  const f = await fixture()
  await f.revise([node('missing'), node('other')])
  await f.delegate('missing'); await f.delegate('other'); await f.report('other', 'pass')
  await f.report('missing', 'pass', 'unknown')
  if (lost) f.submitted.mockImplementationOnce(async (...args) => { await f.originalSubmit(...args); throw new Error('Lost evidence ACK') })
  await f.manager.check()
  expect(f.submitted, 'a signed delivery with missing evidence gets one check').toHaveBeenCalledOnce()
  const check = handoff(f.submitted.mock.calls[0]![1])
  expect(check).toMatchObject({ schema: 'agentmux.goal-result-check.v1', goalId: 'goal', criterionIds: ['accepted'], planRevision: 1 })
  expect(check.basis).toMatch(/^[0-9a-f]{64}$/u)
  const [saved] = await f.loops.load()
  if (lost) {
    expect(saved?.pendingCompletion?.goalResultCheck).toBe(check.basis)
    expect(saved?.lastGoalResultCheck).toBeUndefined()
  } else expect(saved?.lastGoalResultCheck).toBe(check.basis)
  expect(() => parseGoalContinuationLoop({ ...saved, lastGoalResultCheck: 123 })).toThrow()
  await f.manager.stop()
  await f.revise([node('other'), node('missing')])
  await f.goals.update('goal', { title: 'Renamed without changing the work' })
  const writes = f.native.writes.length
  let now = Date.now() + 120_000
  const second = new ContinuousProgressLoopManager(f.loops, (...args) => deliverContinuousProgress(f.runtime, ...args), () => now,
    (loop, tick, at, signal) => f.runtime.observeContinuousProgress(loop, tick, at, signal), undefined,
    { read: f.read, inspectInitial: async () => 'confirmed' })
  await startWithManualTicks(second)
  await second.check(); now += 120_000; await second.check()
  expect(second.list()[0], 'same deliveries stay parked after restart').toMatchObject({
    lastGoalResultCheck: check.basis, status: 'paused', pause: { reason: 'goal-wait' } })
  expect(f.native.writes).toHaveLength(writes)
  expect(f.submitted).toHaveBeenCalledOnce()
  expect((await f.goals.get('goal'))!.grounding?.acceptedAt).toBeFalsy()
})

it('one new tick freezes the same Goal snapshot that decided to continue', async () => {
  const f = await fixture(); await f.revise([node('original-ready')])
  f.observeAfter(async () => { await f.revise([node('original-ready', { cancelled: true }), node('newer-ready')]) })
  await f.manager.check()
  expect(f.read).toHaveBeenCalledWith('goal'); expect(f.read.mock.calls.every(([id]) => id === 'goal')).toBe(true); expect(f.submitted).toHaveBeenCalledOnce()
  expect(handoff(f.submitted.mock.calls[0]![1])).toMatchObject({ planRevision: 1, nodes: [{ id: f.ticketId('original-ready'), state: 'ready' }] })
  expect((await f.goals.get('goal'))!.plan!.revision).toBe(2)
})

it('unknown delivery reconciles the frozen original manager input after the plan changes and a Host restart', async () => {
  const f = await fixture(); await f.revise([node('original-ready')])
  f.submitted.mockImplementationOnce(async (...args) => { await f.originalSubmit(...args); throw new Error('The saved Core ACK was lost') })
  await f.manager.check()
  const pending = f.manager.list()[0]!.pendingCompletion!
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', lastOutcome: 'unknown', lastDecision: 'The saved Core ACK was lost' })
  expect(f.native.writes.length).toBeGreaterThan(0)
  expect(pending.prompt).toContain(f.ticketId('original-ready')); expect(pending.agentMuxNote).toContain('Goal role: manager')
  await f.revise([node('original-ready', { cancelled: true }), node('newer-ready')]); await f.manager.stop()
  let now = Date.now() + 120_000
  const inspect = vi.spyOn(f.runtime, 'inspectGoalAttention')
  const second = new ContinuousProgressLoopManager(f.loops, (...args) => deliverContinuousProgress(f.runtime, ...args), () => now,
    (loop, tickId, at, signal) => f.runtime.observeContinuousProgress(loop, tickId, at, signal), undefined, { read: id => f.goals.get(id), inspectInitial: async () => 'confirmed' })
  // The same original Runtime owner remains; only the Host scheduler is restarted.
  await startWithManualTicks(second); await second.goalAction('goal', 'original-loop', 'resume', 1, 'explicit-resume')
  const writes = f.native.writes.length; now += 60_000; await second.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', supervisorAgentSessionId: 'supervisor', supervisorRunId: 'original-run', operationId: pending.operationId })
  expect(f.native.writes).toHaveLength(writes)
  expect(second.list()[0]).toMatchObject({ status: 'active', lastOutcome: 'sent' })
})

it('a Goal without a plan keeps its exact original prompt and Supervisor guidance through Core', async () => {
  const f = await fixture(); await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce(); expect(f.submitted.mock.calls[0]![1].split('</amux:goal>\n\n').at(-1)).toBe(f.loop.prompt)
  expect(f.submitted.mock.calls[0]![7]).toContain('Goal role: manager')
})

it('a plan whose live nodes passed review pauses without another Core input or human acceptance', async () => {
  const f = await fixture(); await f.revise([node('done'), node('cancelled', { cancelled: true })]); await f.delegate('done'); await f.report('done', 'pass')
  await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', lastDecision: expect.stringContaining('Check their coverage against the full Goal') })
  expect(f.submitted).not.toHaveBeenCalled()
  await f.goals.proposeGrounding('goal', { alignmentRevision: 1, summary: 'Independent inspection of the whole Goal',
    checks: [{ criterionId: 'accepted', outcome: 'met', evidence: ['whole-goal.log'], note: 'Verified independently' }] })
  f.advance(); await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', lastDecision: expect.stringContaining('Waiting for a person to accept') })
  expect(f.submitted).not.toHaveBeenCalled(); expect((await f.goals.get('goal'))!.grounding?.acceptedAt).toBeNull()
})

it('the actual Supervisor loop stays active while an independent delegation remains open', async () => {
  const f = await fixture(); await f.revise([node('done')]); await f.delegate('done')
  const { planNodeId: _node, ...independent } = task('independent')
  await f.goals.prepareDelegation('goal', independent, 'supervisor')
  await f.goals.linkDelegation('goal', independent.operationId, independent.sourceMessageId, 'supervisor')
  await f.report('done', 'pass')
  expect(f.manager.list()[0]?.status).toBe('active')
  await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
})

it('the authoritative Supervisor change pauses new planned manager input while keeping the original loop and healthy Agent', async () => {
  const f = await fixture(); await f.revise([node('ready')])
  const original = f.manager.list()[0]!, session = f.native.core.agentSession('supervisor')
  await f.goals.update('goal', { supervisorSessionId: 'reviewer' })
  expect(f.manager.list()[0]).toMatchObject({ loopId: original.loopId, agentSessionId: 'supervisor', status: 'paused', lastDecision: expect.stringContaining('current Supervisor') })
  await f.manager.check(); expect(f.submitted).not.toHaveBeenCalled()
  expect(f.native.core.agentSession('supervisor').run).toEqual(session.run)
  await expect(f.manager.resume(original.loopId)).rejects.toThrow('current Supervisor')
  // An explicit restoration of the same role permits normal current-Supervisor management again.
  await f.goals.update('goal', { supervisorSessionId: 'supervisor' }); await f.manager.resume(original.loopId); f.advance(); await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce(); expect(f.submitted.mock.calls[0]![7]).toContain('Goal role: manager')
  expect(f.submitted.mock.calls[0]![0].agentSessionId).toBe('supervisor')
})

it('a cold old loop checks the current plan Supervisor before creating a new tick claim', async () => {
  const f = await fixture(); await f.revise([node('ready')]); await f.manager.stop()
  await f.goals.update('goal', { supervisorSessionId: 'reviewer' })
  expect((await f.loops.load())[0]).toMatchObject({ loopId: f.loop.loopId, status: 'active' })
  const second = new ContinuousProgressLoopManager(f.loops, (...args) => deliverContinuousProgress(f.runtime, ...args), () => Date.now() + 120_000,
    (loop, tick, now, signal) => f.runtime.observeContinuousProgress(loop, tick, now, signal), undefined, { read: id => f.goals.get(id), inspectInitial: async () => 'confirmed' })
  await startWithManualTicks(second); await second.check()
  expect(second.list()[0], 'role removal pauses the original loop').toMatchObject({ loopId: 'original-loop', status: 'paused', lastDecision: expect.stringContaining('current Supervisor') })
  expect(second.list()[0]!.pendingCompletion).toBeUndefined(); expect(f.submitted).not.toHaveBeenCalled()
})

it('a confirmed role removal between source observation and delivery cancels only new management input', async () => {
  const f = await fixture(); await f.revise([node('ready')])
  f.observeAfter(() => f.goals.update('goal', { supervisorSessionId: null }).then(() => undefined))
  await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ loopId: 'original-loop', status: 'paused', lastDecision: expect.stringContaining('current Supervisor') })
  expect(f.submitted).not.toHaveBeenCalled(); expect(f.native.core.agentSession('supervisor').run.runId).toBe('original-run')
})

it('unreadable Goal facts defer a new planned tick and retain ordinary manual input', async () => {
  const f = await fixture(); await f.revise([node('ready')])
  f.read.mockRejectedValueOnce(new Error('Original Goal owner is temporarily unavailable'))
  await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ loopId: 'original-loop', status: 'active', lastDecision: expect.stringContaining('temporarily unavailable') })
  expect(f.submitted).not.toHaveBeenCalled()
  await f.originalSubmit({ kind: 'agent', hostId: 'local', agentSessionId: 'supervisor', run: { runId: 'original-run' } }, 'Original manual input remains available', 'original-manual-input',
    { expectedRun: { runId: 'original-run' }, afterSubmissionId: null }, undefined, undefined, true)
  expect(f.native.writes.length).toBeGreaterThan(0)
})

it('an unplanned Goal pauses future input when its current Supervisor changes', async () => {
  const f = await fixture(); await f.goals.update('goal', { supervisorSessionId: 'reviewer' }); await f.manager.check()
  expect(f.submitted).not.toHaveBeenCalled()
  expect(f.manager.list()[0]).toMatchObject({ loopId: f.loop.loopId, status: 'paused', lastDecision: expect.stringContaining('current Supervisor') })
  await expect(f.manager.goalAction('goal', f.loop.loopId, 'check', 1, 'old-supervisor-check')).rejects.toThrow('current Supervisor')
})

it('a changed Supervisor still reconciles the exact frozen unknown claim without a new input', async () => {
  const f = await fixture(); await f.revise([node('ready')])
  f.submitted.mockImplementationOnce(async (...args) => { await f.originalSubmit(...args); throw new Error('Original manager ACK lost') })
  await f.manager.check()
  const before = f.manager.list()[0]!, pending = before.pendingCompletion!, writes = [...f.native.writes]
  const inspect = vi.spyOn(f.runtime, 'inspectGoalAttention')
  await f.goals.update('goal', { supervisorSessionId: 'reviewer' })
  expect(f.manager.list()[0]!.pendingCompletion).toEqual(pending)
  const resumed = await f.manager.resume(before.loopId).then(() => ({ error: null }), error => ({ error: String(error) }))
  expect(resumed).toEqual({ error: null })
  f.advance(); await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', supervisorAgentSessionId: 'supervisor', supervisorRunId: 'original-run', operationId: pending.operationId })
  expect(f.native.writes).toEqual(writes)
  expect(f.manager.list()[0]).toMatchObject({ loopId: before.loopId, agentSessionId: 'supervisor', lastOutcome: 'sent' })
  // Once the original claim is reconciled, the next fresh manager occurrence loses that old role.
  f.advance(); await f.manager.check(); expect(f.submitted).toHaveBeenCalledOnce()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', lastDecision: expect.stringContaining('current Supervisor') })
})

it('a changed Supervisor cannot replay a frozen unknown tick when Core has no claim for it', async () => {
  const f = await fixture()
  f.submitted.mockImplementationOnce(async () => { throw new Error('Original input outcome unavailable before Core responded') })
  await f.manager.check()
  const before = f.manager.list()[0]!, pending = before.pendingCompletion!
  expect(before).toMatchObject({ status: 'paused', lastOutcome: 'unknown' })
  const inspect = vi.spyOn(f.runtime, 'inspectGoalAttention')
  await f.goals.update('goal', { supervisorSessionId: 'reviewer' })
  await f.manager.resume(before.loopId)
  f.advance(); await f.manager.check()
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', supervisorAgentSessionId: 'supervisor', supervisorRunId: 'original-run', operationId: pending.operationId })
  expect(f.submitted).toHaveBeenCalledOnce(); expect(f.native.writes).toEqual([])
  expect(f.manager.list()[0]).toMatchObject({ loopId: before.loopId, status: 'paused', lastOutcome: 'unknown', pendingCompletion: pending })
})

it.each([['done', 'stalled'], ['waiting', 'needs-input'], ['error', 'blocked']] as const)(
  'wakes a verified external wait once when the original worker becomes %s', async (state, phase) => {
    const work = await fixture()
    await work.revise([node('external')])
    await work.delegate('external')
    const before = (await work.goals.get('goal'))!, execution = demandExecutionReferences(before)[0]!
    const now = Date.now(), stateEnteredAt = now - GOAL_IDLE_GRACE_MS
    const basis = { stateEnteredAt, activityRevision: 7, inputSubmissionId: null }
    const { demand } = await work.goals.recordProgress('goal', {
      operationId: 'wait-for-device', expectedScope: demandResponsibilityScope(before), execution,
      phase: 'waiting-external', summary: 'Waiting for a device', nextAction: 'Check availability',
      evidence: ['device.log'], waiting: { reference: 'device', resumeWhen: 'Available' }
    }, { author: supervisor, reportingRunId: 'original-run', basis })
    const runtime = await work.runtime.observeGoalAgent('local', 'supervisor')
    const originalRun = { runId: 'worker-run', state: 'running' as const }
    const observe = (activity: typeof state | 'done', revision: number): GoalResponsibilityObservation => {
      const semanticStatus = { state: activity, source: 'native-hook' as const, observedAt: now, stateEnteredAt, currentActivityRevision: revision }
      const status = { ...runtime,
        session: { ...runtime.session, hostId: 'worker-host', agentSessionId: 'worker', run: { runId: originalRun.runId }, semanticStatus },
        run: { ...runtime.run, ...originalRun, agentSessionId: 'worker' },
        observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false,
          terminalCapabilityUnverified: false }, now) }
      return { scope: demandResponsibilityScope(demand), observedAt: now,
        supervisor: { agentSessionId: 'supervisor', state: 'available', reason: 'Original manager' },
        executions: [observeGoalExecution(demand, { execution, inputConfirmed: true, originalRun, status }, now)] }
    }
    const waiting = observe('done', 7)
    expect(waiting.executions[0]?.phase).toBe('waiting-external')
    work.observeExecution(waiting)
    await work.manager.check()
    expect(work.manager.list()[0]).toMatchObject({ status: 'paused', pause: { reason: 'goal-wait' } })
    expect(work.submitted).not.toHaveBeenCalled()
    const changed = observe(state, 8)
    expect(changed.executions[0]).toMatchObject({ phase, nextOwner: { kind: 'manager' } })
    work.observeExecution(changed)
    await vi.waitFor(() => expect(work.manager.list()[0]?.status).toBe('active'))
    work.advance()
    await work.manager.check()
    expect(work.submitted).toHaveBeenCalledOnce()
    const request = handoff(work.submitted.mock.calls[0]![1])
    expect(request.first).toEqual({ id: work.ticketId('external'), kind: 'recover' })
    expect(request.nodes[0].next).toMatchObject({ phase, delegationOperationId: execution.operationId, workerRunId: execution.runId, basis: { activityRevision: 8 } })
    work.advance()
    await work.manager.check()
    expect(work.manager.list()[0]).toMatchObject({ status: 'paused', pause: { reason: 'goal-wait' } })
    work.observeExecution(changed)
    work.advance()
    await work.manager.check()
    expect(work.submitted).toHaveBeenCalledOnce()
    await work.manager.pause(work.loop.loopId)
    const reads = work.read.mock.calls.length
    work.observeExecution(observe(state, 9))
    expect(work.read).toHaveBeenCalledTimes(reads)
    expect(work.manager.list()[0]?.pause?.reason).toBe('manual')
    expect(work.native.stop).not.toHaveBeenCalled()
  })

it('one confirmed worker failure reaches the original Supervisor once and leaves independent work available', async () => {
  const f = await fixture()
  await f.revise([node('lost')]); await f.delegate('lost')
  const goal = (await f.goals.get('goal'))!, execution = demandExecutionReferences(goal)[0]!
  const ended = observeGoalExecution(goal, { execution, inputConfirmed: true, originalRun: { runId: 'worker-run', state: 'interrupted' } }, Date.now())
  const observation: GoalResponsibilityObservation = { scope: demandResponsibilityScope(goal), observedAt: Date.now(),
    supervisor: { agentSessionId: 'supervisor', state: 'available', reason: 'Original manager' }, executions: [ended] }
  f.observeExecution(observation)
  await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  const frozen = handoff(f.submitted.mock.calls[0]![1])
  expect(frozen.first, 'confirmed failure reaches the original manager for recovery').toEqual({ id: f.ticketId('lost'), kind: 'recover' })
  expect(frozen.nodes[0].next).toMatchObject({ delegationOperationId: 'delegate-lost', workerRunId: 'worker-run', phase: 'ended' })
  f.advance(); await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', pause: { reason: 'goal-wait' }, lastGoalRecoveryCheck: expect.stringMatching(/^[a-f0-9]{64}$/u) })
  f.observeExecution({ ...observation, observedAt: Date.now() + 5000 })
  f.advance(); await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  await f.revise([node('lost'), node('independent')])
  await vi.waitFor(() => expect(f.manager.list()[0]?.status).toBe('active'))
  expect(f.native.start).not.toHaveBeenCalled()
  expect(f.native.stop).not.toHaveBeenCalled()
})

it('checks the exact held input without resuming, replacing the recipient or reissuing it', async () => {
  const f = await fixture()
  f.submitted.mockImplementationOnce(async (...args) => { await f.originalSubmit(...args); throw new Error('ACK lost') })
  await f.manager.check()
  const before = f.manager.list()[0]!, pending = before.pendingCompletion!, writes = [...f.native.writes]
  expect(before).toMatchObject({ status: 'paused', pause: { reason: 'input-unconfirmed' }, lastOutcome: 'unknown' })
  await f.goals.update('goal', { supervisorSessionId: 'reviewer' })
  const inspect = vi.spyOn(f.runtime, 'inspectGoalAttention').mockRejectedValueOnce(new Error('owner temporarily unavailable'))
  const check = (revision: number, operation: string) => f.manager.goalAction('goal', before.loopId, 'check', revision, operation)
  const held = await check(before.revision!, 'inspect-original')
  expect(held, 'unknown receipt stays on its exact paused operation').toMatchObject({
    status: 'paused', lastOutcome: 'unknown', pendingCompletion: pending })
  expect(inspect, 'a paused check reads the original Core receipt').toHaveBeenCalledExactlyOnceWith({ hostId: 'local', supervisorAgentSessionId: 'supervisor',
    supervisorRunId: 'original-run', operationId: pending.operationId })
  await check(before.revision!, 'inspect-original')
  expect(inspect).toHaveBeenCalledOnce()
  const resolved = await check(held.revision!, 'inspect-again')
  expect(resolved).toMatchObject({ status: 'paused', lastOutcome: 'sent', agentSessionId: 'supervisor' })
  expect(resolved.pendingCompletion).toBeUndefined()
  expect((await f.loops.load())[0]?.pendingCompletion).toBeUndefined()
  expect(f.submitted).toHaveBeenCalledOnce()
  expect(f.native.writes).toEqual(writes)
})

it('a receipt check never revives a manual pause', async () => {
  const f = await fixture()
  f.submitted.mockRejectedValueOnce(new Error('No ACK'))
  await f.manager.check()
  const before = f.manager.list()[0]!
  const paused = await f.manager.goalAction('goal', before.loopId, 'pause', before.revision!, 'pause-held')
  const inspect = vi.spyOn(f.runtime, 'inspectGoalAttention')
  await expect(f.manager.goalAction('goal', before.loopId, 'check', paused.revision!, 'manual-check')).rejects.toThrow()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', pause: { reason: 'manual' }, pendingCompletion: before.pendingCompletion })
  expect(inspect).not.toHaveBeenCalled()
  expect(f.submitted).toHaveBeenCalledOnce()
})

it('reconsiders unused work on real Goal evidence and waits for acceptance after retirement', async () => {
  const f = await fixture()
  await f.revise([node('other-team')])
  const evidence = ['artifacts/current.txt']
  await f.goals.update('goal', { grounding: { alignmentRevision: 1, summary: 'Verified current product',
    checks: [{ criterionId: 'accepted', outcome: 'met', note: 'Observed', evidence }] } })
  const submissionId = (await f.goals.get('goal'))!.grounding!.submissionId, id = f.ticketId('other-team')
  await f.manager.check()
  const turn = handoff(f.submitted.mock.calls[0]![1])
  expect(turn.first, 'current scope takes priority over duplicate dispatch').toEqual({ id, kind: 'review-scope' })
  expect(turn.nodes[0].next).toEqual({ kind: 'review-scope', submissionId })
  f.advance(); await f.manager.check()
  expect(f.submitted).toHaveBeenCalledOnce()
  await f.goals.revisePlan('goal', { operationId: 'retire', expectedRevision: 1, alignmentRevision: 1,
    retire: { submissionId, workRound: 0, nodeIds: [id] }, explanation: { reason: 'Another team completed it', evidence } }, { kind: 'agent', id: 'supervisor' })
  f.manager.reconsiderGoalWait('goal')
  f.advance(); await f.manager.check()
  expect(f.manager.list()[0]).toMatchObject({ status: 'paused', lastDecision: expect.stringContaining('accept') })
  expect(f.submitted).toHaveBeenCalledOnce()
})
