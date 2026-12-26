// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { msUntilSemanticStatusStale } from '@agentmux/core/agent-status'
import { formatGoalAddress } from '@agentmux/core/sharing'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { api } from '../src/renderer/src/lib/api'
import { editGoalDraft } from '../src/renderer/src/lib/goal-edit-drafts'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { chooseGoalSection, copyOriginalGoalLink, goalOutlineTrigger, openGoalMenu, pressGoalMenuKey } from './helpers/goal-reading-menu'
import { chooseField } from './helpers/selection-field'

const dom = composerDOM()
const record = (): DemandRecord => ({ id: 'detail-reading', title: 'One continuous original Goal', description: 'Keep this original brief.  ', status: 'in_progress', priority: 'normal', projectId: null, projectName: null,
  activities: [{ id: 'original-progress', kind: 'progress', message: 'Read the original brief', createdAt: 1, actorId: 'worker' }],
  source: 'session', sessionIds: [], createdAt: 1, updatedAt: 1, address: formatGoalAddress('detail-reading', 'original-runtime', 'original-namespace') })
async function mount() {
  const goal = record()
  useAppStore.setState({ demands: { [goal.id]: goal }, selectedDemandId: goal.id, mainSurface: 'board', goalReadingEntry: null })
  await dom.render(<GlobalBoardSurface />)
  return goal
}
const button = (text: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)!
const selected = () => goalOutlineTrigger(dom.container).getAttribute('aria-label')

