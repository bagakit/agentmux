// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { goalTickets } from '../../../packages/demand/test/helpers/goal-tickets'
import { GoalDelegationOwner } from '../../host/src/goal-delegation-owner'
import { projectHostGoal, hostGoalRecord } from '../../host/src/goal-projection'
import type { Demand } from '@agentmux/demand'
import type { DemandDelegationIntent } from '@agentmux/demand/delegations'
import type { GoalPlanNodeInput } from '@agentmux/demand/goal-plan'
import { GoalPlanGraph, type GoalPlanReveal } from '../src/renderer/src/components/GoalPlanGraph'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { prepareRendererUpdate, useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { applyGoalDelegationResult } from '../src/renderer/src/lib/goal-delegation-work'
import { goalDelegationRows } from '../src/renderer/src/lib/goal-delegation-presentation'
import { editGoalDraft, goalPlanReviewDraftKey } from '../src/renderer/src/lib/goal-edit-drafts'
import type { DemandProjection } from '../src/renderer/src/lib/global-demand-board'
import { composerDOM, composerConfig } from './helpers/composer-dom-fixture'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'

const boardRecord = (goal: Demand) => ({ ...hostGoalRecord(projectHostGoal(goal)), source: 'default-topic' as const })
const dom = composerDOM(), cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { try { await dom.render(null) } finally { for (const close of cleanup.splice(0).reverse()) await close() } })
const goalId = 'original-delivery-goal'
function MountedPlan({ reveal }: { reveal?: GoalPlanReveal } = {}) {
  const goal = useAppStore(state => state.demands[goalId])
  return goal ? <GoalPlanGraph demand={goal as DemandProjection} onOpenTimelineRecord={() => false} {...(reveal ? { reveal } : {})} /> : null
}
const node = (id: string, dependsOn: string[] = []): GoalPlanNodeInput => ({ id, title: id === 'api' ? 'Deliver the API' : 'Build its consumer', outcome: `Deliver ${id}`, dependsOn,
  criterionIds: ['result'], check: 'node --test checks/api.test.mjs', executor: { hostId: 'local', agentSessionId: 'worker' } })

/** The mounted plan uses production Preload + registered trusted IPC + Unix RPC
 * + the real Host review owner and durable Demand store. Historical task/report
 * setup uses the original store; this proof never starts a Run or sends input. */
