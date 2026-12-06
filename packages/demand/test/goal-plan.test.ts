import { parseGoalWorkflowReviewInput } from '../src/delegations.js'
import { goalTickets } from './helpers/goal-tickets.js'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDemandStore } from '../src/demand-store.js'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { parseDemandDelegations, type DemandDelegationIntent } from '../src/delegations.js'
import { goalPlanDelegationIssue, goalPlanState, projectGoalPlan, type GoalPlanNodeInput } from '../src/goal-plan.js'
import { goalAdvanceActionContext, goalAdvancement } from '../src/goal-patrol.js'
import { goalClosureBasis } from '../src/goal-grounding.js'
import { demandExecutionReferences, demandResponsibilityScope } from '../src/responsibility.js'

/**
 * A Goal plan is a dependency graph inside one Goal. Node state comes only from the plan, this
 * Goal's delegations and review verdicts; execution and threads stay with the delegation owner.
 */
let root: string, store: ReturnType<typeof openDemandStore>
let tickets: ReturnType<typeof goalTickets>
const supervisor = { kind: 'agent' as const, id: 'mote' }
const criteria = [{ id: 'api', text: 'The API returns the plan' }, { id: 'ui', text: 'The graph shows every node' }]
const node = (id: string, dependsOn: string[] = [], patch: Partial<GoalPlanNodeInput> = {}): GoalPlanNodeInput =>
  ({ id, title: `Node ${id}`, outcome: `Outcome of ${id}`, dependsOn, criterionIds: ['api'], check: `pnpm test ${id}`, executor: null, ...patch })
const delegation = (nodeId: string, worker = 'worker-a', attempt = 1): DemandDelegationIntent => ({
  operationId: `delegate-${nodeId}-${attempt}`, sourceMessageId: `source-${nodeId}-${attempt}`, hostId: 'local', ownerAgentSessionId: 'mote', workerAgentSessionId: worker,
  ownerRunId: 'mote-run', workerRunId: `${worker}-run`, threadId: `thread-${nodeId}`, text: `Do ${nodeId}`, alignmentRevision: 1, criterionIds: ['api'], planNodeId: tickets.id(nodeId) })
const report = (task: DemandDelegationIntent) => ({ operationId: `report-${task.operationId}`, replyMessageId: `reply-${task.operationId}`, authorAgentSessionId: task.workerAgentSessionId,
  grounding: { alignmentRevision: task.alignmentRevision, summary: `Delivered ${task.planNodeId}`, checks: task.criterionIds.map(criterionId => ({ criterionId, outcome: 'met' as const, evidence: [`log/${task.planNodeId}.txt:3`], note: '' })) } })
const pass = (nodeId: string, delegationOperationId: string, operationId = `review-${delegationOperationId}`) => ({ operationId, nodeId, delegationOperationId, verdict: 'pass' as const,
  check: { command: `pnpm test ${nodeId}`, result: '12 passed', evidence: [`ci/${nodeId}.log:1`] }, note: '' })

async function deliver(task: DemandDelegationIntent) {
  await store.prepareDelegation('goal', task, 'mote')
  await store.linkDelegation('goal', task.operationId, task.sourceMessageId, 'mote')
  await tickets.submit('goal', task.operationId, report(task), task.workerAgentSessionId)
}
async function states() {
  const goal = (await store.get('goal'))!
  return Object.fromEntries(projectGoalPlan(goal.plan!, goal.delegations ?? [], goal.alignment!.criteria).nodes.map(item => [tickets.draft(item.node.id), item.state]))
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'goal-plan-'))
  tickets = goalTickets(root); store = tickets.store
  await seedStoredDemand(store, { id: 'goal', title: 'Ship the plan', description: 'A real outcome', status: 'in_progress',
    sessionIds: ['mote', 'worker-a', 'worker-b', 'reviewer'], assigneeSessionIds: ['mote', 'worker-a', 'worker-b', 'reviewer'], supervisorSessionId: 'mote' })
  await store.proposeAlignment('goal', { summary: 'Plan inside the Goal', criteria, openQuestions: [] })
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

