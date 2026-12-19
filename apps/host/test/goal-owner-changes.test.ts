import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { goalTickets } from '../../../packages/demand/test/helpers/goal-tickets.js'
import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDemandStore, demandExecutionReferences, demandResponsibilityScope, type Demand, type DemandStoreChanges } from '@agentmux/demand'
import { observeAgent, type AgentMuxClientEvent } from '@agentmux/core'
import { GoalDelegationAttentionOwner } from '../src/goal-delegation-attention.js'
import { GoalStartResponsibilityOwner } from '../src/goal-start-responsibility.js'
import { GoalResponsibilityOwner } from '../src/goal-responsibility-owner.js'
import { GoalPatrolOwner } from '../src/goal-patrol-owner.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { deliverContinuousProgress } from '../src/continuous-progress-delivery.js'
import { createHostGoals } from '../src/goals.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks()
  if (process.env.AGENTMUX_GOAL_OWNER_RECOVERY_FACTS) await appendFile(process.env.AGENTMUX_GOAL_OWNER_RECOVERY_FACTS,
    JSON.stringify({ case: expect.getState().currentTestName, cleanup: 'confirmed', scope: 'Actual Demand file mutations and scoped Goal event owners; controlled Runtime ports, no installed Runtime claim.' }) + '\n')
})
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes }); return { promise, resolve } }
const kinds = ['attention', 'start', 'responsibility', 'patrol'] as const
type Kind = typeof kinds[number]
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'goal-owner-changes-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const demands = openDemandStore({ root: join(root, 'goals') })
  for (const id of ['goal-a', 'goal-b']) {
    await seedStoredDemand(demands, { id, title: id, sessionIds: ['manager', 'worker'], assigneeSessionIds: ['manager', 'worker'], supervisorSessionId: 'manager', status: 'in_progress' })
    await demands.proposeAlignment(id, { summary: 'Original scope', criteria: [{ id: 'criterion', text: 'Observable result' }], openQuestions: [] })
    await demands.confirmAlignment(id, 1)
  }
  const pending = new Set<Promise<unknown>>()
  for (const method of ['get', 'snapshot', 'preparePatrol', 'prepareDelegationAttention', 'markDelegationAttentionAttempt', 'prepareDispatchAttention', 'markDispatchAttentionAttempt'] as const) {
    const original = demands[method].bind(demands)
    vi.spyOn(demands, method).mockImplementation(((...args: unknown[]) => {
      const result = (original as (...values: unknown[]) => Promise<unknown>)(...args)
      pending.add(result); result.then(() => pending.delete(result), () => pending.delete(result)); return result
    }) as never)
  }
  const settle = async () => {
    for (let quiet = 0; quiet < 3;) {
      await Promise.allSettled([...pending]); await new Promise<void>(yes => setImmediate(yes))
      quiet = pending.size ? 0 : quiet + 1
    }
  }
  let attached: ((host: string) => void) | undefined
  let consume: ((host: string, event: AgentMuxClientEvent) => void) | undefined
  const status = (agentSessionId: string) => {
    const semanticStatus = { state: 'working' as const, source: 'native-hook' as const, observedAt: 1 }
    const run = { runId: agentSessionId === 'manager' ? 'manager-run' : 'worker-run', state: 'running' as const }
    return { session: { agentSessionId, hostId: 'local', providerId: 'codex', workspacePath: root, run, semanticStatus }, run,
      observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, 1) }
  }
  const runtime = {
    observeCoreEvents: (_types: unknown, listener: typeof consume, _selected?: string, attach?: typeof attached) => {
      consume = listener; attached = attach
      return () => { consume = undefined; attached = undefined }
    },
    observeInputOccupation: () => () => {},
    locateGoalAgentHost: vi.fn(() => 'local'),
    observeOriginalRun: vi.fn(async (_host: string, runId: string) => ({ runId, state: 'running' as const })),
    inspectGoalStart: vi.fn(async () => null),
    saveGoalAttention: vi.fn(async () => {}),
    inspectGoalAttention: vi.fn(async () => null),
    observeGoalAgent: vi.fn(async (_host: string, id: string) => status(id)),
    resolveGoalAgent: vi.fn(async (id: string) => ({ hostId: 'local', status: status(id) })),
    agentCreation: vi.fn(async (_host: string, agentSessionId: string) => ({ kind: 'agent', agentSessionId, hostId: 'local', providerId: 'codex', workspacePath: root, run: { runId: 'manager-run' } })),
    observeContinuousProgress: vi.fn(async (_target: unknown, tickId: string, now: number) => ({ session: { agentSessionId: 'manager', hostId: 'local', providerId: 'codex', workspacePath: root, run: { runId: 'manager-run' } },
      observation: observeAgent({ process: 'running', status: { state: 'working', source: 'native-hook', observedAt: now }, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now), tickId, now, inputByte: 0 })),
    submitPrompt: vi.fn(async () => { throw new Error('Index changes must not introduce a Native input.') })
  }
  const read = vi.fn(async (goalId: string) => {
    const goal = (await demands.get(goalId))!
    return { goalId, goalUpdatedAt: goal.updatedAt, delegations: goal.delegations ?? [], dispatches: goal.dispatches ?? [], diskDurability: 'confirmed' as const }
  })
  const observeDelegation = vi.fn(async (_id: string, _item: { operationId: string }) => ({ workerRun: { state: 'running' } }))
  const create = (kind: Kind) => {
    const changed = () => {}
    const owner = kind === 'attention' ? new GoalDelegationAttentionOwner(demands, runtime as never, { observeDelegation } as never, changed)
      : kind === 'start' ? new GoalStartResponsibilityOwner(demands, runtime as never, changed)
      : kind === 'responsibility' ? new GoalResponsibilityOwner(demands, runtime as never, read as never, changed)
      : new GoalPatrolOwner(demands, runtime as never, read as never, changed)
    cleanup.push(async () => { owner.dispose(); await settle() })
    return owner
  }
  const seed = async (kind: Kind) => {
    for (const goalId of ['goal-a', 'goal-b']) {
      if (kind === 'attention') await demands.prepareDelegation(goalId, { operationId: goalId + '-delegation', sourceMessageId: goalId + '-source', hostId: 'local', ownerAgentSessionId: 'manager', workerAgentSessionId: 'worker', ownerRunId: 'manager-run', workerRunId: 'worker-run', threadId: goalId + '-thread', text: 'Original delegated work', alignmentRevision: 1, criterionIds: ['criterion'] }, 'manager')
      else {
        await demands.prepareDispatch(goalId, { operationId: goalId + '-start', agentSessionId: 'worker', hostId: 'local', runId: 'worker-run', execution: 'finite', prompt: 'Original task' })
        if (kind === 'patrol') {
          const goal = (await demands.get(goalId))!
          await demands.preparePatrol(goalId, { operationId: goalId + '-patrol', expectedScope: demandResponsibilityScope(goal), executions: demandExecutionReferences(goal), supervisorAgentSessionId: 'manager', context: 'Frozen original scope', requestedBy: { kind: 'user', id: 'original-user' },
            attempt: { operationId: goalId + '-patrol-input', actionOperationId: goalId + '-patrol', intentId: goalId + '-patrol-input', target: { agentSessionId: 'manager', hostId: 'local', runId: 'manager-run', providerId: 'codex', workspacePath: root }, agentMuxNote: 'Original patrol packet' } })
        }
      }
    }
  }
  const emit = (kind: Kind) => {
    expect(consume).toEqual(expect.any(Function))
    consume!('local', kind === 'patrol' ? { type: 'agent-session', session: { agentSessionId: 'manager', run: { runId: 'manager-run' } } } as AgentMuxClientEvent
      : { type: 'process-state', run: { runId: 'worker-run' }, state: 'running', pid: null, evidence: { source: 'run-process', observedAt: 1 } } as AgentMuxClientEvent)
  }
  return { root, demands, create, seed, emit, settle, runtime, observeDelegation,
    attach: (hostId: string) => attached?.(hostId), event: (event: AgentMuxClientEvent) => consume!('local', event) }
}

