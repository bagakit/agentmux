// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { appendFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import type { GoalResponsibilityRow } from '@agentmux/core/goal-responsibility'
import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import { workspaceProjectId } from '@agentmux/host/workspace-projects'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { goalNextStepFact } from '../src/renderer/src/lib/goal-presentation'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { chooseField } from './helpers/selection-field'

const dom = composerDOM()
const goal = (id: string, title: string, patch: Partial<DemandRecord> = {}): DemandRecord => ({
  id, title, description: '', source: 'session', priority: 'normal', status: 'backlog',
  projectName: null, projectId: null, sessionIds: [], createdAt: 1, updatedAt: 1, ...patch
})
const records = [
  goal('api', 'Release API', { status: 'done', supervisorSessionId: 'lead', assigneeSessionIds: ['lead'], sessionIds: ['history-only'] }),
  goal('ui', 'Release UI'),
  goal('other', 'Other result', { status: 'done' }),
  goal('accepted', 'Release notes', { status: 'done',
    alignment: { summary: 'Publish notes', criteria: [{ id: 'publish', text: 'Published' }], openQuestions: [], revision: 1, confirmedAt: 3 },
    grounding: { alignmentRevision: 1, summary: 'Published notes', submissionId: 'receipt', acceptedAt: 5,
      checks: [{ criterionId: 'publish', outcome: 'met', evidence: ['notes.md'], note: '' }] } })
]
const stage = (value: string) => '[data-goal-flow-stage="' + value + '"]'
const row = (id: string) => dom.container.querySelector<HTMLElement>('[data-demand-id="' + id + '"]')!
const visible = () => [...dom.container.querySelectorAll<HTMLElement>('.goals-board-column [data-demand-id]')].map(item => item.dataset.demandId).sort()
const button = (selector: string) => dom.container.querySelector<HTMLButtonElement>(selector)!
async function mount(goals = records, onCommit?: () => void, showFinished = false) {
  useAppStore.setState({ config: { ...composerConfig, goals: { defaultView: 'board', showFinished } },
    mainSurface: 'board', demands: Object.fromEntries(goals.map(item => [item.id, item])), selectedDemandId: null,
    sessions: [composerSession('lead'), composerSession('history-only')], agentNames: { lead: 'Release lead', 'history-only': 'Former participant' } })
  await dom.render(onCommit ? <Profiler id="goal-history" onRender={onCommit}><GlobalBoardSurface /></Profiler> : <GlobalBoardSurface />)
}
async function search(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search goals"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('filters the actual board lanes by workflow and restores the exact default collection', async () => {
  await mount()
  expect(visible()).toEqual(['api', 'other', 'ui'])
  expect(button(stage('attention')).getAttribute('aria-label')).toMatch(/2 goals$/)
  expect(dom.container.querySelector('[data-goal-summary-stage]')).toBeNull()
  await dom.click(stage('attention'))
  expect(visible()).toEqual(['api', 'other'])
  expect(row('api').closest('.goals-board-column')?.getAttribute('aria-label')).toBe('Needs closeout goals')
  expect(row('api').querySelector('.goals-row__next')?.textContent).toBe(goalNextStepFact(records[0]!).text)
  const member = row('api').querySelector('[data-goal-board-role]')
  expect(member?.textContent).toBe('Release lead')
  expect(member?.getAttribute('title')).toMatch(/Supervisor/)
  expect(row('api').querySelector('.goal-agent-group')?.textContent).not.toContain('Former participant')
  await dom.click('[data-goal-flow-all]')
  expect(visible()).toEqual(['api', 'other', 'ui'])
  await dom.click(stage('attention'))
  await dom.click(stage('attention'))
  expect(visible()).toEqual(['api', 'other', 'ui'])
  expect(useAppStore.getState().selectedDemandId).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

it('separates unfinished closeout from finished Goals and moves only ended records at the retention deadline', async () => {
  const now = Date.now(), retainedFor = 30 * 86_400_000, remaining = 60_000
  const closedAt = now - retainedFor + remaining
  const closed = goal('recent-closeout', 'Review previous rollout', { status: 'done', updatedAt: now,
    closures: [{ operationId: 'original-closeout', expectedUpdatedAt: closedAt, recordedAt: closedAt,
      by: { kind: 'user', id: 'owner' }, reason: 'This rollout no longer needs a follow-up.' }] })
  const recentAccepted = { ...records[3]!, id: 'recent-acceptance', updatedAt: now }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const timeout = vi.spyOn(window, 'setTimeout')
  await mount()
  await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, [closed.id]: closed, [recentAccepted.id]: recentAccepted } })))
  const lane = (id: string) => row(id).closest('.goals-board-column')?.getAttribute('aria-label')
  expect(lane('api')).toBe('Needs closeout goals')
  expect(lane(closed.id)).toBe('Finished goals')
  expect(lane(recentAccepted.id)).toBe('Finished goals')
  expect(row('api').dataset.goalFreshness).toBe('stale')
  expect(row(closed.id).dataset.goalFreshness).toBe('fresh')
  await dom.click('[aria-label="Goal filters"]')
  await chooseField(button('[aria-label="Filter work status"]'), 'done')
  expect(visible()).toEqual(['api', 'other', recentAccepted.id, closed.id].sort())
  expect(row('accepted').closest('.goals-history')).not.toBeNull()

  const wake = timeout.mock.calls.find(([, delay]) => delay === remaining)?.[0]
  if (typeof wake !== 'function') throw Error('The original retention clock did not schedule its next threshold.')
  clock.mockReturnValue(now + remaining)
  await act(async () => { wake() })
  expect(lane('api')).toBe('Needs closeout goals')
  expect(row(closed.id).closest('.goals-history')).not.toBeNull()
  expect(row(closed.id).dataset.goalFreshness).toBe('history')
  expect(useAppStore.getState().demands[closed.id]).toBe(closed)
  expect(useAppStore.getState().demands.api).toBe(records[0])
})

