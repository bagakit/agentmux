// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { formatGoalAddress } from '@agentmux/core/sharing'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import * as goals from '@agentmux/demand/goals'
import * as relations from '@agentmux/demand/relations'
import type { GoalPlan, GoalPlanNodeInput, GoalPlanState, GoalPlanStateNode } from '@agentmux/demand/goal-plan'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { api } from '../src/renderer/src/lib/api'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { agentRegionExecution, useAppStore } from '../src/renderer/src/store'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { RegionCurrentDemand } from '../src/renderer/src/components/RegionCurrentDemand'
import { currentDemandIndex, currentDemandKey } from '../src/renderer/src/lib/goal-current-work'
import * as linksOwner from '../src/renderer/src/lib/focus-goal-links'
import { replaceSessionPresentationAt } from '../src/renderer/src/lib/session-presentation'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'

const dom = composerDOM({ agentInformation: true }), workspace = composerConfig.workspaces[0]!
const first = { ...composerSession('shared-session'), label: 'Original Agent', status: { state: 'running' as const, source: 'run-process' as const, observedAt: fixtureEpoch(0, 0, 1) } }
const other = { ...composerSession('remote-presentation'), label: 'Other Host Agent', hostId: 'other-host',
  control: { ...first.control, hostId: 'other-host', agentSessionId: first.control.agentSessionId, run: { runId: 'other-run' } } }
const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: workspace.id, sessionId: first.id })
const goal = (id: string, extra: Partial<DemandRecord> = {}): DemandRecord => ({ id, title: `Original ${id}`, description: '', status: 'in_progress',
  priority: 'normal', projectId: null, projectName: null, sessionIds: [], source: 'default-topic', createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1), ...extra })
const participation = (id: string, hostId = 'local', kind: 'create' | 'discussion' | 'requirements' = 'discussion', agentSessionId = first.control.agentSessionId) => ({
  id, operationId: id, hostId, agentSessionId, kind, entryPoint: 'original-goal-entry', recordedAt: fixtureEpoch(0, 0, 1) })
const alignment: goals.DemandAlignment = { revision: 1, summary: 'Check deployment', confirmedAt: fixtureEpoch(1),
  criteria: [{ id: 'result', text: 'Deployment verified' }], openQuestions: [] }
const grounding: goals.DemandGrounding = { alignmentRevision: 1, submissionId: 'report', acceptedAt: fixtureEpoch(2), summary: 'Checked deployment',
  checks: [{ criterionId: 'result', outcome: 'met', evidence: ['report.md'], note: 'Verified' }] }
const closure: goals.GoalClosure = { operationId: 'close', expectedUpdatedAt: fixtureEpoch(2), recordedAt: fixtureEpoch(3),
  reason: 'End follow-up', by: { kind: 'user', id: 'reviewer' } }
const dispatch = { operationId: 'original-dispatch', hostId: 'local', agentSessionId: first.control.agentSessionId, runId: first.control.run.runId,
  execution: 'finite' as const, prompt: 'Original request', stage: 'unknown' as const, preparedAt: fixtureEpoch(0, 0, 1) }
