import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { observeAgent, parseGoalContinuationLoop } from '@agentmux/core'
import type { GoalResponsibilityObservation } from '@agentmux/core/goal-responsibility'
import type { DemandDelegation } from '@agentmux/demand/delegations'
import type { GoalPlan, GoalPlanNodeInput } from '@agentmux/demand/goal-plan'
import { demandExecutionReferences, demandResponsibilityScope } from '@agentmux/demand/responsibility'
import { decideGoalProgressSource, readContinuousProgressTaskSource, type GoalProgressRecord } from '../src/continuous-progress-task-source.js'
import { ContinuousProgressLoopManager, type LoopTickHandler } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

/**
 * Monitoring a Goal with a plan: the Supervisor's continuous progress keeps checking while any
 * node has work, keeps checking through unknown nodes (asking to reconcile), and pauses only for
 * a result decision, an active handoff or a plan that cannot move. A Goal without a plan keeps its existing behavior.
 */
const source = { kind: 'goal' as const, goalId: 'goal', alignmentRevision: 1 }
const criteria = [{ id: 'api', text: 'API' }]
const node = (id: string, dependsOn: string[] = [], patch: Partial<GoalPlanNodeInput> = {}): GoalPlanNodeInput =>
  ({ id, title: id, outcome: id, dependsOn, criterionIds: ['api'], check: `check ${id}`, executor: null, ...patch })
const plan = (nodes: GoalPlanNodeInput[], reviews: GoalPlan['reviews'] = []): GoalPlan =>
  ({ revision: 3, alignmentRevision: 1, nodes, reviews, history: [1, 2, 3].map(revision => ({ operationId: `r${revision}`, revision, author: { kind: 'agent' as const, id: 'mote' }, revisedAt: revision })) })
const attempt = (nodeId: string, patch: Partial<DemandDelegation> = {}): DemandDelegation => ({
  operationId: `d-${nodeId}`, sourceMessageId: `s-${nodeId}`, hostId: 'local', ownerAgentSessionId: 'mote', workerAgentSessionId: 'worker', ownerRunId: 'mr', workerRunId: 'wr',
  threadId: 't', text: 'task', alignmentRevision: 1, criterionIds: ['api'], planNodeId: nodeId, preparedAt: 1, capturedCriteria: criteria, linkedAt: 2, ...patch })
const pass = (nodeId: string) => ({ operationId: `rv-${nodeId}`, nodeId, delegationOperationId: `d-${nodeId}`, verdict: 'pass' as const,
  check: { command: 'c', result: 'ok', evidence: ['e'] }, note: '', reviewer: { kind: 'agent' as const, id: 'reviewer' }, reviewedAt: 3 })
const goal = (patch: Partial<GoalProgressRecord> = {}): GoalProgressRecord => ({ id: 'goal', title: 'Goal', description: '', status: 'in_progress', sessionIds: ['mote'],
  assigneeSessionIds: ['mote'], supervisorSessionId: 'mote', alignment: { revision: 1, confirmedAt: 5, criteria, summary: 'Original scope', openQuestions: [] }, ...patch })