it('exposes accepted history by explicit Finished selection and preserves other filters and the original history preference', async () => {
  await mount()
  expect(button(stage('finished')).getAttribute('aria-label')).toMatch(/1 goal$/)
  await dom.click(stage('finished'))
  expect(visible()).toEqual([])
  expect(row('accepted').closest('.goals-history')).not.toBeNull()
  expect(row('accepted').getAttribute('data-goal-freshness')).toBe('history')
  await dom.click('[data-goal-flow-all]')
  expect(row('accepted')).toBeNull()
  await search('Other')
  expect(button(stage('finished')).getAttribute('aria-label')).toMatch(/0 goals$/)
  await dom.click(stage('finished'))
  expect(visible()).toEqual([])
  expect(dom.container.textContent).toContain('No goals match this view')
  await dom.click('[data-goal-flow-all]')
  expect(visible()).toEqual(['other'])
  await search('')
  await dom.click('[aria-label="Goal filters"]')
  await chooseField(button('[aria-label="Filter work status"]'), 'backlog')
  await dom.click(stage('finished'))
  expect(visible()).toEqual([])
  await dom.click('[data-goal-clear-all]')
  expect(visible()).toEqual(['api', 'other', 'ui'])
})

it('keeps paged history in its reading scope across filters and a visit to the last result', async () => {
  await mount()
  const archive = Array.from({ length: 20 }, (_, index) => goal('archive-' + index, 'Release ' + index, { status: 'cancelled', cancelledAt: 2 }))
  await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, ...Object.fromEntries(archive.map(item => [item.id, item])) } })))
  const history = () => [...dom.container.querySelectorAll<HTMLElement>('.goals-history [data-demand-id]')].map(item => item.dataset.demandId)
  const more = '.goals-history > button'
  expect(history()).toEqual([])
  await dom.click(stage('finished'))
  expect(history()).toHaveLength(20)
  await dom.click(more)
  expect(history()).toHaveLength(21)
  await dom.click('[data-demand-id="archive-19"]')
  expect(useAppStore.getState().selectedDemandId).toBe('archive-19')
  await dom.click('[aria-label="Back to goals"]')
  expect(history().at(-1)).toBe('archive-19')
  await dom.click('[data-goal-flow-all]')
  expect(history(), 'Returning to All restores hidden history after paging Finished').toEqual([])

  await dom.click(more)
  const beforeSearch = history()
  expect(beforeSearch).toHaveLength(20)
  await search('Release')
  const collection = dom.container.querySelector('.goals-collection')!
  Object.defineProperties(collection, { scrollTop: { value: 450, writable: true }, scrollHeight: { value: 1000 }, clientHeight: { value: 500 } })
  await act(async () => collection.dispatchEvent(new Event('scroll')))
  expect(history()).toHaveLength(21)
  await search('')
  expect(collection.scrollTop, 'A shorter result must not inherit the last page scroll position').toBe(0)
  await act(async () => collection.dispatchEvent(new Event('scroll')))
  expect(history(), 'Clearing a search restores the exact manually expanded page').toEqual(beforeSearch)
})