const ticket = (id: string, title: string, executor: GoalPlanNodeInput['executor'], dependsOn: string[] = []): GoalPlanNodeInput => ({
  id, title, executor, dependsOn, criterionIds: ['result'], outcome: title, check: 'Review the recorded result'
})
const ticketState = (id: string, state: GoalPlanStateNode['state'], column: number, operationId?: string): GoalPlanStateNode => ({
  id, state, column, attempts: operationId ? 1 : 0, unknown: [], staleCriteria: [],
  attempt: operationId ? { delegationOperationId: operationId, reported: false } : null
})
const ticketPlan = (nodes: GoalPlanNodeInput[], orderedStates: GoalPlanStateNode[]): { plan: GoalPlan; planState: GoalPlanState } => ({
  plan: { revision: 1, alignmentRevision: 1, nodes, reviews: [], history: [] },
  planState: { revision: 1, nodes: orderedStates, done: orderedStates.filter(node => node.state === 'done').length,
    total: nodes.length, next: orderedStates.filter(node => node.state === 'ready').map(node => node.id) }
})
const delegation = (id: string, planNodeId: string, worker: NonNullable<GoalPlanNodeInput['executor']>): NonNullable<DemandRecord['delegations']>[number] => ({
  operationId: id, sourceMessageId: `message-${id}`, planNodeId, hostId: first.control.hostId, workerHostId: worker.hostId,
  workerAgentSessionId: worker.agentSessionId, ownerAgentSessionId: 'supervisor', ownerRunId: 'supervisor-run',
  workerRunId: 'worker-run', threadId: `thread-${id}`, text: 'Work on the original ticket', alignmentRevision: 1,
  criterionIds: ['result'], capturedCriteria: [], preparedAt: fixtureEpoch(0, 0, 1)
})
const forbidden = ['readHistory', 'historyPage', 'historyResource', 'launchAgent', 'recover', 'resume', 'stop', 'write', 'interrupt'] as const
const card = (id = first.id) => dom.container.querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${id}"]`)!
const trigger = (id = first.id) => card(id)?.parentElement?.querySelector<HTMLButtonElement>('.focus-goal__trigger')!
const menu = () => document.querySelector<HTMLElement>('.focus-goal__menu')!
async function showSources() { await act(async () => menu().querySelector<HTMLElement>('.focus-goal__references')!.click()) }
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 35)) })
function Scene() {
  const surface = useAppStore(state => state.mainSurface)
  return <><GlobalFocusSurface workspaceOpen={false} />{surface === 'board' ? <GlobalBoardSurface /> : null}</>
}
async function mount() { await dom.render(<Scene />); for (const name of forbidden) vi.mocked(api.sessions[name]).mockClear() }
async function inspect(id = first.id) {
  expect(trigger(id)).not.toBeNull()
  await act(async () => trigger(id).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  expect(menu()).not.toBeNull()
}
async function inspectProfile(id = first.id) {
  await act(async () => card(id).focus())
  const facts = () => document.querySelector<HTMLButtonElement>('.agent-information-reader__facts')
  await vi.waitFor(async () => { await settle(); expect(facts()).not.toBeNull() })
  await act(async () => facts()!.click())
  const tabs = document.querySelectorAll<HTMLButtonElement>('.agent-information-details__tabs button')
  await act(async () => [...tabs].find(button => button.textContent === 'Goals')!.click())
  return document.querySelector<HTMLElement>('[aria-label="Related Goals"]')!
}
function unchanged(before: ReturnType<typeof useAppStore.getState>) {
  const after = useAppStore.getState()
  for (const key of ['tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(after[key]).toBe(before[key])
  for (const name of forbidden) expect(api.sessions[name]).not.toHaveBeenCalled()
}
beforeEach(async () => {
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, { id: 'other-host', kind: 'ssh', label: 'Other Host', hostname: 'fixture.invalid' }] },
    sessions: [first, other], tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [tab.id]) },
    agentNames: {}, timelines: Object.fromEntries([first, other].map(session => [session.id, { agentSessionId: session.id, revision: 1, items: [] }])), scratchTopicSnapshots: {}, spaceZoneBindings: {}, spatialRequests: {}, mainSurface: 'agents', demands: {},
    agentFocus: { execution: { sessionId: first.id, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { [first.id]: 'Original unsent draft' } })
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) })
  await initializeSpatialControlFixture()
  expect(agentRegionExecution({ tabId: tab.id, regionId: 'original-region', agentSessionId: first.id })?.hostId).toBe('local')
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: workspace.path })
  for (const name of forbidden) vi.spyOn(api.sessions, name)
})