it('derives advancement from exact reports, verified waiting and independent ready Tickets', async () => {
  const get = async () => (await store.get('goal'))!
  await tickets.revise('goal', { operationId: 'active-plan', expectedRevision: 0, alignmentRevision: 1,
    nodes: [node('a'), node('b'), node('downstream', ['a'])] }, supervisor)
  const author = { ...supervisor, hostId: 'local', runtimeId: tickets.owner.runtimeId }
  await store.confirmAlignment('goal', 1, undefined, { author, operationId: 'supervisor-confirmation' })
  const ready = goalAdvancement(await get())!
  expect(ready.first).toMatchObject({ nodeId: tickets.id('a'), kind: 'assign', attempt: null })
  expect(goalAdvancement({ ...await get(), status: 'in_review' })).toBeUndefined()
  expect(goalAdvancement({ ...await get(), status: 'done' })).toBeUndefined()
  expect(goalAdvancement({ ...await get(), supervisorSessionId: 'worker-a' })).toBeUndefined()
  const renamedDescription = { ...await get(), description: 'Unrelated discussion' }
  expect(goalAdvancement(renamedDescription)?.scope).toBe(ready.scope)

  const task = delegation('a')
  await deliver(task)
  const delivered = await get(), execution = demandExecutionReferences(delivered)[0]!
  expect(goalAdvancement(delivered)?.first).toMatchObject({ nodeId: tickets.id('a'), kind: 'collect', attempt: task.operationId })
  const wait = { execution, phase: 'waiting-external' as const, summary: 'Wait for the original verification environment',
    evidence: ['environment:original'], nextAction: 'Resume after the environment is restored',
    waiting: { reference: 'environment:original', resumeWhen: 'The environment accepts the original check' } }
  const basis = { stateEnteredAt: Date.now(), activityRevision: null, inputSubmissionId: null }
  await store.recordProgress('goal', { ...wait, operationId: 'worker-declared-wait', expectedScope: demandResponsibilityScope(delivered) },
    { basis, author: { kind: 'agent', id: task.workerAgentSessionId }, reportingRunId: task.workerRunId })
  expect(goalAdvancement(await get())?.first.kind).toBe('collect')
  await store.recordProgress('goal', { ...wait, operationId: 'supervisor-verified-wait', expectedScope: demandResponsibilityScope(await get()) },
    { basis, author: supervisor, reportingRunId: task.ownerRunId, runtimeId: author.runtimeId })
  expect(goalAdvancement(await get())?.actions).toMatchObject([{ nodeId: tickets.id('b'), kind: 'assign' }])
  const { waiting: _waiting, ...resumed } = wait
  await store.recordProgress('goal', { ...resumed, operationId: 'verified-resumption', phase: 'executing', expectedScope: demandResponsibilityScope(await get()) },
    { basis, author: supervisor, reportingRunId: task.ownerRunId, runtimeId: author.runtimeId })
  expect(goalAdvancement(await get())?.first.kind).toBe('collect')
  await store.collectDelegationReport('goal', task.operationId,
    { operationId: 'collected-a', replyMessageId: report(task).replyMessageId }, supervisor)
  expect(goalAdvancement(await get())?.first).toMatchObject({ nodeId: tickets.id('a'), kind: 'review' })
  await tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })
  expect(goalAdvancement(await get())?.actions).toMatchObject([{ nodeId: tickets.id('b') }, { nodeId: tickets.id('downstream') }])
})

it('keeps self-owned Tickets readable and advances only admissible delegation targets', async () => {
  await tickets.revise('goal', { operationId: 'participant-plan', expectedRevision: 0, alignmentRevision: 1, nodes: [
    node('self', [], { executor: { hostId: 'local', agentSessionId: 'mote' } }),
    node('same-name', [], { executor: { hostId: 'peer', agentSessionId: 'mote' } }),
    node('unrelated', [], { executor: { hostId: 'local', agentSessionId: 'worker-a' } })
  ] }, supervisor)
  const author = { ...supervisor, hostId: 'local', runtimeId: tickets.owner.runtimeId }
  await store.confirmAlignment('goal', 1, undefined, { author, operationId: 'confirmation' })

  expect(await states()).toEqual({ self: 'ready', 'same-name': 'ready', unrelated: 'ready' })
  expect(goalAdvancement((await store.get('goal'))!)?.actions.map(({ nodeId, kind }) => ({ nodeId, kind }))).toEqual([
    { nodeId: tickets.id('same-name'), kind: 'dispatch' },
    { nodeId: tickets.id('unrelated'), kind: 'dispatch' }
  ])
  await expect(store.prepareDelegation('goal', delegation('self', 'mote'), supervisor.id)).rejects.toThrow('distinct accurate assigned worker')
})