const projectId = workspaceProjectId(composerConfig.workspaces[0]!)
const moreHistory = '.goals-history > button'
const historyIds = () => [...dom.container.querySelectorAll<HTMLElement>('.goals-history [data-demand-id]')].map(item => item.dataset.demandId)
async function pagedBoard(count = 82, showFinished = false) {
  const archive = Array.from({ length: count }, (_, index) => goal(`archive-${index}`, `Release notes ${index}`, {
    status: 'cancelled', cancelledAt: 2, projectId, projectName: 'Project', assigneeSessionIds: ['lead']
  }))
  const commits: number[] = []
  await mount([...archive, goal('outside', 'Other project', { status: 'cancelled', cancelledAt: 2 })],
    () => { commits.push(historyIds().length) }, showFinished)
  const collection = dom.container.querySelector<HTMLElement>('.goals-collection')!
  Object.defineProperties(collection, { scrollHeight: { value: 1000 }, clientHeight: { value: 500 } })
  async function scroll() {
    collection.scrollTop = 450
    await act(async () => collection.dispatchEvent(new Event('scroll')))
  }
  async function change(step: string, action: () => Promise<unknown>, expected: number) {
    commits.length = 0
    await action()
    if (process.env.GOALS_WORKFLOW_COMMITS) appendFileSync(process.env.GOALS_WORKFLOW_COMMITS, JSON.stringify({ count, step, commits }) + '\n')
    expect([...new Set(commits)], step).toEqual([expected])
    expect(historyIds()).toHaveLength(expected)
  }
  return { change, scroll }
}

it.each([
  ['project', projectId, 'Project'],
  ['routing', 'assigned', 'Assigned'],
  ['assignee', demandAgentReferenceKey('lead'), 'Release lead']
] as const)('keeps %s-only paging separate from hidden and manually expanded history', async (field, value, chip) => {
  const { change, scroll } = await pagedBoard()
  const select = () => chooseField(button(`[aria-label="Filter ${field}"]`), value)
  await dom.click('[aria-label="Goal filters"]')
  expect(historyIds()).toEqual([])
  await select()
  expect(dom.container.querySelector('.goals-history header')?.textContent).toContain('0 of 82')
  await dom.click(moreHistory)
  expect(historyIds()).toHaveLength(20)
  await change(`${field} paging must leave ordinary history hidden`, () => dom.click(`[aria-label="Clear ${chip} filter"]`), 0)
  await dom.click(moreHistory)
  await scroll()
  const manual = historyIds()
  expect(manual).toHaveLength(40)
  await select()
  expect(historyIds()).toHaveLength(0)
  await dom.click(moreHistory)
  await scroll()
  await scroll()
  expect(historyIds()).toHaveLength(60)
  await change(`${field} restores only the original manual pages`, () => dom.click('[data-goal-clear-all]'), 40)
  expect(historyIds()).toEqual(manual)
})

it.each([82, 820])('commits only the new search page after scrolling among %i history matches', async count => {
  const { change, scroll } = await pagedBoard(count)
  await change('First search opens one page', () => search('Release'), 20)
  await change('Scroll adds one page', scroll, 40)
  await change('Another scroll adds one page', scroll, 60)
  const expanded = historyIds()
  await dom.click(`[data-demand-id="${expanded.at(-1)}"]`)
  expect(useAppStore.getState().selectedDemandId).toBe(expanded.at(-1))
  await dom.click('[aria-label="Back to goals"]')
  expect(historyIds()).toEqual(expanded)
  await change('New search never commits the old page width', () => search('notes'), 20)
  await change('Search leaves ordinary history hidden', () => search(''), 0)
})

