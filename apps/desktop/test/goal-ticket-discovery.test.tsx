// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { formatGoalAddress } from '@agentmux/core/sharing'
import type { GoalActivePlanResult, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import type { HostTransportSnapshot } from '../src/shared/contracts'
import { GoalActiveTickets } from '../src/renderer/src/components/GoalActiveTickets'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import * as directGoals from '../src/renderer/src/lib/goals-direct-pmo'
import { chooseField } from './helpers/selection-field'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const local = { runtimeId: 'local-runtime', namespace: 'first' }
const remote = { runtimeId: 'remote-runtime', namespace: 'second' }
const other = { runtimeId: 'remote-runtime', namespace: 'third' }
const goalId = 'shared-goal', nodeId = 'A'.repeat(43)

function pendingRead<T>() {
  let resolve!: (result: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function active(owner: typeof local, title: string, next: 'claim' | 'review-scope' = 'claim'): GoalActivePlanResult {
  return { owner, view: 'manage', goals: [{ goalId, goalUpdatedAt: 4, title: 'Deliver ' + owner.namespace, projectId: 'workspace', projectName: 'Project', done: 1, total: 2, nodes: [{ nodeId, title, state: 'ready', next, unknown: [], predecessors: [] }] }] }
}
function plan(owner: typeof local): GoalDelegationResult {
  return { address: formatGoalAddress(goalId, owner.runtimeId, owner.namespace), goalId, goalUpdatedAt: 4, diskDurability: 'confirmed', delegations: [],
    plan: { revision: 1, alignmentRevision: 1, reviews: [], history: [], nodes: [{ id: nodeId, title: 'Remote plan', outcome: 'Verify ' + owner.namespace,
      check: 'Read the original work', dependsOn: [], criterionIds: ['criterion'], executor: null }] } }
}
function transport(state: HostTransportSnapshot['state']): HostTransportSnapshot {
  return { state, transport: 'ssh', fallback: false, observedAt: 10, establishedAt: 1, runtimeId: remote.runtimeId }
}
const row = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-ticket-host="${id}"]`)
const refresh = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-ticket-source="${id}"] button`)!
const detail = () => dom.container.querySelector('[data-ticket-detail]')

async function mount(hosts: string[], handle: (method: string, input: { hostId?: string }) => Promise<GoalActivePlanResult | GoalDelegationResult>) {
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts,
    ...hosts.map(id => ({ id, kind: 'ssh' as const, hostname: id, runtimeId: remote.runtimeId, label: id }))] },
    hostTransports: Object.fromEntries(hosts.map(id => [id, transport('connected')])) })
  const read = vi.spyOn(api.demands, 'delegation').mockImplementation(handle as typeof api.demands.delegation)
  const open = vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  await dom.render(<GoalActiveTickets demands={{}} query="" project="all" onProjectChange={vi.fn()} onClearConditions={vi.fn()} onShowGoals={vi.fn()} onOpen={vi.fn()} />)
  return { read, open }
}

it('Ticket discovery keeps a slow source independent and reads namesakes from their exact owner without writes', async () => {
  const slow = pendingRead<GoalActivePlanResult>()
  const old = pendingRead<GoalDelegationResult>()
  const { read, open } = await mount(['build', 'alias', 'studio'], async (method, { hostId }) => {
    if (method === 'goal.plan') return hostId === 'build' ? old.promise : plan(other)
    return !hostId ? active(local, 'Local', 'review-scope') : hostId === 'studio' ? slow.promise : active(remote, 'Remote')
  })
  expect(row('local')?.textContent).toContain('Local')
  expect(row('local')?.textContent).toContain('Review existing work')
  expect(row('build')?.textContent).toContain('Remote')
  expect(row('alias')).toBeNull()
  expect(dom.container.querySelector('[data-ticket-source="studio"]')?.textContent).toContain('Reading')
  await act(async () => row('local')!.click())
  expect(open).toHaveBeenCalledWith(formatGoalAddress(goalId, local.runtimeId, local.namespace).goalUrl + '#T-' + nodeId)
  await act(async () => slow.resolve(active(other, 'Other')))
  expect(row('studio')?.textContent).toContain('Other')
  const before = useAppStore.getState()
  await act(async () => row('build')!.click())
  expect(read).toHaveBeenCalledWith('goal.plan', { goalId, expectedOwner: remote, hostId: 'build' })
  await act(async () => row('studio')!.click())
  await act(async () => old.resolve(plan(remote)))
  expect(detail()?.textContent).toContain('Verify third')
  expect(detail()?.textContent).not.toContain('Verify second')
  expect(detail()?.textContent).toContain('namespace=third')
  expect(detail()?.querySelector('button, input, textarea')).toBeNull()
  expect(useAppStore.getState().demands).toBe(before.demands)
  expect(useAppStore.getState().goalEditDrafts).toBe(before.goalEditDrafts)
  expect(open).toHaveBeenCalledTimes(1)
  expect(read.mock.calls.map(([method]) => method)).toEqual(['goal.plan.active', 'goal.plan.active', 'goal.plan.active', 'goal.plan.active', 'goal.plan', 'goal.plan'])
})

