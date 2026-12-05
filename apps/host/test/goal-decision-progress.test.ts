import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { observeAgent, type AgentMuxAgentRuntimeStatus, type AgentMuxClientEvent } from '@agentmux/core'
import { goalClosureBasis, openDemandStore, type DemandDelegation } from '@agentmux/demand'
import type { GoalDecisionRequest } from '@agentmux/demand/goals'
import { createGoalRuntime, type GoalExecutionClient } from '../src/goal-runtime.js'
import { GoalPatrolOwner } from '../src/goal-patrol-owner.js'
import { decideGoalProgressSource, type GoalProgressRecord } from '../src/continuous-progress-task-source.js'

const source = { kind: 'goal' as const, goalId: 'original', alignmentRevision: 1 }
const author = { kind: 'agent' as const, id: 'manager', hostId: 'source', runtimeId: 'owner' }
const person = { kind: 'user' as const, id: 'person' }
const ask = { kind: 'ask' as const, question: 'Choose the launch scope', context: 'Internal report text', recommendedId: 'one',
  options: [{ id: 'one', label: 'Pilot', consequence: 'One team first' }, { id: 'two', label: 'Public', consequence: 'Everyone now' }] }
const pending: GoalDecisionRequest = { ...ask, id: 'question', basis: 'original', askedAt: 1,
  askedBy: { hostId: author.hostId, agentSessionId: author.id, runtimeId: author.runtimeId } }
const criteria = [{ id: 'api', text: 'Check the API' }]
const goal: GoalProgressRecord = { id: source.goalId, title: 'Launch', description: '', status: 'in_progress', supervisorSessionId: author.id,
  sessionIds: [author.id, 'worker'], assigneeSessionIds: [author.id, 'worker'], decisionRequests: [pending],
  alignment: { revision: 1, confirmedAt: 1, confirmedBy: author, summary: 'Launch', criteria, openQuestions: [] } }
const wait = { action: 'pause', pauseReason: 'goal-wait', reason: expect.stringContaining('question') }

it('waits on the one human choice, leaving other Goals and the terminal state authoritative', () => {
  expect(decideGoalProgressSource(source, goal)).toMatchObject(wait)
  expect(decideGoalProgressSource(source, { ...goal, status: 'in_review' })).toMatchObject(wait)
  expect(decideGoalProgressSource(source, { ...goal, status: 'done' }).action).toBe('stop')
  expect(decideGoalProgressSource({ ...source, goalId: 'other' }, { ...goal, id: 'other', decisionRequests: [] }).action).toBe('continue')
  for (const resolution of [{ kind: 'withdraw', at: 2, operationId: 'cancel' }, { kind: 'answer', optionId: 'one', at: 2, operationId: 'choose', by: person }] as const)
    expect(decideGoalProgressSource(source, { ...goal, decisionRequests: [{ ...pending, resolution }] }).action).toBe('continue')
})

it('collects independent reports once while waiting, without suggesting another assignment', () => {
  const plan = { revision: 1, alignmentRevision: 1, reviews: [], history: [{ operationId: 'plan', revision: 1, author, revisedAt: 1 }],
    nodes: ['existing', 'next'].map(id => ({ id, title: id, outcome: id, dependsOn: [], criterionIds: ['api'], check: 'test', executor: null })) }
  expect(decideGoalProgressSource(source, { ...goal, plan })).toMatchObject(wait)
  const delivery: DemandDelegation = { operationId: 'delegation', sourceMessageId: 'task', hostId: 'source', ownerAgentSessionId: author.id,
    workerAgentSessionId: 'worker', ownerRunId: 'manager-run', workerRunId: 'worker-run', threadId: 'thread', text: 'Check',
    alignmentRevision: 1, criterionIds: ['api'], planNodeId: 'existing', preparedAt: 1, capturedCriteria: criteria, linkedAt: 2,
    report: { operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker', submittedAt: 3,
      grounding: { summary: 'Passed', alignmentRevision: 1, checks: [] },
      delivery: { schema: 'agentmux.ticket-delivery.v2', authorRuntimeId: 'owner', hash: 'a'.repeat(64) } } }
  const current = { ...goal, plan, delegations: [delivery] }
  const step = decideGoalProgressSource(source, current)
  expect(step.action).toBe('continue')
  expect(step.goalRecoveryCheck).toBeTruthy()
  expect(JSON.parse(step.continuation!.split('\n\n').at(-1)!)).toMatchObject({
    pendingDecisionId: 'question', first: { id: 'existing', kind: 'collect' }, nodes: [{ id: 'existing' }] })
  expect(decideGoalProgressSource(source, current, undefined, undefined, undefined, step.goalRecoveryCheck)).toMatchObject(wait)
})

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release() })