/** These measured positions stand in for layout only; the original scroll consumer and editors are mounted. */
function measure(positions = { plan: 200, overview: 900, execution: 1450, activity: 1800 }, total = 2400) {
  const detail = dom.container.querySelector<HTMLElement>('.goals-detail')!
  vi.spyOn(detail, 'getBoundingClientRect').mockImplementation(() => ({ top: 20, bottom: 620, height: 600 } as DOMRect))
  Object.defineProperty(detail, 'clientHeight', { configurable: true, value: 600 })
  Object.defineProperty(detail, 'scrollHeight', { configurable: true, value: total })
  for (const [id, top] of Object.entries(positions)) {
    const section = detail.querySelector<HTMLElement>(`[data-goal-reading-section="${id}"]`)!
    section.style.scrollMarginTop = '52px'
    vi.spyOn(section, 'getBoundingClientRect').mockImplementation(() => ({ top: 20 + top - detail.scrollTop, bottom: 500 + top - detail.scrollTop, height: 480 } as DOMRect))
  }
  return detail
}
async function scroll(detail: HTMLElement, top: number) {
  await act(async () => { detail.scrollTop = top; detail.dispatchEvent(new Event('scroll')); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
}

it('the mounted workspace tracks explicit reading and manual scroll without replacing the original editor or draft', async () => {
  const goal = await mount()
  await act(async () => editGoalDraft(goal.id, 'description', 'Keep the unsaved original draft.  '))
  const editor = dom.container.querySelector('[aria-label="Goal description"]')!
  expect(editor).not.toBeNull()
  const plan = dom.container.querySelector('[data-goal-reading-section="plan"]')!
  const detail = measure()
  const trigger = goalOutlineTrigger(detail)
  expect(trigger.closest('.goals-detail__toolbar')).not.toBeNull()
  expect(selected()).toBe('Jump to section: Goal overview')
  expect(detail.querySelectorAll('[data-goal-outline-trigger]')).toHaveLength(1)
  const menu = await openGoalMenu(trigger)
  expect([...menu.querySelectorAll('[data-goal-destination]')].map(item => item.textContent?.trim()))
    .toEqual(['Execution plan', 'Goal overview', 'Execution records', 'Activity'])
  expect(menu.querySelector('[aria-current="location"]')?.getAttribute('data-goal-destination')).toBe('overview')
  await pressGoalMenuKey(menu, 'Escape')
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(detail.scrollTop).toBe(0)
  await chooseGoalSection(detail, 'plan')
  expect(detail.scrollTop).toBe(148)
  expect(document.activeElement).toBe(plan)
  await chooseGoalSection(detail, 'overview')
  expect(document.activeElement, 'choosing Goal brief focuses the original brief').toBe(detail.querySelector('[data-goal-reading-section="overview"]'))
  expect(detail.scrollTop).toBe(848)
  expect(goalOutlineTrigger(detail)).toBe(trigger)
  const overview = detail.querySelector('[data-goal-reading-section="overview"]')!
  expect(overview.querySelector('[aria-label="Goal brief"]')).not.toBeNull()
  expect(overview.querySelector('[aria-label="Criteria and results"]')).not.toBeNull()
  const discussions = detail.querySelectorAll('[aria-label^="Open discussion for "]')
  expect(discussions).toHaveLength(1)
  expect(discussions[0]!.parentElement, 'Goal discussion belongs with the overview').toBe(overview.querySelector('.goals-detail__overview-heading'))
  expect(discussions[0]!.querySelector('[data-semantic-icon="object.agent-messaging"][aria-hidden="true"]'), 'The discussion entry has its decorative semantic icon').not.toBeNull()
  await chooseGoalSection(detail, 'execution')
  expect(document.activeElement).toBe(detail.querySelector('[data-goal-reading-section="execution"]'))
  expect(selected()).toBe('Jump to section: Execution records')
  expect([...detail.querySelector('.goals-detail__main')!.children].map(section => (section as HTMLElement).dataset.goalReadingSection))
    .toEqual(['plan', 'overview', 'execution', 'activity'])
  await scroll(detail, 1800)
  expect(selected()).toBe('Jump to section: Activity')
  await scroll(detail, 1000)
  expect(selected()).toBe('Jump to section: Goal overview')
  await scroll(detail, 0)
  expect(selected()).toBe('Jump to section: Goal overview')
  expect(dom.container.querySelector('[aria-label="Goal description"]')).toBe(editor)
  expect(dom.container.querySelector('[data-goal-reading-section="plan"]')).toBe(plan)
  expect(useAppStore.getState().goalEditDrafts[goal.id]?.description?.value).toBe('Keep the unsaved original draft.  ')
  expect(dom.container.querySelectorAll('[data-goal-reading-section]')).toHaveLength(4)
})

it('uses the keyboard to move among document sections and read the chosen destination', async () => {
  await mount()
  const detail = measure()
  const menu = await openGoalMenu(goalOutlineTrigger(detail))
  const first = menu.querySelector<HTMLElement>('[data-goal-destination="plan"]')!
  const next = menu.querySelector<HTMLElement>('[data-goal-destination="overview"]')!
  await vi.waitFor(() => expect(document.activeElement).toBe(first))
  await pressGoalMenuKey(first, 'ArrowDown')
  await vi.waitFor(() => expect(document.activeElement).toBe(next))
  await pressGoalMenuKey(next, 'Enter')
  await vi.waitFor(() => expect(menu.isConnected).toBe(false))
  expect(document.activeElement).toBe(detail.querySelector('[data-goal-reading-section="overview"]'))
  expect(selected()).toBe('Jump to section: Goal overview')
})

it('keeps a chosen plan current when brief and plan share a row and marks a visible Activity at the document end', async () => {
  await mount()
  const detail = measure({ plan: 200, overview: 200, execution: 750, activity: 1050 }, 1400)
  await chooseGoalSection(detail, 'plan')
  await scroll(detail, 200)
  expect(selected()).toBe('Jump to section: Execution plan')
  await scroll(detail, 800)
  expect(selected()).toBe('Jump to section: Activity')
  await scroll(detail, 0)
  expect(selected()).toBe('Jump to section: Goal overview')
})

it('the exact original plan entry sets the reading signal without moving focus, and copying keeps owner addresses', async () => {
  const goal = await mount()
  const write = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  measure()
  const title = dom.container.querySelector<HTMLElement>('[aria-label="Goal title"]')!
  title.focus()
  await act(async () => useAppStore.setState({ goalReadingEntry: { goalId: goal.id, runtimeId: goal.address!.runtimeId, namespace: goal.address!.namespace, section: 'plan', phase: 'ready', token: 'original-plan-reading' } }))
  expect(selected()).toBe('Jump to section: Execution plan'); expect(document.activeElement).toBe(title)
  await copyOriginalGoalLink(dom.container)
  expect(write).toHaveBeenLastCalledWith(goal.address!.goalUrl)
  await act(async () => button('Copy plan link').click())
  expect(write).toHaveBeenLastCalledWith(goal.address!.planUrl)
})

it('discloses original properties on demand, preserves their nodes, and edits through the original Store action', async () => {
  const goal = await mount()
  const update = vi.spyOn(useAppStore.getState(), 'updateDemand').mockResolvedValue(undefined)
  // Re-render after installing the real Store action spy, as its hook captures the action.
  await dom.render(<GlobalBoardSurface />)
  const properties = dom.container.querySelector<HTMLDetailsElement>('[aria-label="Goal properties"]')!
  expect(properties.tagName).toBe('DETAILS'); expect(properties.open).toBe(false)
  const priority = properties.querySelector<HTMLElement>('[aria-label="Goal priority"]')!
  expect(priority).not.toBeNull()
  expect(properties.closest('[aria-label="Goal team and properties"]')?.querySelector('.goal-collaboration')).not.toBeNull()
  await act(async () => properties.querySelector('summary')!.click())
  expect(properties.open).toBe(true)
  await chooseField(priority, 'high')
  expect(update).toHaveBeenCalledWith(goal.id, { priority: 'high' }, undefined, undefined, undefined)
  await act(async () => properties.querySelector('summary')!.click())
  expect(properties.open).toBe(false)
  expect(properties.querySelector('[aria-label="Goal priority"]')).toBe(priority)
  expect(properties.querySelector('.goals-detail__properties-chevron')?.getAttribute('data-semantic-icon')).toBe('navigation.disclosure')
  expect(useAppStore.getState().selectedDemandId).toBe(goal.id)
})

it('omits empty Execution records for ended Goals with no work and keeps one solid primary CTA on reviewable Goals', async () => {
  const doneWithoutWork: DemandRecord = { ...record(), id: 'done-unverified', status: 'done', activities: [] }
  useAppStore.setState({ demands: { [doneWithoutWork.id]: doneWithoutWork }, selectedDemandId: doneWithoutWork.id, mainSurface: 'board', goalReadingEntry: null })
  await dom.render(<GlobalBoardSurface />)
  expect(dom.container.querySelector('[data-goal-reading-section="execution"]')).toBeNull()

  const reviewable: DemandRecord = {
    ...record(), id: 'reviewable-goal', status: 'in_review',
    alignment: { summary: 'Agreed', criteria: [{ id: 'c1', text: 'Done' }], openQuestions: [], revision: 1, confirmedAt: 2 },
    grounding: { alignmentRevision: 1, summary: 'Ready', submissionId: 'sub-1', acceptedAt: null,
      checks: [{ criterionId: 'c1', outcome: 'met', evidence: ['out.txt:1'], note: '' }] }
  }
  useAppStore.setState({ demands: { [reviewable.id]: reviewable }, selectedDemandId: reviewable.id, mainSurface: 'board', goalReadingEntry: null })
  await dom.render(<GlobalBoardSurface />)
  const primaries = [...dom.container.querySelectorAll<HTMLButtonElement>('.goals-detail .primary-button')].map(el => el.textContent?.trim())
  expect(primaries).toEqual(['Review results'])
  const report = dom.container.querySelector<HTMLButtonElement>('[data-goal-open-report]')!
  const finish = dom.container.querySelector<HTMLButtonElement>('[data-goal-finish]')!
  const keep = dom.container.querySelector<HTMLButtonElement>('[data-goal-accept]')!
  expect(keep.textContent).toBe('Accept and keep open')
  expect(finish.textContent).toBe('Accept and finish')
  expect(keep.disabled || finish.disabled).toBe(false)
  const accept = vi.spyOn(useAppStore.getState(), 'acceptDemandResult')
  await act(async () => { report.click(); report.click() })
  expect(dom.container.querySelector('.goal-review--report .goal-review__disclosure[open]')).toBeTruthy()
  expect(accept).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.goals-detail .primary-button')).toBe(report)
})

const handoffGoal = (): DemandRecord => ({
  ...record(), closureBasis: 'verified-basis', supervisorSessionId: 'owner',
  closeoutHandoff: { operationId: 'original-handoff', basis: 'verified-basis', hostId: 'local', agentSessionId: 'reviewer', delivery: 'unconfirmed' },
  alignment: { summary: 'Agreed outcome', revision: 2, confirmedAt: 2, openQuestions: [], criteria: [{ id: 'guide', text: 'Publish a guide' }] },
  description: 'Full original notes\n\nFinal appendix with the earlier guide.',
  activities: [{ id: 'old', kind: 'closure', message: 'Earlier copy at drafts/guide.md', createdAt: 1, actorId: 'former' }],
  responsibility: { scope: 'original', observedAt: 1, supervisor: { hostId: 'local', agentSessionId: 'owner', runId: 'run-owner', state: 'ended', reason: 'Stopped' }, executions: [] }
})

async function showHandoff(goal: DemandRecord, recipient = composerSession('reviewer'), visible = true) {
  const owner = composerSession('owner')
  const inspect = vi.spyOn(api.sessions, 'creation').mockResolvedValue({ ...recipient.control, providerId: recipient.providerId,
    executorId: recipient.executorId, workspacePath: recipient.workspacePath, createdAt: recipient.createdAt, updatedAt: recipient.updatedAt, retiredRuns: [] })
  const observe = vi.spyOn(api.sessions, 'refresh').mockResolvedValue(recipient)
  const responsibility = vi.spyOn(api.demands, 'delegation').mockResolvedValue({ goalId: goal.id, goalUpdatedAt: goal.updatedAt,
    delegations: [], observations: [], responsibility: goal.responsibility!, diskDurability: 'confirmed' })
  const request = vi.spyOn(useAppStore.getState(), 'requestDemandPmoTask').mockResolvedValue(null)
  useAppStore.setState({ demands: { [goal.id]: goal }, selectedDemandId: goal.id, mainSurface: 'board',
    sessions: visible ? [owner, recipient] : [owner], agentNames: { owner: 'Riley', reviewer: 'Morgan' }, goalReadingEntry: null,
    goalDiscussionRequests: { [JSON.stringify([goal.id, 'grounding'])]: { goalId: goal.id, mode: 'grounding', requestId: 'independent' } } })
  await dom.render(<GlobalBoardSurface />)
  return { inspect, observe, responsibility, request }
}

it('distinguishes previous delivery, owner and actual reviewer before sending anything, and opens the original sources', async () => {
  const goal = handoffGoal()
  const { inspect, observe, responsibility, request } = await showHandoff(goal, { ...composerSession('reviewer'), processState: 'exited' })
  const intro = dom.container.querySelector('.goals-detail__intro')!
  expect(intro.querySelector('[data-goal-owner-state="ended"]')?.textContent).toContain('Riley')
  expect(intro.querySelector('[data-recipient-state="exited"]')?.textContent).toContain('Morgan')
  expect(intro.textContent).toContain('No report for this round')
  expect(intro.textContent).toContain('Goal confirmed')
  expect(dom.container.querySelector('.goals-alignment .goal-review__disclosure > summary')?.textContent).toContain('Goal confirmed · 1 success criterion')
  expect(intro.textContent).toContain('Earlier copy at drafts/guide.md')
  expect(intro.querySelector('[data-goal-open-report], .goals-evidence__open')).toBeNull()
  expect(intro.querySelectorAll('.primary-button')).toHaveLength(1)
  const separateTask = dom.container.querySelector('[data-goal-finite-start]')?.closest('details')
  expect(separateTask?.open).toBe(false)
  await act(async () => separateTask!.querySelector('summary')!.click())
  expect(separateTask?.open).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-goal-grounding]')?.closest('details:not([open])')).toBeTruthy()
  expect(dom.container.querySelector<HTMLDetailsElement>('.goal-plan-disclosure')?.open).toBe(false)
  expect(inspect).toHaveBeenCalledExactlyOnceWith('local', 'reviewer')
  expect(observe).toHaveBeenCalledExactlyOnceWith(composerSession('reviewer').control)
  expect(responsibility).toHaveBeenCalledExactlyOnceWith('goal.delegations', { goalId: goal.id })
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, ...Array.from({ length: 100 }, (_, index) => composerSession('other-' + index))] })))
  expect(inspect).toHaveBeenCalledTimes(1)
  await dom.click('[data-goal-open-brief]')
  expect(dom.container.querySelector('.goals-intent__reading:not(.goals-intent__reading--clamped)')?.textContent).toContain('Final appendix')
  await act(async () => button('View history').click())
  expect(dom.container.querySelector('.goal-history[open] [data-goal-activity-kind="closure"]')?.textContent).toContain('drafts/guide.md')
  await dom.click('.goal-owner-change summary')
  await act(async () => button('Select owner').click())
  expect(dom.container.ownerDocument.querySelector('[role="dialog"]')).toBeTruthy()
  expect(request).not.toHaveBeenCalled()
})