it('resets mixed search pages on each condition and restores the original preference and manual pages', async () => {
  const { change, scroll } = await pagedBoard(82, true)
  expect(historyIds()).toHaveLength(20)
  await scroll()
  const manual = historyIds()
  expect(manual).toHaveLength(40)
  await dom.click('[aria-label="Goal filters"]')
  await chooseField(button('[aria-label="Filter project"]'), projectId)
  expect(historyIds()).toHaveLength(20)
  await scroll()
  await change('Searching a project starts at one page', () => search('Release'), 20)
  for (const [field, value, chip] of [
    ['routing', 'assigned', 'Assigned'], ['assignee', demandAgentReferenceKey('lead'), 'Release lead'], ['work status', 'cancelled', 'Cancelled']
  ] as const) {
    await scroll()
    await chooseField(button(`[aria-label="Filter ${field}"]`), value)
    expect(historyIds()).toHaveLength(20)
    await scroll()
    await change(`Removing ${field} must reset the search page`, () => dom.click(`[aria-label="Clear ${chip} filter"]`), 20)
  }
  await scroll()
  await change('Selecting a stage resets the search page', () => dom.click(stage('finished')), 20)
  await scroll()
  await change('Removing the project resets the search page', () => dom.click('[aria-label="Clear Project filter"]'), 20)
  await scroll()
  await scroll()
  await change('Clear all restores the unfiltered page count', () => dom.click('[data-goal-clear-all]'), 40)
  expect(historyIds()).toEqual(manual)
})

it('keeps the compact Finished stage distinct from the Done work status', async () => {
  await mount()
  const cancelled = goal('skipped', 'Skip this rollout', { status: 'cancelled', cancelledAt: Date.now() })
  await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, skipped: cancelled } })))
  await dom.click('[aria-label="Compact goals"]')
  await dom.click(stage('finished'))
  expect(visible()).toEqual(['skipped'])
  expect(row('accepted').closest('.goals-history')).not.toBeNull()
  await dom.click('[aria-label="Goal filters"]')
  await chooseField(button('[aria-label="Filter work status"]'), 'done')
  expect(visible()).toEqual([])
  expect(row('accepted').closest('.goals-history')).not.toBeNull()
  expect(button(stage('finished')).textContent, 'The compact stage must be distinguishable from Done').toContain('Finished')
  await dom.click('[data-goal-flow-all]')
  expect(visible()).toEqual(['api', 'other'])
})