describe('plan revision', () => {
  it('records each revision once, in order, with its author', async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a'), node('b', ['a'])] }, supervisor)
    const replay = await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a'), node('b', ['a'])] }, supervisor)
    expect(replay.replayed).toBe(true)
    await tickets.revise('goal', { operationId: 'plan-2', expectedRevision: 1, alignmentRevision: 1, nodes: [node('a'), node('b', ['a']), node('c', ['a'])] }, { kind: 'user', id: 'person' })
    const plan = (await store.get('goal'))!.plan!
    expect(plan.revision).toBe(2)
    expect(plan.history.map(record => [record.operationId, record.revision, record.author.id])).toEqual([['plan-1', 1, 'mote'], ['plan-2', 2, 'person']])
  })

  it('rejects a revision written against a plan the author has not read', async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a')] }, supervisor)
    await expect(tickets.revise('goal', { operationId: 'late', expectedRevision: 0, alignmentRevision: 1, nodes: [node('x')] }, { kind: 'user', id: 'person' }))
      .rejects.toThrow('changed to revision 1 after you read revision 0')
    expect((await store.get('goal'))!.plan!.nodes.map(item => item.id)).toEqual([tickets.id('a')])
  })

  it('refuses cycles, self dependencies and dependencies outside the plan', async () => {
    const revise = (nodes: GoalPlanNodeInput[]) => tickets.revise('goal', { operationId: 'bad', expectedRevision: 0, alignmentRevision: 1, nodes }, supervisor)
    await expect(revise([node('a', ['b']), node('b', ['a'])])).rejects.toThrow('cycle')
    await expect(revise([node('a', ['a'])])).rejects.toThrow('cannot depend on itself')
    await expect(revise([node('a', ['ghost'])])).rejects.toThrow('not in this plan')
    expect((await store.get('goal'))!.plan).toBeUndefined()
  })

  it('keeps a node that has work: it can be cancelled, not removed', async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a'), node('b')] }, supervisor)
    await store.prepareDelegation('goal', delegation('a'), 'mote')
    await expect(tickets.revise('goal', { operationId: 'drop', expectedRevision: 1, alignmentRevision: 1, nodes: [node('b')] }, supervisor)).rejects.toThrow('mark it cancelled')
    await tickets.revise('goal', { operationId: 'cancel', expectedRevision: 1, alignmentRevision: 1, nodes: [node('a', [], { cancelled: true }), node('b')] }, supervisor)
    expect(await states()).toEqual({ a: 'cancelled', b: 'ready' })
  })

  it('keeps a reviewed node bound to its original outcome, check and criteria while allowing names and reassignment', async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a')] }, supervisor)
    const task = delegation('a')
    await deliver(task)
    await tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })
    const original = (await store.get('goal'))!
    for (const [field, patch] of Object.entries({ outcome: { outcome: 'An unrelated new outcome' }, check: { check: 'pnpm test unrelated' }, criteria: { criterionIds: ['ui'] } })) {
      await expect(tickets.revise('goal', { operationId: `replace-${field}`, expectedRevision: 1, alignmentRevision: 1, nodes: [node('a', [], patch)] }, supervisor))
        .rejects.toThrow('cancel it and add a new node')
    }
    await tickets.revise('goal', { operationId: 'rename-and-reassign', expectedRevision: 1, alignmentRevision: 1,
      nodes: [node('a', [], { title: 'A clearer name', executor: { hostId: 'local', agentSessionId: 'worker-b' } })] }, supervisor)
    const renamed = (await store.get('goal'))!
    expect(renamed.plan!.nodes[0]).toMatchObject({ title: 'A clearer name', executor: { agentSessionId: 'worker-b' } })
    expect(renamed.plan!.reviews).toEqual(original.plan!.reviews)
    expect(renamed.delegations).toEqual(original.delegations)
    expect(await states()).toEqual({ a: 'done' })
    await tickets.revise('goal', { operationId: 'replace-explicitly', expectedRevision: 2, alignmentRevision: 1,
      nodes: [{ ...renamed.plan!.nodes[0]!, cancelled: true }, node('new-task', [], { criterionIds: ['ui'] })] }, supervisor)
    expect(await states()).toEqual({ a: 'cancelled', 'new-task': 'ready' })
    expect((await store.get('goal'))!.plan!.reviews).toEqual(original.plan!.reviews)
  })

  it('allows work semantics to change before a node has recorded work, and criteria can be reordered afterward', async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node('a')] }, supervisor)
    const revised = node('a', [], { outcome: 'A refined result', check: 'pnpm test refined', criterionIds: ['api', 'ui'] })
    await tickets.revise('goal', { operationId: 'refine', expectedRevision: 1, alignmentRevision: 1, nodes: [revised] }, supervisor)
    await store.prepareDelegation('goal', { ...delegation('a'), criterionIds: ['api', 'ui'] }, 'mote')
    await tickets.revise('goal', { operationId: 'reorder', expectedRevision: 2, alignmentRevision: 1, nodes: [{ ...revised, criterionIds: ['ui', 'api'] }] }, supervisor)
    expect((await store.get('goal'))!.plan!.nodes[0]!.criterionIds).toEqual(['ui', 'api'])
  })

  it('is written only through its own owner, never through a Goal update patch', async () => {
    await expect(store.update('goal', { plan: { revision: 1 } } as never)).rejects.toThrow('plan revision')
  })
})