it('observes only changed delegations on append and still checks the affected Run, connection and Supervisor', async () => {
  const f = await fixture(), owner = f.create('attention')
  await owner.start()
  const size = 12
  for (let index = 0; index < size; index++) {
    const operationId = 'work-' + index, sourceMessageId = 'source-' + index
    await f.demands.prepareDelegation('goal-a', { operationId, sourceMessageId, hostId: 'local',
      ownerAgentSessionId: 'manager', workerAgentSessionId: 'worker', ownerRunId: 'manager-run',
      workerRunId: 'run-' + index, threadId: 'thread-' + index, text: 'Deliver work', alignmentRevision: 1,
      criterionIds: ['criterion'] }, 'manager')
    await f.demands.linkDelegation('goal-a', operationId, sourceMessageId, 'manager')
    await f.settle()
  }
  expect(f.observeDelegation).toHaveBeenCalledTimes(size)
  f.observeDelegation.mockClear()
  f.event(runEvent('process-state', 'run-3'))
  await f.settle()
  expect(f.observeDelegation.mock.calls.map(([, item]) => item.operationId)).toEqual(['work-3'])
  f.observeDelegation.mockClear()
  f.attach('unrelated')
  await f.settle()
  expect(f.observeDelegation).not.toHaveBeenCalled()
  f.attach('local')
  await f.settle()
  expect(f.observeDelegation).toHaveBeenCalledTimes(size)
  f.observeDelegation.mockClear()
  f.event({ type: 'connection-state', state: 'restored' } as AgentMuxClientEvent)
  await f.settle()
  expect(f.observeDelegation).toHaveBeenCalledTimes(size)
  f.observeDelegation.mockClear()
  await f.demands.update('goal-a', { supervisorSessionId: 'worker' })
  await f.settle()
  expect(f.observeDelegation).toHaveBeenCalledTimes(size)
})