it('keeps the stage when switching to List and supports keyboard discovery without selecting a stage or goal', async () => {
  await mount()
  const attention = button(stage('attention'))
  attention.focus()
  await act(async () => attention.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  expect(document.activeElement).toBe(button(stage('unknown')))
  expect(visible()).toEqual(['api', 'other', 'ui'])
  await dom.click(stage('attention'))
  await dom.click('[aria-label="List view"]')
  const summary = () => [...dom.container.querySelectorAll<HTMLElement>('[data-goal-summary-stage]')].map(item => item.dataset.goalSummaryStage)
  expect(summary()).toEqual(['attention'])
  expect([...dom.container.querySelectorAll<HTMLElement>('.goals-list [data-demand-id]')].map(item => item.dataset.demandId).sort()).toEqual(['api', 'other'])
  await dom.click('[data-goal-clear-all]')
  expect(summary().sort()).toEqual(['attention', 'define'])
  expect(dom.container.querySelectorAll('.goals-list [data-demand-id]')).toHaveLength(3)
  expect(useAppStore.getState().selectedDemandId).toBeNull()
})

it('toggles Compact in place with symbolized telemetry and retains the workbench preference and Goal actions across views', async () => {
  await mount()
  const current = useAppStore.getState().demands.api!
  const api: DemandRecord = { ...current, status: 'in_progress', closureBasis: 'current-closeout',
    alignment: { summary: 'Release API', criteria: [{ id: 'release', text: 'Release confirmed' }], openQuestions: [], revision: 1, confirmedAt: 2 },
    goalLoop: { loopId: 'release-loop', state: 'running', revision: 1 },
    responsibility: { scope: 'release-scope', observedAt: 5, executions: [],
      supervisor: { agentSessionId: 'lead', state: 'unknown', reason: 'Supervisor observation unconfirmed.' } },
    plan: { revision: 1, alignmentRevision: 1, history: [], reviews: [],
      nodes: [{ id: 'verify', title: 'Verify release', outcome: 'Release confirmed', dependsOn: [], criterionIds: ['release'], check: 'Read the delivery', executor: null }] },
    planState: { revision: 1, done: 0, total: 1, next: ['verify'],
      nodes: [{ id: 'verify', state: 'ready', column: 0, attempts: 0, staleCriteria: [], unknown: [], attempt: null }] }
  }
  await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, api } })))
  await search('Release')
  await dom.click(stage('attention'))
  const compact = '[aria-label="Compact goals"]'
  const collection = () => dom.container.querySelector('[aria-label="Global goals"]')
  const action = () => row('api').parentElement?.querySelector('[data-goal-next-entry="api"]')
  const original = row('api')
  const next = original.querySelector('.goals-row__next')?.textContent
  const assignment = action()
  expect(assignment?.textContent).toBe('Review assignment')
  expect(original.parentElement?.querySelector('[data-goal-closeout-handoff]')).toBeNull()
  expect(original.querySelector('[data-goal-workflow-preview]')).not.toBeNull()
  expect(original.querySelector('[data-goal-board-role]')?.textContent).toBe('Release lead')
  expect(original.querySelector('[data-goal-responsibility-alert]')).toBeNull()
  expect(button(compact).getAttribute('aria-pressed')).toBe('false')
  expect(dom.container.querySelector('.goals-index')?.getAttribute('data-goals-density')).toBe('regular')
  expect(collection()?.getAttribute('data-goals-density')).toBe('regular')
  expect(dom.container.querySelector('.goals-flow')?.getAttribute('data-goals-density')).toBe('regular')

  button(compact).focus()
  await dom.click(compact)
  expect(document.activeElement).toBe(button(compact))
  expect(button(compact).getAttribute('aria-pressed')).toBe('true')
  expect(dom.container.querySelector('.goals-index')?.getAttribute('data-goals-density')).toBe('compact')
  expect(collection()?.getAttribute('data-goals-density')).toBe('compact')
  expect(dom.container.querySelector('.goals-flow')?.getAttribute('data-goals-density')).toBe('compact')
  expect(visible()).toEqual(['api'])
  expect(row('api')).toBe(original)
  expect(original.querySelector('.goals-row__next')?.textContent).toBe(next)
  expect(action()).toBe(assignment)
  expect(assignment?.textContent).toBe('Assign')
  expect(assignment?.getAttribute('aria-label')).toBe('Review assignment')
  expect(original.parentElement?.querySelector('[data-goal-action-tone]')?.getAttribute('data-goal-action-tone')).toBe('attention')
  expect(original.parentElement?.querySelector('[data-goal-closeout-handoff]')).toBeNull()
  expect(original.querySelector('[data-goal-board-role]')).toBeNull()
  expect(original.querySelector('.goal-agent-group--compact .avatar-group')?.getAttribute('aria-label')).toContain('Release lead')
  expect(original.querySelector('.goal-loop-mark--compact .goals-visually-hidden')?.textContent).toBe('Loop · Active')
  expect(original.querySelector('.goal-freshness-stamp--compact strong.goals-visually-hidden')?.textContent).toBe('Stale')
  expect(original.querySelector('[data-goal-responsibility-alert]')?.getAttribute('data-goal-responsibility-alert')).toBe('unknown')
  expect(original.querySelector('[data-goal-responsibility-alert]')?.getAttribute('aria-label')).toBe('Supervisor unconfirmed')
  expect(original.querySelector('[data-goal-plan-ring="0/1"]')?.getAttribute('aria-label')).toBe('0 of 1 Tickets passed')
  expect(original.querySelector('[data-goal-workflow-preview]')).toBeNull()
  expect([...dom.container.querySelectorAll('.goals-flow__step > span:nth-child(2)')].map(el => el.textContent)).toEqual(['Define', 'Agents', 'You', 'Finished', 'Attn', 'Unk'])

  const workbench = useAppStore.persist.getOptions()
  const persisted = workbench.partialize!(useAppStore.getState())
  expect(persisted).toHaveProperty('compactGoals', true)
  const restored = workbench.merge!(persisted, { ...useAppStore.getState(), compactGoals: false })
  expect(restored.compactGoals).toBe(true)

  await dom.click('[aria-label="List view"]')
  expect(collection()?.getAttribute('data-goals-density')).toBe('compact')
  expect(row('api').closest('.goals-list')).not.toBeNull()
  expect(row('api').querySelector('.goal-loop-mark--compact')).not.toBeNull()
  expect(row('ui')).toBeNull()
  expect((dom.container.querySelector('[aria-label="Search goals"]') as HTMLInputElement).value).toBe('Release')
  await dom.click('[aria-label="Board view"]')
  expect(visible()).toEqual(['api'])
  await dom.click(compact)
  expect(collection()?.getAttribute('data-goals-density')).toBe('regular')
  expect(row('api').querySelector('[data-goal-workflow-preview]')).not.toBeNull()
  expect(row('api').querySelector('[data-goal-board-role]')?.textContent).toBe('Release lead')
  expect(action()?.textContent).toBe('Review assignment')
  expect(useAppStore.getState().selectedDemandId).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