it('Ticket discovery keeps the last confirmed source on disconnect, refreshes only it and rejects the wrong plan owner', async () => {
  let reads = 0
  const { read } = await mount(['build'], async (method, { hostId }) => {
    if (method === 'goal.plan') return plan(other)
    if (!hostId) return active(local, 'Local')
    if (++reads === 2) return active(local, 'Wrong Runtime')
    return active(remote, 'Build ' + reads)
  })
  const connection = async (state: HostTransportSnapshot['state']) => act(async () => {
    useAppStore.setState({ hostTransports: { build: transport(state) } })
  })
  await connection('disconnected')
  expect(row('build')?.textContent).toContain('Build 1')
  expect(dom.container.textContent).toContain('last confirmed list')
  await connection('connected')
  expect(dom.container.textContent).toContain('different Runtime')
  expect(dom.container.textContent).not.toContain('Wrong Runtime')
  await act(async () => refresh('build').click())
  expect(row('build')?.textContent).toContain('Build 3')
  await connection('connected')
  expect(read.mock.calls.filter(([method]) => method === 'goal.plan.active')).toHaveLength(4)
  await act(async () => row('build')!.click())
  expect(detail()?.textContent).toContain('did not confirm')
  expect(detail()?.textContent).not.toContain('Verify third')
  expect(row('local')).not.toBeNull()
})

it('Ticket discovery distinguishes an unavailable source from confirmed empty work and retries on that source', async () => {
  let offline = true
  await mount(['build'], async (_, { hostId }) => {
    if (hostId && offline) throw Error('Original link unavailable')
    return { owner: hostId ? remote : local, view: 'manage', goals: [] }
  })
  expect(dom.container.textContent).toContain('Original link unavailable')
  expect(dom.container.textContent).not.toContain('No active tickets')
  offline = false
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('No active tickets')
})

it('Ticket discovery reuses unchanged bindings, preserves the last issue during retry and releases removed sources', async () => {
  const late = pendingRead<GoalActivePlanResult>()
  const current = pendingRead<GoalActivePlanResult>()
  let count = 0
  const { read } = await mount(['build'], async (_, { hostId }) => {
    if (!hostId) return active(local, 'Local')
    count++
    if (count === 1) return active(remote, 'First read')
    if (count === 2) throw Error('Active index unavailable')
    return count === 3 ? late.promise : current.promise
  })
  const config = useAppStore.getState().config!
  await act(async () => useAppStore.setState({ config: { ...config, hosts: config.hosts.map(host => ({ ...host, label: 'New label' })) } }))
  expect(read).toHaveBeenCalledTimes(2)
  expect(row('build')?.textContent).toContain('New label')
  await act(async () => refresh('build').click())
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('Active index unavailable')
  expect(row('build')?.textContent).toContain('First read')
  await act(async () => useAppStore.setState({ config: composerConfig }))
  expect(row('build')).toBeNull()
  await act(async () => useAppStore.setState({ config }))
  await act(async () => late.resolve(active(remote, 'Late read')))
  expect(row('build')).toBeNull()
  await act(async () => current.resolve(active(remote, 'Current read')))
  expect(row('build')?.textContent).toContain('Current read')
  expect(read.mock.calls.filter(([, request]) => !('hostId' in request))).toHaveLength(1)
})