it('keeps one check in flight after double click and preserves an uncertain operation across a detail reopen', async () => {
  const goal = handoffGoal()
  const { request } = await showHandoff(goal)
  const fresh = vi.spyOn(useAppStore.getState(), 'refreshDemand').mockResolvedValue(undefined)
  let fail!: (error: Error) => void
  request.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  const primary = () => dom.container.querySelector<HTMLButtonElement>('[data-goal-closeout-handoff] .primary-button')!
  await act(async () => { primary().click(); primary().click() })
  expect(primary().disabled).toBe(true)
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([goal.id, 'closeout'])
  expect(request.mock.calls[0]?.[2]?.newRequest).not.toBe(true)
  await act(async () => fail(new Error('Observation timed out')))
  expect(fresh).toHaveBeenCalledWith(goal.id)
  expect(primary().disabled).toBe(false)
  expect(dom.container.querySelector('[data-recipient-state="online"]')?.textContent).toContain('Observation timed out')
  await act(async () => useAppStore.setState({ selectedDemandId: null }))
  await act(async () => useAppStore.setState({ selectedDemandId: goal.id }))
  expect(useAppStore.getState().demands[goal.id]?.closeoutHandoff).toEqual(goal.closeoutHandoff)
  expect(request).toHaveBeenCalledTimes(1)
  await act(async () => useAppStore.setState({ demands: { [goal.id]: { ...goal, closeoutHandoff: { ...goal.closeoutHandoff!, delivery: 'confirmed' } } } }))
  expect(primary()).toBeNull()
  const handoff = dom.container.querySelector('[data-goal-closeout-handoff="confirmed"]')!
  expect(handoff.textContent).toContain('Open conversation')
  expect(handoff.textContent).toContain('No need to resend')
  expect(dom.container.querySelector('.goal-separate-check summary')?.textContent).toContain('Other request')
  expect(request).toHaveBeenCalledTimes(1)
})