it('reads the next owner only from the original Run of the operation named in the card conclusion', async () => {
  const execution = { kind: 'start' as const, operationId: 'dispatch', agentSessionId: 'lead', hostId: 'local', runId: 'run-lead' }
  const confirmed: GoalResponsibilityRow = { execution, binding: 'confirmed', phase: 'executing', reason: 'Original input',
    nextOwner: { kind: 'worker', agentSessionId: 'lead', action: 'Finish the draft' },
    alert: null, basis: { stateEnteredAt: null, activityRevision: null, inputSubmissionId: null } }
  const otherRun = { ...confirmed, execution: { ...execution, runId: 'other-run' },
    nextOwner: { kind: 'external' as const, agentSessionId: null, action: 'Other operation' } }
  const task = goal('original', 'Write release notes', { status: 'in_progress', dispatches: [{
    operationId: 'dispatch', agentSessionId: 'lead', hostId: 'local', runId: 'run-lead', execution: 'finite',
    prompt: 'Write release notes', stage: 'confirmed', preparedAt: 1, submittedAt: 2,
    receipt: { kind: 'core-prompt', itemId: 'prompt:dispatch', createdAt: 3 }
  }], responsibility: { scope: 'original', observedAt: 4, supervisor: { agentSessionId: null, state: 'unknown', reason: 'Unavailable' },
    executions: [otherRun, confirmed] } })
  await mount()
  await act(async () => useAppStore.setState({ demands: { original: task } }))
  expect(row('original').querySelector('.goals-board__next-owner')?.textContent).toBe('Next Release lead')
  const displayed = () => [...row('original').querySelectorAll('.goal-responsibility__execution')]
  const [external, worker] = displayed()
  expect(worker?.textContent).toContain('Finish the draft')
  const show = async (executions: GoalResponsibilityRow[]) => act(async () => useAppStore.setState({ demands: {
    original: { ...task, responsibility: { ...task.responsibility!, executions } }
  } }))
  await show([confirmed, otherRun])
  expect(displayed()[0]).toBe(worker)
  expect(displayed()[1]).toBe(external)
  await show([otherRun])
  expect(displayed()[0]).toBe(external)
  expect(row('original').querySelector('.goals-board__next-owner')).toBeNull()
})

it('leads with the next human handoff in this view and only opens the original reading surface', async () => {
  const mine = goal('mine', 'Confirm the release plan', {
    status: 'in_review', alignment: { ...records[3]!.alignment!, confirmedAt: null }, updatedAt: 3
  })
  const earlier = { ...mine, id: 'earlier', title: 'Confirm the previous plan', priority: 'urgent' as const, updatedAt: 2 }
  const draft = goal('draft', 'Define the next plan', { status: 'in_review', updatedAt: 4 })
  await mount()
  await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, earlier, draft, mine } })))
  const lead = () => button('[data-goal-spotlight]')
  expect(lead().dataset.goalSpotlight).toBe(mine.id)
  const review = dom.container.querySelectorAll<HTMLElement>('[data-status="in_review"] [data-demand-id]')
  expect([...review].map(item => item.dataset.demandId)).toEqual(['mine', 'earlier', 'draft'])
  expect(lead().textContent).toContain('1 of 2')
  expect(lead().textContent).toContain(mine.title)
  expect(lead().textContent).toContain('Review proposal')
  expect(row('mine').querySelector('[data-goal-workflow-preview]')).toBeNull()
  await dom.click(stage('attention'))
  expect(lead().dataset.stage).toBe('attention')
  expect(visible()).toContain(lead().dataset.goalSpotlight)
  await dom.click(stage('finished'))
  expect(lead()).toBeNull()
  await dom.click('[data-goal-flow-all]')
  await search('not a matching title')
  expect(lead()).toBeNull()
  await search('')
  const open = vi.fn(useAppStore.getState().setSelectedDemand)
  await act(async () => useAppStore.setState({ setSelectedDemand: open }))
  const trigger = lead()
  trigger.focus()
  await dom.click('[data-goal-spotlight]')
  expect(open).toHaveBeenCalledExactlyOnceWith(mine.id, 'definition')
  expect(useAppStore.getState().demands.mine).toBe(mine)
  expect(dom.draft()).toBe('Keep my draft')
  expect(useAppStore.getState().selectedDemandId).toBe(mine.id)
})