async function fixture(nodes = [node('api'), node('consumer', ['api'])], initialDelivery = true) {
  const root = await mkdtemp(join(tmpdir(), 'amx-goal-delivery-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  isolateCoreFixtureEnvironment(root)
  const tickets = goalTickets(join(root, 'goals')), { store } = tickets
  await seedStoredDemand(store, { id: goalId, title: 'Review the original delivery', description: 'Keep the same Goal', status: 'in_progress',
    sessionIds: ['supervisor', 'worker'], assigneeSessionIds: ['supervisor', 'worker'], supervisorSessionId: 'supervisor' })
  await store.proposeAlignment(goalId, { summary: 'Deliver and verify', criteria: [{ id: 'result', text: 'The consumer uses a verified API' }], openQuestions: [] })
  await tickets.revise(goalId, { operationId: 'original-plan', expectedRevision: 0, alignmentRevision: 1, nodes }, { kind: 'user', id: 'original-planner' })
  const apiId = tickets.id('api'), consumerId = tickets.id('consumer')
  const runtime = { agentCreation: vi.fn().mockRejectedValue(Error('Execution observation is outside this review')) }
  const owner = new GoalDelegationOwner(store, runtime), calls = vi.spyOn(owner, 'call')
  const server = new AgentMuxControlServer({ socketPath: join(root, 'owner.sock'), goalDelegations: owner }); await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const ipc = await owningBridge(undefined, { publicCoreEndpointPath: server.path }); cleanup.push(ipc.dispose)
  await ipc.workbenchUserState.write(JSON.stringify({ state: {}, version: 1 }))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => ipc.workbenchUserState.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => ipc.workbenchUserState.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => ipc.workbenchUserState.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  const closeHydration = await useAppStore.getState().initialize()
  closeHydration()
  cleanup.push(() => prepareRendererUpdate())
  let fault: 'none' | 'lost' | 'wrong-attempt' = 'none'
  const delivery = vi.spyOn(api.demands, 'delegation').mockImplementation(async (method, input) => {
    const result = await bridge.api!.demands.delegation(method, input)
    if (method === 'goal.plan.review' && fault === 'lost') throw Error('The review receipt was lost after the original owner saved it')
    if (method === 'goal.plan.review' && fault === 'wrong-attempt' && 'plan' in result) return { ...result, plan: { ...result.plan!, reviews: result.plan!.reviews.map(review => ({ ...review, delegationOperationId: 'another-attempt' })) } }
    return result
  })
  const dispatch = async (attempt: number) => {
    const intent: DemandDelegationIntent = { operationId: `delegation-${attempt}`, sourceMessageId: `source-${attempt}`, threadId: 'original-delivery-thread', hostId: 'local',
      ownerAgentSessionId: 'supervisor', ownerRunId: 'supervisor-run', workerAgentSessionId: 'worker', workerRunId: 'worker-run', text: 'Deliver the API', alignmentRevision: 1, criterionIds: ['result'], planNodeId: apiId }
    await store.prepareDelegation(goalId, intent, 'supervisor'); await store.linkDelegation(goalId, intent.operationId, intent.sourceMessageId, 'supervisor')
    return intent
  }
  const deliver = async (attempt: number) => {
    const intent = await dispatch(attempt)
    await tickets.submit(goalId, intent.operationId, { operationId: `report-${attempt}`, replyMessageId: `reply-${attempt}`, authorAgentSessionId: 'worker',
      grounding: { alignmentRevision: 1, summary: `Delivery ${attempt}: API implementation and evidence`, checks: [{ criterionId: 'result', outcome: 'met', evidence: [`checks/attempt-${attempt}.log`], note: 'Reported independently checkable work' }] } }, 'worker')
  }
  if (initialDelivery) await deliver(1)
  const read = () => rpc.call('goal.plan', { goalId })
  useAppStore.setState({ config: composerConfig, demands: { [goalId]: boardRecord((await store.get(goalId))!) }, sessions: [], timelines: {}, agentNames: {}, goalEditDrafts: {}, loading: false })
  applyGoalDelegationResult(await read())
  await dom.render(<MountedPlan />)
  return { store, apiId, consumerId, read, dispatch, deliver, calls, runtime, delivery, user: ipc.workbenchUserState, fail(value: typeof fault) { fault = value } }
}

const button = (text: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)!
async function openDelivery(nodeId: string) {
  const entry = dom.container.querySelector<HTMLButtonElement>(`[data-goal-review-delivery="${nodeId}"]`)!
  expect(entry).not.toBeNull()
  await act(async () => entry.click())
  expect(entry.getAttribute('aria-expanded')).toBe('true')
  expect(document.getElementById(entry.getAttribute('aria-controls')!)).toBe(dom.container.querySelector('.goal-plan__reading'))
  expect(document.activeElement).toBe(dom.container.querySelector('.goal-plan__reading h3'))
  expect(dom.container.querySelector('.goal-delivery__report')?.textContent).toContain('API implementation and evidence')
  expect(dom.container.querySelector<HTMLDetailsElement>('.goal-delivery__form')?.open).toBe(false)
  await act(async () => dom.container.querySelector<HTMLElement>('.goal-delivery__form > summary')!.click())
}
async function fill(label: string, text: string) {
  const input = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
  await act(async () => { Object.getOwnPropertyDescriptor(input.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function passFields() { await fill('Review observed result', 'The independent check passed'); await fill('Review evidence locations', 'checks/independent-review.log') }
const stateOf = (id: string) => dom.container.querySelector(`[data-goal-plan-node="${id}"]`)?.getAttribute('data-goal-plan-state')

it.each([
  ['configuration-unavailable', 'Workflow settings were unavailable'],
  ['reviewer-incomplete', 'reviewer’s identity was incomplete'],
  ['reviewer-is-worker', 'reviewer submitted this report']
] as const)('explains the original unscheduled review (%s) and keeps manual review on its exact delivery', async (issue, reason) => {
  const f = await fixture()
  await f.store.collectDelegationReport(goalId, 'delegation-1', { operationId: 'collect', replyMessageId: 'reply-1' },
    { kind: 'user', id: 'collector' }, issue === 'reviewer-is-worker'
      ? { hostId: 'local', runtimeId: 'owner-runtime', agentSessionId: 'worker' } : issue)
  await act(async () => applyGoalDelegationResult(await f.read()))
  const notice = () => dom.container.querySelector('[data-goal-workflow-review]')
  const row = () => goalDelegationRows(useAppStore.getState().demands[goalId]!)[0]!
  expect(row().next).toBe('Collected · Manual review needed')
  expect(notice()?.getAttribute('data-goal-workflow-review')).toBe(issue)
  expect(notice()?.textContent).toContain('Report saved')
  expect(notice()?.textContent).toContain(reason)
  expect(stateOf(f.consumerId)).toBe('waiting')
  await openDelivery(f.apiId)
  expect(f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review')).toHaveLength(0)
  await passFields()
  await act(async () => {
    button('Pass node').click()
    await vi.waitFor(() => expect(useAppStore.getState().demands[goalId]?.plan?.reviews[0]).toMatchObject({ delegationOperationId: 'delegation-1', verdict: 'pass' }))
  })
  expect(stateOf(f.apiId)).toBe('done')
  expect(stateOf(f.consumerId)).toBe('ready')
  expect(notice()).toBeNull()
  expect(row().next).not.toContain('Manual review needed')
  expect((await f.read()).delegations[0]?.collection?.workflowReviewIssue).toBe(issue)
})

it('distinguishes an attempted reviewer input with an unknown receipt from unscheduled review', async () => {
  const f = await fixture()
  await f.store.collectDelegationReport(goalId, 'delegation-1', { operationId: 'collect', replyMessageId: 'reply-1' },
    { kind: 'user', id: 'collector' }, { hostId: 'local', runtimeId: 'owner-runtime', agentSessionId: 'independent-agent' })
  const request = (await f.read()).delegations[0]!.collection!.workflowReview!
  await f.store.saveWorkflowReviewInput(goalId, 'delegation-1', request.operationId, { kind: 'prepare', input: { runId: 'original-reviewer-run', agentMuxNote: 'Review this delivery.' } })
  await f.store.saveWorkflowReviewInput(goalId, 'delegation-1', request.operationId, { kind: 'claim' })
  const result = await f.read()
  expect(result.delegations[0]?.collection?.workflowReview?.input?.attemptedAt).toBeDefined()
  const reason = 'The original reviewer input is unconfirmed.'
  await act(async () => applyGoalDelegationResult({ ...result, observations: [{ operationId: 'delegation-1', workflowReview: { state: 'unknown', reason } }] }))
  await openDelivery(f.apiId)
  expect(dom.container.querySelector('[data-goal-workflow-review="unknown"]')?.textContent).toBe(reason)
  expect(goalDelegationRows(useAppStore.getState().demands[goalId]!)[0]?.next).toBe('Collected · Reviewer input unconfirmed')
  expect(dom.container.querySelector('.goal-delivery__manual')).toBeNull()
  expect(f.delivery).not.toHaveBeenCalled()
})

it('does not warn when the collector intentionally leaves review to a person', async () => {
  const f = await fixture()
  await f.store.collectDelegationReport(goalId, 'delegation-1', { operationId: 'collect', replyMessageId: 'reply-1' }, { kind: 'user', id: 'collector' })
  await act(async () => applyGoalDelegationResult(await f.read()))
  await openDelivery(f.apiId)
  expect(goalDelegationRows(useAppStore.getState().demands[goalId]!)[0]?.next).toBe('Collected · Independent review needed')
  expect(dom.container.querySelector('[data-goal-workflow-review]')).toBeNull()
})

it('shows the original plan frontier on the board and keeps independent Tickets reachable beside a blocker', async () => {
  const nodes = [node('api'), node('docs'), node('navigation'), node('pins'), node('consumer', ['api']), node('integration', ['navigation'])]
    .map(item => ({ ...item, executor: null }))
  const f = await fixture(nodes, false)
  const confirmed = await f.store.confirmAlignment(goalId, 1)
  await act(async () => {
    useAppStore.setState({ demands: { [goalId]: boardRecord(confirmed.demand) }, mainSurface: 'board', selectedDemandId: null })
    const current = await f.read()
    expect(current.planState?.nodes.map(item => [item.state, item.attempts])).toEqual([
      ['ready', 0], ['ready', 0], ['ready', 0], ['ready', 0], ['waiting', 0], ['waiting', 0],
    ])
    applyGoalDelegationResult(current)
  })
  await dom.render(<GlobalBoardSurface />)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Board view"]')!.click())
  const row = dom.container.querySelector<HTMLElement>(`[data-demand-id="${goalId}"]`)!
  const ready = 'Supervisor unconfirmed · 4 ready · No attempts recorded'
  expect(row.textContent).toContain(ready)
  await act(async () => row.click())
  expect(dom.container.querySelector('[data-goal-detail-stage]')?.textContent).toBe(ready)
  await act(async () => button('View ready Tickets').click())
  await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-goal-reading-section')).toBe('plan'))

  const attempt = await f.dispatch(1), current = await f.read()
  const observation = (blocked: boolean): NonNullable<DemandProjection['delegationObservations']>[number] => ({
    operationId: attempt.operationId, workerRun: { runId: attempt.workerRunId, state: 'running' },
    communication: { hostId: attempt.hostId, dispatch: { sourceMessageId: attempt.sourceMessageId,
      ownerAgentSessionId: attempt.ownerAgentSessionId, workerAgentSessionId: attempt.workerAgentSessionId,
      threadId: attempt.threadId, openedAt: current.goalUpdatedAt, originAwaits: blocked,
      events: blocked ? [{ kind: 'escalation', replyMessageId: 'original-blocker', at: current.goalUpdatedAt }] : [] },
      source: { sequence: 1, delivery: { state: 'delivered', at: current.goalUpdatedAt },
        envelope: { schema: 'agentmux.a2a.v1', messageId: attempt.sourceMessageId, operationId: attempt.operationId,
          createdAt: current.goalUpdatedAt, sender: { kind: 'agent-session', agentSessionId: attempt.ownerAgentSessionId },
          recipient: { kind: 'agent-session', agentSessionId: attempt.workerAgentSessionId },
          threadId: attempt.threadId, correlationId: attempt.operationId, replyTo: null, workspaceId: null,
          senderSessionId: attempt.ownerAgentSessionId, senderRunId: attempt.ownerRunId,
          recipientSessionId: attempt.workerAgentSessionId, recipientRunId: attempt.workerRunId, body: attempt.text } },
      replies: [], identityDiagnostics: [] }
  })
  await act(async () => applyGoalDelegationResult({ ...current, observations: [observation(false)] }))
  expect(dom.container.querySelector('[data-goal-detail-stage]')?.textContent).toContain('Awaiting worker report')
  await act(async () => applyGoalDelegationResult({ ...current, observations: [observation(true)] }))
  expect(dom.container.querySelector('[data-goal-detail-stage]')?.textContent).toContain('Supervisor to follow up')
  expect(button('View 3 ready Tickets')).toBeDefined()
})

it('mounts assignments only while open and keeps the selected Ticket reachable after closing', async () => {
  const nodes = [node('api'), node('consumer', ['api']), ...Array.from({ length: 10 }, (_, index) => node(`parallel-${index}`))]
  const f = await fixture(nodes)
  const toggle = button('Assignments')
  const index = document.getElementById(toggle.getAttribute('aria-controls')!)!
  const graph = dom.container.querySelector('[aria-label="Execution graph"]')!
  expect(graph.querySelectorAll('[data-goal-plan-node]')).toHaveLength(nodes.length)
  expect(index.querySelectorAll('button'), 'Closed assignments must have no mounted rows').toHaveLength(0)
  await act(async () => toggle.click())
  expect(index.querySelectorAll('button')).toHaveLength(nodes.length)
  const consumer = [...index.querySelectorAll('button')].find(entry => entry.textContent?.includes('Build its consumer'))!
  await act(async () => consumer.click())
  expect(dom.container.querySelector('.goal-plan__reading h3')?.textContent).toBe('Build its consumer')

  await act(async () => { toggle.focus(); toggle.click() })
  expect(index.querySelectorAll('button')).toHaveLength(0)
  expect(graph.querySelectorAll('[data-goal-plan-node]')).toHaveLength(nodes.length)
  expect(document.activeElement).toBe(toggle)
  expect(dom.container.querySelector('.goal-plan__reading h3')?.textContent).toBe('Build its consumer')
  await act(async () => button('Back to node').click())
  expect(document.activeElement).toBe(graph.querySelector(`[data-goal-plan-node="${f.consumerId}"] .goal-plan-node__head`))
  expect(f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review')).toHaveLength(0)
})

it('a person requests changes then passes the new exact delivery through the original owner, unlocking only its dependent node', async () => {
  const f = await fixture(); expect(stateOf(f.consumerId)).toBe('waiting')
  const entry = dom.container.querySelector<HTMLButtonElement>(`[data-goal-review-delivery="${f.apiId}"]`)!
  expect(entry.getAttribute('aria-expanded')).toBe('true')
  expect(dom.container.querySelector('[data-goal-delivery="delegation-1"]')).not.toBeNull()
  await openDelivery(f.apiId)
  await act(async () => button('Back to node').click())
  expect(document.activeElement).toBe(entry)
  expect(entry.getAttribute('aria-expanded')).toBe('false')
  expect(f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review')).toHaveLength(0)
  await openDelivery(f.apiId); await fill('Review note', 'The API must preserve the original source')
  await act(async () => button('Request changes').click())
  await vi.waitFor(() => expect(stateOf(f.apiId)).toBe('changes'))
  expect(stateOf(f.consumerId)).toBe('waiting')
  const changed = (await f.store.get(goalId))!.plan!.reviews[0]!
  expect(changed).toMatchObject({ delegationOperationId: 'delegation-1', verdict: 'changes', reviewer: { kind: 'user' } })
  expect(useAppStore.getState().goalEditDrafts[goalId]?.planReviews).toBeUndefined()
  await f.deliver(2); await act(async () => applyGoalDelegationResult(await f.read()))
  await act(async () => button('Back to node').click())
  expect(document.activeElement).toBe(dom.container.querySelector(`[data-goal-plan-node="${f.apiId}"] .goal-plan-node__head`))
  await openDelivery(f.apiId); await passFields()
  await act(async () => button('Pass node').click())
  await vi.waitFor(() => expect(stateOf(f.apiId)).toBe('done'))
  expect(stateOf(f.consumerId)).toBe('ready')
  const saved = (await f.store.get(goalId))!
  expect(saved.plan!.reviews[1]!.completion).toMatchObject({ schema: 'agentmux.goal-ticket-proof.v1',
    record: { kind: 'completed', ticketId: f.apiId, attemptId: 'delegation-2' } })
  expect(dom.container.textContent).not.toContain('The review receipt is unconfirmed')
  expect(useAppStore.getState().goalEditDrafts[goalId]?.planReviews).toBeUndefined()
  expect(saved.plan!.reviews.map(review => [review.delegationOperationId, review.verdict, review.reviewer.kind])).toEqual([['delegation-1', 'changes', 'user'], ['delegation-2', 'pass', 'user']])
  expect(saved.status).toBe('in_progress'); expect(saved.grounding?.acceptedAt).toBeUndefined()
  const reviews = f.calls.mock.calls.filter(([method]) => method === 'goal.plan.review')
  expect(reviews).toHaveLength(2)
  expect(reviews.every(call => call[3].actor.kind === 'user')).toBe(true)
  expect(bridge.invoke.mock.calls.some(([channel, method]) => channel === 'demands:delegation' && method === 'goal.plan.review')).toBe(true)
  expect(f.runtime.agentCreation).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(dom.container.querySelector('.goal-delivery__receipt'))
  const previousAttempts = dom.container.querySelector<HTMLDetailsElement>('.goal-delivery__history')!
  const summary = previousAttempts.querySelector('summary')!
  expect(previousAttempts.open).toBe(false)
  expect(summary.textContent).toBe('Previous attempts · 1')
  expect(previousAttempts.querySelector('article'), 'Closed history must have no mounted attempts').toBeNull()
  await act(async () => summary.click())
  await vi.waitFor(() => expect(previousAttempts.querySelector('article')?.getAttribute('data-goal-delivery-history')).toBe('delegation-1'))
  expect(previousAttempts.textContent).toContain('Changes requested')
  expect(previousAttempts.querySelector('[data-goal-delivery-report="report-1"]')?.textContent).toContain('Delivery 1')
  expect(previousAttempts.querySelector('[data-goal-plan-thread="source-1"]')).not.toBeNull()
  await act(async () => { summary.focus(); summary.click() })
  await vi.waitFor(() => expect(previousAttempts.querySelector('article')).toBeNull())
  expect(document.activeElement).toBe(summary)
  expect(dom.container.querySelector('[data-goal-delivery-report="report-2"]')).not.toBeNull()

  const confirmed = await f.store.confirmAlignment(goalId, 1)
  await act(async () => {
    useAppStore.setState({ demands: { [goalId]: boardRecord(confirmed.demand) }, mainSurface: 'board', selectedDemandId: goalId })
    applyGoalDelegationResult(await f.read())
  })
  await dom.render(<GlobalBoardSurface />)
  expect(dom.container.querySelector('[data-goal-detail-stage]')?.textContent).toBe('Supervisor unconfirmed · 1 ready')
  expect(dom.container.querySelector('.goals-detail__current-work')).toBeNull()
  const previous = dom.container.querySelector('[data-goal-work-operation="delegation-1"]')!
  const passed = dom.container.querySelector('[data-goal-work-operation="delegation-2"]')!
  const history = previous.closest<HTMLDetailsElement>('details')!
  expect(passed.closest('details')).toBe(history)
  expect(history.open).toBe(false)
  expect(history.querySelector('[data-goal-other-work]')?.hasAttribute('data-needs-attention')).toBe(false)
  await act(async () => history.querySelector('summary')!.click())
  expect(previous.textContent).toContain('Previous attempt')
  expect(passed.textContent).toContain('Ticket passed')
})

it('keeps the same focused review input when its live Ticket is revealed again', async () => {
  const f = await fixture()
  await openDelivery(f.apiId)
  await fill('Review note', 'Keep the current review draft')
  const note = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Review note"]')!
  note.focus()
  note.setSelectionRange(5, 12)
  await dom.render(<MountedPlan reveal={{ target: { nodeId: f.apiId } }} />)
  expect(dom.container.querySelector('[aria-label="Review note"]')).toBe(note)
  expect(document.activeElement).toBe(note)
  expect([note.selectionStart, note.selectionEnd]).toEqual([5, 12])
  expect(note.value).toBe('Keep the current review draft')
})

it('carries the original Ticket evidence scope through review, Host RPC and the incremental board read', async () => {
  const f = await fixture([node('api')])
  await openDelivery(f.apiId); await passFields()
  await act(async () => button('Pass node').click())
  await vi.waitFor(() => expect(stateOf(f.apiId)).toBe('done'))
  const read = await f.read()
  expect(read.grounding?.acceptedAt).toBeNull()
  expect(read.resultScope).toEqual({ submissionId: read.grounding!.submissionId, ticketOnly: ['result'] })
  await act(async () => applyGoalDelegationResult(read))
  expect(useAppStore.getState().demands[goalId]!.resultScope).toEqual(read.resultScope)
})

it('keeps unsent inputs and an uncertain original operation across a detail unmount and actual user-document cold read, then reads the owner without resending', async () => {
  const f = await fixture(); await openDelivery(f.apiId); await passFields(); await fill('Review note', 'Keep the original draft')
  act(() => editGoalDraft(goalId, 'title', 'Keep the original title draft'))
  const key = goalPlanReviewDraftKey(f.apiId, 'delegation-1')
  await dom.render(null); await dom.render(<MountedPlan />); await openDelivery(f.apiId)
  expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Review note"]')!.value).toBe('Keep the original draft')
  f.fail('lost'); await act(async () => button('Pass node').click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('review receipt was lost'))
  const original = useAppStore.getState().goalEditDrafts[goalId]!.planReviews![key]!.request!
  let stored: ReturnType<typeof useAppStore.getState>['goalEditDrafts'] = {}
  await vi.waitFor(async () => {
    const bytes = await new WorkbenchUserStateStore(f.user.path).read()
    expect(bytes).not.toBeNull(); stored = JSON.parse(bytes!).state.goalEditDrafts ?? {}
    expect(stored[goalId]?.planReviews?.[key]?.request).toEqual(original)
  })
  expect(stored[goalId]!.planReviews![key]!).not.toHaveProperty('pending')
  expect(stored[goalId]!.planReviews![key]!.request).toEqual(original)
  await dom.render(null); useAppStore.setState({ goalEditDrafts: stored }); await dom.render(<MountedPlan />)
  await act(async () => dom.container.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${f.apiId}"] .goal-plan-node__head`)!.click())
  const before = f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review').length
  f.fail('none'); await act(async () => button('Read original Goal').click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Review saved'))
  expect(f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review')).toHaveLength(before)
  expect((await f.store.get(goalId))!.plan!.reviews).toHaveLength(1)
  expect(useAppStore.getState().goalEditDrafts[goalId]?.planReviews).toBeUndefined()
  expect(useAppStore.getState().goalEditDrafts[goalId]?.title?.value).toBe('Keep the original title draft')
})

it('does not acknowledge a receipt carrying the same operation but another attempt', async () => {
  const f = await fixture(); await openDelivery(f.apiId); await passFields(); f.fail('wrong-attempt')
  await act(async () => button('Pass node').click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('review receipt is unconfirmed'))
  expect(dom.container.querySelector('.goal-delivery__receipt')).toBeNull()
  expect(useAppStore.getState().goalEditDrafts[goalId]!.planReviews![goalPlanReviewDraftKey(f.apiId, 'delegation-1')]!.request).toBeDefined()
})

it('sends one frozen review on a rapid double click and does not open an original discussion until asked', async () => {
  const f = await fixture(), thread = vi.spyOn(api.sessions, 'dispatch').mockRejectedValue(Error('The original discussion is temporarily unavailable'))
  await openDelivery(f.apiId); await passFields(); expect(thread).not.toHaveBeenCalled()
  const pass = button('Pass node')
  await act(async () => { pass.click(); pass.click() })
  await vi.waitFor(() => expect(stateOf(f.apiId)).toBe('done'))
  expect(f.delivery.mock.calls.filter(([method]) => method === 'goal.plan.review')).toHaveLength(1)
  expect((await f.store.get(goalId))!.plan!.reviews).toHaveLength(1)
  await act(async () => dom.container.querySelector<HTMLElement>('.goal-delivery__source > summary')!.click())
  await act(async () => button('Read original thread').click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('original discussion is temporarily unavailable'))
  expect(thread).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: 'supervisor' }, 'source-1')
  expect(dom.container.querySelector('.goal-delivery__report')?.textContent).toContain('Delivery 1')
})