it('Ticket discovery keeps source retry available after an empty failure and preserves confirmed work', async () => {
  let attempts = 0
  const { read } = await mount(['build'], async (_, { hostId }) => {
    if (!hostId) return active(local, 'Local')
    if (++attempts !== 2) throw new Error()
    return active(remote, 'Confirmed')
  })
  expect(row('local')).not.toBeNull()
  expect(refresh('build')).not.toBeNull()
  await act(async () => refresh('build').click())
  expect(row('build')?.textContent).toContain('Confirmed')
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('last confirmed list')
  expect(row('build')?.textContent).toContain('Confirmed')
  expect(read.mock.calls.filter(([, input]) => !('hostId' in input))).toHaveLength(1)
})

it('Ticket discovery retries the exact remote plan even without a diagnostic', async () => {
  let attempts = 0
  const { read } = await mount(['build'], async (method, { hostId }) => {
    if (method === 'goal.plan') {
      if (++attempts === 1) throw new Error()
      return plan(remote)
    }
    return hostId ? active(remote, 'Build') : active(local, 'Local')
  })
  await act(async () => row('build')!.click())
  const retry = detail()?.querySelector('button')
  expect(retry).toBeTruthy()
  await act(async () => retry!.click())
  expect(detail()?.textContent).toContain('Verify second')
  const requested = ['goal.plan', { hostId: 'build', expectedOwner: remote, goalId }]
  expect(read.mock.calls.filter(([method]) => method === 'goal.plan')).toEqual([requested, requested])
})

it('Ticket discovery reports a failed local jump even without a message and retries the same link', async () => {
  const { open } = await mount([], async () => active(local, 'Local'))
  open.mockRejectedValueOnce(new Error())
  await act(async () => row('local')!.click())
  expect(dom.container.querySelector('[role=status]')?.textContent).toMatch(/\S/u)
  await act(async () => row('local')!.click())
  expect(dom.container.querySelector('[role=status]')).toBeNull()
  expect(open).toHaveBeenCalledTimes(2)
  expect(open.mock.calls[1]).toEqual(open.mock.calls[0])
})

const alignment = { summary: 'Recover the workspace', revision: 1, confirmedAt: 3, openQuestions: [], criteria: [{ id: 'criterion', text: 'The draft returns' }] }
const grounding = { alignmentRevision: 1, summary: 'All drafts restored', submissionId: 'report-current', acceptedAt: null,
  checks: [{ criterionId: 'criterion', outcome: 'met' as const, evidence: ['proof/current.log'], note: 'Verified after restart' }] }
const demand: DemandRecord = { id: goalId, address: formatGoalAddress(goalId, local.runtimeId, local.namespace), title: 'Local recovery',
  status: 'in_review', source: 'session', priority: 'normal', description: '', projectName: null, projectId: null,
  sessionIds: [], createdAt: 1, updatedAt: 4, alignment, grounding }
const results = (owner: typeof local, resultState: NonNullable<GoalActivePlanResult['goals'][number]['resultState']>) => ({
  ...active(owner, 'Unused').goals[0]!, nodes: [], done: 2, resultState
})
const select = (selector: string) => dom.container.querySelector<HTMLElement>(selector)