async function recoveryLoop(ids: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'goal-recovery-'))
  let now = Date.now()
  const record = goal({ plan: plan(ids.map(id => node(id))), delegations: ids.map(id => attempt(id, { workerAgentSessionId: id, workerRunId: id + '-run' })) })
  const facts: GoalResponsibilityObservation = { scope: demandResponsibilityScope(record), observedAt: now,
    supervisor: { agentSessionId: 'mote', state: 'available', reason: 'Ready' }, executions: [] }
  const fail = (id: string, resumedRunId?: string) => {
    const execution = demandExecutionReferences(record).find(ref => ref.operationId === 'd-' + id)!
    facts.executions = facts.executions.filter(row => row.execution.operationId !== execution.operationId)
    facts.executions.push({ execution, binding: 'confirmed', phase: 'ended', alert: 'ended', reason: 'Worker exited',
      nextOwner: { kind: 'manager', agentSessionId: 'mote', action: 'Recover' },
      observation: observeAgent({ process: 'exited', status: { state: 'done', source: 'native-hook', observedAt: now },
        timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now),
      basis: { stateEnteredAt: null, activityRevision: null, inputSubmissionId: null }, ...(resumedRunId ? { resumedRunId } : {}) })
  }
  const target = { hostId: 'local', agentSessionId: 'mote', providerId: 'codex', workspacePath: root }
  const store = new ContinuousProgressLoopStore(join(root, 'loops.json'))
  const send = vi.fn<LoopTickHandler>(async () => 'sent')
  const open = () => {
    const owner = new ContinuousProgressLoopManager(store, send, () => now, async (_loop, tickId, at) => {
      const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: at }
      return { session: { ...target, run: { runId: 'manager-run' }, semanticStatus }, tickId, now: at, inputByte: 0,
        observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events',
          awaitingRequest: false, terminalCapabilityUnverified: false }, at) }
    }, undefined, { read: async () => record, responsibility: () => facts, inspectInitial: async () => 'confirmed' })
    vi.spyOn(owner.automation, 'wake').mockImplementation(() => {})
    return owner
  }
  let manager = open()
  onTestFinished(async () => { await manager.stop(); await rm(root, { recursive: true, force: true }) })
  const start = async () => {
    const prepared = await manager.prepareGoal({ ...target, goalId: record.id, alignmentRevision: 1, operationId: 'start',
      prompt: record.title, intervalMs: 60_000 })
    return manager.initialGoalInput(target, prepared.loopId, 'start', 'confirm')
  }
  const loop = () => manager.list()[0]!
  const tick = async () => {
    manager.reconsiderGoalWait(record.id)
    await new Promise<void>(resolve => setImmediate(resolve))
    now += 60_000
    await manager.check()
  }
  const packet = (prompt: string) => JSON.parse(prompt.split('\n').find(line => line.startsWith('{"schema":"agentmux.goal-plan-continuation.v1"'))!)
  return { start, fail, tick, loop, send, facts, record, packet,
    lastPacket: () => packet(send.mock.calls.at(-1)![0].pendingCompletion!.prompt!),
    inspect: () => manager.goalAction(record.id, loop().loopId, 'check', loop().revision!, 'inspect-original'),
    pause: () => manager.pause(loop().loopId),
    reopen: async () => { await manager.stop(); parseGoalContinuationLoop((await store.load())[0]!); manager = open(); await manager.start() } }
}

it('distinguishes a resumed worker exit from the confirmed recovery of its original Run', async () => {
  const work = await recoveryLoop(['a'])
  work.fail('a')
  const original = await work.start()
  expect(work.packet(original.initialDelivery!.prompt).nodes[0].next.workerRunId).toBe('a-run')
  expect(work.loop().pause?.reason).toBe('goal-wait')
  work.fail('a', 'resumed-run')
  await work.tick()
  expect(work.send).toHaveBeenCalledOnce()
  expect(work.lastPacket().nodes[0].next).toMatchObject({ kind: 'recover', delegationOperationId: 'd-a', workerRunId: 'resumed-run' })
  expect(work.loop().lastGoalRecoveryCheck).not.toBe(original.lastGoalRecoveryCheck)
  await work.tick()
  expect(work.loop().pause?.reason).toBe('goal-wait')
  await work.pause()
  work.fail('a', 'later-run')
  await work.tick()
  expect(work.send).toHaveBeenCalledOnce()
  expect(work.loop().pause?.reason).toBe('manual')
})

it('offers the newly failed Ticket first, retains independent work and parks after confirmed recovery', async () => {
  const work = await recoveryLoop(['a', 'b'])
  await work.start()
  work.fail('a')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'a', kind: 'recover' })
  await work.reopen()
  work.fail('b')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'b', kind: 'recover' })
  expect(work.send).toHaveBeenCalledTimes(2)
  await work.tick()
  expect(work.loop().pause?.reason).toBe('goal-wait')
  work.record.plan!.nodes.push(node('independent'))
  work.record.plan!.revision++
  work.facts.scope = demandResponsibilityScope(work.record)
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'independent', kind: 'assign' })
})