async function fixture(runtimeId = 'owner') {
  const root = await mkdtemp(join(tmpdir(), 'goal-choice-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = openDemandStore({ root })
  const { demand: before } = await store.create({ title: 'Original work', status: 'in_progress', supervisorSessionId: author.id, assigneeSessionIds: [author.id, 'worker'] })
  const id = before.id
  const read = async () => (await store.get(id))!
  const asked = await store.decideGoal(id, pending.id, { ...ask, basis: goalClosureBasis(before) }, author, before.updatedAt)
  await store.decideGoal(id, 'choose', { kind: 'answer', decisionId: pending.id, optionId: 'one' }, person, asked.demand.updatedAt)
  const state = { runId: 'first', busy: true }
  const status = () => {
    const at = Date.now()
    const semanticStatus = { state: state.busy ? 'working' as const : 'done' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 1, currentActivityRevision: 3 }
    const session = { kind: 'agent' as const, agentSessionId: author.id, hostId: author.hostId, run: { runId: state.runId }, providerId: 'codex',
      executorId: 'test', workspacePath: root, retiredRuns: [], createdAt: at - 100, updatedAt: at, semanticStatus }
    return { session, run: { ...session.run, state: 'running' }, capabilities: { timeline: 'complete-events' },
      observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events',
      awaitingRequest: false, terminalCapabilityUnverified: false }, at) } as unknown as AgentMuxAgentRuntimeStatus
  }
  let emit: (event: AgentMuxClientEvent) => void, reconcile: () => void
  const client = (runtimeId: string) => ({
    onEvent(consume: typeof emit) { emit = consume; return () => {} },
    runtimeOwnerIdentity: () => ({ runtimeId }),
    agentSession: () => status().session, statusAgent: async () => status(),
  } as unknown as GoalExecutionClient)
  let original = client(runtimeId)
  const reconnect = (runtimeId: string) => { original = client(runtimeId); reconcile() }
  const runtime = {
    ...createGoalRuntime({ clients: () => [{ hostId: author.hostId, client: original }],
      subscribeClients: listener => { reconcile = listener; return () => {} },
      checkIn: async () => ({ known: false, reason: 'Not requested' }) }),
    saveGoalAttention: vi.fn(async () => {}), disableGoalAttention: vi.fn(async () => {}), inspectGoalAttention: vi.fn(async () => null),
    observeContinuousProgress: vi.fn(async (target, tickId, now) => {
      const current = status()
      return { session: { ...current.session, futurePromptIntents: { [target.futureIntentId!]: { operationId: tickId, prompt: '', active: true, message: {} } } },
        observation: current.observation, now, tickId, inputByte: 0 }
    }),
    submitPrompt: vi.fn(async () => { throw Error('Original input receipt lost') }),
  } satisfies ConstructorParameters<typeof GoalPatrolOwner>[1]
  const owner = new GoalPatrolOwner(store, runtime, async () => { throw Error('A notice requires no inspection') }, () => {})
  cleanup.push(() => owner.dispose())
  const wake = (agentSessionId = author.id) => emit({ type: 'agent-status', agentSessionId, state: 'done', evidence: { source: 'native-hook', observedAt: Date.now() } })
  const observe = async () => owner.observe(await read())
  return { id, state, runtime, owner, read, store, wake, observe, reconnect }
}

it('keeps an occupied notice bound to the asking Runtime, retries only the recovered Session and preserves uncertain delivery', async () => {
  const { id, state, runtime, owner, read, wake, observe, reconnect, store } = await fixture('namesake')
  await owner.start()
  await vi.waitFor(async () => expect(await observe()).toMatchObject([{ state: 'prepared', reason: expect.stringContaining('Runtime') }]))
  expect(runtime.saveGoalAttention).not.toHaveBeenCalled()
  expect((await read()).patrols![0]!.attempts).toHaveLength(0)
  reconnect('owner')
  await vi.waitFor(async () => expect(await observe()).toMatchObject([{ state: 'prepared', reason: expect.stringContaining('working') }]))
  const first = (await read()).patrols![0]!.attempts[0]!
  expect(first.target).toMatchObject({ agentSessionId: author.id, hostId: author.hostId, runtimeId: author.runtimeId, runId: 'first' })
  expect(first.agentMuxNote).toContain(JSON.stringify(pending.id))
  expect(first.agentMuxNote).not.toContain(ask.context)
  expect(runtime.submitPrompt).not.toHaveBeenCalled()
  const observations = runtime.observeContinuousProgress.mock.calls.length
  for (let i = 0; i < 500; i++) wake('unrelated-' + i)
  await new Promise(resolve => setImmediate(resolve))
  expect(runtime.observeContinuousProgress).toHaveBeenCalledTimes(observations)
  state.runId = 'recovered'
  const resume = (runtimeId: string) => owner.continue(id, 'choose', 'recover', state.runId, {},
    { actor: { kind: 'agent', id: author.id }, hostId: author.hostId, runtimeId })
  await expect(resume('namesake')).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(runtime.disableGoalAttention).not.toHaveBeenCalled()
  state.busy = false
  await resume('owner')
  await vi.waitFor(async () => expect(await observe()).toMatchObject([{ state: 'unknown' }]))
  expect(runtime.disableGoalAttention).toHaveBeenCalledWith(expect.objectContaining({ expectedRuntimeId: 'owner', operationId: first.operationId }))
  expect(runtime.submitPrompt).toHaveBeenCalledWith(expect.objectContaining({ expectedRuntimeId: 'owner', run: { runId: 'recovered' } }),
    '', expect.any(String), expect.anything(), expect.anything(), undefined, undefined, first.agentMuxNote, 'api')
  await resume('owner')
  const reads = vi.spyOn(store, 'get')
  for (let i = 0; i < 500; i++) wake()
  await new Promise(resolve => setImmediate(resolve))
  expect(reads).not.toHaveBeenCalled()
  expect(runtime.submitPrompt).toHaveBeenCalledTimes(1)
})

it('never sends a queued notice after a new question supersedes it', async () => {
  const { state, owner, read, runtime, store, wake, observe } = await fixture()
  await owner.start()
  await vi.waitFor(async () => expect(await observe()).toMatchObject([{ state: 'prepared', reason: expect.stringContaining('working') }]))
  const current = await read()
  await store.decideGoal(current.id, 'new', { ...ask, basis: goalClosureBasis(current) }, author, current.updatedAt)
  state.busy = false
  wake()
  await vi.waitFor(async () => expect(await observe()).toMatchObject([{ state: 'stale' }]))
  expect(runtime.submitPrompt).not.toHaveBeenCalled()
  expect((await read()).decisionRequests?.at(-1)?.id).toBe('new')
})