describe('actual Focus Goal relationships', () => {
  it.for([1, 256])('derives only the changed conclusion with %i unrelated Goals and multiple aliases', (count, { task }) => {
    const conclude = vi.spyOn(goals, 'goalConclusion')
    const select = linksOwner.createFocusGoalLinksSelector()
    const alias = { ...first, id: 'local-alias' }, sessions = [first, alias, other]
    const unrelated = Array.from({ length: count }, (_, index) => goal(`other-${index}`, {
      status: 'done', alignment, grounding, participations: [participation(`remote-${index}`, other.control.hostId)]
    }))
    const marked = goal('marked', { status: 'done', participations: [participation('local')] })
    const demands = Object.fromEntries([...unrelated, marked].map(item => [item.id, item]))
    const localKey = linksOwner.focusGoalCardKey(first.hostId, first.id)
    const aliasKey = linksOwner.focusGoalCardKey(alias.hostId, alias.id)
    const remoteKey = linksOwner.focusGoalCardKey(other.hostId, other.id)
    const held = select({ sessions, demands })
    expect(held.get(remoteKey)?.confirmedCount).toBe(count)
    expect(held.get(localKey)?.items[0]?.conclusion).toEqual({ kind: 'marked-done', closed: false })
    expect(conclude).toHaveBeenCalledTimes(count + 1)
    conclude.mockClear()
    const repeated = select({ sessions, demands: { ...demands } })
    expect(conclude.mock.calls.length).toBe(0)
    expect(repeated).toBe(held)
    const next = { sessions, demands: { ...demands, marked: { ...marked, closures: [closure] } } }
    expect(select(next, false)).toBe(held)
    expect(conclude).not.toHaveBeenCalled()
    const changed = select(next)
    expect(changed.get(remoteKey)).toBe(held.get(remoteKey))
    for (const key of [localKey, aliasKey]) {
      expect(changed.get(key)?.items[0]?.conclusion).toEqual({ kind: 'closed', closed: true })
    }
    expect(select(next)).toBe(changed)
    const removed = select({ sessions, demands: Object.fromEntries(unrelated.map(item => [item.id, item])) })
    expect(removed.has(localKey)).toBe(false)
    expect(removed.has(aliasKey)).toBe(false)
    expect(removed.get(remoteKey)).toBe(held.get(remoteKey))
    Object.assign(task.meta, { benchmark: { [`goals-${count}`]: { unrelatedGoals: count, conclusionUpdates: conclude.mock.calls.length } } })
    expect(conclude).toHaveBeenCalledExactlyOnceWith(next.demands.marked)
  })

  it.for([1, 256])('reads no unrelated Goal identities during progress with %i other Sessions', (count, { task }) => {
    let reads = 0
    const unrelated = Array.from({ length: count }, (_, index) => {
      const row = composerSession(`unrelated-${index}`)
      return { ...row, get control() { reads++; return row.control } }
    })
    const select = linksOwner.createFocusGoalLinksSelector(), sessions = [...unrelated, first]
    const demands = { local: goal('local', { participations: [participation('original')] }) }
    const key = linksOwner.focusGoalCardKey(first.hostId, first.id)
    const held = select({ sessions, demands })
    expect(held.get(key)?.confirmedCount).toBe(1)
    expect(reads).toBeGreaterThanOrEqual(count)
    reads = 0
    const progress = replaceSessionPresentationAt(sessions, count, { ...first, latestOutputBytes: 42 })
    expect(select({ sessions: progress, demands })).toBe(held)
    const next = replaceSessionPresentationAt(progress, count, { ...first, latestOutputBytes: 84, control: { ...first.control } })
    const changed = select({ sessions: next, demands: { local: { ...demands.local, title: 'Updated' } } })
    Object.assign(task.meta, { benchmark: { [`sessions-${count}`]: { otherSessions: count, unrelatedControlReads: reads } } })
    expect(changed.get(key)?.items[0]?.title).toBe('Updated')
    expect(reads).toBe(0)
  })

  it('retains the same Goal links when only a terminal is added or removed', () => {
    const select = linksOwner.createFocusGoalLinksSelector(), sessions = [first]
    const demands = { local: goal('local', { participations: [participation('original')] }) }
    const terminal = { ...first, id: 'shell', kind: 'terminal', providerId: null,
      control: { kind: 'terminal', hostId: first.hostId, runId: 'shell-run', run: { runId: 'shell-run' } } } as const
    const held = select({ sessions, demands })
    expect(held.size).toBe(1)
    expect(select({ sessions: [terminal, first], demands })).toBe(held)
    expect(select({ sessions, demands })).toBe(held)
  })

  it('rebinds Goal aliases after control and presentation changes, skipped updates and hidden work', () => {
    const select = linksOwner.createFocusGoalLinksSelector()
    const demands = { local: goal('local', { participations: [participation('original')] }),
      remote: goal('remote', { participations: [participation('remote-record', other.hostId)] }) }
    const alias = { ...first, id: 'alias' }, key = linksOwner.focusGoalCardKey(first.hostId, alias.id)
    const sessions = [alias, first]
    expect(select({ sessions, demands }).get(key)?.items[0]?.goalId).toBe('local')
    const rebound = replaceSessionPresentationAt(sessions, 0, { ...alias, control: other.control })
    expect(select({ sessions: rebound, demands }).get(key)?.items[0]?.goalId).toBe('remote')
    const moved = replaceSessionPresentationAt(rebound, 0, { ...other, id: alias.id })
    const remoteKey = linksOwner.focusGoalCardKey(other.hostId, alias.id)
    const visible = select({ sessions: moved, demands })
    expect(visible.has(key)).toBe(false)
    expect(visible.get(remoteKey)?.items[0]?.goalId).toBe('remote')
    const detached = replaceSessionPresentationAt(moved, 0, { ...other, id: alias.id, control: { ...other.control, agentSessionId: 'unrelated' } })
    expect(select({ sessions: detached, demands }).has(remoteKey)).toBe(false)
    const skipped = replaceSessionPresentationAt(detached, 0, alias)
    const current = replaceSessionPresentationAt(skipped, 1, { ...first, latestOutputBytes: 42 })
    const resumed = select({ sessions: current, demands })
    expect(resumed.get(key)?.items[0]?.goalId).toBe('local')
    expect(select({ sessions: rebound, demands }, false)).toBe(resumed)
    expect(select({ sessions: rebound, demands }).get(key)?.items[0]?.goalId).toBe('remote')
  })

  it('keeps actual card Goal authority separate when two Hosts share the presentation SID', async () => {
    const remote = { ...other, id: first.id }
    useAppStore.setState({ sessions: [first, remote], demands: { remote: goal('remote', { participations: [participation('remote-record', 'other-host')] }) } })
    await mount()
    const cards = [...dom.container.querySelectorAll<HTMLButtonElement>('.focus-context[data-session-id]')]
    const localCard = cards.find(card => card.getAttribute('aria-label')?.startsWith('Original Agent ·'))!
    const remoteCard = cards.find(card => card.getAttribute('aria-label')?.startsWith('Other Host Agent ·'))!
    expect(localCard).toBeDefined(); expect(remoteCard).toBeDefined()
    expect(localCard.parentElement?.querySelector('.focus-goal__trigger')).toBeNull()
    expect(remoteCard.parentElement?.querySelector('.focus-goal__trigger')).not.toBeNull()
    await act(async () => useAppStore.setState(state => ({
      sessions: replaceSessionPresentationAt(state.sessions, 0, { ...first, latestOutputBytes: 42 }),
      demands: { local: goal('local', { participations: [participation('local-record')] }) }
    })))
    expect([...dom.container.querySelectorAll('.focus-context')].find(card => card.getAttribute('aria-label')?.startsWith('Original Agent ·'))).toBe(localCard)
    expect(localCard.parentElement?.querySelector('.focus-goal__trigger')).not.toBeNull()
    expect(remoteCard.parentElement?.querySelector('.focus-goal__trigger')).toBeNull()
  })
  it.each([['done', 'Marked done · Needs closeout'], ['cancelled', 'Cancelled · Historical Goal']] as const)(
    'keeps the sole Ticket assignment linked without counting active work when the Goal becomes %s', async (status, label) => {
      const node = ticket('review', 'Check result', first.control)
      const assigned = goal('assigned', ticketPlan([node], [ticketState('review', 'ready', 0)]))
      useAppStore.setState({ demands: { assigned } })
      await mount()
      expect(trigger().getAttribute('aria-label')).toContain('1 current Ticket')
      const retired = ticketPlan([{ ...node, cancelled: true }], [ticketState('review', 'cancelled', 0)])
      await act(async () => useAppStore.setState({ demands: { assigned: { ...assigned, ...retired, status } } }))
      expect(trigger()?.getAttribute('aria-label')).toBe('1 Goal')
      expect(trigger(other.id)).toBeNull()
      await inspect()
      expect(menu().textContent).toContain(label)
      expect(menu().textContent).not.toContain('current Ticket')
      expect(menu().querySelector('[data-focus-ticket-id]')).toBeNull()
    })
  it('keeps marked work ended but awaiting closeout despite unknown activity', async () => {
    const marked = goal('marked', { status: 'done', participations: [participation('requirements-record', 'local', 'requirements')],
      ...ticketPlan([ticket('leftover', 'Former assignment', first.control)], [ticketState('leftover', 'working', 0)]) })
    useAppStore.setState({ demands: { marked } })
    await mount()
    expect(trigger(other.id)).toBeNull(); expect(trigger()?.getAttribute('aria-label')).toBe('1 Goal')
    const heading = card().querySelector('.focus-context__identity')!
    const footer = card().parentElement?.querySelector('[data-focus-card-footer]')!
    expect(card().querySelector('button')).toBeNull()
    expect(footer.contains(trigger())).toBe(true)
    expect(footer.querySelector('.focus-context__state')).not.toBeNull()
    expect(heading.querySelector('.focus-context__state, .focus-goal__trigger, .focus-goal__space')).toBeNull()
    expect(card().querySelector('.focus-context__copy > .focus-context__detail')).not.toBeNull()
    const before = useAppStore.getState(); await inspect()
    expect(menu().textContent).toContain('Marked done · Needs closeout')
    expect(menu().textContent).not.toContain('Historical Goal')
    expect(menu().textContent).toContain('Requirements')
    expect(menu().querySelector('[data-focus-ticket-id]')).toBeNull()
    await showSources(); expect(menu().textContent).toContain('participation · requirements-record'); expect(menu().textContent).not.toContain('Executing')
    unchanged(before); expect(useAppStore.getState().mainSurface).toBe('agents')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(menu()).toBeNull()
    await act(async () => trigger().focus()); expect(menu()).not.toBeNull()
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await settle()
    expect(menu()).toBeNull(); expect(document.activeElement).toBe(trigger()); unchanged(before)
  })

  it.each(['menu', 'profile'] as const)('shows the original Goal conclusion in the %s without confirming bare or foreign roles', async surface => {
    const recorded = (id: string, facts: Partial<DemandRecord>) => goal(id, { status: 'done',
      participations: [participation(id, other.control.hostId)], ...facts })
    const demands = {
      marked: recorded('marked', { sessionIds: [first.id] }),
      closed: recorded('closed', { closures: [closure] }),
      accepted: recorded('accepted', { alignment, grounding }),
      cancelled: recorded('cancelled', { status: 'cancelled' }),
      open: recorded('open', { status: 'in_review', alignment, grounding }),
      gaps: recorded('gaps', { alignment, grounding: { ...grounding, checks: [{ ...grounding.checks[0]!, outcome: 'gap' }] } }),
      unverified: recorded('unverified', { alignment, grounding: { ...grounding, checks: [{ ...grounding.checks[0]!, outcome: 'unknown' }],
        unknownDecision: { by: { kind: 'user', id: 'reviewer' }, checks: [{ criterionId: 'result', reason: 'No archived evidence' }] } } }),
      stale: recorded('stale', { alignment: { ...alignment, revision: 2 }, grounding }),
      bare: goal('bare', { status: 'done', assigneeSessionIds: [first.id] }),
      foreign: goal('foreign', { status: 'done', closures: [closure], participations: [participation('local-only')] })
    }
    useAppStore.setState({ demands })
    await mount()
    const before = useAppStore.getState()
    if (surface === 'menu') await inspect(other.id)
    const reading = surface === 'profile' ? await inspectProfile(other.id) : menu()
    const entry = (id: string) => reading.querySelector<HTMLElement>(`[data-goal-id="${id}"]`)!
    const status = (id: string) => entry(id)?.querySelector('small')?.textContent
    expect(entry('foreign')).toBeNull()
    expect(status('marked')).toBe('Marked done · Needs closeout')
    expect(status('closed')).toBe('Closed · Historical Goal')
    expect(status('accepted')).toBe('Accepted · Finished · Historical Goal')
    expect(status('cancelled')).toBe('Cancelled · Historical Goal')
    expect(status('open')).toBe('In review · Results accepted')
    expect(status('gaps')).toBe('Accepted with gaps · Finished · Historical Goal')
    expect(status('unverified')).toBe('Closed with unverified results · Historical Goal')
    expect(status('stale')).toBe('Marked done · Needs closeout')
    expect(status('bare')).toBe('Marked done · Needs closeout')
    expect(entry('bare').querySelector('[data-goal-roles="confirmed"]')).toBeNull()
    expect(entry('marked').querySelector('[data-goal-roles="confirmed"]')?.textContent).toBe('Discussion')
    expect(entry('marked').querySelector('[data-goal-roles="unconfirmed"]')?.textContent).toContain('Related Session')
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  })

  it('updates an open menu when only the original conclusion changes and keeps the other Host isolated', async () => {
    const marked = goal('original', { status: 'done', participations: [participation('local')] })
    const remote = goal('remote', { status: 'cancelled', participations: [participation('remote', other.control.hostId)] })
    useAppStore.setState({ demands: { original: marked, remote } })
    await mount()
    await inspect()
    const before = useAppStore.getState(), held = menu()
    const update = async (facts: Partial<DemandRecord>, label: string) => {
      await act(async () => useAppStore.setState({ demands: { original: { ...marked, ...facts }, remote } }))
      expect(menu()).toBe(held)
      expect(held.querySelector('[data-goal-id="original"] small')?.textContent).toBe(label)
      expect(held.querySelector('[data-goal-id="remote"]')).toBeNull()
    }
    await update({ closures: [closure] }, 'Closed · Historical Goal')
    await update({ closures: [{ ...closure, reopenedAt: fixtureEpoch(4) }] }, 'Marked done · Needs closeout')
    await update({ alignment, grounding }, 'Accepted · Finished · Historical Goal')
    await update({ status: 'cancelled' }, 'Cancelled · Historical Goal')
    await inspect(other.id)
    expect(menu().querySelector('[data-goal-id="original"]')).toBeNull()
    expect(menu().querySelector('[data-goal-id="remote"] small')?.textContent).toBe('Cancelled · Historical Goal')
    unchanged(before)
  })

  it('keeps bare roles unknown on both Hosts and merges exact roles only at the original canonical subject', async () => {
    useAppStore.setState({ demands: { mixed: goal('mixed', { sessionIds: [first.id], assigneeSessionIds: [first.id], supervisorSessionId: first.id,
      participations: [participation('create-a', 'local', 'create'), participation('discussion-a')], dispatches: [dispatch] }) } })
    await mount()
    expect(trigger().getAttribute('data-goal-host-unconfirmed')).toBeNull()
    expect(trigger(other.id).getAttribute('data-goal-host-unconfirmed')).toBe('true')
    expect(trigger(other.id).getAttribute('aria-label')).toBe('Possible Goal links · Session Host unconfirmed')
    expect(trigger(other.id).querySelector('.focus-goal__unknown')?.textContent).toBe('?')
    await inspect(); expect(menu().querySelectorAll('[data-goal-id="mixed"]')).toHaveLength(1)
    const exact = menu().querySelector('[data-goal-roles="confirmed"]')!, bare = menu().querySelector('[data-goal-roles="unconfirmed"]')!
    expect(exact).not.toBeNull(); expect(bare).not.toBeNull()
    expect(exact.textContent).toContain('Created with'); expect(exact.textContent).toContain('Execution reference')
    expect(exact.textContent).not.toContain('Assignee'); expect(bare.textContent).toContain('Session Host unconfirmed · Related Session · Assignee · Supervisor')
    expect(bare.textContent).toContain('Supervisor')
    await inspect(other.id)
    expect(menu().querySelector('[data-goal-roles="confirmed"]')).toBeNull()
    expect(menu().querySelector('[data-goal-roles="unconfirmed"]')?.textContent).toBe('Related Session · Assignee · Supervisor')
    expect(menu().textContent?.match(/Session Host unconfirmed/gu)).toHaveLength(1); expect(menu().textContent).not.toContain('discussion-a')
  })

  it('keeps a sole bare role unknown and permits only exact Goal viewing', async () => {
    useAppStore.setState({ sessions: [first], demands: { candidate: goal('candidate', { assigneeSessionIds: [first.id] }) } })
    await mount()
    expect(trigger().querySelector('.focus-goal__unknown')).not.toBeNull()
    const before = useAppStore.getState(); await inspect()
    expect(menu().textContent).toContain('Session Host unconfirmed'); unchanged(before)
    await act(async () => trigger().click()); await settle()
    expect(useAppStore.getState().selectedDemandId).toBe('candidate')
    expect(dom.container.querySelector('[data-goal-detail-id="candidate"]')).not.toBeNull(); unchanged(before)
  })

  it('matches a remote presentation alias through its original control Host and canonical Session', async () => {
    useAppStore.setState({ demands: { remote: goal('remote', { participations: [participation('remote-record', 'other-host')] }) } })
    await mount()
    expect(trigger(other.id)).not.toBeNull()
    expect(trigger()).toBeNull(); expect(trigger(other.id).getAttribute('aria-label')).toBe('1 Goal')
    expect(trigger(other.id).querySelector('.focus-goal__unknown')).toBeNull()
    await inspect(other.id); await showSources()
    expect(menu().textContent).toContain('remote-record'); expect(menu().querySelectorAll('[data-goal-id]')).toHaveLength(1)
  })

  it('counts unique confirmed Goals, preserves all provenance and requires explicit choice among confirmed and possible targets', async () => {
    const demands = { first: goal('first', { participations: [participation('first-create', 'local', 'create'), participation('first-discussion')] }),
      second: goal('second', { status: 'cancelled', participations: [participation('second-requirements', 'local', 'requirements')] }),
      possible: goal('possible', { sessionIds: [first.id] }) }
    useAppStore.setState({ demands }); await mount()
    expect(trigger().querySelector('.focus-goal__count')?.textContent).toBe('2')
    const before = useAppStore.getState(); await act(async () => trigger().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))); await settle()
    expect(useAppStore.getState().mainSurface).toBe('agents'); expect(menu().querySelectorAll('[data-goal-id]')).toHaveLength(3)
    await showSources(); expect(menu().textContent).toContain('first-create'); expect(menu().textContent).toContain('first-discussion')
    expect(menu().textContent).toContain('Possible Goal links'); expect(menu().textContent).toContain('Historical Goal')
    await act(async () => menu().querySelector<HTMLElement>('[data-goal-id="second"]')!.click()); await settle()
    expect(useAppStore.getState().selectedDemandId).toBe('second')
    expect(dom.container.querySelector('[data-goal-detail-id="second"]')).not.toBeNull(); unchanged(before)
    expect(currentDemandIndex(demands).has(currentDemandKey('local', first.id))).toBe(false)
  })

  it('matches current tickets to each exact Agent and shows their positions in a shared Goal plan', async () => {
    const nodes = [
      ticket('completed', 'Completed setup', first.control),
      ticket('review', 'Verify the result', first.control, ['completed']),
      ticket('integrate', 'Integrate the result', other.control, ['review']),
      ticket('deliver', 'Report the rollout', null, ['integrate'])
    ]
    const original = goal('shared-plan', {
      ...ticketPlan(nodes, [ticketState('completed', 'done', 0), ticketState('review', 'working', 1, 'local-review'),
        ticketState('integrate', 'waiting', 2), ticketState('deliver', 'working', 3, 'remote-deliver')]),
      supervisorSessionId: first.id,
      delegations: [delegation('old-integration', 'integrate', first.control), delegation('local-review', 'review', first.control),
        delegation('remote-deliver', 'deliver', other.control)]
    })
    useAppStore.setState({ demands: { [original.id]: original } }); await mount()
    for (const [button, count] of [[trigger(), 1], [trigger(other.id), 2]] as const) {
      expect(button.textContent).toBe(String(count))
      expect([...button.querySelectorAll('svg')].map(icon => icon.dataset.semanticIcon)).toEqual(['object.goal', 'object.goal-ticket'])
      expect(button.querySelector('.focus-goal__ticket-count')?.getAttribute('aria-hidden')).toBe('true')
      expect(button.getAttribute('aria-label')).toContain(count === 1 ? '1 current Ticket' : '2 current Tickets')
    }
    const before = useAppStore.getState()
    await inspect()
    expect([...menu().querySelectorAll('[data-focus-ticket-id]')].map(item => item.textContent)).toEqual(['Verify the resultIn progress'])
    const graph = menu().querySelector('[data-goal-workflow-preview]')!
    expect([...graph.querySelectorAll('[data-ticket-node]')].map(node => node.getAttribute('data-ticket-node'))).toEqual(nodes.map(node => node.id))
    expect(graph.querySelector('[data-ticket-highlight] + [data-ticket-node]')?.getAttribute('data-ticket-node')).toBe('review')
    const row = menu().querySelector<HTMLElement>('[data-focus-ticket-id="review"]')!
    expect(row.getAttribute('aria-description')).toBe('Depends on Completed setup')
    await act(async () => row.focus())
    expect(graph.querySelector('[data-ticket-highlight="active"] + [data-ticket-node]')?.getAttribute('data-ticket-node')).toBe('review')
    unchanged(before)
    await inspect(other.id)
    expect([...menu().querySelectorAll('[data-focus-ticket-id]')].map(item => item.textContent)).toEqual(['Integrate the resultWaiting on dependencies', 'Report the rolloutIn progress'])
    expect(menu().querySelectorAll('[data-ticket-highlight]')).toHaveLength(2)
  })

  it('keeps a ticket assignment readable when the current attempt is unconfirmed', async () => {
    const original = goal('incomplete-tickets', { ...ticketPlan([ticket('exact-assignment', 'Verify deployment', first.control)],
      [ticketState('exact-assignment', 'working', 0, 'missing-attempt')]) })
    useAppStore.setState({ demands: { [original.id]: original } }); await mount()
    expect(trigger().querySelector('.focus-goal__ticket-count')?.textContent).toBe('?')
    expect(trigger().querySelector('[data-semantic-icon="object.goal-ticket"]')).not.toBeNull()
    expect(trigger().querySelector('.focus-goal__unknown')).toBeNull()
    expect(trigger().getAttribute('aria-label')).toBe('1 Goal · Ticket count unconfirmed')
    expect(trigger(other.id)).toBeNull()
    await inspect()
    expect(menu().textContent).toContain('Ticket count unconfirmed')
    expect(menu().textContent).not.toContain('0 current Tickets')
    expect(menu().querySelector('[data-focus-ticket-id]')).toBeNull()
  })

  it('separates the Goal and ticket totals, then removes only the ticket unit at confirmed zero', async () => {
    const known = goal('known', ticketPlan([ticket('ready', 'Review changes', first.control)], [ticketState('ready', 'ready', 0)]))
    const partial = goal('partial', ticketPlan([ticket('pending', 'Review rollout', first.control)],
      [ticketState('pending', 'working', 0, 'unknown-attempt')]))
    useAppStore.setState({ demands: { known, partial } })
    await mount()
    expect(trigger().textContent).toBe('2·1+')
    expect(trigger().getAttribute('aria-label')).toBe('2 Goals · 1 confirmed current Ticket across these Goals · total unconfirmed')
    expect(trigger().querySelectorAll('button, [tabindex]')).toHaveLength(0)
    await act(async () => trigger().focus())
    expect([...menu().querySelectorAll('.focus-goal__ticket-label')].map(label => label.textContent))
      .toEqual(['1 current Ticket', 'Ticket count unconfirmed'])
    const closed = goal('closed', { participations: [participation('closed-participation')],
      ...ticketPlan([ticket('ready', 'Review changes', first.control)], [ticketState('ready', 'done', 0)]) })
    await act(async () => useAppStore.setState({ demands: { closed } }))
    expect(trigger().getAttribute('aria-label')).toBe('1 Goal')
    expect(trigger().querySelector('[data-semantic-icon="object.goal"]')).not.toBeNull()
    expect(trigger().querySelector('.focus-goal__ticket-count')).toBeNull()
  })

  function originalTicketSource() {
    const address = formatGoalAddress('original-plan', 'original-runtime', 'original-namespace')
    const reading = ticketPlan([ticket('verification', 'Verify artifacts', first.control)], [ticketState('verification', 'ready', 0)])
    const original = goal('original-plan', { address, ...reading })
    const result: Awaited<ReturnType<typeof api.goals.execute>> = {
      operation: 'demand.show', goalContinuations: [], demand: {
        id: original.id, title: original.title, description: original.description, status: original.status, priority: original.priority,
        source: original.source, projectId: null, projectName: null, createdAt: original.createdAt, updatedAt: original.updatedAt,
        address, ...reading, executorId: null, sessionIds: [], assigneeSessionIds: [], supervisorSessionId: null, participations: [],
        activities: [], decisions: [], tags: [], plannedStartAt: null, targetAt: null, parentDemandId: null
      }
    }
    return { address, original, result }
  }

  it('opens the precise original ticket from Focus and preserves the input workface', async () => {
    const { address, original, result } = originalTicketSource()
    const read = vi.spyOn(api.goals, 'execute').mockResolvedValue(result)
    try {
      useAppStore.setState({ demands: { [original.id]: original } }); await mount()
      const before = useAppStore.getState(); await inspect()
      expect(read).not.toHaveBeenCalled()
      const item = menu().querySelector<HTMLElement>('[data-focus-ticket-id="verification"]')!
      await act(async () => item.click()); await settle()
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ operation: 'demand.show', demandId: 'original-plan' }))
      expect(useAppStore.getState().goalReadingEntry).toMatchObject({ goalId: original.id, runtimeId: address.runtimeId,
        namespace: address.namespace, section: 'plan', ticketNodeId: 'verification', phase: 'ready' })
      expect(dom.container.querySelector('[data-goal-plan-node="verification"] [aria-expanded="true"]')).not.toBeNull()
      unchanged(before)
    } finally { read.mockRestore() }
  })

  it('projects business facts and ticket assignments once for many cards and retains links and DOM across unrelated bytes, statuses and browser updates', async () => {
    const subjects = Array.from({ length: 48 }, (_, index) => composerSession(`cost-subject-${index}`))
    const demands = Object.fromEntries(subjects.map((session, index) => [`cost-goal-${index}`, goal(`cost-goal-${index}`, {
      participations: [participation(`cost-record-${index}`, 'local', 'discussion', session.control.agentSessionId)],
      ...ticketPlan([ticket(`cost-ticket-${index}`, 'Verify the work', session.control)], [ticketState(`cost-ticket-${index}`, 'ready', 0)]) })]))
    const project = vi.spyOn(relations, 'projectDemandRelations'), original = linksOwner.createFocusGoalLinksSelector, outputs: ReadonlyMap<string, linksOwner.FocusGoalLinks>[] = []
    vi.spyOn(linksOwner, 'createFocusGoalLinksSelector').mockImplementation(() => { const select = original(); return (input, active) => {
      const value = select(input, active); outputs.push(value); return value
    } })
    useAppStore.setState({ sessions: subjects, demands, timelines: Object.fromEntries(subjects.map(session => [session.id, { agentSessionId: session.id, revision: 1, items: [] }])) }); await mount()
    expect(dom.container.querySelectorAll('.focus-goal__trigger')).toHaveLength(subjects.length); expect(project).toHaveBeenCalledTimes(subjects.length)
    const held = outputs[outputs.length - 1]!, button = trigger(subjects[0]!.id), originalCard = card(subjects[0]!.id)
    for (let revision = 0; revision < 6; revision++) await act(async () => useAppStore.setState({ sessions: subjects.map((session, index) => ({ ...session,
      latestOutputBytes: revision * 4096, status: { ...session.status, state: index === subjects.length - 1 && revision % 2 ? 'error' : 'running' } })), browserAnnotationsByBrowserId: {} }))
    expect(project).toHaveBeenCalledTimes(subjects.length); expect(outputs[outputs.length - 1]).toBe(held)
    expect(trigger(subjects[0]!.id)).toBe(button); expect(card(subjects[0]!.id)).toBe(originalCard)
    const firstKey = linksOwner.focusGoalCardKey('local', subjects[0]!.id), secondKey = linksOwner.focusGoalCardKey('local', subjects[1]!.id)
    expect(held.get(firstKey)).toBeDefined(); expect(held.get(firstKey)).toBe(outputs[outputs.length - 1]!.get(firstKey))
    const related = held.get(secondKey)
    await act(async () => useAppStore.setState({ demands: { ...demands, 'cost-goal-0': { ...demands['cost-goal-0']!, title: 'Updated original Goal' } } }))
    expect(project).toHaveBeenCalledTimes(subjects.length + 1)
    const changed = outputs[outputs.length - 1]!
    expect(changed.get(secondKey)).toBe(related); expect(changed.get(firstKey)?.items[0]?.title).toBe('Updated original Goal')
    for (const name of forbidden) expect(api.sessions[name]).not.toHaveBeenCalled()
  })

  it('reports a rejected disappearing Goal even after its old control unmounts and keeps the later workface healthy', async () => {
    useAppStore.setState({ demands: { original: goal('original', { participations: [participation('original-discussion')] }) } })
    await mount(); await inspect()
    const before = useAppStore.getState(), button = trigger()
    // The projection changes after the last render, just before the click reaches the Goal owner.
    await act(async () => {
      useAppStore.setState({ demands: {} })
      button.click()
    })
    expect(trigger()).toBeNull()
    expect(useAppStore.getState().error).toContain('exact Goal')
    expect(useAppStore.getState().mainSurface).toBe('agents'); unchanged(before)
  })

  it('rejects late ticket navigation without repeating an old Goal over a later surface', async () => {
    const { original, result } = originalTicketSource()
    useAppStore.setState({ demands: { [original.id]: original } })
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const read = vi.spyOn(api.goals, 'execute').mockImplementationOnce(async () => { await pending; return result })
    const execute = vi.spyOn(useAppStore.getState(), 'executeControl')
    try {
      await mount(); await inspect()
      await act(async () => menu().querySelector<HTMLElement>('[data-focus-ticket-id="verification"]')!.click())
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ operation: 'demand.show', demandId: original.id }))
      expect(useAppStore.getState().goalReadingEntry?.phase).toBe('pending')
      await act(async () => useAppStore.getState().setMainSurface('survey'))
      const before = useAppStore.getState()
      await act(async () => release())
      const receipt = await execute.mock.results[0]!.value
      expect(receipt).toMatchObject({ operation: 'focus', navigation: { state: 'rejected' } })
      expect(receipt.issues).toContainEqual(expect.objectContaining({ step: 'navigation', code: 'NAVIGATION_CHANGED' }))
      expect(useAppStore.getState().mainSurface).toBe('survey')
      expect(useAppStore.getState().error).toContain('newer navigation')
      expect(useAppStore.getState().selectedDemandId).toBe(before.selectedDemandId)
      unchanged(before)
    } finally {
      release()
      execute.mockRestore()
      read.mockRestore()
    }
  })

  it('shares the original Region current-Goal navigation feedback without broadening current work to participation', async () => {
    const active = { ...dispatch, stage: 'confirmed' as const, receipt: { kind: 'core-prompt' as const, itemId: `prompt:${dispatch.operationId}`, createdAt: fixtureEpoch(0, 0, 1) } }
    useAppStore.setState({ demands: { current: goal('current', { dispatches: [active] }), discussion: goal('discussion', { participations: [participation('discussion-only')] }) } })
    await dom.render(<RegionCurrentDemand hostId="local" agentSessionId={first.id} />)
    expect(dom.container.textContent).toContain('Original current'); expect(dom.container.textContent).not.toContain('Original discussion')
    const button = dom.container.querySelector<HTMLButtonElement>('button')!
    await act(async () => {
      useAppStore.setState({ demands: {} })
      button.click()
    })
    expect(button.isConnected).toBe(false)
    expect(useAppStore.getState().error).not.toBeNull(); expect(useAppStore.getState().error).toContain('exact Goal')
    expect(useAppStore.getState().mainSurface).toBe('agents')
  })
})