describe('node delegation and review', () => {
  beforeEach(async () => {
    await tickets.revise('goal', { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1,
      nodes: [node('a'), node('b'), node('c', ['a', 'b'], { executor: { hostId: 'remote-host', agentSessionId: 'worker-b' } })] }, supervisor)
  })

  it('retains only a bounded review issue for the original worker and never rewrites it on replay', async () => {
    const growth = []
    for (const [label, size] of [['a', 32], ['b', 100_000]] as const) {
      await seedStoredDemand(store, { id: 'outside-' + label, title: 'x'.repeat(size), status: 'in_progress' })
      const task = delegation(label)
      await deliver(task)
      const collect = () => store.collectDelegationReport('goal', task.operationId,
        { operationId: 'collect-' + label, replyMessageId: report(task).replyMessageId }, supervisor,
        { hostId: 'local', runtimeId: tickets.owner.runtimeId, agentSessionId: task.workerAgentSessionId })
      const before = await fs.stat(store.storePath)
      const reads = vi.spyOn(fs, 'readFile')
      const writes = vi.spyOn(fs, 'rename')
      try {
        const first = await collect()
        const saved = first.demand.delegations!.find(entry => entry.operationId === task.operationId)!.collection!
        expect(saved.workflowReviewIssue).toBe('reviewer-is-worker')
        expect(saved.workflowReview).toBeUndefined()
        const after = await fs.stat(store.storePath)
        growth.push(after.size - before.size)
        expect((await collect()).demand.delegations).toEqual(first.demand.delegations)
        expect(writes.mock.calls.filter(([,target]) => target === store.storePath)).toHaveLength(1)
        // The writer reads the previous snapshot, then replay reads the saved one.
        // The additional file open for fsync on replay must not be charged as a read.
        const bytes = await Promise.all(reads.mock.results.map(async call => Buffer.byteLength(await call.value)))
        expect(bytes.filter(size => size >= before.size)).toEqual([before.size, after.size])
        expect((await fs.stat(store.storePath)).ino).toBe(after.ino)
      } finally { reads.mockRestore(); writes.mockRestore() }
    }
    expect(growth[0]).toBeGreaterThan(0)
    expect(growth[1]).toBeLessThanOrEqual(growth[0]! + 128)
    const reopened = openDemandStore({ root })
    const work = (await reopened.get('goal'))!.delegations!
    expect(work.map(entry => entry.collection?.workflowReviewIssue)).toEqual(['reviewer-is-worker', 'reviewer-is-worker'])
    expect((await reopened.get('outside-b'))!.title.length).toBe(100_000)
  })

  it('binds each verdict to the original reviewer Run in the write transaction and does not rewrite an acknowledged verdict', async () => {
    const reviewer = { kind: 'agent' as const, hostId: 'editor', runtimeId: 'review-runtime', id: 'reviewer' }
    const growth = []
    for (const [label, size] of [['a', 32], ['b', 100_000]] as const) {
      await seedStoredDemand(store, { id: 'outside-' + label, title: 'x'.repeat(size), status: 'in_progress' })
      const task = delegation(label)
      await deliver(task)
      const collected = await store.collectDelegationReport('goal', task.operationId,
        { operationId: 'collect-' + label, replyMessageId: report(task).replyMessageId }, supervisor,
        { hostId: reviewer.hostId, runtimeId: reviewer.runtimeId, agentSessionId: reviewer.id })
      const grant = collected.demand.delegations!.find(entry => entry.operationId === task.operationId)!.collection!.workflowReview!
      const admission = { owner: tickets.owner, runId: 'review-run', workflowOperationId: grant.operationId }
      const review = { ...pass(tickets.id(label), task.operationId, grant.operationId + '-verdict'), deliveryHash: grant.deliveryHash }
      const write = () => store.reviewPlanNode('goal', review, reviewer, admission)
      const agentMuxNote = '  Original request\r\n\n{"reviewRequest":"original"}  '
      await store.saveWorkflowReviewInput('goal', task.operationId, grant.operationId,
        { kind: 'prepare', input: { runId: admission.runId, agentMuxNote } })
      const saved = (await store.get('goal'))!.delegations!.find(entry => entry.operationId === task.operationId)!
      expect(saved.collection!.workflowReview!.input!.agentMuxNote).toBe(agentMuxNote)
      await expect(write()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await store.saveWorkflowReviewInput('goal', task.operationId, grant.operationId, { kind: 'claim' })
      for (const patch of [{ runId: 'other' }, { workflowOperationId: 'other' }, { owner: { ...tickets.owner, namespace: 'other' } }])
        await expect(store.reviewPlanNode('goal', review, reviewer, { ...admission, ...patch })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      // The owner already read this exact revision during admission. Only replay
      // must read the newly committed snapshot from disk.
      await store.get('goal')
      const before = await fs.stat(store.storePath)
      const reads = vi.spyOn(fs, 'readFile'), writes = vi.spyOn(fs, 'rename')
      try {
        const first = await write()
        const after = await fs.stat(store.storePath)
        growth.push(after.size - before.size)
        const replay = await write()
        expect(replay.replayed).toBe(true)
        expect(replay.demand.plan?.reviews).toEqual(first.demand.plan?.reviews)
        expect(writes.mock.calls.filter(([,target]) => target === store.storePath)).toHaveLength(1)
        const bytes = await Promise.all(reads.mock.results.map(async call => Buffer.byteLength(await call.value)))
        expect(bytes.filter(size => size >= before.size)).toEqual([after.size])
        expect((await fs.stat(store.storePath)).ino).toBe(after.ino)
      } finally { reads.mockRestore(); writes.mockRestore() }
    }
    expect(growth[0]).toBeGreaterThan(0)
    expect(growth[1]).toBeLessThanOrEqual(growth[0]! + 128)
    const reopened = openDemandStore({ root })
    expect((await reopened.get('goal'))!.plan?.reviews.map(item => item.nodeId)).toEqual([tickets.id('a'), tickets.id('b')])
    expect((await reopened.get('outside-b'))!.title.length).toBe(100_000)
  })

  it('keeps manual review distinct from an invalid reviewer and binds equal Session IDs to their Runtime', async () => {
    const a = delegation('a'), b = delegation('b')
    await deliver(a)
    await deliver(b)
    for (const task of [a, b]) {
      await store.collectDelegationReport('goal', task.operationId, { operationId: 'collect-' + task.operationId,
        replyMessageId: report(task).replyMessageId }, supervisor, task === a ? undefined :
          { hostId: 'another', runtimeId: 'remote-runtime', agentSessionId: task.workerAgentSessionId })
    }
    const [manual, independent] = (await openDemandStore({ root }).get('goal'))!.delegations!
    expect(manual!.collection!.workflowReview).toBeUndefined()
    expect(manual!.collection!.workflowReviewIssue).toBeUndefined()
    expect(independent!.collection!.workflowReview!.reviewer.runtimeId).toBe('remote-runtime')
    for (const [item, issue] of [[manual, 'unknown-code'], [independent, 'reviewer-incomplete']] as const) {
      expect(() => parseDemandDelegations([{ ...item, collection: { ...item!.collection, workflowReviewIssue: issue } }]))
        .toThrow('Invalid unscheduled workflow review')
    }
  })

  it('derives every state from dependencies, delegation facts and verdicts', async () => {
    expect(await states()).toEqual({ a: 'ready', b: 'ready', c: 'waiting' })
    await store.prepareDelegation('goal', delegation('a'), 'mote')
    expect((await states()).a).toBe('unknown')
    await store.linkDelegation('goal', 'delegate-a-1', 'source-a-1', 'mote')
    expect((await states()).a).toBe('working')
    await tickets.submit('goal', 'delegate-a-1', report(delegation('a')), 'worker-a')
    expect((await states()).a).toBe('review')
    await tickets.review('goal', pass('a', 'delegate-a-1'), { kind: 'agent', id: 'reviewer' })
    expect(await states()).toEqual({ a: 'done', b: 'ready', c: 'waiting' })
  })

  it('refuses to delegate a node whose dependencies are not done', async () => {
    await expect(store.prepareDelegation('goal', { ...delegation('c', 'worker-b'), hostId: 'remote-host' }, 'mote')).rejects.toThrow('only a ready node')
  })

  it('refuses a second current attempt on the same node', async () => {
    await store.prepareDelegation('goal', delegation('a'), 'mote')
    await expect(store.prepareDelegation('goal', delegation('a', 'worker-b', 2), 'mote')).rejects.toThrow('only a ready node')
  })

  it('delegates exactly the node criteria, preventing a partial task report from completing the whole node', async () => {
    await tickets.revise('goal', { operationId: 'plan-2', expectedRevision: 1, alignmentRevision: 1,
      nodes: [node('a', [], { criterionIds: ['api', 'ui'] }), node('b', [], { cancelled: true }), node('c', ['a', 'b'], { cancelled: true })] }, supervisor)
    await expect(store.prepareDelegation('goal', delegation('a'), 'mote')).rejects.toThrow('same success criteria')
    expect((await store.get('goal'))!.delegations ?? []).toEqual([])
    await deliver({ ...delegation('a'), criterionIds: ['ui', 'api'] })
    await tickets.review('goal', pass('a', 'delegate-a-1'), { kind: 'agent', id: 'reviewer' })
    expect(await states()).toEqual({ a: 'done', b: 'cancelled', c: 'cancelled' })
  })

  it('sends a node only to the executor its plan names', async () => {
    for (const id of ['a', 'b']) {
      const task = delegation(id)
      await deliver(task)
      await tickets.review('goal', pass(id, task.operationId), { kind: 'agent', id: 'reviewer' })
    }
    await expect(store.prepareDelegation('goal', delegation('c', 'worker-a'), 'mote')).rejects.toThrow('names worker-b on remote-host')
    await store.prepareDelegation('goal', { ...delegation('c', 'worker-b'), hostId: 'remote-host' }, 'mote')
    expect((await states()).c).toBe('unknown')
  })

  it('never lets the executor review its own work, and a pass must show the check it ran', async () => {
    const task = delegation('a')
    await deliver(task)
    await expect(tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'worker-a' })).rejects.toThrow('cannot review its own work')
    await expect(tickets.review('goal', { ...pass('a', task.operationId), check: { command: '', result: '', evidence: [] } }, { kind: 'agent', id: 'reviewer' }))
      .rejects.toThrow('must record the check')
    expect((await states()).a).toBe('review')
  })

  it('sends requested changes back as a new attempt to the same executor, keeping the first', async () => {
    const first = delegation('a')
    await deliver(first)
    await tickets.review('goal', { ...pass('a', first.operationId), verdict: 'changes', note: 'The empty plan crashes the API' }, { kind: 'user', id: 'person' })
    expect((await states()).a).toBe('changes')
    await expect(store.prepareDelegation('goal', delegation('a', 'worker-b', 2), 'mote')).rejects.toThrow('original executor')
    const rework = delegation('a', 'worker-a', 2)
    await deliver(rework)
    expect((await states()).a).toBe('review')
    await tickets.review('goal', pass('a', rework.operationId), { kind: 'agent', id: 'reviewer' })
    const goal = (await store.get('goal'))!
    const [previous, current] = goal.delegations!
    expect(current?.planNodeId).toBe(previous?.planNodeId)
    expect(current?.dispatchProof?.hash).not.toBe(previous?.dispatchProof?.hash)
    expect(goal.plan!.reviews.at(-1)!.completion?.record).toMatchObject({ kind: 'completed', executionHash: current?.dispatchProof?.hash })
    const projection = projectGoalPlan(goal.plan!, goal.delegations!, goal.alignment!.criteria).nodes.find(item => item.node.id === tickets.id('a'))!
    expect([projection.state, projection.attempts, goal.plan!.reviews.map(review => review.verdict)]).toEqual(['done', 2, ['changes', 'pass']])
  })

  it('reviews only the current reported attempt, and replays the same verdict unchanged', async () => {
    const task = delegation('a')
    await store.prepareDelegation('goal', task, 'mote')
    await store.linkDelegation('goal', task.operationId, task.sourceMessageId, 'mote')
    await expect(tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })).rejects.toThrow('only a reported attempt')
    await tickets.submit('goal', task.operationId, report(task), 'worker-a')
    await expect(tickets.review('goal', pass('a', 'another-attempt'), { kind: 'agent', id: 'reviewer' })).rejects.toThrow('current attempt')
    await tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })
    expect((await tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })).replayed).toBe(true)
  })

  it('counts progress over live nodes and names the next runnable ones', async () => {
    const goal = (await store.get('goal'))!
    expect(projectGoalPlan(goal.plan!, [], goal.alignment!.criteria)).toMatchObject({ done: 0, total: 3, next: [tickets.id('a'), tickets.id('b')] })
  })

  it('places each node one column past its deepest dependency', async () => {
    const goal = (await store.get('goal'))!
    expect(projectGoalPlan(goal.plan!, [], goal.alignment!.criteria).nodes.map(item => [item.node.id, item.column])).toEqual([[tickets.id('a'), 0], [tickets.id('b'), 0], [tickets.id('c'), 1]])
  })

  it('names node criteria that the current proposal no longer has', async () => {
    const goal = (await store.get('goal'))!
    // A retained historical plan can name removed criteria; new revisions cannot write those references.
    const historicalPlan = { ...goal.plan!, nodes: [node('a', [], { criterionIds: ['api', 'gone'] })] }
    expect(projectGoalPlan(historicalPlan, [], goal.alignment!.criteria).nodes[0]!.staleCriteria).toEqual(['gone'])
  })

  it('names every reason a node needs reconciliation, and an unknown node cannot be delegated', async () => {
    await store.prepareDelegation('goal', delegation('a'), 'mote')
    await store.proposeAlignment('goal', { summary: 'Changed API requirement', criteria: [{ ...criteria[0]!, text: 'The API authenticates callers' }, criteria[1]!], openQuestions: [] })
    const goal = (await store.get('goal'))!
    expect(projectGoalPlan(goal.plan!, goal.delegations!, goal.alignment!.criteria).nodes[0])
      .toMatchObject({ state: 'unknown', unknown: ['criteria', 'dispatch-link'], staleCriteria: ['api'] })
    expect(goalPlanDelegationIssue(projectGoalPlan(goal.plan!, goal.delegations!, goal.alignment!.criteria).nodes[0], tickets.id('a'), { hostId: 'local', agentSessionId: 'worker-a' }))
      .toBe(`Plan node ${tickets.id('a')} is unknown (criteria, dispatch-link); only a ready node or one whose review requested changes can be delegated.`)
  })

  it('never offers a node that covers no success criterion, while a cancelled node needs no reconciliation', async () => {
    const goal = (await store.get('goal'))!
    // Old saved nodes remain readable even though a new revision must write valid nonempty criteria.
    const historicalPlan = { ...goal.plan!, nodes: [node('a', [], { criterionIds: [] }), node('b', [], { criterionIds: ['gone'], cancelled: true })] }
    const projection = projectGoalPlan(historicalPlan, [], goal.alignment!.criteria)
    expect(projection.nodes.map(item => [item.node.id, item.state, item.unknown])).toEqual([['a', 'unknown', ['criteria']], ['b', 'cancelled', []]])
    expect(projection).toMatchObject({ done: 0, total: 1, next: [] })
  })

  it('returns the derivation with each current attempt by its original identities', async () => {
    await deliver(delegation('a'))
    await store.prepareDelegation('goal', delegation('b', 'worker-b'), 'mote')
    const goal = (await store.get('goal'))!
    const attempt = (id: string, reported: boolean) => ({ delegationOperationId: `delegate-${id}-1`, reported })
    expect(goalPlanState(projectGoalPlan(goal.plan!, goal.delegations!, goal.alignment!.criteria))).toEqual({ revision: 1, done: 0, total: 3, next: [], nodes: [
      { id: tickets.id('a'), state: 'review', column: 0, attempts: 1, staleCriteria: [], unknown: [], attempt: attempt('a', true) },
      { id: tickets.id('b'), state: 'unknown', column: 0, attempts: 1, staleCriteria: [], unknown: ['dispatch-link'], attempt: attempt('b', false) },
      { id: tickets.id('c'), state: 'waiting', column: 1, attempts: 0, staleCriteria: [], unknown: [], attempt: null }] })
  })

  it('does not carry an old pass to changed or missing standards, while preserving work on unchanged standards', async () => {
    const nodes = [node('a'), node('b', [], { criterionIds: ['ui'] }), node('c', ['a'])]
    await tickets.revise('goal', { operationId: 'plan-2', expectedRevision: 1, alignmentRevision: 1, nodes }, supervisor)
    for (const task of [delegation('a'), { ...delegation('b'), criterionIds: ['ui'] }]) {
      await deliver(task)
      await tickets.review('goal', pass(task.planNodeId!, task.operationId), { kind: 'agent', id: 'reviewer' })
    }
    const original = (await store.get('goal'))!
    await store.proposeAlignment('goal', { summary: 'Same IDs, changed API requirement', criteria: [{ ...criteria[0]!, text: 'The API authenticates callers and returns the plan' }, criteria[1]!], openQuestions: [] })
    await tickets.revise('goal', { operationId: 'plan-3', expectedRevision: 2, alignmentRevision: 2, nodes }, supervisor)
    const changed = (await openDemandStore({ root }).get('goal'))!
    const projection = projectGoalPlan(changed.plan!, changed.delegations!, changed.alignment!.criteria)
    expect(projection.nodes.map(item => [tickets.draft(item.node.id), item.state, item.staleCriteria])).toEqual([
      ['a', 'unknown', ['api']], ['b', 'done', []], ['c', 'waiting', []]
    ])
    expect(projection).toMatchObject({ done: 1, total: 3, next: [] })
    expect(changed.plan!.reviews).toEqual(original.plan!.reviews)
    expect(changed.delegations).toEqual(original.delegations)
    await expect(store.prepareDelegation('goal', { ...delegation('c'), alignmentRevision: 2 }, 'mote')).rejects.toThrow('only a ready node')
    const missing = projectGoalPlan(changed.plan!, changed.delegations!, [criteria[1]!])
    expect(missing.nodes[0]).toMatchObject({ state: 'unknown', staleCriteria: ['api'] })
    expect(missing.nodes[1]).toMatchObject({ state: 'done', staleCriteria: [] })
  })

  it('survives a fresh store read with the same plan, reviews and history', async () => {
    const task = delegation('a')
    await deliver(task)
    await tickets.review('goal', pass('a', task.operationId), { kind: 'agent', id: 'reviewer' })
    const reread = (await openDemandStore({ root }).get('goal'))!
    expect(reread.plan).toEqual((await store.get('goal'))!.plan)
    expect(reread.delegations!.map(item => item.planNodeId)).toEqual([tickets.id('a')])
  })
})