const reviewerState = () => dom.container.querySelector('[data-goal-closeout-handoff="unconfirmed"]')?.getAttribute('data-recipient-state')

it.each([['working', 'busy'], ['disconnected', 'offline'], ['waiting', 'waiting'], ['blocked', 'blocked']] as const)('keeps %s independent of unconfirmed delivery', async (state, label) => {
  const recipient = composerSession('reviewer')
  await showHandoff(handoffGoal(), { ...recipient, status: { state, source: 'native-hook', observedAt: Date.now() } })
  expect(reviewerState()).toBe(label)
})

it('expires a working signal at its Core deadline even without an open reviewer view, without polling', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const now = Date.now()
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
    const { inspect, observe, request } = await showHandoff(handoffGoal(), { ...composerSession('reviewer'), status }, false)
    await act(async () => { vi.advanceTimersByTime(msUntilSemanticStatusStale(status, now) - 1) })
    expect(reviewerState()).toBe('busy')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(reviewerState()).toBe('unknown')
    expect(inspect).toHaveBeenCalledExactlyOnceWith('local', 'reviewer')
    expect(observe).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('reads same-run activity and a pending answer from the reviewer alone, without refetching on events', async () => {
  const reviewer = composerSession('reviewer')
  const { inspect, observe, request } = await showHandoff(handoffGoal(), reviewer)
  const update = async (session: typeof reviewer) => act(async () => useAppStore.setState(state => ({
    sessions: state.sessions.map(item => item.id === reviewer.id ? session : item)
  })))
  const observedAt = Date.now()
  const working: typeof reviewer = { ...reviewer, currentActivity: { state: 'active', nativeSessionId: 'original',
    nativeTurnId: 'turn', sourceId: 'channel', sequence: 1, source: 'native-hook', run: reviewer.control.run,
    hookReceiptId: 'receipt', observedAt } }
  await update(working)
  expect(reviewerState()).toBe('busy')
  await update({ ...working, pendingInteraction: { kind: 'permission', id: 'request', agentSessionId: reviewer.id,
    title: 'Allow reading?', options: [], evidence: { source: 'native-hook', observedAt, run: reviewer.control.run } } })
  expect(reviewerState()).toBe('waiting')
  await update({ ...working, runUnobserved: true })
  expect(reviewerState()).toBe('unknown')
  await update({ ...working, processState: 'interrupted' })
  expect(reviewerState()).toBe('interrupted')
  await update({ ...reviewer, status: { ...reviewer.status, state: 'working', observedAt } })
  expect(reviewerState(), 'A process signal alone cannot confirm activity').toBe('unknown')
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(observe).toHaveBeenCalledTimes(1)
  expect(request).not.toHaveBeenCalled()
})

it('never offers a previous report as current and opens exact evidence for the current one', async () => {
  const { closeoutHandoff: _handoff, supervisorSessionId: _owner, ...base } = handoffGoal()
  const report = { alignmentRevision: 1, submissionId: 'draft', acceptedAt: 1, summary: 'Original draft',
    checks: [{ criterionId: 'guide', outcome: 'met' as const, note: 'Checked', evidence: ['https://example.invalid/guide'] }] }
  const goal = { ...base, grounding: report }
  useAppStore.setState({ demands: { [goal.id]: goal }, selectedDemandId: goal.id, mainSurface: 'board' })
  await dom.render(<GlobalBoardSurface />)
  const outcome = () => dom.container.querySelector('.goal-outcome')!
  expect(outcome().textContent).toContain('Previous report')
  expect(outcome().querySelector('.goals-evidence__open')).toBeNull()
  const current = { ...report, alignmentRevision: 2, submissionId: 'current', acceptedAt: null, summary: 'Current guide' }
  await act(async () => useAppStore.setState({ demands: { [goal.id]: { ...goal, status: 'in_review', grounding: current, acceptedResults: [report] } } }))
  const original = dom.container.querySelector<HTMLElement>('[data-goal-grounding-submission="current"]')!
  expect(original.querySelector('.goal-review__status')?.textContent).toMatch(/Ready for your review|Not accepted/)
  expect(dom.container.querySelectorAll('[data-goal-result-summary]')).toHaveLength(1)
  expect(dom.container.textContent?.split('Current guide')).toHaveLength(2)
  expect(original.contains(outcome().querySelector('[data-goal-open-report]'))).toBe(true)
  expect(original.compareDocumentPosition(dom.container.querySelector('.goals-detail__brief')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  await dom.click('.goal-outcome .goals-evidence__open')
  expect(open).toHaveBeenCalledExactlyOnceWith(current.checks[0]!.evidence[0])
  await dom.click('[data-goal-open-report]')
  expect(dom.container.querySelector('[data-goal-grounding-submission="current"] .goal-review__disclosure[open]')).toBeTruthy()
  await dom.click('.goal-outcome details summary')
  await vi.waitFor(() => expect(outcome().textContent).toContain('Original draft'))
  await act(async () => useAppStore.setState({ demands: { [goal.id]: {
    ...goal, status: 'done', grounding: { ...current, acceptedAt: 3 }, acceptedResults: [report]
  } } }))
  expect(dom.container.querySelector('[data-goal-result-state="accepted"]')).toBe(original)
  expect(dom.container.textContent?.split('Current guide')).toHaveLength(2)
  expect(original.querySelector('.goal-review__disclosure[open]')).toBeTruthy()
  expect(original.querySelector('[data-goal-finish]')).toBeNull()
})

it('reads the original report and evidence in a Chinese detail without translating supplied content or accepting', async () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN')
  const goal: DemandRecord = { ...record(), status: 'in_review', closureBasis: 'reviewed',
    alignment: { summary: 'Original agreement', criteria: [{ id: 'one', text: 'Review results' }], openQuestions: [], revision: 1, confirmedAt: 1 },
    grounding: { alignmentRevision: 1, submissionId: 'submitted', acceptedAt: null, summary: 'Leave English evidence unchanged',
      checks: [{ criterionId: 'one', outcome: 'met', evidence: ['https://example.invalid/Review'], note: 'Original verification notes' }] } }
  const accept = vi.spyOn(useAppStore.getState(), 'acceptDemandResult')
  useAppStore.setState({ demands: { [goal.id]: goal }, selectedDemandId: goal.id, mainSurface: 'board', goalReadingEntry: null })
  await dom.render(<GlobalBoardSurface />)
  const detail = dom.container.querySelector('.goals-detail')!
  expect(detail.querySelector('[data-goal-detail-stage]')?.textContent).toBe('需要你审阅成果')
  expect(goalOutlineTrigger(detail).textContent).toBe('目标成果')
  expect(detail.querySelector('[data-goal-open-report]')?.textContent).toBe('审阅报告和证据')
  expect(detail.querySelector('[data-goal-accept]')?.textContent).toBe('验收并保持开放')
  expect(detail.querySelector('[data-goal-finish]')?.textContent).toBe('验收并结束')
  expect(detail.querySelector('[data-goal-grounding]')?.textContent).toBe('请求核验')
  expect(detail.querySelector('.goals-evidence__copy')?.getAttribute('aria-label')).toContain('复制证据位置 https://example.invalid/Review')
  await dom.click('[data-goal-open-report]')
  const report = detail.querySelector('.goal-review--report')!
  expect(report.querySelector('details[open]')).toBeTruthy()
  expect(report.textContent).toContain(goal.grounding!.summary)
  expect(report.querySelector('[data-goal-success-criterion]')?.textContent).toBe('Review results')
  expect(report.querySelector('.goal-review__evidence summary')?.textContent).toBe('1 条证据引用')
  expect(report.textContent).toContain('Original verification notes')
  expect(detail.querySelector('.goals-detail__closure summary')?.textContent).toBe('仅关闭目标，保留当前验收状态')
  expect(accept).not.toHaveBeenCalled()
})

it('keeps handoff, navigation, history and property actions distinct in Chinese', async () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW')
  const { request } = await showHandoff(handoffGoal(), { ...composerSession('reviewer'), processState: 'exited' })
  const detail = dom.container.querySelector('.goals-detail')!
  expect(detail.querySelector('[data-recipient-state]')?.textContent).toContain('Morgan')
  expect(detail.querySelector('[data-goal-closeout-handoff] .primary-button')?.textContent).toBe('核对并继续交接')
  expect(detail.querySelector('.goal-separate-check summary')?.textContent).toContain('单独核验')
  expect(detail.querySelector('.goal-plan-disclosure summary')?.textContent).toBe('执行计划与时间线')
  await dom.click('.goals-detail__properties summary')
  expect(detail.querySelector('[aria-label="目标优先级"]')).toBeTruthy()
  expect(detail.querySelector('.goals-common-properties')?.textContent).toContain('进行中')
  await chooseGoalSection(dom.container, 'activity')
  expect(detail.querySelector('[data-goal-activity-kind="closure"]')?.textContent).toContain('Earlier copy at drafts/guide.md')
  expect(request).not.toHaveBeenCalled()
})
