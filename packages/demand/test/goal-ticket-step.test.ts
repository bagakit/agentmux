import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import type { Demand } from '../src/demand-types.js'
import { goalAdvancement, goalTicketStep } from '../src/goal-patrol.js'
import { projectGoalPlan, type GoalPlanNodeInput } from '../src/goal-plan.js'
import { demandExecutionReferences, demandResponsibilityScope, latestDemandProgress } from '../src/responsibility.js'
import { goalTickets } from './helpers/goal-tickets.js'

const supervisor = { kind: 'agent' as const, id: 'manager' }
const executor = { hostId: 'peer', agentSessionId: 'worker' }
const node = (id: string, extra: Partial<GoalPlanNodeInput> = {}): GoalPlanNodeInput => ({
  id, title: id, outcome: id, check: 'Verify ' + id, dependsOn: [], criterionIds: ['criterion'], executor: null, ...extra })
const task = { operationId: 'dispatch', sourceMessageId: 'source', hostId: 'local', workerHostId: 'peer', ownerAgentSessionId: 'manager',
  workerAgentSessionId: 'worker', ownerRunId: 'manager-run', workerRunId: 'worker-run', threadId: 'thread', text: 'Check existing delivery',
  alignmentRevision: 1, criterionIds: ['criterion'] }

async function fixture(root: string) {
  const tickets = goalTickets(root), { store } = tickets
  await seedStoredDemand(store, { id: 'goal', title: 'Verify delivery', description: 'Read original receipts', status: 'in_progress',
    sessionIds: ['manager', 'worker'], assigneeSessionIds: ['manager', 'worker'], supervisorSessionId: 'manager' })
  await store.proposeAlignment('goal', { summary: 'Verify delivery', criteria: [{ id: 'criterion', text: 'Original check passes' }], openQuestions: [] })
  await tickets.revise('goal', { operationId: 'publish', expectedRevision: 0, alignmentRevision: 1, nodes: [
    node('ticket'), node('dependent', { dependsOn: ['ticket'], executor }), node('cancelled', { cancelled: true })] }, supervisor)
  await store.confirmAlignment('goal', 1, undefined, { author: { ...supervisor, hostId: 'local', runtimeId: tickets.owner.runtimeId }, operationId: 'confirm' })
  const read = async () => (await store.get('goal'))!
  const nodeId = tickets.id('ticket')
  function step(goal: Demand, id = 'ticket') {
    const item = projectGoalPlan(goal.plan!, goal.delegations ?? [], goal.alignment!.criteria).nodes.find(item => item.node.id === tickets.id(id))!
    return goalTicketStep(goal, item, latestDemandProgress(goal))
  }
  const prepare = () => store.prepareDelegation('goal', { ...task, planNodeId: nodeId }, supervisor.id)
  const link = () => store.linkDelegation('goal', task.operationId, task.sourceMessageId, supervisor.id)
  const submit = () => tickets.submit('goal', task.operationId, { operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker',
    grounding: { alignmentRevision: 1, summary: 'Checked', checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['logs/task.log'], note: '' }] } }, 'worker')
  return { tickets, store, read, step, nodeId, prepare, link, submit }
}