it('pauses reminders for new work during a human choice but keeps existing delivery, review and manual work', async () => {
  await tickets.revise('goal', { operationId: 'plan-before-question', expectedRevision: 0, alignmentRevision: 1,
    nodes: [node('a'), node('b')] }, supervisor)
  const author = { ...supervisor, hostId: 'local', runtimeId: tickets.owner.runtimeId }
  const { demand: confirmed } = await store.confirmAlignment('goal', 1, undefined, { author, operationId: 'confirm' })
  const before = goalAdvancement(confirmed)!
  expect(before.actions.map(action => action.kind)).toEqual(['assign', 'assign'])
  const queued = (await store.preparePatrol('goal', {
    purpose: 'advance', operationId: 'advance', expectedScope: before.scope, context: goalAdvanceActionContext(before, before.first),
    requestedBy: supervisor, supervisorAgentSessionId: supervisor.id, recipientHostId: author.hostId, executions: [],
    attempt: { operationId: 'old-input', actionOperationId: 'old-action', intentId: 'intent', agentMuxNote: 'Check the current work',
      target: { agentSessionId: supervisor.id, hostId: author.hostId, runtimeId: author.runtimeId, runId: 'mote-run', providerId: 'tool', workspacePath: '/work' } }
  })).demand
  const ask = { kind: 'ask' as const, basis: goalClosureBasis(queued),
    question: 'Which mode?', context: 'The two modes conflict.', options: [
      { id: 'small', label: 'Compact', consequence: 'Show more lines.' }, { id: 'wide', label: 'Wide', consequence: 'Use larger characters.' }
    ], recommendedId: 'small' }
  const pending = (await store.decideGoal('goal', 'ask', ask, author, queued.updatedAt)).demand
  expect(goalAdvancement(pending)).toBeUndefined()
  await expect(store.markPatrolAttempt('goal', 'advance', 'old-input')).rejects.toThrow()
  const task = delegation('a')
  await deliver(task)
  const submitted = (await store.get('goal'))!
  // The new delivery changes the result. Its trade-off must be proposed on that exact new basis.
  expect(submitted.decisionRequests?.[0]?.resolution?.kind).toBe('stale')
  const { demand: current } = await store.decideGoal('goal', 'delivery-choice',
    { ...ask, basis: goalClosureBasis(submitted) }, author, submitted.updatedAt)
  expect(goalAdvancement(current)?.actions.map(action => action.kind)).toEqual(['collect'])
  const { demand: collected } = await store.collectDelegationReport('goal', task.operationId,
    { operationId: 'collected-a', replyMessageId: report(task).replyMessageId }, supervisor)
  expect(goalAdvancement(collected)?.actions.map(action => action.kind)).toEqual(['review'])
  const { demand: resumed } = await store.decideGoal('goal', 'withdraw', { kind: 'withdraw', decisionId: 'delivery-choice' }, author, collected.updatedAt)
  expect(goalAdvancement(resumed)?.actions.map(action => action.kind)).toEqual(['review', 'assign'])
})

it('allows multiline workflow notes without changing review identity validation', () => {
  for (const agentMuxNote of [' \n', 'before\0after', null]) {
    expect(() => parseGoalWorkflowReviewInput({ runId: 'review', agentMuxNote })).toThrow(/platform note/u)
  }
  const prior = { runId: 'review', agentMuxNote: '{"next":"Original request"}' }
  expect(parseGoalWorkflowReviewInput(prior)).toEqual(prior)
  expect(() => parseGoalWorkflowReviewInput({ ...prior, runId: 'first\nsecond' })).toThrow(/identity/u)
})