it('shows a dense fan of Tickets in a card without collapsing a branch or mixing owner revisions', async () => {
  const branches = Array.from({ length: 67 }, (_, i) => 'branch-' + i)
  const nodes = ['start', ...branches, 'merge'].map(id => ({
    id, title: id, outcome: 'Delivery', check: 'Read results', criterionIds: ['release'], executor: null,
    dependsOn: id === 'start' ? [] : id === 'merge' ? branches : ['start']
  }))
  const plan = { revision: 4, alignmentRevision: 1, history: [], reviews: [], nodes }
  const planState = { revision: 4, total: nodes.length, done: nodes.length, next: [],
    nodes: nodes.map(({ id }) => ({ id, column: id === 'start' ? 0 : id === 'merge' ? 2 : 1, state: 'done' as const, attempts: 0, staleCriteria: [], unknown: [], attempt: null })) }
  const api = goal('api', 'Review the fan', { plan, planState, assigneeSessionIds: ['unavailable-session'], sessionIds: ['unavailable-session'] })
  await mount()
  await act(async () => useAppStore.setState({ demands: { api } }))
  const graph = () => row('api').querySelector('[data-goal-workflow-preview]')
  const points = [...graph()!.querySelectorAll('[data-ticket-state="done"]')]
  expect(points.length).toBe(nodes.length)
  expect(new Set(points.map(p => p.getAttribute('cx') + '/' + p.getAttribute('cy'))).size).toBe(nodes.length)
  const start = Number(points[0]!.getAttribute('cx')), merge = Number(points.at(-1)!.getAttribute('cx'))
  expect(points.slice(1, -1).every(p => start < Number(p.getAttribute('cx')) && Number(p.getAttribute('cx')) < merge)).toBe(true)
  expect(graph()!.querySelector('path')!.getAttribute('d')?.match(/M /gu)).toHaveLength(2 * branches.length + 2)
  expect(row('api').querySelector('.goal-agent-group__label')?.textContent).not.toContain('unavailable-session')
  expect(row('api').querySelector('.goal-agent-group__label')?.getAttribute('aria-label')).toContain('1 linked Session unconfirmed')
  expect(row('api').querySelector('.goals-row__missing')).toBeNull()
  expect(row('api').querySelector('[data-avatar-group-key]')).toBeNull()
  const team = row('api').querySelector<HTMLButtonElement>('.goal-agent-group__label')!
  await act(async () => team.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const member = document.querySelector<HTMLElement>('.goal-agent-menu [role="menuitem"]')!
  await act(async () => member.click())
  expect(document.querySelector('.goal-agent-menu__source')?.textContent).toContain('unavailable-session')
  expect(useAppStore.getState().selectedDemandId).toBeNull()
  await act(async () => useAppStore.setState({ demands: { api: { ...api, sessionIds: ['different-unavailable'] } } }))
  expect(row('api').querySelector('.goals-row__missing')?.textContent).toBe('1 link')
  expect(row('api').querySelector('.goals-row__missing')?.getAttribute('aria-label')).toBe('1 linked Session unconfirmed')
  await act(async () => useAppStore.setState({ demands: { api: { ...api, planState: { ...planState, revision: 3 } } } }))
  expect(graph()).toBeNull()
  expect(row('api').querySelector('[data-goal-plan-ring]')).toBeNull()
})