it('Ticket discovery separates only actionable results from Agent review, missing evidence and stale results', async () => {
  const work = active(remote, 'Keep the current draft')
  const task = work.goals[0]!
  task.nodes[0] = { ...task.nodes[0]!, state: 'review', next: 'inspect-review', executor: { hostId: 'local', agentSessionId: 'agent-1' } }
  const { read, open } = await mount(['build'], async (method, { hostId }) => {
    if (!hostId) return { owner: local, view: 'manage', goals: [] }
    if (method === 'goal.plan') return { ...plan(remote), grounding, goalState: { status: 'in_review', alignment, supervisorSessionId: null } }
    return { ...work, goals: [{ ...task, goalId: 'independent-review' }, results(remote, 'awaiting-acceptance'),
      ...(['verify-scope', 'awaiting-evidence', 'awaiting-report', 'mote-verifying', 'handoff-unconfirmed'] as const).map(resultState => ({ ...results(remote, resultState), goalId: resultState }))] }
  })
  expect(read).toHaveBeenCalledTimes(2)
  const needs = '[data-ticket-stage="you"]'
  expect(dom.container.querySelectorAll(needs)).toHaveLength(1)
  expect(select(needs)?.textContent).toContain('Review results')
  expect(select(needs)?.textContent).toContain('2/2')
  expect(dom.container.querySelectorAll('[data-ticket-stage="results"]')).toHaveLength(5)
  expect(select('[data-ticket-stage="results"][data-ticket-result="verify-scope"]')?.textContent).toContain('Check coverage')
  expect(select('[data-ticket-result="mote-verifying"]')?.textContent).toContain('Mote to verify results')
  expect(select('[data-ticket-stage="review"]')?.textContent).toContain('Awaiting independent review')
  expect(select('[data-ticket-stage="review"]')?.textContent).toContain('agent-1 · build')
  await dom.click(needs)
  const reader = detail()
  expect(detail()?.textContent).toContain('All drafts restored')
  expect(detail()?.textContent).toContain('proof/current.log')
  expect(detail()?.textContent).toContain('The draft returns')
  expect(detail()?.textContent).toContain('report-current')
  expect(detail()?.querySelector('button,input,textarea')).toBeNull()
  expect(read).toHaveBeenLastCalledWith('goal.plan', { hostId: 'build', expectedOwner: remote, goalId })
  await act(async () => useAppStore.setState({ hostTransports: { build: transport('disconnected') } }))
  expect(select(needs)).toBeNull()
  expect(detail()).toBe(reader)
  expect(read).toHaveBeenCalledTimes(3)
  expect(select('[data-ticket-stage="results"]')?.textContent).toContain('Update unconfirmed')
  expect(dom.container.textContent).toContain('last confirmed list')
  expect(open).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('Ticket discovery reads only the selected delivery and keeps the exact reader when refreshing unchanged sources', async () => {
  const current = plan(remote)
  const attempt = { operationId: 'active', planNodeId: nodeId, sourceMessageId: 'request', hostId: 'local',
    ownerAgentSessionId: 'manager', workerAgentSessionId: 'worker', ownerRunId: 'manager-run', workerRunId: 'worker-run',
    threadId: 'thread', text: 'Verify', alignmentRevision: 1, criterionIds: ['criterion'], preparedAt: 1, capturedCriteria: alignment.criteria,
    report: { operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker', submittedAt: 2, grounding } }
  current.delegations = [{ ...attempt, operationId: 'previous', report: { ...attempt.report, grounding: { ...grounding, summary: 'Previous attempt', checks: [] } } }, attempt]
  current.planState = { revision: 1, done: 0, total: 1, next: [], nodes: [
    { id: nodeId, state: 'review', column: 0, attempts: 2, staleCriteria: [], unknown: [], attempt: { delegationOperationId: 'active', reported: true } }
  ] }
  let unrelated = 0
  const { read } = await mount(['build'], async (method, { hostId }) => {
    if (method === 'goal.plan') return current
    const list = active(hostId ? remote : local, 'Same title')
    if (hostId) for (let i = 0; i < unrelated; i++) list.goals.push({ ...list.goals[0]!, goalId: 'other-' + i })
    return list
  })
  expect(refresh('build').closest('[hidden]')).not.toBeNull()
  await dom.click('.goals-ticket-bar__toggle')
  expect(refresh('build').closest('[hidden]')).toBeNull()
  expect(refresh('build').getAttribute('aria-label')).toBe('Refresh tickets from build')
  await act(async () => row('build')!.click())
  const original = detail()
  expect(original?.textContent).toContain('proof/current.log')
  expect(original?.textContent).toContain('worker · build')
  expect(original?.textContent).not.toContain('Previous attempt')
  expect(read.mock.calls.map(([method]) => method)).toEqual(['goal.plan.active', 'goal.plan.active', 'goal.plan'])
  const before = useAppStore.getState()
  for (const count of [0, 100]) {
    unrelated = count
    read.mockClear()
    await act(async () => refresh('build').click())
    expect(dom.container.querySelectorAll('[data-ticket-host="build"]')).toHaveLength(count + 1)
    expect(read.mock.calls).toEqual([['goal.plan.active', { view: 'manage', hostId: 'build' }]])
    expect(detail()).toBe(original)
    expect(detail()?.textContent).toContain('proof/current.log')
    expect(useAppStore.getState().demands).toBe(before.demands)
    expect(useAppStore.getState().goalEditDrafts).toBe(before.goalEditDrafts)
  }
})

it('Ticket discovery uses the existing Needs you actions and scopes identical project IDs without changing local Goal search or selection', async () => {
  const { grounding: _report, ...proposal } = demand
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts,
    ...['build', 'studio'].map(id => ({ id, kind: 'ssh' as const, hostname: id, runtimeId: remote.runtimeId, label: id }))] },
    mainSurface: 'board', selectedDemandId: null, demands: { [goalId]: demand,
      outline: { ...proposal, id: 'outline', title: 'Local proposal', alignment: { ...alignment, confirmedAt: null }, status: 'todo' },
      missing: { ...demand, id: 'missing', title: 'Review results', grounding: { ...grounding,
        checks: [{ criterionId: 'criterion', outcome: 'unknown', evidence: [], note: 'Needs verification' }] } } } })
  const read = vi.spyOn(api.demands, 'delegation').mockImplementation((async (_method: string, { hostId }: { hostId?: string }) => {
    if (!hostId) return { owner: local, view: 'manage', goals: [results(local, 'awaiting-acceptance')] }
    return active(hostId === 'studio' ? other : remote, 'Same task')
  }) as typeof api.demands.delegation)
  const before = useAppStore.getState()
  await dom.render(<GlobalBoardSurface />)
  const filter = '[data-goal-summary-stage="you"]'
  expect(select(filter)?.textContent).toBe('2 need you')
  await dom.click(filter)
  expect(select(filter)?.getAttribute('aria-pressed')).toBe('true')
  expect(select('[data-demand-id="missing"]')).toBeNull()
  expect(select('[data-goal-next-entry="outline"]')?.textContent).toBe('Review proposal')
  await dom.click('[data-goal-next-entry="shared-goal"]')
  expect(useAppStore.getState().selectedDemandId).toBe(goalId)
  await dom.click('.goals-grounding .goal-review__disclosure > summary')
  await dom.click('.goals-grounding .goal-review__evidence > summary')
  expect(select('.goals-grounding')?.textContent).toContain('proof/current.log')
  await dom.click('[aria-label="Back to goals"]')
  await dom.click('[data-surface-mode="tickets"]')
  expect(row('local')?.textContent).toContain('Deliver first')
  await act(async () => row('local')!.click())
  expect(useAppStore.getState().selectedDemandId).toBe(goalId)
  expect(select('[data-goal-grounding-submission="report-current"]')).toBeTruthy()
  await dom.click('[aria-label="Back to goals"]')
  expect(row('build')?.textContent).toContain('Deliver second')
  expect(row('studio')?.textContent).toContain('Deliver third')
  const requests = read.mock.calls.length
  await chooseField(select('[aria-label="Filter ticket project"]')!, JSON.stringify([other.runtimeId, other.namespace, 'workspace']))
  expect(row('build')).toBeNull()
  expect(row('local')).toBeNull()
  expect(row('studio')?.textContent).toContain('Deliver third')
  expect(read.mock.calls.length).toBe(requests)
  const create = vi.spyOn(directGoals, 'startDirectGoal').mockResolvedValue(undefined)
  await dom.click('[data-new-goal]')
  expect(create).toHaveBeenCalledWith(undefined)
  await dom.click('[data-surface-mode="list"]')
  expect(select('[data-demand-id="shared-goal"]')).toBeTruthy()
  expect(useAppStore.getState().demands).toBe(before.demands)
  expect(useAppStore.getState().goalEditDrafts).toBe(before.goalEditDrafts)
  expect(dom.draft()).toBe('Keep my draft')
})