it.each([true, false])('distinguishes claim, collection and review using the exact saved receipts (workflow %s)', async (workflow) => {
  const root = await mkdtemp(join(tmpdir(), 'goal-ticket-step-'))
  try {
    const { store, tickets, nodeId, step, read, prepare, link, submit } = await fixture(root)
    const goal = await read()
    expect(step(goal)).toEqual({ kind: 'assign' })
    expect(step(goal, 'dependent')).toBeUndefined()
    expect(step(goal, 'cancelled')).toBeUndefined()
    await store.changePlanAssignment('goal', 1, 'open', { nodeId, assignment: { kind: 'open' } }, supervisor, () => {})
    expect(step(await read())).toEqual({ kind: 'claim' })
    expect(goalAdvancement(await read())).toBeUndefined()
    await store.changePlanAssignment('goal', 2, 'assign', { nodeId, assignment: { kind: 'assign', executor } }, supervisor, () => {})
    expect(step(await read())).toEqual({ kind: 'dispatch', executor, predecessors: [] })
    await prepare()
    expect(step(await read())).toEqual({ kind: 'reconcile', reasons: ['dispatch-link'] })
    await link()
    expect(step(await read())).toEqual({ kind: 'observe' })
    await submit()
    const delivered = await read()
    const deliveryHash = delivered.delegations![0]!.report!.delivery!.hash
    const delivery = { delegationOperationId: task.operationId, deliveryHash }
    expect(step(delivered)).toEqual({ kind: 'collect', ...delivery, replyMessageId: 'reply' })
    expect(goalAdvancement(delivered)?.first).toEqual({ kind: 'collect', nodeId, attempt: task.operationId, basis: deliveryHash })
    const withoutProof = structuredClone(delivered)
    delete withoutProof.delegations![0]!.report!.delivery
    expect(step(withoutProof)).toEqual({ kind: 'reconcile', reasons: ['delivery'] })
    expect(goalAdvancement(withoutProof)).toBeUndefined()
    await store.prepareDelegationAttention('goal', task.operationId, { operationId: 'notice', intentId: 'intent', hostId: 'local',
      supervisorAgentSessionId: 'manager', supervisorRunId: 'manager-run', occurrenceAt: Date.now(), agentMuxNote: 'Read original report' })
    expect(goalAdvancement(await read())).toBeUndefined()
    expect(step(await read())?.kind).toBe('collect')
    await store.collectDelegationReport('goal', task.operationId, { operationId: 'collect', replyMessageId: 'reply' }, supervisor,
      workflow ? { hostId: 'local', runtimeId: 'owner-runtime', agentSessionId: 'reviewer' } : 'reviewer-incomplete')
    const collected = await read()
    expect(step(collected)).toEqual(workflow
      ? { kind: 'inspect-review', ...delivery, workflowReviewOperationId: collected.delegations![0]!.collection!.workflowReview!.operationId }
      : { kind: 'review', ...delivery })
    expect(goalAdvancement(collected)?.first).toEqual({ kind: 'review', nodeId, basis: deliveryHash, attempt: task.operationId })
    await tickets.review('goal', { ...delivery, nodeId, operationId: 'verdict', verdict: workflow ? 'pass' : 'changes',
      check: { command: 'verify', result: 'checked', evidence: ['logs/check.txt'] }, note: 'Check original input' }, { kind: 'agent', id: 'reviewer' })
    const reviewed = await read()
    expect(step(reviewed)).toEqual(workflow ? undefined : { kind: 'rework' })
    if (!workflow) {
      const plan = reviewed.plan!
      const more = { ...reviewed, plan: { ...plan, nodes: [{ ...plan.nodes[0]!, id: 'independent' }, ...plan.nodes] } }
      expect(goalAdvancement(more)?.actions.map(action => action.kind)).toEqual(['dispatch', 'rework'])
      expect(goalAdvancement(more)?.first.kind).toBe('rework')
    }
    if (workflow) expect(step(reviewed, 'dependent')).toEqual({ kind: 'dispatch', executor,
      predecessors: [{ nodeId, ...delivery, reportOperationId: 'report', reviewOperationId: 'verdict', completionHash: reviewed.plan!.reviews[0]!.completion!.hash }] })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('honours only a current verified wait on the exact worker Run until a newer report arrives', async () => {
  const root = await mkdtemp(join(tmpdir(), 'goal-ticket-step-'))
  try {
    const { tickets, store, step, read, prepare, link, submit } = await fixture(root)
    await prepare()
    await link()
    const working = await read(), execution = demandExecutionReferences(working)[0]!
    await store.recordProgress('goal', { operationId: 'verified', execution, expectedScope: demandResponsibilityScope(working),
      phase: 'waiting-external', summary: 'Waiting for hardware', evidence: ['logs/device.txt'], nextAction: 'Check original device',
      waiting: { reference: 'device', resumeWhen: 'Device available' } },
    { author: supervisor, reportingRunId: task.ownerRunId, runtimeId: tickets.owner.runtimeId,
      basis: { stateEnteredAt: Date.now(), inputSubmissionId: null, activityRevision: null } })
    const waiting = await read(), update = waiting.progressUpdates![0]!
    expect(step(waiting)).toEqual({ kind: 'wait', phase: 'waiting-external', operationId: 'verified' })
    expect(step({ ...waiting, supervisorSessionId: 'other' })).toEqual({ kind: 'observe' })
    expect(step({ ...waiting, progressUpdates: [{ ...update, managerVerified: false }] })).toEqual({ kind: 'observe' })
    expect(step({ ...waiting, progressUpdates: [{ ...update, execution: { ...execution, runId: 'other' } }] })).toEqual({ kind: 'observe' })
    await submit()
    const reported = await read(), submittedAt = reported.delegations![0]!.report!.submittedAt
    expect(step({ ...reported, progressUpdates: [{ ...update, recordedAt: submittedAt - 1 }] })?.kind).toBe('collect')
    const { waiting: _condition, ...progress } = update
    expect(step({ ...reported, progressUpdates: [{ ...progress, recordedAt: submittedAt, phase: 'blocked' }] }))
      .toEqual({ kind: 'wait', phase: 'blocked', operationId: 'verified' })
  } finally { await rm(root, { recursive: true, force: true }) }
})