it('keeps each confirmed recovery out of first place as a group grows or shrinks across reloads', async () => {
  const work = await recoveryLoop(['a', 'b', 'c'])
  work.fail('a')
  work.fail('b')
  await work.start()
  await work.reopen()
  work.fail('c')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'c', kind: 'recover' })
  await work.reopen()
  work.facts.executions = work.facts.executions.filter(row => row.execution.operationId === 'd-a')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'b', kind: 'observe' })
  work.fail('a', 'a-resumed')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'a', kind: 'recover' })
})

it.each(['new attempt', 'closed Ticket', 'new Run'])('retains a confirmed recovery through an observation gap until a %s', async change => {
  const work = await recoveryLoop(['a', 'b'])
  work.fail('a', 'resumed-a')
  const first = await work.start()
  expect(work.packet(first.initialDelivery!.prompt).first).toEqual({ id: 'a', kind: 'recover' })
  const { resumedRunId: _run, observation: _observation, ...original } = work.facts.executions[0]!
  work.facts.executions = [{ ...original, phase: 'unknown', alert: 'unknown' }]
  work.fail('b')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'b', kind: 'recover' })
  await work.reopen()
  work.fail('a', 'resumed-a')
  await work.tick()
  expect(work.send).toHaveBeenCalledOnce()
  expect(work.loop().pause?.reason).toBe('goal-wait')
  work.fail('a', 'later-a')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'a', kind: 'recover' })
  expect(work.loop()).toHaveProperty('lastGoalRecoveryMembers.length', 2)
  if (change === 'new attempt') {
    work.record.delegations!.push(attempt('a', { operationId: 'replacement', sourceMessageId: 'replacement-source',
      workerAgentSessionId: 'a', workerRunId: 'later-a' }))
  } else if (change === 'closed Ticket') {
    work.record.plan!.nodes[0]!.cancelled = true
    work.record.plan!.revision++
  } else {
    const now = Date.now()
    work.facts.executions = [{ ...original, resumedRunId: 'active-a', phase: 'executing', alert: null,
      observation: observeAgent({ process: 'running', status: { state: 'working', source: 'native-hook', observedAt: now },
        timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now) }]
  }
  work.facts.scope = demandResponsibilityScope(work.record)
  work.fail('b', 'later-b')
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'b', kind: 'recover' })
  expect(work.loop()).toHaveProperty('lastGoalRecoveryMembers.length', 1)
})

it('credits only the frozen recovery group after checking an unknown input on the reopened loop', async () => {
  const work = await recoveryLoop(['a', 'b', 'c'])
  await work.start()
  work.fail('a')
  work.fail('b')
  work.send.mockResolvedValueOnce('unknown')
  await work.tick()
  const held = work.loop().pendingCompletion!
  expect(held.goalRecoveryCheck).toMatch(/^[0-9a-f]{64}$/u)
  expect(work.loop().lastGoalRecoveryCheck).toBeUndefined()
  await work.reopen()
  work.fail('c')
  const settled = await work.inspect()
  expect(work.send.mock.calls.map(([, operation]) => operation)).toEqual([held.operationId, held.operationId])
  expect(settled.lastGoalRecoveryCheck).toBe(held.goalRecoveryCheck)
  expect(settled.pendingCompletion).toBeUndefined()
  await work.tick()
  expect(work.lastPacket().first).toEqual({ id: 'c', kind: 'recover' })
})