async function responsibilityEvents(count: number, reuseFormerRun = false) {
  const root = await mkdtemp(join(tmpdir(), 'goal-responsibility-events-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const tickets = goalTickets(join(root, 'demands')), { store } = tickets
  const sessions = ['manager', 'former', 'worker', 'review']
  await seedStoredDemand(store, { id: 'goal', title: 'Original work', sessionIds: sessions, assigneeSessionIds: sessions, supervisorSessionId: 'manager', status: 'in_progress' })
  await store.proposeAlignment('goal', { summary: 'Original scope', criteria: [{ id: 'criterion', text: 'Observable result' }], openQuestions: [] })
  const nodes = Array.from({ length: count }, (_, i) => ({ id: 'node-' + i, title: 'Work ' + i, outcome: 'Observable result', check: 'node --test',
    dependsOn: [], criterionIds: ['criterion'], executor: { hostId: 'local', agentSessionId: 'former' } }))
  const manager = { kind: 'agent' as const, id: 'manager' }
  await tickets.revise('goal', { operationId: 'plan', expectedRevision: 0, alignmentRevision: 1, nodes }, manager)
  const prepare = async (id: string, nodeId: string, worker: string) => {
    const value = { operationId: id, sourceMessageId: 'source-' + id, hostId: 'local', ownerAgentSessionId: 'manager', workerAgentSessionId: worker,
      ownerRunId: 'manager-run', workerRunId: worker + '-run', threadId: 'thread-' + id, text: 'Original work', alignmentRevision: 1, criterionIds: ['criterion'], planNodeId: tickets.id(nodeId) }
    await store.prepareDelegation('goal', value, 'manager')
    await store.linkDelegation('goal', id, value.sourceMessageId, 'manager')
  }
  for (const node of nodes) await prepare('old-' + node.id, node.id, 'former')
  const retained = reuseFormerRun ? ['former', 'review'].map(id => ({ ...nodes[0]!, id, executor: { hostId: 'local', agentSessionId: id } })) : []
  await tickets.revise('goal', { operationId: 'replace', expectedRevision: 1, alignmentRevision: 1,
    nodes: [...nodes.map(node => ({ ...node, executor: { hostId: 'local', agentSessionId: 'worker' } })), ...retained] }, manager)
  const report = (id: string, worker: string) => tickets.submit('goal', id, { operationId: 'report-' + id, replyMessageId: 'reply-' + id,
    authorAgentSessionId: worker, grounding: { alignmentRevision: 1, summary: 'Result', checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks.log'], note: '' }] } }, worker)
  await report('old-node-0', 'former')
  await prepare('active', 'node-0', 'worker')
  for (const node of retained) await prepare(node.id, node.id, node.id)
  if (reuseFormerRun) {
    await report('review', 'review')
    await store.collectDelegationReport('goal', 'review', { operationId: 'collect', replyMessageId: 'reply-review' }, manager)
  }
  const saved = (await store.get('goal'))!.delegations!
  const bySource = new Map(saved.map(entry => [entry.sourceMessageId, entry]))
  const dispatches: string[] = [], runs: string[] = [], statuses: string[] = []
  const subscriptions = new Set<(event: AgentMuxClientEvent) => void>()
  const otherHost = new Set<(event: AgentMuxClientEvent) => void>()
  const originalRuns = new Map<string, { runId: string; state: 'running' | 'exited' }>()
  const runFor = (id: string) => originalRuns.get(id) ?? { runId: id + '-run', state: 'running' }
  const observedAt = Date.now()
  const changed = vi.fn(), duringRead = vi.fn(), unavailable = new Set<string>()
  const client = {
    agentSession: (agentSessionId: string) => ({ agentSessionId, hostId: 'local', run: runFor(agentSessionId) }),
    onEvent(listener: (event: AgentMuxClientEvent) => void) { subscriptions.add(listener); return () => subscriptions.delete(listener) },
    runtimeSubject: async ({ runId }: { runId: string }) => { runs.push(runId); return { run: { runId, state: 'running' } } },
    statusAgent: async (id: string) => {
      statuses.push(id)
      if (unavailable.has(id)) throw new Error('Original status unavailable')
      const run = runFor(id), semanticStatus = { state: 'working' as const, source: 'native-hook' as const, observedAt }
      return { session: { agentSessionId: id, hostId: 'local', run, semanticStatus }, run, observation: observeAgent({ process: 'running', status: semanticStatus,
        timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, Date.now()) }
    }
  }
  const peers: Array<{ hostId: string; client: typeof client }> = [{ hostId: 'other', client: { ...client,
    agentSession: () => { throw new Error('No local Session belongs to this Host') },
    onEvent(listener) { otherHost.add(listener); return () => otherHost.delete(listener) } } }]
  const host = createHostGoals({ configurationPath: join(root, 'configuration.json'), projects: async () => [], changed,
    clients: () => peers as never,
    runtime: () => ({ client, ownerIdentity: () => tickets.owner }) as never,
    coreCall: async (hostId, method, params) => {
      if (method !== 'message.dispatch.read' || hostId !== 'local') throw new Error('Unexpected operation: ' + method)
      const { sourceMessageId } = params as { sourceMessageId: string }
      dispatches.push(sourceMessageId)
      duringRead(sourceMessageId)
      if (unavailable.has(sourceMessageId)) throw new Error('Original dispatch offline')
      const d = bySource.get(sourceMessageId)!
      return { source: { delivery: { state: 'delivered' }, envelope: { operationId: d.operationId, messageId: sourceMessageId, threadId: d.threadId, body: d.text, replyTo: null,
        sender: { kind: 'agent-session', agentSessionId: d.ownerAgentSessionId }, senderSessionId: d.ownerAgentSessionId, senderRunId: d.ownerRunId,
        recipient: { kind: 'agent-session', agentSessionId: d.workerAgentSessionId }, recipientSessionId: d.workerAgentSessionId, recipientRunId: d.workerRunId } }, replies: [] } as never
    } })
  cleanup.push(() => host.dispose())
  const reads = vi.spyOn(host.demands, 'get')
  const observe = vi.spyOn(GoalResponsibilityOwner.prototype, 'observe')
  const settle = async () => {
    let previous = -1
    while (reads.mock.calls.length !== previous) {
      previous = reads.mock.calls.length
      await Promise.all(reads.mock.results.map(item => item.value))
      await new Promise<void>(yes => setImmediate(yes))
    }
    await Promise.all(observe.mock.results.map(item => item.value))
  }
  const emit = (event: AgentMuxClientEvent, hostId: 'local' | 'other' = 'local') => {
    const readers = hostId === 'local' ? subscriptions : otherHost
    expect(readers.size).toBeGreaterThan(0)
    for (const listener of readers) listener(event)
  }
  const send = async (event: AgentMuxClientEvent, hostId: 'local' | 'other' = 'local') => {
    dispatches.length = runs.length = statuses.length = 0
    reads.mockClear(); observe.mockClear(); changed.mockClear()
    emit(event, hostId)
    await settle()
    return { dispatches: [...dispatches], runs: [...runs], statuses: statuses.slice().sort(), reads: reads.mock.calls.length }
  }
  await host.start(); await settle()
  const status = (agentSessionId: string) => ({ type: 'agent-status' as const, agentSessionId, state: 'working' as const, evidence: { source: 'native-hook' as const, observedAt: Date.now() } })
  const input = (agentSessionId: string) => ({ type: 'agent-input', receipt: { ref: { key: { agentSessionId } } } } as AgentMuxClientEvent)
  const owner = observe.mock.contexts[0] as GoalResponsibilityOwner
  return { host, saved, dispatches, runs, current: () => owner.current('goal'), nodes, settle, send, emit, duringRead, status, input, unavailable, changed, peers, client, originalRuns }
}

function runEvent(type: 'process-state' | 'run-removed', runId: string, agentSessionId?: string): AgentMuxClientEvent {
  const run = { runId }, identity = { run, ...(agentSessionId ? { agentSessionId } : {}) }
  return type === 'process-state' ? { ...identity, type, state: 'exited', pid: null, evidence: { source: 'run-process', observedAt: Date.now(), run } }
    : { ...identity, type, evidence: { source: 'user', observedAt: Date.now(), run } }
}

async function resumedResponsibility() {
  const work = await responsibilityEvents(1)
  const { host, client, originalRuns } = work
  const manager = { actor: { kind: 'agent' as const, id: 'manager' }, hostId: 'local', runId: 'manager-run' }
  const nativeHandle = { kind: 'provider', providerId: 'codex', sessionId: 'worker-context' }
  const run = { runId: 'resumed-worker' }, stateEnteredAt = Date.now() - 1000
  originalRuns.set('worker', { ...run, state: 'running' })
  const status = client.statusAgent
  const original = client.runtimeSubject
  let confirmed = true
  vi.spyOn(client, 'runtimeSubject').mockImplementation(async target => ({
    ...await original(target), run: { runId: target.runId, state: target.runId === 'worker-run' ? 'exited' : 'running' }
  }))
  const statuses = vi.spyOn(client, 'statusAgent').mockImplementation(async id => {
    const value = await status(id)
    if (id !== 'worker') return value
    const semanticStatus = { ...value.session.semanticStatus, stateEnteredAt, currentActivityRevision: 7 }
    const currentRun = { runId: value.run.runId }
    return { ...value, run: { ...value.run, agentSessionId: id }, runReplacement: 'none',
      session: { ...value.session, providerId: 'codex', nativeHandle, semanticStatus,
        nativeBinding: { run: currentRun, source: 'semantic-resume-target', observedAt: stateEnteredAt },
        ...(confirmed ? { continuity: { kind: 'resumed', operationId: 'resume', agentSessionId: id,
          previousRun: { runId: 'worker-run' }, newRun: currentRun, nativeTarget: nativeHandle } } : {}) },
      observation: observeAgent({ process: value.run.state, status: semanticStatus, timelineCapability: 'complete-events',
        awaitingRequest: false, terminalCapabilityUnverified: false }, Date.now()) }
  })
  const read = async () => (await host.goalDelegations.call('goal.delegations', { goalId: 'goal' }, {}, manager)).responsibility!
  const before = await read(), row = before.executions.find(item => item.execution.operationId === 'active')!
  expect(row).toMatchObject({ execution: { runId: 'worker-run' }, resumedRunId: run.runId, binding: 'confirmed',
    phase: 'executing', basis: { stateEnteredAt, activityRevision: 7 } })
  const progress = { operationId: 'wait', execution: row.execution, expectedScope: before.scope, phase: 'waiting-external' as const,
    summary: 'Waiting for review', evidence: ['review.log'], nextAction: 'Check the review',
    waiting: { reference: 'review.log', resumeWhen: 'The reviewer answers' } }
  return { ...work, manager, read, row, progress, statuses, loseProof: () => { confirmed = false } }
}

it.each(['progress', 'patrol'] as const)('writes the resumed worker basis to its original execution through %s', async route => {
  const { host, manager, read, row, progress, statuses, settle } = await resumedResponsibility()
  const save = vi.spyOn(host.demands, route === 'progress' ? 'recordProgress' : 'recordPatrolReport')
  if (route === 'patrol') {
    const goal = (await host.demands.get('goal'))!
    await host.demands.preparePatrol('goal', { operationId: 'patrol', expectedScope: progress.expectedScope,
      executions: demandExecutionReferences(goal), supervisorAgentSessionId: 'manager', context: 'Inspect workers',
      requestedBy: { kind: 'user', id: 'person' } })
    await settle()
  }
  statuses.mockClear()
  const write = () => route === 'progress'
    ? host.goalDelegations.call('goal.progress', { goalId: 'goal', progress }, {}, manager)
    : host.goalDelegations.call('goal.patrol.report', { goalId: 'goal', patrolOperationId: 'patrol', report: {
      operationId: 'report', summary: 'External review pending', progress: [progress],
      grounding: { alignmentRevision: 1, summary: 'Pending', checks: [{ criterionId: 'criterion', outcome: 'unknown', evidence: [], note: 'Pending' }] },
      nextOwner: { kind: 'external', agentSessionId: null, action: 'Return review' } } }, {}, manager)
  const result = await write()
  expect(result.progressUpdates).toMatchObject([{ ...progress, basis: row.basis, managerVerified: true, reportingRunId: manager.runId }])
  expect(statuses.mock.calls.filter(([id], index) => id === 'worker' && statuses.mock.invocationCallOrder[index]! < save.mock.invocationCallOrder[0]!)).toHaveLength(1)
  expect((await read()).executions.at(-1)).toMatchObject({ execution: row.execution, resumedRunId: 'resumed-worker', phase: 'waiting-external', alert: null })
  expect((await write()).progressUpdates).toEqual(result.progressUpdates)
  await settle()
})

it('keeps the original worker authority and rejects waiting after the resumed proof disappears', async () => {
  const { host, progress, manager, loseProof, settle } = await resumedResponsibility()
  const write = (authority: typeof manager) => host.goalDelegations.call('goal.progress', { goalId: 'goal', progress }, {}, authority)
  await expect(write({ ...manager, actor: { kind: 'agent', id: 'worker' }, runId: 'resumed-worker' })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  loseProof()
  await expect(write(manager)).rejects.toThrow(/observed original state basis/)
  expect((await host.demands.get('goal'))!.progressUpdates).toBeUndefined()
  const { waiting: _waiting, ...input } = progress
  const result = await host.goalDelegations.call('goal.progress', { goalId: 'goal', progress: { ...input, phase: 'blocked' } }, {}, manager)
  expect(result.progressUpdates).toMatchObject([{ phase: 'blocked', basis: { stateEnteredAt: null } }])
  await settle()
})

it('observes a resumed worker exit from its exact Run event without touching unrelated Hosts', async () => {
  const { originalRuns, send, current } = await resumedResponsibility()
  const ended = runEvent('process-state', 'resumed-worker')
  originalRuns.set('worker', { runId: 'resumed-worker', state: 'exited' })
  expect((await send(ended, 'other')).reads).toBe(0)
  expect((await send(ended)).statuses).toEqual(['manager', 'worker'])
  expect(current()?.executions).toMatchObject([{ execution: { runId: 'worker-run' }, resumedRunId: 'resumed-worker', phase: 'ended' }])
})

it.each(['process-state', 'run-removed'] as const)('retains the resumed wait route through a status gap until replacement or closure on %s', async type => {
  const { host, manager, progress, current, send, status, settle, unavailable, originalRuns } = await resumedResponsibility()
  await host.goalDelegations.call('goal.progress', { goalId: 'goal', progress }, {}, manager)
  await settle()
  expect(current()?.executions[0]?.phase).toBe('waiting-external')
  unavailable.add('worker')
  await send(status('worker'))
  await host.demands.update('goal', { description: 'Keep this assignment' })
  await settle()
  expect(current()?.executions[0]?.phase).toBe('unknown')
  expect(current()?.executions[0]?.resumedRunId).toBeUndefined()
  unavailable.clear()
  const event = runEvent(type, 'resumed-worker')
  originalRuns.set('worker', { runId: 'resumed-worker', state: 'exited' })
  expect((await send(event, 'other')).reads).toBe(0)
  expect((await send(event)).statuses).toEqual(['manager', 'worker'])
  expect(current()?.executions[0]).toMatchObject({ resumedRunId: 'resumed-worker', phase: 'ended' })
  originalRuns.set('worker', { runId: 'next-worker', state: 'running' })
  await send(status('worker'))
  expect(current()?.executions[0]?.resumedRunId).toBe('next-worker')
  expect((await send(event)).reads).toBe(0)
  await host.demands.update('goal', { status: 'cancelled' })
  await settle()
  expect((await send(runEvent(type, 'next-worker'))).reads).toBe(0)
})

it.each([['process-state', undefined], ['process-state', 'former'], ['run-removed', undefined], ['run-removed', 'former']] as const)(
  'observes the exact Supervisor Run on %s with Session %s after its old Ticket was reassigned', async (type, id) => {
    const { host, current, settle, send, originalRuns, changed } = await responsibilityEvents(1)
    await host.demands.update('goal', { supervisorSessionId: 'former' }); await settle()
    expect(current()?.supervisor).toMatchObject({ agentSessionId: 'former', runId: 'former-run', state: 'busy' })
    const event = runEvent(type, 'former-run', id)
    originalRuns.set('former', { runId: 'former-run', state: 'exited' })
    const ignored = { dispatches: [], runs: [], statuses: [], reads: 0 }
    expect(await send(event, 'other')).toEqual(ignored)
    expect(await send(runEvent(type, 'manager-run', id ? 'manager' : undefined))).toEqual(ignored)
    expect(await send(event)).toEqual({ dispatches: ['source-active'], runs: ['worker-run'], statuses: ['former', 'worker'], reads: 1 })
    expect(current()?.supervisor).toMatchObject({ agentSessionId: 'former', hostId: 'local', runId: 'former-run', state: 'ended' })
    expect(changed).toHaveBeenCalledWith(['goal'])
  })

it('retains Supervisor Run routing through an observation gap, then releases the old Run and role', async () => {
  const { host, current, settle, send, originalRuns, unavailable } = await responsibilityEvents(8)
  const active = { dispatches: ['source-active'], runs: ['worker-run'], statuses: ['manager', 'worker'], reads: 1 }
  const ignored = { dispatches: [], runs: [], statuses: [], reads: 0 }
  const old = runEvent('process-state', 'manager-run', 'manager')
  unavailable.add('manager')
  expect(await send(old)).toEqual(active)
  expect(current()?.supervisor.state).toBe('unknown')
  await host.demands.update('goal', { description: 'Keep the same responsibility' }); await settle()
  unavailable.clear()
  originalRuns.set('manager', { runId: 'replacement', state: 'running' })
  expect(await send(runEvent('run-removed', 'manager-run'))).toEqual(active)
  expect(current()?.supervisor).toMatchObject({ runId: 'replacement', state: 'busy' })
  expect(await send(old)).toEqual(ignored)
  const replacement = runEvent('process-state', 'replacement')
  expect(await send(replacement)).toEqual(active)
  await host.demands.update('goal', { supervisorSessionId: 'former' }); await settle()
  expect(await send(replacement)).toEqual(ignored)
  const former = runEvent('run-removed', 'former-run')
  expect(await send(former)).toEqual({ ...active, statuses: ['former', 'worker'] })
  await host.demands.update('goal', { status: 'cancelled' }); await settle()
  expect(await send(former)).toEqual(ignored)
})

it('keeps Supervisor Run routing independent of a live worker sharing that Run', async () => {
  const { host, settle, send, originalRuns, status, current } = await responsibilityEvents(1, true)
  await host.demands.update('goal', { supervisorSessionId: 'former' }); await settle()
  const shared = runEvent('run-removed', 'former-run')
  const active = { dispatches: ['source-active', 'source-former', 'source-review'], runs: ['worker-run', 'former-run', 'review-run'],
    statuses: ['former', 'review', 'worker'], reads: 1 }
  expect(await send(shared)).toEqual(active)
  originalRuns.set('former', { runId: 'replacement', state: 'running' })
  expect(await send(status('former'))).toEqual(active)
  expect(current()?.supervisor.runId).toBe('replacement')
  expect(await send(shared)).toEqual(active)
  const replacement = runEvent('run-removed', 'replacement')
  expect(await send(replacement)).toEqual(active)
  await host.demands.remove('goal'); await settle()
  for (const event of [shared, replacement]) expect(await send(event)).toEqual({ dispatches: [], runs: [], statuses: [], reads: 0 })
})

it.each([1, 8])('observes current responsibilities without reopening %i replaced attempts on each Core event', async count => {
  const { host, saved, dispatches, runs, current, nodes, settle, send, status, input, changed } = await responsibilityEvents(count)
  const active = { dispatches: ['source-active'], runs: ['worker-run'], statuses: ['manager', 'worker'], reads: 1 }
  const ignored = { dispatches: [], runs: [], statuses: [], reads: 0 }
  expect(await send(status('worker'))).toEqual(active)
  expect(await send(status('former'))).toEqual(ignored)
  expect(await send(input('former'))).toEqual(ignored)
  expect(await send({ type: 'process-state', run: { runId: 'former-run' }, state: 'exited' } as AgentMuxClientEvent)).toEqual(ignored)
  expect(await send({ type: 'dispatch-changed', sourceMessageId: 'source-old-node-0' } as AgentMuxClientEvent)).toEqual(ignored)
  const user = { kind: 'user' as const, id: 'original-user' }
  dispatches.length = runs.length = 0
  const result = await host.goalDelegations.call('goal.delegations', { goalId: 'goal' }, { principal: user }, { actor: user })
  expect(dispatches).toEqual(saved.map(entry => entry.sourceMessageId))
  expect(runs).toEqual(saved.map(entry => entry.workerRunId))
  expect(result.delegations[0]?.report?.replyMessageId).toBe('reply-old-node-0')
  expect(result.responsibility!.executions.map(row => [row.execution.operationId, row.binding, row.phase])).toEqual([
    ...nodes.map(node => ['old-' + node.id, 'confirmed', 'closed']), ['active', 'confirmed', 'executing']])
  expect(changed).not.toHaveBeenCalled()
  expect(await send(input('worker'))).toEqual(active)
  expect(changed).not.toHaveBeenCalled()
  await host.demands.update('goal', { supervisorSessionId: 'former' }); await settle()
  expect(await send(status('former'))).toEqual({ ...active, statuses: ['former', 'worker'] })
  expect(current()?.supervisor).toMatchObject({ agentSessionId: 'former', runId: 'former-run' })
}, 30_000)

it('shares the original Supervisor status with its active Run and rechecks missing or conflicting Hosts', async () => {
  const { host, settle, current, send, status, unavailable, peers, client } = await responsibilityEvents(1, true)
  await host.demands.update('goal', { supervisorSessionId: 'former' }); await settle()
  const related = ['former', 'review', 'worker']
  expect((await send(status('former'))).statuses).toEqual(related)
  expect(current()?.supervisor).toMatchObject({ hostId: 'local', agentSessionId: 'former', runId: 'former-run' })
  unavailable.add('former')
  expect((await send(status('worker'))).statuses).toEqual(related)
  expect(current()?.supervisor).toMatchObject({ state: 'unknown', reason: expect.stringContaining('Original status unavailable') })
  expect(current()?.executions[1]).toMatchObject({ execution: { operationId: 'former' }, phase: 'unknown', binding: 'confirmed' })
  unavailable.clear()
  const other = { ...client, statusAgent: vi.fn(client.statusAgent) }
  peers.push({ hostId: 'remote', client: other })
  expect((await send(status('former'))).statuses).toEqual(related)
  expect(current()?.supervisor).toMatchObject({ state: 'unknown' })
  expect(current()?.executions[1]).toMatchObject({ execution: { operationId: 'former' }, phase: 'executing' })
  expect(other.statusAgent).not.toHaveBeenCalled()
  peers.pop()
  expect((await send(status('former'))).statuses).toEqual(related)
  expect(current()?.supervisor).toMatchObject({ hostId: 'local', agentSessionId: 'former', runId: 'former-run' })
})

it('keeps the same Run on another live Ticket, collected work awaiting review and unknown original input', async () => {
  const { current, send, status, input, changed, unavailable } = await responsibilityEvents(1, true)
  const related = { dispatches: ['source-active', 'source-former', 'source-review'], runs: ['worker-run', 'former-run', 'review-run'],
    statuses: ['former', 'manager', 'review', 'worker'], reads: 1 }
  unavailable.add('source-active')
  expect(await send(input('former'))).toEqual(related)
  expect(current()?.executions).toMatchObject([
    { execution: { operationId: 'active' }, binding: 'unconfirmed', phase: 'unknown', reason: 'Original dispatch offline' },
    { execution: { operationId: 'former' }, binding: 'confirmed', phase: 'executing' },
    { execution: { operationId: 'review' }, binding: 'confirmed', phase: 'result-review' }])
  expect(changed).toHaveBeenCalledWith(['goal'])
  unavailable.clear()
  expect(await send(status('review'))).toEqual(related)
  expect(current()?.executions[0]).toMatchObject({ binding: 'confirmed', phase: 'executing' })
  expect(changed).toHaveBeenCalledWith(['goal'])
})

it('rechecks current receipts once when status and input change during an original dispatch read', async () => {
  const { send, emit, current, input, status, duringRead, unavailable } = await responsibilityEvents(1)
  duringRead.mockImplementationOnce(() => {
    unavailable.add('source-active')
    emit(status('worker')); emit(input('worker'))
  }).mockImplementationOnce(() => unavailable.clear())
  expect(await send(status('worker'))).toEqual({ dispatches: ['source-active', 'source-active'], runs: ['worker-run', 'worker-run'],
    statuses: ['manager', 'manager', 'worker', 'worker'], reads: 2 })
  expect(current()?.executions).toMatchObject([{ execution: { operationId: 'active' }, binding: 'confirmed', phase: 'executing' }])
})

it('publishes exact changed records and tombstones from the acknowledged Demand revision', async () => {
  const f = await fixture(), received: Array<{ revision: number; ids: readonly string[]; records: DemandStoreChanges }> = []
  const off = f.demands.subscribe((snapshot, ids, records) => { received.push({ revision: snapshot.revision, ids, records }) })
  try {
    const updated = await f.demands.update('goal-a', { description: 'Changed original work' })
    expect(received.at(-1)).toEqual({ revision: updated.revision, ids: ['goal-a'], records: new Map([['goal-a', updated.demand]]) })
    const removed = await f.demands.remove('goal-a')
    expect(received.at(-1)).toEqual({ revision: removed.revision, ids: ['goal-a'], records: new Map([['goal-a', null]]) })
    expect((await f.demands.get('goal-b'))!.title).toBe('goal-b')
  } finally { off() }
})

it.each(kinds)('%s updates one Goal without reading unrelated published history and preserves a shared execution index on removal', async kind => {
  const f = await fixture(); await f.seed(kind)
  let unrelatedReads = 0
  const originalSubscribe = f.demands.subscribe.bind(f.demands)
  vi.spyOn(f.demands, 'subscribe').mockImplementation(listener => originalSubscribe((snapshot, ids, changes) => {
    const demands = snapshot.demands.map(goal => goal.id === 'goal-b' ? new Proxy(goal, { get(target, field, receiver) {
      if (['delegations', 'dispatches', 'patrols', 'progressUpdates', 'grounding', 'alignment'].includes(String(field))) unrelatedReads++
      return Reflect.get(target, field, receiver)
    } }) : goal)
    listener({ ...snapshot, demands }, ids, changes)
  }))
  const owner = f.create(kind); await owner.start(); await f.settle()
  unrelatedReads = 0
  await f.demands.update('goal-a', { description: 'Related original change' }); await f.settle()
  expect(unrelatedReads).toBe(0)
  await f.demands.remove('goal-a'); await f.settle()
  expect(unrelatedReads).toBe(0)
  vi.mocked(f.demands.get).mockClear()
  f.emit(kind); await f.settle()
  expect(f.demands.get).toHaveBeenCalledWith('goal-b')
  expect(f.demands.get).not.toHaveBeenCalledWith('goal-a')
  expect(f.runtime.submitPrompt).not.toHaveBeenCalled()
})

it.each(kinds)('%s does not resurrect a removed Goal when its initial snapshot finishes after a newer mutation', async kind => {
  for (const result of ['snapshot', 'error'] as const) {
    const f = await fixture(); await f.seed(kind)
    const original = await f.demands.snapshot(), entered = deferred(), release = deferred()
    const failure = 'Original startup read failed late'
    vi.mocked(f.demands.snapshot).mockImplementationOnce(async () => { entered.resolve(); await release.promise; if (result === 'error') throw new Error(failure); return original })
    const owner = f.create(kind), starting = owner.start()
    await entered.promise
    await f.demands.remove('goal-a')
    release.resolve(); await starting; await f.settle()
    vi.mocked(f.demands.get).mockClear()
    f.emit(kind); await f.settle()
    expect(f.demands.get).toHaveBeenCalledWith('goal-b')
    expect(f.demands.get).not.toHaveBeenCalledWith('goal-a')
    expect(f.runtime.submitPrompt).not.toHaveBeenCalled()
    const goal = (await f.demands.get('goal-b'))!
    const observed = owner instanceof GoalDelegationAttentionOwner ? await owner.observe(goal.id, goal.delegations![0]!)
      : owner instanceof GoalStartResponsibilityOwner ? await owner.observe(goal, goal.dispatches![0]!)
      : owner instanceof GoalPatrolOwner ? await owner.observe(goal)
      : await owner.observe(goal, { delegations: goal.delegations ?? [] })
    expect(JSON.stringify(observed) ?? '').not.toContain(failure)
  }
})

it.each(kinds)('%s resynchronizes the same shared file on a real external revision gap without retaining the removed target', async kind => {
  const f = await fixture(); await f.seed(kind)
  const owner = f.create(kind); await owner.start(); await f.settle()
  const before = await f.demands.snapshot(), external = openDemandStore({ root: join(f.root, 'goals') })
  const events: Array<{ revision: number; ids: readonly string[] }> = []
  const off = f.demands.subscribe((snapshot, ids) => { events.push({ revision: snapshot.revision, ids }) })
  try {
    await external.remove('goal-a')
    expect(events).toEqual([])
    await f.demands.update('goal-b', { description: 'Original shared-file mutation' }); await f.settle()
    expect(events).toEqual([{ revision: before.revision + 2, ids: ['goal-b'] }])
    vi.mocked(f.demands.get).mockClear()
    f.emit(kind); await f.settle()
    expect(f.demands.get).toHaveBeenCalledWith('goal-b')
    expect(f.demands.get).not.toHaveBeenCalledWith('goal-a')
    expect(f.runtime.submitPrompt).not.toHaveBeenCalled()
  } finally { off() }
})

it.each(['local', 'external'] as const)('Goal progress reads only its changed Goal loops and cancels its pending original admission in the same %s mutation delivery', async origin => {
  const f = await fixture(), store = ContinuousProgressLoopStore.forUserData(f.root)
  const session = { agentSessionId: 'manager', hostId: 'local', providerId: 'codex', workspacePath: f.root, run: { runId: 'manager-run' } }
  const manager = new ContinuousProgressLoopManager(store, async () => 'skipped', () => 0,
    async (_loop, tickId, now) => ({ session, observation: observeAgent({ process: 'running', status: { state: 'done', source: 'native-hook', observedAt: 1 }, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now), tickId, now, inputByte: 0 }), undefined,
    { read: id => f.demands.get(id), subscribe: listener => f.demands.subscribe((snapshot, _ids, changes) => listener(changes, snapshot.revision, snapshot.demands)), inspectInitial: async () => 'unconfirmed' })
  cleanup.push(() => manager.stop())
  const loop = await manager.prepareGoal({ ...session, goalId: 'goal-a', alignmentRevision: 1, intervalMs: 60_000, operationId: 'goal-a-start', prompt: 'goal-a' })
  const unrelated = await manager.create({ ...session, agentSessionId: 'unrelated-session', intervalMs: 60_000, operationId: 'unrelated-loop', prompt: 'Unrelated retained work' })
  const clone = vi.spyOn(globalThis, 'structuredClone')
  await f.demands.update('goal-a', { description: 'Related description' })
  expect(await manager.listGoals('goal-a')).toMatchObject([{ loopId: loop.loopId }])
  expect(clone.mock.calls.some(([value]) => value && typeof value === 'object' && 'loopId' in value && value.loopId === unrelated.loopId)).toBe(false)
  clone.mockRestore()
  const entered = deferred(), release = deferred()
  let signal: AbortSignal | undefined, synchronousCancellation: boolean | undefined, nativeInputs = 0
  const off = f.demands.subscribe(() => { if (signal) synchronousCancellation = signal.aborted })
  try {
    const sending = manager.submitGoalInitial({ hostId: session.hostId, agentSessionId: session.agentSessionId }, 'goal-a', loop.loopId, 'goal-a-start', loop.initialDelivery!.prompt, loop.initialDelivery!.condition,
      async (_current, originalSignal) => { signal = originalSignal; entered.resolve(); await release.promise; originalSignal.throwIfAborted(); nativeInputs++ })
    const outcome = sending.then(value => ({ value }), error => ({ error }))
    await entered.promise
    if (origin === 'local') await f.demands.update('goal-a', { status: 'blocked' })
    else {
      const external = openDemandStore({ root: join(f.root, 'goals') })
      await external.update('goal-a', { status: 'blocked' })
      expect(signal!.aborted).toBe(false)
      await f.demands.update('goal-b', { description: 'Local mutation after external source change' })
    }
    expect(synchronousCancellation).toBe(true)
    release.resolve()
    expect(await outcome).toMatchObject({ error: { message: 'Goal goal-a: blocked; review the original Goal.' } })
    expect(nativeInputs).toBe(0)
    expect(await manager.listGoals('goal-a')).toMatchObject([{ loopId: loop.loopId, status: 'paused', lastDecision: 'Goal goal-a: blocked; review the original Goal.' }])
    expect(manager.list({ hostId: 'local', agentSessionId: 'unrelated-session' })).toMatchObject([{ loopId: unrelated.loopId, status: 'active' }])
  } finally { release.resolve(); off() }
})

it('Goal read gaps skip one occurrence without pausing the durable arrangement and recover on the next due check', async () => {
  const f = await fixture(), store = ContinuousProgressLoopStore.forUserData(f.root)
  let now = 0, unavailable = false, reads = 0
  const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: 1 }
  const session = { agentSessionId: 'manager', hostId: 'local', providerId: 'codex', workspacePath: f.root, run: { runId: 'manager-run' }, semanticStatus }
  const delivered = vi.fn(async () => 'sent' as const)
  const manager = new ContinuousProgressLoopManager(store, delivered, () => now,
    async (_loop, tickId, time) => ({ session, observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, time), tickId, now: time, inputByte: 0 }), undefined,
    { read: async id => { reads++; if (unavailable) throw new Error('Temporary Goal read failure'); return f.demands.get(id) }, inspectInitial: async () => 'confirmed' })
  cleanup.push(() => manager.stop())
  const loop = await manager.prepareGoal({ ...session, goalId: 'goal-a', alignmentRevision: 1, intervalMs: 60_000, operationId: 'goal-gap-start', prompt: 'goal-a' })
  await manager.initialGoalInput(session, loop.loopId, 'goal-gap-start', 'confirm')
  expect(manager.inspectLoop(loop.loopId)?.status).toBe('active')
  unavailable = true; now = 60_000
  await manager.check(now)
  expect(delivered).not.toHaveBeenCalled()
  expect(manager.inspectLoop(loop.loopId)).toMatchObject({ status: 'active', lastDecision: expect.stringContaining('unconfirmed') })
  expect(await store.load()).toMatchObject([{ loopId: loop.loopId, status: 'active' }])
  const readsAtGap = reads
  unavailable = false; now = 120_000
  await manager.check(now)
  expect(reads).toBeGreaterThan(readsAtGap)
  expect(delivered).toHaveBeenCalledTimes(1)
  expect(manager.inspectLoop(loop.loopId)).toMatchObject({ status: 'active', lastOutcome: 'sent' })
})

it.each(['cancelled', 'blocked', 'scope-changed', 'session-removed'] as const)('confirmed Goal %s still ends or pauses its exact arrangement', async change => {
  const f = await fixture(), store = ContinuousProgressLoopStore.forUserData(f.root)
  let now = 0
  const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: 1 }
  const session = { agentSessionId: 'manager', hostId: 'local', providerId: 'codex', workspacePath: f.root, run: { runId: 'manager-run' }, semanticStatus }
  const read = async (id: string): Promise<Demand> => {
    const goal = (await f.demands.get(id))!
    if (now === 0) return goal
    return change === 'cancelled' ? { ...goal, status: 'cancelled' }
      : change === 'blocked' ? { ...goal, status: 'blocked' }
      : change === 'scope-changed' ? { ...goal, alignment: { ...goal.alignment!, revision: goal.alignment!.revision + 1 } }
      : { ...goal, sessionIds: goal.sessionIds.filter(id => id !== session.agentSessionId) }
  }
  const delivered = vi.fn(async () => 'sent' as const)
  const manager = new ContinuousProgressLoopManager(store, delivered, () => now,
    async (_loop, tickId, time) => ({ session, observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, time), tickId, now: time, inputByte: 0 }), undefined,
    { read, inspectInitial: async () => 'confirmed' })
  cleanup.push(() => manager.stop())
  const loop = await manager.prepareGoal({ ...session, goalId: 'goal-a', alignmentRevision: 1, intervalMs: 60_000, operationId: 'confirmed-goal-change', prompt: 'goal-a' })
  await manager.initialGoalInput(session, loop.loopId, 'confirmed-goal-change', 'confirm')
  now = 60_000
  await manager.check(now)
  expect(delivered).not.toHaveBeenCalled()
  const status = change === 'cancelled' ? 'stopped' : 'paused'
  expect(manager.inspectLoop(loop.loopId)?.status).toBe(status)
  expect(await store.load()).toMatchObject([{ loopId: loop.loopId, status }])
})

it('fences the original Supervisor at the last delivery cut after another owner changes an unplanned Goal', async () => {
  const f = await fixture(), store = ContinuousProgressLoopStore.forUserData(f.root)
  const external = openDemandStore({ root: join(f.root, 'goals') })
  const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: 1 }
  const session = { agentSessionId: 'manager', hostId: 'local', providerId: 'codex', workspacePath: f.root, run: { runId: 'manager-run' }, semanticStatus }
  let now = 0
  const observe = async (_loop: unknown, tickId: string, at: number) => ({ session, tickId, now: at, inputByte: 0,
    observation: observeAgent({ process: 'running', status: semanticStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, at) })
  const submitPrompt = vi.fn(async () => {})
  const manager = new ContinuousProgressLoopManager(store, (...args) => deliverContinuousProgress({ submitPrompt,
    observeContinuousProgress: async (target, operationId, at) => {
      const retained = (await store.load()).find(record => record.loopId === loop.loopId)!
      expect(retained.pendingCompletion?.operationId).toBe(operationId)
      await external.update('goal-a', { supervisorSessionId: 'worker' })
      return await observe(target, operationId, at)
    }
  }, ...args), () => now, observe, undefined, { read: id => f.demands.get(id), inspectInitial: async () => 'confirmed' })
  cleanup.push(() => manager.stop())
  const loop = await manager.prepareGoal({ ...session, goalId: 'goal-a', alignmentRevision: 1, intervalMs: 60_000, operationId: 'old-supervisor-start', prompt: 'goal-a' })
  await manager.initialGoalInput(session, loop.loopId, 'old-supervisor-start', 'confirm')
  now = 60_000; await manager.check(now)
  expect(submitPrompt).not.toHaveBeenCalled()
  expect(await store.load()).toMatchObject([{ loopId: loop.loopId, agentSessionId: 'manager', status: 'paused', lastOutcome: 'skipped', lastDecision: expect.stringContaining('current Supervisor') }])
  expect(manager.inspectLoop(loop.loopId)?.pendingCompletion).toBeUndefined()
})