it('opens the exact pending question on the Supervisor card and removes it on resolution without reassigning the Agent', async () => {
  const request = { id: 'retain', basis: 'v1', askedAt: first.status.observedAt, question: 'Who reviews next?',
    context: 'Repair complete.', askedBy: { hostId: first.hostId, agentSessionId: first.control.agentSessionId, runtimeId: 'origin' },
    options: [{ id: 'a', label: 'Continue', consequence: 'Original reviewer checks.' }, { id: 'b', label: 'Hand off', consequence: 'A peer checks.' }], recommendedId: 'b' }
  const original = goal('pending', { supervisorSessionId: first.control.agentSessionId, decisionRequests: [request] })
  useAppStore.setState({ demands: { pending: original } })
  await mount()
  const before = useAppStore.getState()
  const entry = card().parentElement!.querySelector<HTMLButtonElement>('.focus-decision')!
  expect(entry).not.toBeNull()
  expect(entry.textContent).toContain('Decide')
  expect(entry.textContent).toContain(request.question)
  expect(card(other.id).parentElement!.querySelector('.focus-decision')).toBeNull()
  await act(async () => entry.click())
  await settle()
  expect(useAppStore.getState().selectedDemandId).toBe('pending')
  expect(dom.container.querySelector('.goal-decision h3')?.textContent).toBe(request.question)
  unchanged(before)
  await act(async () => useAppStore.setState({ mainSurface: 'agents', demands: { pending: {
    ...original, decisionRequests: [{ ...request, resolution: { kind: 'withdraw', at: fixtureEpoch(2), operationId: 'withdraw' } }]
  } } }))
  expect(dom.container.querySelector('.focus-decision')).toBeNull()
})