describe('Goal plan monitoring', () => {
  it('keeps a Goal without a plan on its existing decision', () => {
    expect(decideGoalProgressSource(source, goal())).toEqual({ action: 'continue', reason: 'Goal goal: confirmed scope r1; source checked.' })
  })

  it('offers a first exploration before any plan or concrete threshold exists', () => {
    const g = goal()
    g.alignment!.boundaries = [{ id: 'api', isNot: 'losing the current place' }]
    const first = decideGoalProgressSource(source, g)
    expect(first.action).toBe('continue')
    expect(first.continuation).toContain('agentmux.goal-exploration.v1')
    expect(first.continuation).toContain('losing the current place')
    expect(first.goalResultCheck).toBeUndefined()
  })

  it('continues while nodes are open and names each by state', () => {
    const decision = decideGoalProgressSource(source, goal({ plan: plan([node('a'), node('b'), node('c', ['a'])]), delegations: [attempt('b')] }))
    expect(decision.action).toBe('continue')
    expect(decision.reason).toBe('Goal goal: plan r3 0/3 done; ready: a; working: b.')
  })

  it('checks the actual Supervisor and executor identities before recommending dispatch', () => {
    const g = goal({ sessionIds: ['mote', 'worker'], assigneeSessionIds: ['mote', 'worker'],
      plan: plan(['mote', 'removed', 'worker'].map(id => node(id, [], { executor: { hostId: 'local', agentSessionId: id } }))) })
    const decision = decideGoalProgressSource(source, g, undefined, 'local')
    expect(JSON.parse(decision.continuation!.split('\n\n')[1]!)).toMatchObject({
      first: { id: 'worker', kind: 'dispatch' }, nodes: [{ next: { kind: 'assign' } }, { next: { kind: 'assign' } }, { next: { kind: 'dispatch' } }] })
  })

  it('keeps new work actionable until an independent report from this work round covers it', () => {
    const current = { ...source, workRound: 1 }
    const original = goal({ workRound: 1, plan: plan([node('follow-up')]), grounding: {
      alignmentRevision: 1, submissionId: 'original-report', summary: 'Verified', acceptedAt: null,
      checks: [{ criterionId: 'api', outcome: 'met', evidence: ['api.log'], note: 'Observed' }]
    } })
    const first = (record: GoalProgressRecord) => JSON.parse(decideGoalProgressSource(current, record).continuation!.split('\n\n')[1]!).first
    expect(first(original)).toEqual({ id: 'follow-up', kind: 'assign' })
    expect(first({ ...original, groundingWorkRound: 0 })).toEqual({ id: 'follow-up', kind: 'assign' })
    expect(first({ ...original, groundingWorkRound: 1, grounding: { ...original.grounding!, submissionId: 'new-report' } }))
      .toEqual({ id: 'follow-up', kind: 'review-scope' })
  })

  it('distinguishes an interrupted Run from a stale scope, another Run and unconfirmed input', () => {
    const g = goal({ plan: plan([node('a')]), delegations: [attempt('a')] })
    const execution = demandExecutionReferences(g)[0]!
    const observation: GoalResponsibilityObservation = {
      scope: demandResponsibilityScope(g), observedAt: 3, supervisor: { agentSessionId: 'mote', state: 'available', reason: '' },
      executions: [{ execution, binding: 'confirmed', phase: 'ended', alert: 'ended', reason: 'Original Run ended',
        nextOwner: { kind: 'manager', agentSessionId: 'mote', action: 'Recover' },
        basis: { stateEnteredAt: null, activityRevision: null, inputSubmissionId: null } }] }
    const first = (facts: GoalResponsibilityObservation) =>
      JSON.parse(decideGoalProgressSource(source, g, undefined, 'local', facts).continuation!.split('\n\n')[1]!).first.kind
    expect(first(observation)).toBe('recover')
    expect(first({ ...observation, scope: 'old' })).toBe('observe')
    expect(first({ ...observation, executions: [{ ...observation.executions[0]!, execution: { ...execution, runId: 'other' } }] })).toBe('observe')
    expect(first({ ...observation, executions: [{ ...observation.executions[0]!, binding: 'unconfirmed' }] })).toBe('inspect-input')
    const more = { ...g, plan: plan([node('a'), node('b')]) }
    const check = decideGoalProgressSource(source, g, undefined, 'local', observation).goalRecoveryCheck
    const next = decideGoalProgressSource(source, more, undefined, 'local', { ...observation, scope: demandResponsibilityScope(more) }, check)
    expect(next.action).toBe('continue')
    expect(JSON.parse(next.continuation!.split('\n\n')[1]!).first).toEqual({ id: 'b', kind: 'assign' })
  })

  it('parks a verified wait without suppressing another ready Ticket or repeating work', () => {
    const g = goal({ plan: plan([node('a')]), delegations: [attempt('a')] })
    const execution = demandExecutionReferences(g)[0]!
    g.progressUpdates = [{ operationId: 'wait-a', phase: 'waiting-external', expectedScope: demandResponsibilityScope(g), execution,
      author: { kind: 'agent', id: 'mote' }, reportingRunId: 'mr', recordedAt: 5, managerVerified: true,
      basis: { stateEnteredAt: 1, activityRevision: null, inputSubmissionId: null }, summary: 'Waiting for a device', evidence: [], nextAction: 'Recheck',
      waiting: { reference: 'device', resumeWhen: 'available' } }]
    expect(decideGoalProgressSource(source, g)).toMatchObject({ action: 'pause', pauseReason: 'goal-wait', reason: expect.stringContaining('wait-a') })
    const more = decideGoalProgressSource(source, { ...g, plan: plan([node('a'), node('b')]) })
    expect(JSON.parse(more.continuation!.split('\n\n')[1]!)).toMatchObject({
      first: { id: 'b', kind: 'assign' }, nodes: [{ id: 'a', next: { kind: 'wait', operationId: 'wait-a' } }, { id: 'b', next: { kind: 'assign' } }] })
  })

  it('reserves one report check for an unplanned review and stops asking after acceptance becomes possible', () => {
    const g = goal({ status: 'in_review' })
    const check = decideGoalProgressSource(source, g)
    expect(check.goalResultCheck).toMatch(/^[0-9a-f]{64}$/u)
    const reported = { alignmentRevision: 1, submissionId: 'same-work', summary: 'Waiting', acceptedAt: null,
      checks: [{ criterionId: 'api', outcome: 'met' as const, evidence: ['not a reference'], note: '' }] }
    expect(decideGoalProgressSource(source, { ...g, grounding: reported }, check.goalResultCheck)).toMatchObject({ action: 'pause', pauseReason: 'goal-wait' })
    reported.checks[0]!.evidence = ['tests/api.log']
    expect(decideGoalProgressSource(source, { ...g, grounding: reported })).toMatchObject({ action: 'pause', reason: expect.stringContaining('person to accept') })
    expect(decideGoalProgressSource(source, { ...g, grounding: { ...reported, acceptedAt: 12 } })).toMatchObject({ action: 'pause', reason: expect.stringContaining('been accepted') })
  })

  it('keeps the original handoff ahead of acceptance until its authority expires', () => {
    const recipient = { operationId: 'transfer', agentSessionId: 'mote', hostId: 'local' }
    const grant = { authorizedBy: { kind: 'user' as const, id: 'owner' }, workRound: 0, basis: 'original',
      projectId: null, runtimeId: 'runtime', confirmedRevision: 1 }
    const g = goal({ status: 'in_review', projectId: null, participations: [],
      discussionInputs: [{ ...recipient, mode: 'closeout', runId: 'run', afterSubmissionId: null, prompt: 'Check outcomes',
        agentMuxNote: 'Check the goal', closeout: grant }],
      grounding: { alignmentRevision: 1, submissionId: 'original', summary: 'Review', acceptedAt: null,
        checks: [{ criterionId: 'api', outcome: 'met', evidence: ['tests/api.log'], note: '' }] } })
    const decision = () => decideGoalProgressSource(source, g)
    expect(decision()).toMatchObject({ action: 'pause', reason: expect.stringContaining('original Mote handoff') })
    g.participations = [{ ...recipient, kind: 'discussion', entryPoint: 'goal', id: 'delivered', recordedAt: 8 }]
    expect(decision()).toMatchObject({ action: 'pause', reason: expect.stringContaining('Mote to verify') })
    g.projectId = 'changed'
    expect(decision()).toMatchObject({ action: 'pause', reason: expect.stringContaining('person to accept') })
  })

  it('reads only the original Goal and keeps the same input size as unrelated work and past attempts grow', async () => {
    const target = goal({ plan: plan([node('a')]), delegations: [attempt('a')] })
    const records = new Map([[target.id, target]])
    const reads: string[] = []
    const read = async (id: string) => { reads.push(id); return records.get(id) ?? null }
    const request = () => readContinuousProgressTaskSource(source, new AbortController().signal, read)
    const before = await request()
    for (let i = 0; i < 1024; i++) records.set('other-' + i, goal({ id: 'other-' + i }))
    const previous = Array.from({ length: 256 }, (_, i) => attempt('a', { operationId: 'old-' + i, preparedAt: 0, text: 'x'.repeat(8192) }))
    target.delegations = [...previous, attempt('a')]
    const after = await request()
    expect(before.continuation).toContain('d-a')
    expect(after.continuation).toBe(before.continuation)
    expect(reads).toEqual(['goal', 'goal'])
  })

  it('keeps monitoring through unknown nodes and asks the Supervisor to reconcile them', () => {
    const { linkedAt: _linked, ...prepared } = attempt('a')
    const decision = decideGoalProgressSource(source, goal({ plan: plan([node('a')]), delegations: [prepared as DemandDelegation] }))
    expect(decision.action).toBe('continue')
    expect(decision.reason).toContain('unknown: a')
    expect(decision.reason).toContain('Reconcile unknown nodes from their original delegation receipts')
  })

  it('hands every unknown reason to management without replacing the original delegation identities', () => {
    const { linkedAt: _linked, ...prepared } = attempt('a', { capturedCriteria: [{ id: 'api', text: 'An earlier criterion' }] })
    const decision = decideGoalProgressSource(source, goal({ plan: plan([node('a')]), delegations: [prepared as DemandDelegation] }))
    expect(decision.action).toBe('continue')
    const handoff = JSON.parse(decision.continuation!.split('\n\n')[1]!)
    expect(handoff.nodes).toEqual([{ id: 'a', state: 'unknown', executor: null, unknown: ['criteria', 'dispatch-link'],
      next: { kind: 'reconcile', reasons: ['criteria', 'dispatch-link'] },
      attempt: { delegationOperationId: prepared.operationId, sourceMessageId: prepared.sourceMessageId, threadId: prepared.threadId,
        workerHostId: prepared.hostId, workerAgentSessionId: prepared.workerAgentSessionId } }])
  })

  it('continues verification when a passing verdict lacks the original completion proof', () => {
    const decision = decideGoalProgressSource(source, goal({ plan: plan([node('a'), node('b', [], { cancelled: true })], [pass('a')]), delegations: [attempt('a')] }))
    expect(decision.action).toBe('continue')
    expect(decision.reason).toContain('unknown: a')
  })

  it('pauses with the blocked nodes when the rest only wait on cancelled dependencies', () => {
    const decision = decideGoalProgressSource(source, goal({ plan: plan([node('a', [], { cancelled: true }), node('b', ['a'])]) }))
    expect(decision.action).toBe('pause')
    expect(decision.reason).toContain('remaining nodes wait on cancelled dependencies (b). Revise the plan to move them.')
  })

  it('still lets Goal status and scope changes win over the plan', () => {
    expect(decideGoalProgressSource(source, goal({ status: 'done', plan: plan([node('a')]) })).action).toBe('stop')
    expect(decideGoalProgressSource(source, goal({ alignment: { ...goal().alignment!, revision: 2 }, plan: plan([node('a')]) })).action).toBe('pause')
  })
})
