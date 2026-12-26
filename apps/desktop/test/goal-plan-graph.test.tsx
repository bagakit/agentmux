// @vitest-environment happy-dom
import { act } from 'react'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { chooseGoalSection, copyOriginalGoalLink, goalOutlineTrigger, openGoalMenu, pressGoalMenuKey } from './helpers/goal-reading-menu'
import { formatGoalAddress } from '@agentmux/core/sharing'
import { editGoalDraft } from '../src/renderer/src/lib/goal-edit-drafts'
import { describe, expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import type { DemandAlignment, DemandFileEvidence } from '@agentmux/demand/goals'
import type { DemandDelegation } from '@agentmux/demand/delegations'
import type { GoalPlan, GoalPlanNodeInput } from '@agentmux/demand/goal-plan'
import { goalPlanState, projectGoalPlan } from '@agentmux/demand/goal-plan'
import { goalTicketSigner } from '@agentmux/demand/goal-ticket-crypto'
import { parseDemandDispatch } from '@agentmux/demand/dispatch'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { GoalDetail } from '../src/renderer/src/components/GoalDetail'
import { goalExecutionRows } from '../src/renderer/src/components/GoalExecutionTimeline'
import { goalPlanColumns, goalPlanEdgePath, goalPlanHighlight, goalPlanProjection } from '../src/renderer/src/components/GoalPlanGraph'
import { api } from '../src/renderer/src/lib/api'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

/**
 * A person sees the whole plan at a glance: dependency columns left to right, each node's
 * derived state, one highlighted next step, and the node's thread, report and review on demand.
 * The view reads the Goal owner's derivation only.
 */
const dom = composerDOM()
const keys = generateKeyPairSync('ed25519'), publicKey = keys.publicKey.export({ type: 'spki', format: 'der' })
const signer = goalTicketSigner({ runtimeId: 'preview-runtime', namespace: 'preview-goals' },
  publicKey.toString('base64url'), createHash('sha256').update(publicKey).digest('hex'), keys.privateKey)
const criteria = [{ id: 'api', text: 'API' }, { id: 'ui', text: 'UI' }]
const alignment: DemandAlignment = { summary: 'Plan inside the Goal', criteria, openQuestions: [], revision: 1, confirmedAt: 10 }
const node = (id: string, dependsOn: string[] = [], patch: Partial<GoalPlanNodeInput> = {}): GoalPlanNodeInput =>
  ({ id, title: `Node ${id}`, outcome: `Deliver ${id}`, dependsOn, criterionIds: ['api'], check: `pnpm test ${id}`, executor: null, ...patch })
const attempt = (nodeId: string, patch: Partial<DemandDelegation> = {}): DemandDelegation => ({
  operationId: `d-${nodeId}`, sourceMessageId: `s-${nodeId}`, hostId: 'local', ownerAgentSessionId: 'mote', workerAgentSessionId: `worker-${nodeId}`, ownerRunId: 'mr',
  workerRunId: `wr-${nodeId}`, threadId: `thread-${nodeId}`, text: 'task', alignmentRevision: 1, criterionIds: [nodeId === 'ui' ? 'ui' : 'api'], planNodeId: nodeId, preparedAt: 1,
  capturedCriteria: [criteria[nodeId === 'ui' ? 1 : 0]!], linkedAt: 2, ...patch })
const reported = (nodeId: string) => attempt(nodeId, { report: { operationId: `r-${nodeId}`, replyMessageId: `reply-${nodeId}`, authorAgentSessionId: `worker-${nodeId}`, submittedAt: 3,
  grounding: { alignmentRevision: 1, summary: `Delivered ${nodeId}`, checks: [{ criterionId: nodeId === 'ui' ? 'ui' : 'api', outcome: 'met', evidence: ['log:1'], note: '' }] } } })
const pass = (nodeId: string) => ({ operationId: `rv-${nodeId}`, nodeId, delegationOperationId: `d-${nodeId}`, verdict: 'pass' as const,
  check: { command: `pnpm test ${nodeId}`, result: '12 passed', evidence: ['ci:1'] }, note: '', reviewer: { kind: 'agent' as const, id: 'reviewer' }, reviewedAt: 4 })
const plan = (nodes: GoalPlanNodeInput[], reviews: GoalPlan['reviews'] = []): GoalPlan => ({
  revision: 2, alignmentRevision: 1, nodes,
  reviews: reviews.map(review => review.verdict !== 'pass' ? review : { ...review, completion: signer.issue({
    kind: 'completed', scope: { ...signer.owner, goalId: 'goal' }, operationId: review.operationId, actor: review.reviewer,
    ticketId: createHash('sha256').update(review.nodeId).digest('base64url'), attemptId: review.delegationOperationId,
    executionHash: createHash('sha256').update(review.delegationOperationId).digest('base64url'),
    deliveryHash: createHash('sha256').update(review.delegationOperationId).digest('hex'), check: review.check, note: review.note
  }) }),
  history: [1, 2].map(revision => ({ operationId: `p${revision}`, revision, author: { kind: 'agent' as const, id: 'mote' }, revisedAt: revision }))
})
/** A record as its Goal owner returns it: every plan carries the owner's derivation. */
const owned = (record: DemandRecord): DemandRecord => record.plan
  ? { ...record, planState: goalPlanState(projectGoalPlan(record.plan, record.delegations ?? [], record.alignment?.criteria ?? [])) } : record
const goal = (patch: Partial<DemandRecord>): DemandRecord => owned({ id: 'goal', title: 'Ship the plan', description: '', status: 'in_progress', priority: 'normal', projectId: null,
  projectName: null, source: 'session', sessionIds: [], createdAt: 1, updatedAt: 1, alignment, ...patch })
const seed = (record: DemandRecord) => useAppStore.setState({ demands: { [record.id]: record }, selectedDemandId: record.id, mainSurface: 'board' })
const graph = () => dom.container.querySelector<HTMLElement>('.goals-detail [aria-label="Goal plan"]')

// api → ui; docs runs in parallel; ui is waiting, api is reviewed, docs is ready.
const nodes = [node('api'), node('docs'), node('ui', ['api'], { criterionIds: ['ui'] }), node('release', ['ui', 'docs'])]

describe('Goal plan graph', () => {
  it('the mounted Goal detail keeps its brief and actual plan together with owner progress and the original editor', async () => {
    const record = goal({ plan: plan(nodes, [pass('api')]), delegations: [reported('api')], description: '# Original intent\n\nKeep the exact original work.' })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const detail = dom.container.querySelector('.goals-detail')!
    const main = detail.querySelector('.goals-detail__main')!
    expect(main.firstElementChild?.contains(graph())).toBe(true)
    expect(detail.querySelector('[data-goal-meta-plan]')?.textContent).toBe('1 of 4 Tickets passed')
    expect(detail.querySelector('.goals-detail__side .goal-collaboration')).not.toBeNull()
    const side = detail.querySelector('.goals-detail__side')!
    expect(side.firstElementChild).toBe(side.querySelector('.goal-supervisor-rail'))
    expect(side.lastElementChild).toBe(side.querySelector('[aria-label="Goal properties"]'))
    const head = detail.querySelector('.goals-detail__head')!
    expect(head.querySelector('[aria-label="Goal title"]')).not.toBeNull()
    expect(goalOutlineTrigger(detail).getAttribute('aria-label')).toBe('Jump to section: Execution plan')
    expect(head.querySelector('[data-goal-detail-stage]')?.textContent).toBeTruthy()
    expect(detail.querySelector('[data-goal-reading-section="activity"]')).toBeNull()
    const outline = await openGoalMenu(goalOutlineTrigger(detail))
    expect(outline.querySelector('[data-goal-destination="activity"]')).toBeNull()
    await pressGoalMenuKey(outline, 'Escape')
    expect(main.querySelector('.goal-collaboration')).toBeNull()
    const overview = main.querySelector('[aria-label="Goal overview"]')!
    expect(overview.parentElement).toBe(main)
    expect(overview.querySelector('[aria-label="Goal brief"]')).not.toBeNull()
    expect(Boolean(graph()!.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    const intent = main.querySelector('.goals-detail__brief .goals-intent__reading')!
    expect(intent.textContent).toContain('Original intent')
    expect(intent.textContent).not.toContain('# Original intent')
    expect(main.querySelector('.goals-detail__brief textarea')).toBeNull()
    const edit = main.querySelector<HTMLButtonElement>('[aria-label="Edit goal description"]')!
    await act(async () => edit.click())
    expect(main.querySelector<HTMLTextAreaElement>('[aria-label="Goal description"]')?.value).toBe(record.description)
  })

  it('folds earlier attempts of one Ticket and reveals the exact original selected outside the chart', async () => {
    const first = reported('api')
    const attempts = [first, ...[2, 3].map(n => attempt('api', { operationId: 'retry-' + n,
      sourceMessageId: 'source-' + n, workerAgentSessionId: 'worker-' + n, preparedAt: n * 10, linkedAt: n * 10 + 1 }))]
    seed(goal({ plan: plan(nodes), delegations: attempts }))
    await dom.render(<GlobalBoardSurface />)
    const group = graph()!.querySelector<HTMLDetailsElement>('.goal-execution-time__history')!
    expect(group.open).toBe(false)
    expect(group.querySelector('summary')?.textContent).toContain('2 earlier attempts')
    expect([...group.querySelectorAll<HTMLElement>('[data-goal-time-row]')].map(el => el.dataset.goalTimeRow)).toEqual(['d-api', 'retry-2'])
    expect(graph()!.querySelector('[data-goal-time-row="retry-3"]')!.closest('details')).not.toBe(group)
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-goal-coordination-attempt="d-api"]')!.click())
    expect(group.open).toBe(true)
    expect(group.querySelector('[data-goal-time-row="d-api"][data-selected]')).not.toBeNull()
    const assignee = (id: string) => graph()!.querySelector(`[data-goal-time-row="${id}"] .goal-execution-time__assignee`)?.textContent
    expect(assignee('d-api')).toBe('worker-api')
    expect(assignee('retry-2')).toBe('worker-2')
    expect(assignee('retry-3')).toBe('worker-3')
  })

  it('keeps the film with its exact report, admits only versioned bitmap files and loads no images during projection', async () => {
    const workspacePath = fixturePath('film-checkout')
    const image = (name: string, revision: string | null = 'sha256:' + '1'.repeat(64)): DemandFileEvidence => ({
      kind: 'file', revision, resource: { hostId: 'origin-host', workspaceId: 'origin-workspace', workspacePath,
        zoneId: 'zone', zonePath: workspacePath + '/proof', path: 'proof/' + name }
    })
    const original = reported('api'), other = reported('docs')
    original.report!.grounding.checks[0]!.evidence = [
      'proof/guess.png', image('new.png', null), image('vector.svg'), image('note.md'), image('duplicate.jpg'), image('duplicate.jpg'),
      ...Array.from({ length: 18 }, (_, index) => image('capture-' + index + '.png'))
    ]
    const record = goal({ plan: plan(nodes), delegations: [original, other] })
    const read = vi.spyOn(api.files, 'readPreview')
    const rows = goalExecutionRows(record)
    const frames = rows.find(row => row.id === 'd-api')!.events.find(event => event.id === 'report')!.frames!
    expect(frames.map(frame => frame.label)).toEqual(['duplicate.jpg', 'capture-0.png', 'capture-1.png', 'capture-2.png', 'capture-3.png', 'capture-4.png'])
    expect(rows.flatMap(row => row.events).filter(event => event.frames?.length)).toHaveLength(1)
    expect(read).not.toHaveBeenCalled()
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const strip = graph()!.querySelector('[data-goal-time-row="d-api"] .timeline-film-strip')!
    expect(strip.querySelectorAll('canvas')).toHaveLength(3)
    expect(graph()!.querySelector('[data-goal-time-row="d-docs"] .timeline-film-strip')).toBeNull()
    const button = strip.closest('button')!
    expect(button.dataset.goalTimeEvent).toBe('Report recorded')
    expect(button.getAttribute('aria-description')).toContain('Delivered api')
    expect(read).not.toHaveBeenCalled()
    await act(async () => { strip.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(graph()!.querySelector('.goal-execution-time__detail')?.textContent).toContain('reply-api')

    const expectedRevision = image('capture-0.png').revision!
    const result = { status: 'ready' as const, kind: 'image' as const, mimeType: 'image/png', revision: expectedRevision,
      bytes: new Uint8Array([1, 2, 3]), byteLength: 3, readCost: { payloadBytes: 3 } }
    read.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, revision: 'sha256:' + '2'.repeat(64) })
      .mockResolvedValueOnce({ ...result, mimeType: 'image/svg+xml' }).mockResolvedValueOnce({ status: 'changed', message: 'New revision' })
    expect(await frames[1]!.load()).toMatchObject({ type: 'image/png', size: 3 })
    expect(read).toHaveBeenCalledWith('origin-workspace', 'proof/capture-0.png', {
      purpose: 'thumbnail', expectedRevision, expectedResource: { hostId: 'origin-host', workspacePath }
    })
    expect(await frames[1]!.load()).toBeNull()
    expect(await frames[1]!.load()).toBeNull()
    expect(await frames[1]!.load()).toBeNull()
  })

  it('keeps the original task, author and reported outcomes visible on plain and illustrated report previews', async () => {
    const illustrated = reported('api')
    const plain = reported('docs')
    illustrated.report!.grounding.checks.push({ criterionId: 'ui', outcome: 'unknown', note: '', evidence: [{
      kind: 'file', revision: 'sha256:' + '2'.repeat(64), resource: {
        hostId: 'local', workspaceId: 'proof', workspacePath: fixturePath('proof'), zoneId: 'zone',
        zonePath: fixturePath('proof'), path: 'preview.png'
      }
    }] })
    const read = vi.spyOn(api.files, 'readPreview')
    seed(goal({ plan: plan(nodes), delegations: [illustrated, plain] }))
    await dom.render(<GlobalBoardSurface />)
    const point = (id: string) => graph()!.querySelector<HTMLButtonElement>(
      `[data-goal-time-row="d-${id}"] [data-goal-time-event="Report recorded"]`)!
    const film = point('api')
    const strip = film.querySelector('.timeline-film-strip')!
    expect(strip.previousElementSibling?.textContent).toBe('Delivered api')
    const preview = () => document.querySelector('.goal-time-reading')
    expect(preview()).toBeNull()
    await act(async () => {
      film.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
      await new Promise(resolve => setTimeout(resolve, 190))
    })
    const photo = document.querySelector('.timeline-film-popup')!
    expect(photo.textContent).toContain('Node api')
    expect(photo.textContent).toContain('Delivered api')
    expect(photo.textContent).toContain('worker-api · local')
    expect(photo.textContent).toContain('1/2 reported met · 1 unknown')
    expect(photo.textContent).not.toContain('gap')
    expect(photo.querySelector('time')?.dateTime).toBe(new Date(illustrated.report!.submittedAt).toISOString())
    expect(document.querySelectorAll('[role="tooltip"] .goal-time-reading')).toHaveLength(1)
    await act(async () => film.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' })))
    expect(photo.isConnected).toBe(false)
    await act(async () => {
      point('docs').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 340))
    })
    const text = preview()!.closest('[role="tooltip"]')!
    expect(text.textContent).toContain('Node docs')
    expect(text.textContent).toContain('Delivered docs')
    expect(text.textContent).toContain('worker-docs · local')
    expect(text.textContent).toContain('1/1 reported met')
    expect(text.textContent).not.toContain('Delivered api')
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps a direct film shortcut and every original time when a long plan compresses a whole attempt', async () => {
    const original = reported('api')
    original.report!.grounding.checks[0]!.evidence = [{
      kind: 'file', revision: 'sha256:' + '1'.repeat(64), resource: {
        hostId: 'local', workspaceId: 'film', workspacePath: fixturePath('film'), zoneId: 'zone',
        zonePath: fixturePath('film'), path: 'report.png'
      }
    }]
    seed(goal({ plan: plan(nodes), delegations: [original], plannedStartAt: 0, targetAt: 10_000 }))
    await dom.render(<GlobalBoardSurface />)
    const row = graph()!.querySelector('[data-goal-time-row="d-api"]')!
    const shortcut = row.querySelector<HTMLElement>('.timeline-film-strip')!.closest('button')!
    expect(shortcut.dataset.timelineAt).toBe(String(original.report!.submittedAt))
    await act(async () => shortcut.click())
    const details = graph()!.querySelector('.goal-execution-time__detail')!
    expect(details.textContent).toContain('reply-api')
    await act(async () => details.querySelector('button')!.click())
    expect(document.activeElement).toBe(shortcut)
    const group = row.querySelector<HTMLButtonElement>('[data-goal-time-group]')!
    const menu = await openGoalMenu(group)
    expect([...menu.querySelectorAll('time')].map(time => time.dateTime))
      .toEqual([original.preparedAt, original.linkedAt!, original.report!.submittedAt].map(at => new Date(at).toISOString()))
    await pressGoalMenuKey(menu, 'Escape')
    await vi.waitFor(() => expect(menu.isConnected).toBe(false))
  })

  it('opens the same original attempt from coordination and the time chart', async () => {
    const first = reported('api')
    const current = { ...first, operationId: 'd-api-current', sourceMessageId: 'source-current', preparedAt: 5, linkedAt: 6,
      report: { ...first.report!, operationId: 'r-api-current', replyMessageId: 'reply-current', submittedAt: 7,
        grounding: { ...first.report!.grounding, summary: 'Delivered api after retry' } } }
    seed(goal({ plan: plan(nodes, [{ ...pass('api'), verdict: 'changes', note: 'Correct the original work' }]), delegations: [first, current] }))
    await dom.render(<GlobalBoardSurface />)
    const old = dom.container.querySelector<HTMLButtonElement>('[data-goal-coordination-attempt="d-api"]')!
    expect(old).not.toBeNull()
    await act(async () => old.click())
    const reading = () => graph()!.querySelector('.goal-plan__reading')!
    expect(reading().querySelector('[data-goal-delivery="d-api"]')).not.toBeNull()
    expect(reading().querySelector('[aria-label="Independent node review"]')).toBeNull()
    expect(graph()!.querySelector('[data-goal-time-row="d-api"][data-selected]')).not.toBeNull()
    expect(graph()!.querySelector('[data-goal-observed-activity]')).toBeNull()
    expect(graph()!.querySelectorAll('[data-goal-time-event="Original dispatch linked"]')).toHaveLength(2)
    const delivery = reading().querySelector('[data-goal-delivery="d-api"]')!
    await chooseGoalSection(dom.container, 'overview')
    await chooseGoalSection(dom.container, 'plan')
    expect(reading().querySelector('[data-goal-delivery="d-api"]')).toBe(delivery)
    expect(graph()!.querySelector('[data-goal-time-row="d-api"][data-selected]')).not.toBeNull()
    const currentRow = graph()!.querySelector('[data-goal-time-row="d-api-current"]')!
    const currentTitle = currentRow.querySelector<HTMLButtonElement>('[data-goal-time-open]')!
    const currentPoint = currentRow.querySelector<HTMLButtonElement>('[data-goal-time-event="Report recorded"]')!
    expect(currentPoint.closest('button')).toBe(currentPoint)
    const eventReader = () => graph()!.querySelector('.goal-execution-time__detail')!
    const eventAction = () => [...eventReader().querySelectorAll('button')].at(-1)!
    const recap = currentPoint.querySelector<HTMLElement>('.goal-execution-time__recap')!
    expect(recap.textContent).toBe('Delivered api after retry')
    const previousReport = graph()!.querySelector('[data-goal-time-row="d-api"] [data-goal-time-event="Report recorded"]')!
    expect(previousReport.getAttribute('aria-description')).toBe('Delivered api · worker-api · local to mote · local')
    await act(async () => recap.click())
    expect(currentPoint.getAttribute('aria-expanded')).toBe('true')
    expect(eventReader().textContent).toContain('worker-api · local')
    expect(eventReader().textContent).toContain('reply-current')
    expect(eventReader().textContent).toContain('Delivered api after retry')
    expect(document.activeElement).toBe(eventReader().querySelector('h4'))
    await act(async () => eventAction().click())
    expect(currentTitle.getAttribute('aria-pressed')).toBe('true')
    expect(reading().querySelector('[data-goal-delivery="d-api-current"]')).not.toBeNull()
    expect(reading().querySelector('[aria-label="Independent node review"]')).not.toBeNull()
    const backToEvent = reading().querySelector<HTMLButtonElement>('.goal-plan__reading-header button')!
    expect(backToEvent.textContent).toBe('Back to event')
    await act(async () => backToEvent.click())
    expect(document.activeElement).toBe(currentPoint)
    expect(currentTitle.getAttribute('aria-pressed')).toBe('false')
    const previousRow = graph()!.querySelector('[data-goal-time-row="d-api"]')!
    const previousPoint = previousRow.querySelector<HTMLButtonElement>('[data-goal-time-event="Changes requested"]')!
    await act(async () => previousPoint.click())
    expect(eventReader().textContent).toContain('reviewer')
    await act(async () => eventAction().click())
    expect(previousRow.querySelector('[data-goal-time-open]')!.getAttribute('aria-pressed')).toBe('true')
    expect(reading().querySelector('[data-goal-delivery="d-api"]')).not.toBeNull()
    expect(reading().querySelector('[aria-label="Independent node review"]')).toBeNull()
    expect(reading().querySelector('[data-goal-plan-verdict]')?.textContent).toContain('Correct the original work')
  })

  it('opens the precise review when two reviews overlap on one historical attempt', async () => {
    const original = { ...pass('api'), verdict: 'changes' as const, note: 'First review on the original attempt' }
    const newer = { ...original, operationId: 'rv-later', note: 'Later review on that attempt' }
    const first = reported('api')
    seed(goal({ plan: plan(nodes, [original, newer]), delegations: [first, { ...first, operationId: 'd-api-current' }] }))
    await dom.render(<GlobalBoardSurface />)
    const row = graph()!.querySelector('[data-goal-time-row="d-api"]')!
    const group = row.querySelector<HTMLButtonElement>('[data-goal-time-group]')!
    expect(group.getAttribute('aria-label')).toContain('2 events')
    expect(group.dataset.timelineAt).toBe(String(original.reviewedAt))
    const review = async (index: number) => {
      const menu = await openGoalMenu(group)
      expect(menu.querySelector('.goal-time-menu-heading')?.textContent).toContain('Node api')
      expect(menu.querySelector('.goal-time-menu-heading')?.textContent).toContain('worker-api')
      const points = [...menu.querySelectorAll<HTMLElement>('[data-goal-time-event="Changes requested"]')]
      expect(points.map(el => el.querySelector('small')?.textContent)).toEqual([original.note, newer.note])
      expect(points).toHaveLength(2)
      expect(points.map(point => point.querySelector('time')?.dateTime)).toEqual([original, newer].map(item => new Date(item.reviewedAt).toISOString()))
      await act(async () => points[index]!.click())
      await vi.waitFor(() => expect(menu.isConnected).toBe(false))
    }
    const reader = () => graph()!.querySelector('.goal-execution-time__detail')!
    await review(1)
    expect(reader().textContent).toContain(newer.note)
    expect(document.activeElement).toBe(reader().querySelector('h4'))
    await act(async () => reader().querySelector('button')!.click())
    expect(document.activeElement).toBe(group)
    await review(0)
    expect(reader().textContent).toContain(original.note)
    await act(async () => [...reader().querySelectorAll('button')].at(-1)!.click())
    const verdict = graph()!.querySelector('[data-goal-delivery="d-api"] [data-goal-plan-verdict]')
    expect(verdict?.textContent ?? '', 'The original attempt still shows the selected review').toContain(original.note)
    expect(verdict?.textContent).not.toContain(newer.note)
  })

  it('keeps an unknown event author and restores its exact point on Escape', async () => {
    seed(goal({ plan: plan(nodes), delegations: [attempt('api')] }))
    await dom.render(<GlobalBoardSurface />)
    const point = graph()!.querySelector<HTMLButtonElement>('[data-goal-time-event="Original dispatch linked"]')!
    await act(async () => point.click())
    const details = graph()!.querySelector('.goal-execution-time__detail')!
    expect(details.textContent).toContain('Unknown author')
    expect(details.textContent).toContain('Original dispatch association verified')
    expect(details.querySelector('time')?.dateTime).toBe(new Date(2).toISOString())
    await act(async () => details.querySelector('h4')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(graph()!.querySelector('.goal-execution-time__detail')).toBeNull()
    expect(document.activeElement).toBe(point)
    expect(point.getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    { event: 'prepare', via: 'menu', focus: 'prepare' },
    { event: 'report', via: 'menu', focus: 'menu' },
    { event: 'report', via: 'shortcut', focus: 'shortcut' }
  ] as const)('restores focus to $focus after opening $event via $via and zooming the timeline', async ({ event, via, focus }) => {
    // On the 260px axis the three events start at 0, 15 and 17px. At 2×
    // only the preparation separates from the menu anchored on the report.
    const original = reported('api')
    original.preparedAt = 0
    original.linkedAt = 15_000
    original.report!.submittedAt = 17_000
    seed(goal({ plan: plan(nodes), delegations: [original], targetAt: 260_000 }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const row = timeline.querySelector('[data-goal-time-row="d-api"]')!
    const menu = row.querySelector<HTMLButtonElement>('[data-goal-time-group]')!
    const shortcut = row.querySelector<HTMLButtonElement>('[data-goal-time-event-id="report"]')!
    expect(menu.getAttribute('aria-label')).toContain('3 events')
    if (via === 'menu') {
      const items = await openGoalMenu(menu)
      await act(async () => items.querySelector<HTMLElement>(`[data-goal-time-event-id="${event}"]`)!.click())
      await vi.waitFor(() => expect(items.isConnected).toBe(false))
    } else await act(async () => shortcut.click())
    const detail = timeline.querySelector('.goal-execution-time__detail')!
    expect(detail.querySelector('time')?.dateTime).toBe(new Date(event === 'prepare' ? original.preparedAt : original.report!.submittedAt).toISOString())
    await act(async () => timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!.click())
    const prepare = row.querySelector<HTMLButtonElement>('[data-goal-time-event-id="prepare"]')!
    expect(prepare).not.toBeNull()
    expect(menu.isConnected).toBe(true)
    expect(menu.getAttribute('aria-label')).toContain('2 events')
    await act(async () => detail.querySelector('button')!.click())
    expect(document.activeElement).toBe({ prepare, menu, shortcut }[focus])
  })

  it('returns from an attempt to the new menu containing its event when the old menu survives zoom', async () => {
    const original = reported('api')
    original.preparedAt = 0
    original.linkedAt = 8_000
    original.report!.submittedAt = 17_000
    const review = { ...pass('api'), reviewedAt: 19_000 }
    seed(goal({ plan: plan(nodes, [review]), delegations: [original], targetAt: 260_000 }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const row = timeline.querySelector('[data-goal-time-row="d-api"]')!
    const oldMenu = row.querySelector<HTMLButtonElement>('[data-goal-time-group]')!
    const items = await openGoalMenu(oldMenu)
    await act(async () => items.querySelector<HTMLElement>('[data-goal-time-event-id="link"]')!.click())
    await vi.waitFor(() => expect(items.isConnected).toBe(false))
    const detail = timeline.querySelector('.goal-execution-time__detail')!
    await act(async () => [...detail.querySelectorAll('button')].at(-1)!.click())
    const back = graph()!.querySelector<HTMLButtonElement>('.goal-plan__reading-header button')!
    expect(back.textContent).toBe('Back to event')
    await act(async () => timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!.click())
    const menus = [...row.querySelectorAll<HTMLButtonElement>('[data-goal-time-group]')]
    expect(menus).toHaveLength(2)
    expect(menus[1]).toBe(oldMenu)
    await act(async () => back.click())
    expect(document.activeElement).toBe(menus[0])
    const current = await openGoalMenu(menus[0]!)
    expect([...current.querySelectorAll<HTMLElement>('[data-goal-time-event-id]')].map(item => item.dataset.goalTimeEventId)).toEqual(['prepare', 'link'])
    await pressGoalMenuKey(current, 'Escape')
    await vi.waitFor(() => expect(current.isConnected).toBe(false))
  })

  it('returns to the original row if its open event disappears', async () => {
    const record = goal({ plan: plan(nodes), delegations: [attempt('api')] })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const row = graph()!.querySelector('[data-goal-time-row="d-api"]')!
    const point = row.querySelector<HTMLButtonElement>('[data-goal-time-event="Original dispatch linked"]')!
    await act(async () => point.click())
    const { linkedAt: _linked, ...preparationOnly } = record.delegations![0]!
    await act(async () => seed(owned({ ...record, delegations: [preparationOnly] })))
    const details = graph()!.querySelector('.goal-execution-time__detail')!
    expect(point.isConnected).toBe(false)
    expect(details.querySelector('[role="status"]')?.textContent).toContain('original event source is unavailable')
    await act(async () => details.querySelector('button')!.click())
    expect(document.activeElement).toBe(row.querySelector('[data-goal-time-open]'))
  })

  it('keeps a single dispatch on a zoomable axis when the input arrived minutes later', async () => {
    seed(goal({ alignment: { ...alignment, confirmedAt: null }, dispatches: [{ operationId: 'late-start', stage: 'confirmed', execution: 'finite', prompt: 'Wait for the input',
      agentSessionId: 'worker-api', hostId: 'local', runId: 'old-run', preparedAt: 15,
      receipt: { kind: 'core-prompt', itemId: 'late-input', createdAt: 180_015 } }] }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const zoom = timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')
    expect(zoom).toBeTruthy()
    await act(async () => zoom!.click())
    const rows = timeline.querySelector<HTMLElement>('.goal-execution-time__rows')!
    expect(Number(rows.style.getPropertyValue('--goal-time-zoom'))).toBeGreaterThan(1)
    const point = timeline.querySelector<HTMLButtonElement>('[data-goal-time-event="Original input recorded"]')!
    await act(async () => point.click())
    expect(timeline.querySelector('.goal-execution-time__detail')?.textContent).toContain('late-input')
  })

  it('keeps planned dates out of the receipt count and overview as the schedule changes', async () => {
    const record = goal({ plan: plan(nodes), delegations: [attempt('api', { preparedAt: 10, linkedAt: 45_000 })] })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const count = () => timeline.querySelector('.goal-execution-time__axis-label small')!.textContent
    const receipts = count()
    expect(receipts).toContain('events')
    for (const dates of [{ targetAt: 300_000 }, { plannedStartAt: 200_000 }, { plannedStartAt: 300_000, targetAt: 200_000 }]) {
      await act(async () => seed({ ...record, ...dates }))
      expect(count()).toBe(receipts)
      const schedule = timeline.querySelector<HTMLElement>('[data-goal-time-row="goal-schedule"]')!
      expect(schedule.querySelectorAll('[data-goal-time-kind="planned"][data-goal-time-event]')).toHaveLength(Object.keys(dates).length)
      expect(timeline.querySelector('[data-band="planned"]')).toBeTruthy()
      expect(schedule.querySelector('[data-goal-observed-activity], [data-goal-time-outcome]')).toBeNull()
    }
    await act(async () => seed({ ...record, plannedStartAt: 200_001, targetAt: 200_000 }))
    const group = timeline.querySelector<HTMLElement>('[data-goal-time-row="goal-schedule"] [data-goal-time-group]')!
    expect(group.dataset.goalTimeKind).toBe('planned')
    expect(group.getAttribute('aria-label')).toContain('2 planned dates')
    await act(async () => seed({ ...record, plannedStartAt: 200_000, targetAt: 300_000 }))
    expect(count()).toBe(receipts)
    expect(timeline.querySelector('[data-goal-planned-period]')).toBeTruthy()
  })

  it('fits subsecond receipts when removing the date that made the window zoomable', async () => {
    const record = goal({ alignment: { ...alignment, confirmedAt: null }, dispatches: [{ operationId: 'short-start', stage: 'confirmed', execution: 'finite', prompt: 'Send once',
      agentSessionId: 'worker-api', hostId: 'local', runId: 'old-run', preparedAt: 15,
      receipt: { kind: 'core-prompt', itemId: 'quick-input', createdAt: 25 } }] })
    seed({ ...record, targetAt: 300_000 })
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const zoom = () => timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')
    const scale = () => Number(timeline.querySelector<HTMLElement>('.goal-execution-time__rows')!.style.getPropertyValue('--goal-time-zoom'))
    await act(async () => zoom()!.click())
    expect(scale()).toBeGreaterThan(1)
    await act(async () => seed(record))
    expect(zoom()).toBeNull()
    expect(scale()).toBe(1)
    expect(timeline.querySelector('[data-goal-time-event="Original input recorded"]')).toBeTruthy()
  })

  it('opens the precise one-time task from a compact event', async () => {
    seed(goal({ alignment: { ...alignment, confirmedAt: null }, dispatches: [{ operationId: 'original-start', stage: 'confirmed', execution: 'finite', prompt: 'The original task',
      agentSessionId: 'worker-api', hostId: 'local', runId: 'old-run', preparedAt: 15,
      receipt: { kind: 'core-prompt', itemId: 'original-input', createdAt: 15 } }] }))
    await dom.render(<GlobalBoardSurface />)
    const point = graph()!.querySelector<HTMLButtonElement>('.goal-execution-time__receipts [data-goal-time-event="Original input recorded"]')!
    await act(async () => point.click())
    const details = graph()!.querySelector('.goal-execution-time__detail')!
    expect(details.textContent).toContain('original-input')
    await act(async () => [...details.querySelectorAll('button')].at(-1)!.click())
    expect(document.activeElement).toBe(dom.container.querySelector('[data-goal-work-kind="start"][data-goal-work-operation="original-start"]'))
  })

  it('reads a task requester from its original Goal Start and keeps the input and other starts separate', async () => {
    const target = { kind: 'space-member' as const, source: { runtimeId: 'owner', spaceId: 'project',
      regionId: 'worker-region', admission: { kind: 'creation' as const, operationId: 'original-member' } },
      execution: { runtimeId: 'worker', agentSessionId: 'same-worker' } }
    const operationId = 'authored-start'
    const request = { requestedAt: 120_000, goalUpdatedAt: 1, requestedBy: { kind: 'device' as const, id: 'verified-console' } }
    const other = { operationId: 'older-start', target, stage: 'submitted' as const, execution: 'finite' as const,
      prompt: 'Original earlier task', runId: 'same-run', preparedAt: 125_000,
      request: { requestedAt: 110_000, goalUpdatedAt: 1 } }
    seed(goal({ alignment: { ...alignment, confirmedAt: null }, dispatches: [other,
      { ...other, operationId, prompt: 'Proceed with this exact task', stage: 'confirmed', request, preparedAt: 180_000,
        receipt: { kind: 'core-input', inputKey: { kind: 'prompt', agentSessionId: 'same-worker', expectedRun: { runId: 'same-run' },
          submissionId: operationId }, outcome: 'admitted', observedAt: 230_000 } }] }))
    await dom.render(<GlobalBoardSurface />)
    const time = graph()!.querySelector('[data-goal-execution-time]')!
    const people = [...time.querySelectorAll('[data-goal-time-participant]')]
    expect(people.map(point => point.closest('[data-goal-time-row]')!.getAttribute('data-goal-time-row'))).toEqual(['start:authored-start'])
    const point = people[0] as HTMLButtonElement
    expect(point.dataset.goalTimeEvent).toBe('Task requested')
    await act(async () => point.click())
    const details = time.querySelector('.goal-execution-time__detail')!
    expect(details.querySelector('time')?.getAttribute('datetime')).toBe(new Date(request.requestedAt).toISOString())
    expect(details.textContent).toContain('Device verified-console')
    expect(details.textContent).toContain(operationId)
    await act(async () => [...details.querySelectorAll('button')].at(-1)!.click())
    const original = dom.container.querySelector('[data-goal-work-kind="start"][data-goal-work-operation="authored-start"]')!
    expect(document.activeElement).toBe(original)
    await act(async () => (original.querySelector('summary') as HTMLElement).click())
    expect(original.textContent).toContain('Proceed with this exact task')
    await act(async () => ([...original.querySelectorAll('button')].find(button => button.textContent === 'Execution details'))!.click())
    expect(original.textContent).toContain('Device verified-console')
    expect(original.querySelector('time')?.getAttribute('datetime')).toBe(new Date(request.requestedAt).toISOString())
  })

  it('opens authenticated Goal participation at its original proposal and request', async () => {
    const person = { kind: 'user' as const, id: 'person-confirming' }
    const device = { kind: 'device' as const, id: 'request-device' }
    const confirmed = { ...alignment, confirmedAt: 100_000, confirmedBy: person }
    seed(goal({ alignment: confirmed, plan: plan(nodes), plannedStartAt: 100_000, targetAt: 400_000, patrols: [
      { purpose: 'confirmation', operationId: 'request-continue', recipientHostId: 'local', expectedScope: 'frozen-goal',
        executions: [], supervisorAgentSessionId: 'mote', alignment: confirmed, context: 'Read the exact proposal', requestedBy: device, requestedAt: 200_000, attempts: [] },
      { purpose: 'plan', operationId: 'agent-plan-request', planRevision: 2, expectedScope: 'frozen-goal',
        executions: [], supervisorAgentSessionId: 'mote', context: 'Ordinary Agent request', requestedBy: { kind: 'agent', id: 'mote' }, requestedAt: 275_000, attempts: [] },
    ] }))
    await dom.render(<GlobalBoardSurface />)
    const row = graph()!.querySelector('[data-goal-time-row="goal-participation"]')!
    const points = [...row.querySelectorAll<HTMLButtonElement>('[data-goal-time-event]')]
    expect(points.map(point => [point.dataset.goalTimeEvent, point.dataset.goalTimeParticipant, point.style.left])).toEqual([
      ['Goal confirmed', 'user', '0%'], ['Continuation requested', 'device', '33.33333333333333%'],
    ])
    const reader = () => graph()!.querySelector('.goal-execution-time__detail')!
    await act(async () => points[0]!.click())
    expect(reader().textContent).toContain('User person-confirming')
    expect(reader().textContent).toContain('Proposal revision 1 confirmed')
    await act(async () => reader().querySelector<HTMLButtonElement>(':scope > button')!.click())
    const proposal = dom.container.querySelector<HTMLElement>('[aria-label="Criteria and results"]')!
    expect(document.activeElement).toBe(proposal)
    expect(proposal.querySelector('[data-goal-alignment-revision="1"]')).not.toBeNull()
    const returnToPoint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await act(async () => { proposal.querySelector<HTMLButtonElement>(':scope > button')!.click(); await returnToPoint() })
    expect(document.activeElement).toBe(points[0])
    await act(async () => points[1]!.click())
    expect(reader().textContent).toContain('Device request-device')
    expect(reader().textContent).toContain('Original request recorded')
    expect(reader().textContent).not.toContain('User person-confirming')
    await act(async () => reader().querySelector<HTMLButtonElement>(':scope > button')!.click())
    const original = dom.container.querySelector<HTMLDetailsElement>('[data-goal-coordination="patrol:request-continue"] details')!
    expect(original.open).toBe(true)
    expect(original.textContent).toContain('request-continue')
    expect(document.activeElement).toBe(original.querySelector('summary'))
    await act(async () => { original.querySelector('button')!.click(); await returnToPoint() })
    expect(document.activeElement).toBe(points[1])
  })

  it('opens the original Ticket assignment and exact prior review without attributing other sources', async () => {
    const first = reported('api'), newer = { ...first, operationId: 'd-api-new', sourceMessageId: 's-api-new' }
    const person = { kind: 'user' as const, id: 'person-reviewing' }
    const device = { kind: 'device' as const, id: 'assignment-device' }
    const source = plan(nodes, [
      { ...pass('api'), verdict: 'changes', reviewer: person, note: 'Original review on the earlier attempt' },
      { ...pass('docs'), operationId: 'wrong-ticket-review', delegationOperationId: first.operationId, reviewer: person },
      { ...pass('ui'), operationId: 'wrong-goal-review', delegationOperationId: 'absent-foreign-attempt', reviewer: person },
    ])
    source.history.unshift({ operationId: 'assign-original', revision: 1, author: device, revisedAt: 1,
      change: { nodeId: 'api', assignment: { kind: 'assign', executor: { hostId: 'worker-host', agentSessionId: 'assigned-agent' } } } })
    // The original action predates the recent coordination entries.
    for (let index = 0; index < 7; index++) source.history.push({ operationId: `agent-revision-${index}`, revision: 3 + index,
      author: { kind: 'agent', id: 'mote' }, revisedAt: 20 + index })
    const collidingId = attempt('docs', { operationId: 'node:api' })
    seed(goal({ plan: source, delegations: [first, newer, collidingId], activities: [
      { id: 'ordinary-chat', kind: 'permission-approved', message: 'A plain message claims that the user approved this work.', actorId: 'person-reviewing', createdAt: 3 },
    ] }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector('[data-goal-execution-time]')!
    const participation = [...timeline.querySelectorAll<HTMLElement>('[data-goal-time-participant]')]
    expect(participation.map(point => [point.closest<HTMLElement>('[data-goal-time-row]')?.dataset.goalTimeRow, point.dataset.goalTimeEventId])).toEqual([
      ['node:api', 'plan:assign-original'], ['d-api', 'review:rv-api'],
    ])
    const [assignment, review] = participation as HTMLButtonElement[]
    expect(assignment!.closest('[data-goal-time-row]')?.querySelector('[data-goal-time-open]')?.getAttribute('aria-label')).toContain('Read Node api')
    const otherAttempt = timeline.querySelector('[data-goal-time-row-key="delegation:node:api"]')!
    expect(otherAttempt.querySelector('[data-goal-time-event="Delegation prepared"]')).not.toBeNull()
    expect(otherAttempt.querySelector('[data-goal-time-participant]')).toBeNull()
    expect(dom.container.querySelector('[data-goal-coordination="plan:assign-original"]')).toBeNull()
    await act(async () => assignment!.click())
    const detail = () => timeline.querySelector('.goal-execution-time__detail')!
    expect(detail().textContent).toContain('Device assignment-device')
    expect(detail().textContent).toContain('assigned-agent · worker-host')
    await act(async () => detail().querySelector<HTMLButtonElement>(':scope > button')!.click())
    const original = dom.container.querySelector<HTMLDetailsElement>('[data-goal-coordination="plan:assign-original"] details')!
    expect(original.open).toBe(true)
    expect(original.textContent).toContain('assign-original')
    expect(document.activeElement).toBe(original.querySelector('summary'))
    await act(async () => { original.querySelector('button')!.click(); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(document.activeElement).toBe(assignment)
    await act(async () => review!.click())
    expect(detail().textContent).toContain('User person-reviewing')
    await act(async () => detail().querySelector<HTMLButtonElement>(':scope > button')!.click())
    expect(graph()!.querySelector('[data-goal-delivery="d-api"] [data-goal-plan-verdict]')?.textContent).toContain('Original review on the earlier attempt')
  })

  it('keeps the unknown confirmation author separate from the authenticated later requester', async () => {
    seed(goal({ patrols: [{ purpose: 'confirmation', operationId: 'later-continuation', recipientHostId: 'local', expectedScope: 'frozen-goal',
      executions: [], supervisorAgentSessionId: 'mote', alignment, context: 'Read the exact proposal',
      requestedBy: { kind: 'user', id: 'person-requesting' }, requestedAt: 200_000, attempts: [] }] }))
    await dom.render(<GlobalBoardSurface />)
    const confirmation = graph()!.querySelector<HTMLButtonElement>('[data-goal-time-event="Goal confirmed"]')!
    expect(confirmation.hasAttribute('data-goal-time-participant')).toBe(false)
    await act(async () => confirmation.click())
    const detail = graph()!.querySelector('.goal-execution-time__detail')!
    expect(detail.textContent).toContain('Unknown author')
    expect(detail.textContent).not.toContain('person-requesting')
    expect(detail.querySelector('time')?.dateTime).toBe(new Date(alignment.confirmedAt!).toISOString())
  })

  it('renders zero-span single-step confirmation and start as structured receipt rails without an empty axis', async () => {
    const person = { kind: 'user' as const, id: 'person-confirming' }
    seed(goal({
      alignment: { ...alignment, confirmedAt: 100_000, confirmedBy: person },
      dispatches: [{
        operationId: 'single-start', stage: 'confirmed', execution: 'finite', prompt: 'Complete one step',
        agentSessionId: 'worker-api', hostId: 'local', runId: 'run-1', preparedAt: 100_000,
        receipt: { kind: 'core-prompt', itemId: 'prompt-1', createdAt: 100_000 },
      }],
    }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    expect(timeline.classList.contains('goal-execution-time--receipts')).toBe(true)
    expect(timeline.querySelector('.goal-execution-time__axis')).toBeNull()
    expect([...timeline.querySelectorAll<HTMLElement>('.goal-execution-time__receipt-group')].map(el => el.dataset.goalTimeRow)).toEqual([
      'goal-participation', 'start:single-start',
    ])
    const confirmation = timeline.querySelector<HTMLButtonElement>('[data-goal-time-event="Goal confirmed"]')!
    expect(confirmation.dataset.goalTimeKind).toBe('confirmation')
    expect(confirmation.dataset.goalTimeParticipant).toBe('user')
    expect(confirmation.textContent).toContain('Proposal revision 1 confirmed')
    await act(async () => confirmation.click())
    expect(timeline.querySelector('.goal-execution-time__detail')?.textContent).toContain('User person-confirming')
  })

  it('renders Gantt window span, outcome-colored receipt rails, semantic milestone kinds, and inline tags without fabricating live bars', async () => {
    const apiAttempt = attempt('api', {
      preparedAt: 100_000, linkedAt: 130_000,
      report: {
        operationId: 'r-api', replyMessageId: 'reply-api', authorAgentSessionId: 'worker-api', submittedAt: 220_000,
        grounding: { alignmentRevision: 1, summary: 'Delivered api', checks: [{ criterionId: 'api', outcome: 'met', evidence: ['log:1'], note: '' }] },
      },
    })
    const docsAttempt = attempt('docs', {
      preparedAt: 160_000, linkedAt: 190_000,
      report: {
        operationId: 'r-docs', replyMessageId: 'reply-docs', authorAgentSessionId: 'worker-docs', submittedAt: 280_000,
        grounding: { alignmentRevision: 1, summary: 'Delivered docs', checks: [{ criterionId: 'api', outcome: 'met', evidence: ['log:2'], note: '' }] },
      },
    })
    const reviewPass = { ...pass('api'), reviewedAt: 400_000 }
    const reviewChanges = { ...pass('docs'), verdict: 'changes' as const, reviewedAt: 360_000 }
    seed(goal({
      alignment: { ...alignment, confirmedAt: 100_000 },
      plan: plan(nodes, [reviewPass, reviewChanges]),
      delegations: [apiAttempt, docsAttempt],
    }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    expect(timeline.querySelector('[data-goal-time-span]')?.textContent).toBe('5m00s span')
    const apiRow = timeline.querySelector<HTMLElement>('[data-goal-time-row="d-api"]')!
    expect(apiRow.querySelector('.goal-execution-time__live')).toBeNull()
    expect(apiRow.querySelector('.goal-execution-time__span')?.getAttribute('data-goal-time-outcome')).toBe('pass')
    expect([...apiRow.querySelectorAll<HTMLButtonElement>('[data-goal-time-event]')].map(el => [el.dataset.goalTimeEvent, el.dataset.goalTimeKind])).toEqual([
      ['Delegation prepared', 'receipt'],
      ['Original dispatch linked', 'receipt'],
      ['Report recorded', 'report'],
      ['Review passed', 'pass'],
    ])
    const apiTag = apiRow.querySelector<HTMLElement>('.goal-execution-time__tag')!
    expect(apiTag.textContent).toBe('Review passed')
    expect(apiTag.dataset.goalTimeKind).toBe('pass')
    expect(apiTag.dataset.goalTimeSide).toBe('left')
    const reportCaption = apiRow.querySelector<HTMLElement>('[data-goal-time-event="Report recorded"] .goal-execution-time__milestone')!
    expect(reportCaption.textContent).toBe('Delivered api')
    expect(timeline.querySelector('[data-goal-time-progress]')?.textContent).toBe('1/4 done')
    const summary = timeline.querySelector('.goal-execution-time__axis .timeline-band')!
    expect(summary.querySelector('[data-band="observed"]')).toBeNull()
    expect(summary.querySelector('[data-band="pass"]')?.getAttribute('d')).toContain('M100 ')
    expect(summary.querySelector('[data-band="changes"]')).not.toBeNull()
    expect(apiRow.querySelector('[data-goal-time-event="Review passed"]')?.getAttribute('data-timeline-at')).toBe('400000')
    const docsRow = timeline.querySelector<HTMLElement>('[data-goal-time-row="d-docs"]')!
    expect(docsRow.querySelector('.goal-execution-time__span')?.getAttribute('data-goal-time-outcome')).toBe('changes')
    expect(docsRow.querySelector('[data-goal-time-event="Changes requested"]')?.getAttribute('data-goal-time-kind')).toBe('changes')
    await act(async () => reportCaption.click())
    const detail = timeline.querySelector('.goal-execution-time__detail')!
    expect(detail.querySelector('h4')?.textContent).toBe('Report recorded')
    expect(detail.textContent).toContain('reply-api')
  })

  it('formats multi-day and multi-hour timeline spans cleanly in the Gantt header', async () => {
    const day = 86_400_000, hour = 3_600_000
    const apiAttempt = attempt('api', { preparedAt: 100_000, linkedAt: 100_000 + 2 * day + 5 * hour })
    seed(goal({
      alignment: { ...alignment, confirmedAt: 100_000 },
      plan: plan(nodes, []),
      delegations: [apiAttempt],
    }))
    await dom.render(<GlobalBoardSurface />)
    expect(graph()!.querySelector('[data-goal-time-span]')?.textContent).toBe('2d 5h span')
  })

  it('renders aligned interior axis ticks and vertical gridlines for three-minute Gantt spans', async () => {
    const startAt = 60_000
    const apiAttempt = attempt('api', { preparedAt: startAt, linkedAt: startAt + 180_000 })
    seed(goal({
      alignment: { ...alignment, confirmedAt: startAt },
      plan: plan(nodes, []),
      delegations: [apiAttempt],
    }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const ticks = [...timeline.querySelectorAll<HTMLElement>('.goal-execution-time__tick')]
    expect(ticks).toHaveLength(4)
    expect(ticks[0]!.dataset.tickEdge).toBe('start')
    expect(ticks[3]!.dataset.tickEdge).toBe('end')
    const interiorPositions = ticks.slice(1, -1).map(el => parseFloat(el.style.left))
    expect(timeline.querySelector('.goal-execution-time__grid path')?.getAttribute('d')).toBe(
      interiorPositions.map(position => `M${position} 0V1`).join('')
    )
  })

  it('compresses earlier Goal events while preserving the span, guide marks, schedule, original timestamps and linear mode', async () => {
    const start = 60_000, end = start + 300_000
    const record = reported('api')
    record.preparedAt = start
    record.linkedAt = start + 150_000
    record.report!.submittedAt = start + 240_000
    seed(goal({ alignment: { ...alignment, confirmedAt: start }, plannedStartAt: record.linkedAt, targetAt: record.report!.submittedAt,
      plan: plan(nodes, [{ ...pass('api'), reviewedAt: end }]), delegations: [record] }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const scale = timeline.querySelector<HTMLSelectElement>('select[aria-label="Timeline scale"]')!
    const change = (value: string) => act(async () => {
      scale.value = value
      scale.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const position = (id: string) => parseFloat(timeline.querySelector<HTMLElement>(`[data-goal-time-row="d-api"] [data-goal-time-event-id="${id}"]`)!.style.left)
    const focusMode = useAppStore.getState().timelineScales.focus
    expect(scale.value).toBe('1')
    expect(position('link')).toBe(50)
    expect(position('report')).toBe(80)
    await change('3')
    try {
      expect(useAppStore.getState().timelineScales.focus).toBe(focusMode)
      expect(timeline.querySelector('[data-goal-time-span]')!.textContent).toBe('5m00s span')
      expect(position('prepare')).toBe(0)
      expect(position('review:rv-api')).toBe(100)
      const linked = position('link'), report = position('report')
      expect(linked).toBeGreaterThan(0)
      expect(linked).toBeLessThan(30)
      expect(report - linked).toBeGreaterThan(30)
      const schedule = timeline.querySelector<HTMLElement>('[data-goal-planned-period]')!
      expect(parseFloat(schedule.style.left)).toBeCloseTo(linked)
      expect(parseFloat(schedule.style.width)).toBeCloseTo(report - linked)
      expect(timeline.querySelector('.timeline-band [data-band="report"]')?.getAttribute('d')).toContain('M' + report + ' ')
      const ticks = [...timeline.querySelectorAll<HTMLElement>('[data-tick-at]')]
      expect(ticks).toHaveLength(4)
      expect(Number(ticks[0]!.dataset.tickAt)).toBe(start)
      expect(Number(ticks[1]!.dataset.tickAt)).toBeGreaterThan(record.linkedAt)
      expect(Number(ticks[3]!.dataset.tickAt)).toBe(end)
      const marks = ticks.slice(1, -1).map(el => parseFloat(el.style.left))
      expect(marks[0]).toBeCloseTo(100 / 3)
      expect(marks[1]).toBeCloseTo(200 / 3)
      expect(timeline.querySelector('.goal-execution-time__grid path')?.getAttribute('d')).toBe(marks.map(left => 'M' + left + ' 0V1').join(''))
      await change('5')
      expect(position('report')).toBeLessThan(report)
      const point = timeline.querySelector<HTMLButtonElement>('[data-goal-time-event-id="report"]')!
      await act(async () => point.click())
      expect(timeline.querySelector('h4')?.textContent).toBe('Report recorded')
      expect(timeline.querySelector('.goal-execution-time__detail time')?.getAttribute('datetime')).toBe(new Date(record.report!.submittedAt).toISOString())
    } finally {
      await change('1')
    }
    expect(position('link')).toBe(50)
    expect(position('report')).toBe(80)
  })

  it('uses opposite communication arrows only for the original linked dispatch and matching worker report', async () => {
    const attempt = reported('api')
    attempt.workerHostId = 'remote'
    attempt.preparedAt = 60_000
    attempt.linkedAt = 180_000
    attempt.report!.submittedAt = 300_000
    const record = goal({ alignment: { ...alignment, confirmedAt: 60_000 }, plan: plan(nodes),
      delegations: [attempt], plannedStartAt: 60_000, targetAt: 420_000 })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    await act(async () => timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!.click())
    const controls = (id: string) => timeline.querySelector<HTMLButtonElement>(`[data-goal-time-event-id="${id}"]`)!
    expect(controls('prepare').querySelector('.goal-time-transfer')).toBeNull()
    expect(controls('link').querySelector('[data-direction="dispatch"] [data-kind="communication"] [data-direction-head="filled"]')).not.toBeNull()
    expect(controls('report').querySelector('[data-direction="reply"] [data-kind="communication"] [data-direction-head="filled"]')).not.toBeNull()
    expect(controls('link').getAttribute('aria-description')).toContain('mote · local to worker-api · remote')
    expect(controls('report').getAttribute('aria-description')).toContain('worker-api · remote to mote · local')
    await act(async () => controls('link').click())
    const detail = timeline.querySelector('.goal-execution-time__detail')!
    expect(detail.textContent).toContain('Unknown author')
    expect(detail.querySelector('.goal-time-route')?.textContent).toBe('mote · local to worker-api · remote')
    expect(detail.textContent).toContain('s-api')
    const events = (item: DemandDelegation) => goalExecutionRows({ ...record, delegations: [item] }).find(row => row.id === item.operationId)!.events
    const { linkedAt: _linked, ...unlinked } = attempt
    expect(events(unlinked).filter(event => event.route)).toHaveLength(0)
    expect(events({ ...attempt, ownerAgentSessionId: 'worker-api', hostId: 'remote' }).filter(event => event.route)).toHaveLength(0)
    expect(events({ ...attempt, report: { ...attempt.report!, authorAgentSessionId: 'unconfirmed' } })
      .filter(event => event.route).map(event => event.id)).toEqual(['link'])
  })

  it('borrows free space beside a short schedule, then restores its inline title when zoomed', async () => {
    const start = 180_000, end = 200_000
    const record = goal({ plan: plan(nodes), plannedStartAt: start, targetAt: end,
      delegations: [attempt('api', { preparedAt: 0, linkedAt: 45_000 })] })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const schedule = timeline.querySelector<HTMLElement>('[data-goal-time-row="goal-schedule"]')!
    const planned = schedule.querySelector<HTMLElement>('[data-goal-planned-period]')!
    const outside = () => schedule.querySelector<HTMLElement>('.goal-execution-time__short-request')
    expect(outside()?.textContent).toBe(record.title)
    expect(outside()?.style.right).toBe('10%')
    expect(planned.style.left).toBe('90%')
    expect(planned.style.width).toBe('10%')
    const zoom = timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!
    await act(async () => zoom.click())
    await act(async () => zoom.click())
    expect(outside()).toBeNull()
    expect(planned.hasAttribute('data-outside')).toBe(false)
    expect(planned.textContent).toBe(record.title)
    expect(planned.style.width).toBe('10%')
    await act(async () => seed({ ...record, plannedStartAt: end, targetAt: start }))
    expect(schedule.querySelector('[data-goal-planned-period]')).toBeNull()
    const milestones = schedule.querySelectorAll<HTMLElement>('[data-goal-time-event]')
    expect(Array.from(milestones, item => item.dataset.goalTimeEvent)).toEqual(['Target date', 'Planned start'])
  })

  it('projects Goal controls at the new zoom before another resize and restores the reading position without remeasuring', async () => {
    let resize!: (width: number) => void
    const NativeObserver = globalThis.ResizeObserver
    class Observer extends NativeObserver {
      constructor(private readonly report: ResizeObserverCallback) { super(report) }
      override observe(target: Element, options?: ResizeObserverOptions) {
        if (target.matches('.goal-execution-time__axis .goal-execution-time__ticks')) {
          resize = width => this.report([{ target, contentRect: new DOMRect(0, 0, width, 46) } as ResizeObserverEntry], this)
        } else super.observe(target, options)
      }
    }
    vi.stubGlobal('ResizeObserver', Observer)
    try {
      seed(goal({ plan: plan(nodes), targetAt: 200_000,
        delegations: [attempt('api', { preparedAt: 0, linkedAt: 11_000 })] }))
      await dom.render(<GlobalBoardSurface />)
      const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
      const view = timeline.querySelector<HTMLElement>('.goal-execution-time__scroll')!
      const ruler = view.querySelector<HTMLElement>('.goal-execution-time__ticks')!
      const gutter = view.querySelector<HTMLElement>('.goal-execution-time__axis-label')!
      const track = view.querySelector<HTMLElement>('[data-goal-time-row="d-api"]')!
      const controls = () => track.querySelectorAll('.goal-execution-time__point').length
      const zoom = (name: string) => act(async () => timeline.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click())
      // A 236px track has two fixed 16px insets. These events are 11.22px
      // apart at Fit and 24.2px apart at 2×, just beyond the combined hit area.
      ruler.style.marginInlineStart = ruler.style.marginInlineEnd = '16px'
      const width = vi.fn(() => 390)
      Object.defineProperties(view, { clientWidth: { get: width }, scrollWidth: { get: width } })
      Object.defineProperty(gutter, 'offsetWidth', { value: 154 })
      await act(async () => resize(204))
      expect(controls()).toBe(1)
      view.scrollTop = 29
      width.mockClear()
      await zoom('Zoom in timeline')
      expect(controls()).toBe(2)
      expect(view.scrollLeft).toBe(118)
      expect(width.mock.calls.length).toBeLessThanOrEqual(1)
      expect(view.scrollTop).toBe(29)
      await zoom('Zoom in timeline')
      expect(view.scrollLeft).toBe(354)
      await zoom('Zoom out timeline')
      expect(view.scrollLeft).toBe(118)
      view.scrollLeft = 0
      await zoom('Zoom in timeline')
      expect(view.scrollLeft).toBeCloseTo(16 + (118 - 16) / 440 * 912 - 118)
      await zoom('Zoom out timeline')
      expect(view.scrollLeft).toBeCloseTo(0)
      await zoom('Fit timeline to window')
      expect(view.scrollLeft).toBe(0)
      view.scrollLeft = 20
      await zoom('Fit timeline to window')
      expect(view.scrollLeft).toBe(0)
      expect(controls()).toBe(1)
      await act(async () => resize(500))
      expect(controls()).toBe(2)
    } finally {
      vi.stubGlobal('ResizeObserver', NativeObserver)
    }
  })

  it('zooms the time scale, increases tick detail, and fits the same original records again', async () => {
    const preparedAt = 60_000
    seed(goal({ alignment: { ...alignment, confirmedAt: preparedAt }, plan: plan(nodes),
      delegations: [attempt('api', { preparedAt, linkedAt: preparedAt + 180_000 })] }))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector<HTMLElement>('[data-goal-execution-time]')!
    const plot = timeline.querySelector<HTMLElement>('.goal-execution-time__rows')!
    const point = timeline.querySelector('[data-goal-time-row="d-api"] [data-goal-time-event="Original dispatch linked"]')
    const inButton = timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!
    const outButton = timeline.querySelector<HTMLButtonElement>('[aria-label="Zoom out timeline"]')!
    expect(outButton.disabled).toBe(true)
    await act(async () => inButton.click())
    expect(plot.style.getPropertyValue('--goal-time-zoom')).toBe('2')
    await act(async () => inButton.click())
    expect(plot.style.getPropertyValue('--goal-time-zoom')).toBe('4')
    expect(timeline.querySelectorAll('.goal-execution-time__tick').length).toBeGreaterThan(4)
    expect(point?.isConnected).toBe(true)
    await act(async () => timeline.querySelector<HTMLButtonElement>('[aria-label="Fit timeline to window"]')!.click())
    expect(plot.style.getPropertyValue('--goal-time-zoom')).toBe('1')
    expect(outButton.disabled).toBe(true)
  })

  it('opens a window-sized timeline with the same zoom and returns to its original control', async () => {
    const preparedAt = 60_000
    seed(goal({ alignment: { ...alignment, confirmedAt: preparedAt }, plan: plan(nodes),
      delegations: [attempt('api', { preparedAt, linkedAt: preparedAt + 180_000 })] }))
    await dom.render(<GlobalBoardSurface />)
    const open = '[aria-label="Open timeline full screen"]'
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!.click())
    await act(async () => graph()!.querySelector<HTMLButtonElement>(open)!.click())
    const dialog = document.querySelector<HTMLElement>('.goal-timeline-fullscreen')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.goal-execution-time__rows')?.getAttribute('style')).toContain('--goal-time-zoom: 2')
    expect(dialog.querySelector('[data-goal-time-row="d-api"]')).not.toBeNull()
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Exit full screen"]')!.click())
    await vi.waitFor(() => expect(document.activeElement).toBe(graph()!.querySelector(open)))
    expect(document.querySelector('.goal-timeline-fullscreen')).toBeNull()
    expect(graph()!.querySelector('.goal-execution-time__rows')?.getAttribute('style')).toContain('--goal-time-zoom: 2')
  })

  it('retains the open full-screen timeline and zoom when the plan grows into a dense graph', async () => {
    const record = goal({ plan: plan(nodes), targetAt: 260_000 })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[aria-label="Zoom in timeline"]')!.click())
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[aria-label="Open timeline full screen"]')!.click())
    const dialog = document.querySelector('.goal-timeline-fullscreen')!
    expect(dialog.querySelector('.goal-execution-time__rows')?.getAttribute('style')).toContain('--goal-time-zoom: 2')
    await act(async () => seed(owned({ ...record, plan: plan(Array.from({ length: 5 }, (_, i) => node('ticket-' + i))) })))
    expect(document.querySelector('.goal-timeline-fullscreen')).toBe(dialog)
    expect(dialog.querySelector('.goal-execution-time__rows')?.getAttribute('style')).toContain('--goal-time-zoom: 2')
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Exit full screen"]')!.click())
    const toggle = graph()!.querySelector<HTMLButtonElement>('.goal-plan-history')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps the full-screen exit when the same Goal temporarily has no times', async () => {
    const record = goal({ plan: plan(nodes), delegations: [attempt('api', { preparedAt: 60_000, linkedAt: 240_000 })] })
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[aria-label="Open timeline full screen"]')!.click())
    const exit = document.querySelector('.goal-timeline-fullscreen [aria-label="Exit full screen"]')
    expect(document.activeElement).toBe(exit)
    await act(async () => seed(goal({ alignment: { ...alignment, confirmedAt: null } })))
    expect(document.activeElement).toBe(exit)
    const dialog = document.querySelector<HTMLElement>('.goal-timeline-fullscreen')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('No times recorded')
    expect(graph()!.closest('details')?.open).toBe(true)
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Exit full screen"]')!.click())
    await vi.waitFor(() => expect(document.activeElement).toBe(graph()!.querySelector('[data-goal-time-open]')))
    await act(async () => seed(record))
    expect(document.querySelector('.goal-timeline-fullscreen')).toBeNull()
  })

  it('carries an original approval read across full screen and retires a closed read', async () => {
    const run = { runId: 'original-run' }
    const inputKey = { kind: 'prompt' as const, expectedRun: run, agentSessionId: 'original-agent', submissionId: 'original-start' }
    const at = 180_000, operationId = 'original-approval', requestId = 'original-permission'
    const attribution = { kind: 'explicit-goal-selection' as const, goalId: 'goal', dispatchOperationId: 'original-start', inputKey,
      actor: { kind: 'device' as const, id: 'review-console' }, at }
    type Receipt = NonNullable<Awaited<ReturnType<typeof api.sessions.inspectInteraction>>>
    const receipt: Receipt = {
      operationId, agentSessionId: inputKey.agentSessionId, run, goalApproval: attribution, delivery: 'saved', nativeAdoption: 'unknown',
      response: { kind: 'permission', requestId, decision: { outcome: 'selected', optionId: 'allow-once' } },
      expectedRequest: { kind: 'permission', id: requestId, agentSessionId: inputKey.agentSessionId, title: 'Read original result',
        options: [{ id: 'allow-once', kind: 'allow-once', label: 'Allow once' }], evidence: { source: 'acp', run, observedAt: at } }
    }
    const reads: Array<(result: Receipt) => void> = []
    const inspect = vi.spyOn(api.sessions, 'inspectInteraction').mockImplementation(() => new Promise(resolve => reads.push(resolve)))
    seed(goal({
      plannedStartAt: 0, targetAt: 240_000,
      dispatches: [parseDemandDispatch({
        operationId: inputKey.submissionId, stage: 'confirmed', execution: 'finite',
        target: { kind: 'space-member', source: { runtimeId: 'runtime', spaceId: 'space', regionId: 'region',
          admission: { kind: 'creation', operationId: 'creation' } }, execution: { runtimeId: 'runtime', agentSessionId: inputKey.agentSessionId } },
        runId: run.runId, prompt: 'Read the original result.', preparedAt: 60_000, submittedAt: 70_000,
        receipt: { kind: 'core-input', inputKey, outcome: 'admitted', observedAt: 150_000 }
      })],
      approvalObservations: [{ operationId, requestId, attribution, decision: 'approved', delivery: 'unknown', nativeCompleted: false }]
    }))
    await dom.render(<GlobalBoardSurface />)
    const point = '[data-goal-time-event="Linked permission response"]'
    const open = '[aria-label="Open timeline full screen"]', close = '[aria-label="Exit full screen"]'
    const original = '[aria-label="Original permission receipt"]'
    const full = '.goal-timeline-fullscreen'
    const detail = '.goal-execution-time__detail'
    const click = async (selector: string) => { await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click()) }
    await click(point)
    await click(detail + ' > button')
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', hostId: 'local', agentSessionId: inputKey.agentSessionId, run }, operationId)
    const originalDetail = document.querySelector(detail)
    expect(originalDetail).not.toBeNull()
    await click(open)
    expect(document.querySelector(full + ' ' + detail)).toBe(originalDetail)
    expect(document.querySelector<HTMLButtonElement>(full + ' ' + detail + ' > button')?.disabled).toBe(true)
    await act(async () => reads[0]!(receipt))
    expect(document.querySelector(full + ' ' + original)?.textContent).toContain('Response saved')
    await click(close)
    expect(graph()!.querySelector(original)?.textContent).toContain(requestId)
    expect(graph()!.querySelector(detail)).toBe(originalDetail)
    expect(inspect).toHaveBeenCalledTimes(1)

    await click(detail + ' .goal-execution-time__detail-heading button')
    await click(point)
    await click(detail + ' > button')
    await click(detail + ' .goal-execution-time__detail-heading button')
    await click(point)
    await click(detail + ' > button')
    await act(async () => reads[1]!(receipt))
    expect(document.querySelector(original)).toBeNull()
    expect(document.querySelector<HTMLButtonElement>(detail + ' > button')?.disabled).toBe(true)
    await act(async () => reads[2]!(receipt))
    expect(document.querySelector(original)?.textContent).toContain('Response saved')
    inspect.mockRestore()
  })

  it('takes the reader to the original Supervisor rail with keyboard focus and keeps one original discussion action', async () => {
    seed(goal({}))
    await dom.render(<GlobalBoardSurface />)
    const side = dom.container.querySelector<HTMLElement>('[aria-label="Goal team and properties"]')!
    expect(side).not.toBeNull()
    const scroll = vi.fn()
    side.scrollIntoView = scroll
    const detail = dom.container.querySelector<HTMLElement>('.goals-detail')!
    detail.scrollTop = 100
    dom.container.scrollTop = 18
    const team = dom.container.querySelector<HTMLButtonElement>('.goals-detail__team-link')!
    const originalReading = goalOutlineTrigger(detail).getAttribute('aria-label')
    expect(team.hasAttribute('data-goal-supervisor-toggle')).toBe(true)
    await act(async () => team.click())
    expect(scroll).not.toHaveBeenCalled()
    expect(team.getAttribute('aria-pressed')).toBe('true')
    expect(goalOutlineTrigger(detail).getAttribute('aria-label')).toBe('Jump to section: Supervisor')
    expect(detail.scrollTop).toBe(0)
    expect(dom.container.scrollTop).toBe(18)
    expect(document.activeElement).toBe(side)
    await act(async () => team.click())
    await vi.waitFor(() => expect(detail.scrollTop).toBe(100))
    expect(team.getAttribute('aria-pressed')).toBe('false')
    expect(goalOutlineTrigger(detail).getAttribute('aria-label')).toBe(originalReading)
    expect(dom.container.querySelectorAll('[aria-label="Open discussion for Ship the plan"]')).toHaveLength(1)
    expect(dom.container.querySelector('[aria-label="Open discussion for Ship the plan"]')?.closest('.goals-detail__overview-heading')).not.toBeNull()
    expect(graph()!.textContent).not.toContain('Open goal discussion')
  })

  it('places each node in its dependency column and shows the derived state', async () => {
    seed(goal({ plan: plan(nodes), delegations: [reported('api')] }))
    await dom.render(<GlobalBoardSurface />)
    const columns = [...graph()!.querySelectorAll<HTMLElement>('[data-goal-plan-column]')]
      .map(column => [...column.querySelectorAll<HTMLElement>('[data-goal-plan-node]')].map(item => `${item.dataset.goalPlanNode}:${item.dataset.goalPlanState}`))
    expect(columns).toEqual([['api:review', 'docs:ready'], ['ui:waiting'], ['release:waiting']])
    expect(dom.container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('0 of 4 Tickets passed')
    expect(graph()!.querySelector('[data-goal-plan-node="ui"] .goal-plan-node__state')!.textContent).toBe('Waiting')
    expect(graph()!.querySelector('[data-goal-plan-node="ui"] .goal-plan-node__depends')!.textContent).toBe('Depends on · Node api')
    expect(graph()!.querySelector('[aria-label="Execution graph"]')?.getAttribute('tabindex')).toBe('0')
    const delivery = graph()!.querySelector('[data-goal-delivery="d-api"]')!
    expect(delivery, 'The first Plan paint shows the original current delivery').not.toBeNull()
    const index = graph()!.querySelector<HTMLElement>('.goal-plan__assignments')!
    const indexToggle = graph()!.querySelector<HTMLButtonElement>('.goal-plan__assignment-toggle')!
    expect(indexToggle.closest('.goal-plan__tools')).not.toBeNull()
    expect(index.hidden).toBe(true)
    await act(async () => indexToggle.click())
    expect(index.hidden).toBe(false)
    expect(index.nextElementSibling).toBe(delivery.closest('.goal-plan__workbench'))
    expect(index.querySelector('[aria-current] strong')?.textContent).toBe('Node api')
    expect(graph()!.querySelector('[data-goal-time-row="d-api"][data-selected]')).not.toBeNull()
    expect(document.activeElement).not.toBe(graph()!.querySelector('.goal-plan__reading h3'))
    expect(delivery.querySelector<HTMLDetailsElement>('.goal-delivery__form')?.open).toBe(false)
    const view = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'View delivery')!
    await act(async () => view.click())
    expect(document.activeElement).toBe(graph()!.querySelector('.goal-plan__reading h3'))
    expect(graph()!.querySelector('[data-goal-delivery="d-api"]')).toBe(delivery)
    expect(delivery.querySelector<HTMLDetailsElement>('.goal-delivery__form')?.open).toBe(true)
  })

  it('opens the chosen original report and review when multiple deliveries await a decision', async () => {
    seed(goal({ plan: plan([node('api'), node('ui', [], { criterionIds: ['ui'] })]), delegations: [reported('api'), reported('ui')] }))
    await dom.render(<GlobalBoardSurface />)
    const trigger = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Choose delivery')!
    expect(graph()!.querySelector('[data-goal-delivery]')).toBeNull()
    const menu = await openGoalMenu(trigger)
    const choices = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(choices.map(choice => choice.textContent)).toEqual(['Node api', 'Node ui'])
    await act(async () => choices[1]!.click())
    await vi.waitFor(() => expect(menu.isConnected).toBe(false))
    const reading = graph()!.querySelector('.goal-plan__reading')!
    const exact = reading.querySelector('[data-goal-delivery="d-ui"]')!
    expect(exact.querySelector('[data-goal-delivery-report="r-ui"]')?.textContent).toContain('Delivered ui')
    expect(exact.querySelector<HTMLDetailsElement>('.goal-delivery__form')?.open).toBe(true)
    expect(document.activeElement).toBe(reading.querySelector('h3'))
    await act(async () => reading.querySelector<HTMLButtonElement>('.goal-plan__reading-header button')!.click())
    expect(document.activeElement).toBe(trigger)
    expect(graph()!.querySelectorAll('[data-goal-plan-node]')).toHaveLength(2)
  })

  it('keeps the report readable and opens all original evidence at the delivery shortcut', async () => {
    const original = reported('api')
    original.report!.grounding.checks[0]!.evidence = ['results/first.log', 'results/second.log']
    seed(goal({ plan: plan(nodes), delegations: [original] }))
    await dom.render(<GlobalBoardSurface />)
    const report = graph()!.querySelector('[data-goal-delivery-report="r-api"]')!
    expect(report.querySelector('.goal-delivery__summary')?.textContent).toBe('Delivered api')
    const evidence = report.querySelector<HTMLDetailsElement>('.goal-delivery__evidence')!
    expect(evidence.open).toBe(false)
    expect(evidence.querySelector('summary')?.textContent).toContain('2 evidence references')
    const view = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'View delivery')!
    await act(async () => view.click())
    expect(evidence.open, 'The delivery shortcut must expose evidence from the exact original attempt.').toBe(true)
    const write = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    try {
      await act(async () => evidence.querySelector<HTMLButtonElement>('[aria-label="Copy evidence location results/second.log"]')!.click())
      expect(write).toHaveBeenCalledWith('results/second.log')
    } finally { write.mockRestore() }
  })

  it('highlights exactly one next step: requested changes first, then the first ready node', async () => {
    seed(goal({ plan: plan(nodes, [pass('api')]), delegations: [reported('api')] }))
    await dom.render(<GlobalBoardSurface />)
    const highlighted = () => [...graph()!.querySelectorAll<HTMLElement>('.goal-plan-node--next')].map(item => item.dataset.goalPlanNode)
    // docs and ui are both ready; docs comes first in plan order.
    expect(highlighted()).toEqual(['docs'])
    expect(dom.container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('1 of 4 Tickets passed')
    // ui is reworked after review; docs is still ready and earlier in order, yet the rework wins.
    const changes = { ...pass('ui'), verdict: 'changes' as const, note: 'The graph misses cancelled nodes' }
    await act(async () => useAppStore.setState(state => ({ demands: { goal: owned({ ...state.demands.goal!, delegations: [reported('api'), reported('ui')], plan: plan(nodes, [pass('api'), changes]) }) } })))
    expect(graph()!.querySelector<HTMLElement>('[data-goal-plan-node="docs"]')!.dataset.goalPlanState).toBe('ready')
    expect(graph()!.querySelector<HTMLElement>('[data-goal-plan-node="ui"]')!.dataset.goalPlanState).toBe('changes')
    expect(highlighted()).toEqual(['ui'])
  })

  it('keeps an automatic report below the graph, then moves its mounted reader to the selected narrow card', async () => {
    seed(goal({ plan: plan(nodes), delegations: [reported('api')] }))
    await dom.render(<GlobalBoardSurface />)
    const canvas = graph()!.querySelector<HTMLElement>('.goal-plan__canvas')!
    const task = canvas.querySelector<HTMLButtonElement>('[data-goal-plan-node="api"] .goal-plan-node__head')!
    const reader = graph()!.querySelector<HTMLElement>('.goal-plan__reading')!
    const form = reader.querySelector<HTMLDetailsElement>('.goal-delivery__form')!
    const timeline = graph()!.querySelector('[aria-label="Execution timeline"]')!
    expect(task.getAttribute('aria-label')).toBe('Node api')
    expect(document.getElementById(task.getAttribute('aria-describedby')!)).toBe(task.querySelector('.goal-plan-node__metadata'))
    expect(reader.closest('.goal-plan__reader-dock')).not.toBeNull()
    expect(reader.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    form.open = true
    canvas.style.setProperty('--goal-plan-inline-reading', '1')
    await act(async () => task.querySelector<HTMLElement>('.goal-plan-node__who')!.click())
    const slot = task.closest('li')!.nextElementSibling!
    expect(slot.getAttribute('data-goal-reader-for')).toBe('api')
    expect(slot.querySelector('.goal-plan__reading')).toBe(reader)
    expect(form.open).toBe(true)
    expect(graph()!.querySelectorAll('.goal-plan__reading')).toHaveLength(1)
    expect(document.activeElement).toBe(reader.querySelector('h3'))
    const back = [...reader.querySelectorAll('button')].find(button => button.textContent === 'Back to node')!
    await act(async () => back.click())
    expect(document.activeElement).toBe(task)
    expect(graph()!.querySelector('.goal-plan-node__reader-slot')).toBeNull()
  })

  it('opens a node in place with its check, thread, report and review evidence', async () => {
    seed(goal({ plan: plan(nodes, [pass('api')]), delegations: [reported('api')] }))
    await dom.render(<GlobalBoardSurface />)
    const head = graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-node="api"] .goal-plan-node__head')!
    expect(head.getAttribute('aria-expanded')).toBe('false')
    await act(async () => head.click())
    const detail = graph()!.querySelector<HTMLElement>('[data-goal-plan-detail="api"]')!
    expect(detail.textContent).toContain('Deliver api')
    expect(detail.textContent).toContain('pnpm test api')
    expect(detail.textContent).toContain('thread-api')
    expect(detail.textContent).toContain('Delivered api')
    expect(detail.textContent).toContain('Passed by reviewer')
    expect(detail.textContent).toContain('12 passed')
    expect(detail.textContent).toContain('ci:1')
    await act(async () => head.click())
    expect(graph()!.querySelector('[data-goal-plan-detail="api"]')).toBeNull()
  })

  it('names an unknown delivery honestly and keeps cancelled nodes out of progress', async () => {
    const { linkedAt: _linked, ...prepared } = attempt('docs')
    seed(goal({ plan: plan([node('api'), node('docs'), node('gone', [], { cancelled: true })]), delegations: [prepared as DemandDelegation] }))
    await dom.render(<GlobalBoardSurface />)
    expect(graph()!.querySelector<HTMLElement>('[data-goal-plan-node="docs"]')!.textContent).toContain('Delivery unconfirmed')
    expect(dom.container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('0 of 2 Tickets passed')
    expect(graph()!.querySelector<HTMLElement>('[data-goal-plan-node="gone"]')!.dataset.goalPlanState).toBe('cancelled')
  })

  it('names every reconciliation reason, and a cancelled node reads as cancelled even when its criteria changed', async () => {
    const { linkedAt: _linked, ...prepared } = attempt('api', { capturedCriteria: [{ id: 'api', text: 'An earlier API' }] })
    seed(goal({ plan: plan([node('api'), node('empty', [], { criterionIds: [] }), node('gone', [], { criterionIds: ['removed'], cancelled: true })]), delegations: [prepared as DemandDelegation] }))
    await dom.render(<GlobalBoardSurface />)
    const state = (id: string) => {
      const label = graph()!.querySelector<HTMLElement>(`[data-goal-plan-node="${id}"] .goal-plan-node__state`)!
      return [label.textContent, label.dataset.goalPlanUnknown]
    }
    const detail = async (id: string) => {
      await act(async () => graph()!.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${id}"] .goal-plan-node__head`)!.click())
      return graph()!.querySelector<HTMLElement>(`[data-goal-plan-detail="${id}"]`)!.textContent
    }
    expect([state('api'), state('empty'), state('gone')]).toEqual([['Criteria need review · Delivery unconfirmed', 'criteria dispatch-link'], ['Criteria need review', 'criteria'], ['Cancelled', undefined]])
    const api = await detail('api')
    expect(api).toContain('Changed or unavailable in the current goal: api')
    expect(api).toContain('The original delegation link is unconfirmed. Read its receipt before acting; it is never resent automatically.')
    expect(await detail('empty')).toContain('Covers no success criterion of the current goal. Revise the plan to name what this node delivers.')
    expect(await detail('gone')).not.toContain('Criteria')
  })

  it('shows the owner derivation as returned, even where this reader would derive another state', async () => {
    const record = goal({ plan: plan(nodes), delegations: [reported('api')] }), planState = record.planState!
    seed({ ...record, planState: { ...planState, done: 1, nodes: planState.nodes.map(item => item.id === 'api' ? { ...item, state: 'done' as const } : item) } })
    await dom.render(<GlobalBoardSurface />)
    expect(graph()!.querySelector<HTMLElement>('[data-goal-plan-node="api"]')!.dataset.goalPlanState).toBe('done')
    expect(graph()!.querySelector('[data-goal-plan-node="api"] .goal-plan-node__state')!.textContent).toBe('Done')
    expect(dom.container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('1 of 4 Tickets passed')
  })

  it('reads every node state as unavailable when the owner returned no derivation, and never guesses one', async () => {
    const { planState: _absent, ...older } = goal({ plan: plan(nodes, [pass('api')]), delegations: [reported('api')] })
    useAppStore.setState({ demands: { goal: older }, selectedDemandId: 'goal', mainSurface: 'board' })
    await dom.render(<GlobalBoardSurface />)
    const states = [...graph()!.querySelectorAll<HTMLElement>('[data-goal-plan-node]')].map(item =>
      [item.dataset.goalPlanNode, item.dataset.goalPlanState, item.querySelector('.goal-plan-node__state')!.textContent])
    expect(states).toEqual(['api', 'docs', 'ui', 'release'].map(id => [id, 'unavailable', 'State unavailable']))
    expect(graph()!.querySelectorAll('[data-goal-plan-column]')).toHaveLength(1)
    expect(graph()!.querySelector('.goal-plan-node--next')).toBeNull()
    expect(graph()!.querySelector('[data-goal-plan-progress]')!.textContent).toBe('Revision 2')
    expect(graph()!.querySelector('.goal-plan__progress')).toBeNull()
    expect(graph()!.classList.contains('goal-plan--unavailable')).toBe(true)
    expect(graph()!.querySelector('[data-goal-plan-node="release"] .goal-plan-node__depends')!.textContent).toBe('Depends on · Node ui, Node docs')
    const note = graph()!.querySelector('[data-goal-plan-states-unavailable]')!.textContent
    expect(note).toContain('The plan itself is unchanged')
    expect(note).toContain('Read this Goal again; update that Host')
    await act(async () => useAppStore.setState({ selectedDemandId: null }))
    expect(dom.container.querySelector('[data-demand-id="goal"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-demand-id="goal"] [data-goal-plan-ring]')).toBeNull()
  })

  it('identifies the original unsplit Goal assignee and keeps direct execution unconfirmed', async () => {
    const record = goal({ assigneeSessionIds: ['original-member'] })
    seed(record)
    useAppStore.setState({ sessions: [composerSession('original-member')], agentNames: { 'original-member': 'Integration owner' } })
    await dom.render(<GlobalBoardSurface />)
    const card = graph()!.querySelector('[data-goal-plan-origin]')!
    expect(card.querySelector('.goal-plan-node__who')?.textContent).toContain('Integration owner')
    await act(async () => card.querySelector<HTMLButtonElement>('button')!.click())
    expect(graph()!.querySelector('[data-goal-plan-detail]')?.textContent).toContain('Executor unconfirmed')
    expect(graph()!.querySelector('[aria-label="Node assignment"]')).toBeNull()
  })

  it.each([{ ...alignment, confirmedAt: null }, undefined])('reads the whole Goal in the ordinary graph and assignments (alignment %s)', async (alignment) => {
    const record = goal({ description: '# The original outcome\n\nKeep the same goal and original words.' })
    if (alignment) record.alignment = alignment
    else delete record.alignment
    seed(record)
    await dom.render(<GlobalBoardSurface />)
    expect(dom.container.querySelector('.goals-detail')).not.toBeNull()
    expect(graph()).not.toBeNull()
    expect(graph()!.querySelectorAll('[data-goal-plan-node]')).toHaveLength(1)
    const path = [...graph()!.querySelectorAll('.goal-plan__columns > li')].map(item => item.getAttribute('data-goal-plan-boundary') ?? 'work')
    expect(path, 'The original single work node keeps both workflow boundaries').toEqual(['start', 'work', 'finish'])
    expect(graph()!.querySelector('[data-goal-finish-state="Pending"]')).not.toBeNull()
    const timeline = graph()!.querySelector('[aria-label="Execution timeline"]')!
    expect(timeline, 'The original Goal keeps its timeline even without any time facts').not.toBeNull()
    expect(timeline.textContent).toContain('No times recorded')
    expect(timeline.getAttribute('data-goal-time-row')).toBe('node:goal')
    expect(timeline.querySelector('.goal-execution-time__axis, .goal-execution-time__track')).toBeNull()
    expect(timeline.querySelector('time, [data-goal-observed-activity], [data-goal-planned-period]')).toBeNull()
    expect(dom.container.querySelector('.goals-detail__main')!.firstElementChild?.contains(graph())).toBe(true)
    const origin = graph()!.querySelector('[data-goal-plan-origin="goal"]')!
    expect(origin).not.toBeNull()
    expect(origin.closest('[aria-label="Execution graph"]')).not.toBeNull()
    expect(graph()!.querySelector('.goal-plan__assignment-toggle')).toBeNull()
    expect(graph()!.querySelector('[data-goal-plan-edge]')).toBeNull()
    expect(graph()!.querySelector('[data-goal-plan-progress]')).toBeNull()
    expect(graph()!.querySelector('h2')!.textContent).toContain('Execution plan')
    expect(graph()!.querySelector('[data-goal-plan-request]')).toBeNull()
    expect(dom.container.querySelector('[data-goal-supervisor-rail] [data-goal-plan-request]')).not.toBeNull()
    const openPlanning = [...graph()!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Plan with Supervisor')!
    await act(async () => { openPlanning.click(); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(document.activeElement).toBe(dom.container.querySelector('[aria-label="Planning with Supervisor"]'))
    const open = origin.querySelector<HTMLButtonElement>('button')!
    expect(open.getAttribute('aria-label')).toBe(record.title)
    expect(open.querySelector('.goal-plan-node__who')).not.toBeNull()
    await act(async () => open.click())
    const reading = graph()!.querySelector('[data-goal-plan-detail="goal"]')!
    expect(reading.textContent).toContain(alignment ? alignment.summary : 'Keep the same goal and original words.')
    expect(reading.querySelectorAll('li')).toHaveLength(alignment?.criteria.length ?? 0)
    expect(reading.querySelector('[aria-label="Independent node review"]')).toBeNull()
    expect(useAppStore.getState().demands.goal).not.toHaveProperty('plan')
    const back = [...graph()!.querySelectorAll('button')].find(button => button.textContent === 'Back to node')!
    await act(async () => back.click())
    expect(document.activeElement).toBe(open)
  })

  it('draws only original plan dates and derives Finish from the Goal close and acceptance', async () => {
    const report = { submissionId: 'original-report', alignmentRevision: 1, summary: 'Original checks', acceptedAt: 12,
      checks: [{ criterionId: 'api', outcome: 'gap' as const, note: 'A retained gap', evidence: ['checks/api.log'] }] }
    seed(goal({ status: 'done', plannedStartAt: 100, targetAt: 200, grounding: report }))
    await dom.render(<GlobalBoardSurface />)
    expect(graph()!.querySelector('[data-goal-finish-state="Closed with gaps"]')).not.toBeNull()
    const planned = graph()!.querySelector<HTMLElement>('[data-goal-planned-period]')!
    expect(planned.textContent).toBe(goal({}).title)
    expect(planned.title).toContain('Planned · 100ms')
    expect(planned.getAttribute('aria-label')).toBe(planned.title)
    expect(graph()!.querySelector('[data-goal-observed-activity]')).toBeNull()
    await act(async () => seed(goal({ status: 'done', targetAt: 200, grounding: { ...report, acceptedAt: null } })))
    expect(graph()!.querySelector('[data-goal-finish-state="Unverified"]')).not.toBeNull()
    expect(graph()!.querySelector('[data-goal-planned-period]')).toBeNull()
    expect(graph()!.querySelector('[data-goal-time-event="Target date"]')).not.toBeNull()
  })

  it('uses the same canvas when the owner saves a split and keeps an old Done Goal unverified', async () => {
    const original = goal({ status: 'done' })
    seed(original)
    await dom.render(<GlobalBoardSurface />)
    const canvas = graph()!.querySelector('[aria-label="Execution graph"]')!
    expect(dom.container.querySelector('[data-goal-detail-stage]')?.textContent).toBe('Marked done · No verification report')
    expect(canvas.querySelector('[data-goal-plan-boundary="finish"]')?.textContent).toContain('Unverified')
    const root = canvas.querySelector<HTMLButtonElement>('[data-goal-plan-origin] button')!
    await act(async () => root.click())
    expect(graph()!.querySelector('[data-goal-plan-detail="goal"]')).not.toBeNull()
    await act(async () => seed(owned({ ...original, plan: plan([node('goal'), node('followup', ['goal'])]) })))
    expect(graph()!.querySelector('[aria-label="Execution graph"]')).toBe(canvas)
    const disclosure = graph()!.closest<HTMLDetailsElement>('.goal-plan-disclosure')!
    expect(disclosure.open).toBe(true)
    expect(disclosure.querySelector('summary')?.hidden).toBe(true)
    expect(canvas.querySelector('[data-goal-plan-origin]')).toBeNull()
    expect(canvas.querySelectorAll('[data-goal-plan-node]')).toHaveLength(2)
    expect(canvas.querySelector('[data-goal-plan-depends="goal"]')).not.toBeNull()
    expect(graph()!.querySelector('[data-goal-plan-detail="goal"]')).toBeNull()
  })

  it('reads the actual report and its criteria before planning another execution', async () => {
    seed(goal({ grounding: { alignmentRevision: alignment.revision, submissionId: 'current-report', acceptedAt: null,
      summary: 'Review the original result.', checks: criteria.map(criterion => ({ criterionId: criterion.id, outcome: 'met', evidence: ['verification.log:1'], note: '' })) } }))
    await dom.render(<GlobalBoardSurface />)
    const finish = dom.container.querySelector('[data-goal-finish]')!
    const firstCheck = dom.container.querySelector('[data-goal-outcome]')!
    expect(finish).not.toBeNull()
    expect(Boolean(firstCheck.compareDocumentPosition(finish) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(finish.compareDocumentPosition(graph()!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(graph()!.querySelector('[aria-label="Execution graph"] [data-goal-plan-origin="goal"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-goal-work-area]')!.textContent).not.toContain('Ready when you are')
  })

  it('places the original unconfirmed acknowledgement read before the retained proposal and graph', async () => {
    const demand = goal({ alignment: { ...alignment, confirmedAt: null } })
    seed(demand)
    await dom.render(<GoalDetail demand={{ ...demand, sessions: [], workspacePath: null }} onClose={vi.fn()} onOpenMote={vi.fn()} onGrill={vi.fn()} onGrounding={vi.fn()} onPlan={vi.fn()}
      acknowledgementFeedback={{ pending: false, failure: { attempt: { kind: 'confirm', revision: alignment.revision }, message: 'Original receipt unconfirmed' }, reloadError: null }}
      onAcknowledgementFeedbackChange={vi.fn()} moteError={null} onRetryMote={vi.fn()} />)
    const recovery = dom.container.querySelector('[data-goal-acknowledgement-failure]')!
    expect(Boolean(recovery.compareDocumentPosition(dom.container.querySelector('[data-goal-summary]')!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(recovery.compareDocumentPosition(graph()!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect([...dom.container.querySelectorAll('.primary-button')].map(button => button.textContent?.trim())).toEqual(['Reload current proposal'])
  })
})

describe('plan graph projection helpers', () => {
  it('keeps the exact activity span, prioritizes the request and exposes duration on inspection', async () => {
    const delegation = attempt('api', { preparedAt: 1_000, linkedAt: 2_000, requestText: 'Retain\n  the submitted task',
      text: 'Retain the submitted task with extra owner context' })
    const row = { execution: { kind: 'delegation' as const, operationId: delegation.operationId, hostId: 'local',
      agentSessionId: delegation.workerAgentSessionId, runId: delegation.workerRunId }, binding: 'confirmed' as const, phase: 'executing' as const,
      reason: 'Observed original work', alert: null, nextOwner: { kind: 'worker' as const, agentSessionId: delegation.workerAgentSessionId, action: 'Continue work' },
      basis: { stateEnteredAt: 3_000, activityRevision: null, inputSubmissionId: null }, stateSince: 3_000,
      observation: { process: 'running' as const, semantic: 'active' as const, source: 'native-hook' as const, readiness: 'ready' as const, observedAt: 6_000, stale: false } }
    const responsibility = { scope: 'goal', observedAt: 7_000, supervisor: { agentSessionId: null, state: 'missing' as const, reason: 'No Supervisor' }, executions: [row] }
    const demand = { id: 'goal', plan: plan(nodes), delegations: [delegation, reported('ui'), attempt('docs')], responsibility,
      plannedStartAt: 0, targetAt: 10_000 }
    seed(goal(demand))
    await dom.render(<GlobalBoardSurface />)
    const timeline = graph()!.querySelector('[aria-label="Execution timeline"]')!
    const original = timeline.querySelector('[data-goal-time-row="d-api"]')!
    const bar = original.querySelector<HTMLElement>('[data-goal-observed-activity]')!
    expect(timeline.querySelectorAll('[data-goal-observed-activity]')).toHaveLength(1)
    expect(bar.style.left).toBe('30%')
    expect(bar.style.width).toBe('30%')
    expect(bar.textContent).toBe('Retain the submitted task')
    expect(bar.title).toContain('Observed activity · 3.0s')
    expect(bar.getAttribute('aria-label')).toBe(bar.title)
    expect(bar.querySelector('.goal-execution-time__clip-copy')?.textContent).toBe('Retain the submitted task')
    expect(bar.title).toContain('Retain the submitted task')
    expect(bar.title).not.toContain('extra owner context')
    expect(original.querySelector('.goal-execution-time__activity-focus')?.textContent).toBe('3.0s observed')
    expect(original.querySelector('.goal-execution-time__task')?.getAttribute('title')).toContain(bar.title)
    expect(original.querySelector('[data-goal-time-open]')?.getAttribute('aria-label')).toContain('Observed activity · 3.0s')
    const planned = timeline.querySelector('[data-goal-planned-period]')!
    expect(planned.textContent).toBe(goal(demand).title)
    expect(planned.getAttribute('aria-label')).toContain('Planned · 10.0s')
    expect(planned.querySelector('.goal-execution-time__clip-copy')?.textContent).toBe(goal(demand).title)
    for (const clip of [bar, planned]) {
      expect(clip.getAttribute('data-timeline-clip')).toBe('text')
      expect(clip.querySelector('svg, img, [role="img"]')).toBeNull()
    }
    expect(goalExecutionRows({ ...demand, delegations: [attempt('api', { preparedAt: 1_000, linkedAt: 2_000 })] })[0]?.active?.request).toBe('task')
    const missing = { ...delegation, requestText: '  ', text: '\n' }
    expect(goalExecutionRows({ ...demand, delegations: [missing] })[0]?.active?.request).toBe('Node api')
    expect(timeline.querySelector('[data-goal-time-row="d-ui"] [data-goal-time-event="Report recorded"]')).not.toBeNull()
    const group = timeline.querySelector<HTMLButtonElement>('[data-goal-time-row="d-docs"] [data-goal-time-group]')!
    const menu = await openGoalMenu(group)
    expect(menu.querySelector('[data-goal-time-event="Original dispatch linked"]')).not.toBeNull()
    await pressGoalMenuKey(menu, 'Escape')
    const { planNodeId: _node, ...unassigned } = delegation
    await act(async () => seed(goal({ ...demand, delegations: [unassigned] })))
    const plain = timeline.querySelector<HTMLElement>('[data-goal-time-row="d-api"]')!
    expect(plain.querySelector('[data-goal-time-open]')).toBeNull()
    expect(plain.querySelector('.goal-execution-time__short-request')?.textContent).toBe('Retain the submitted task')
    expect(goalExecutionRows({ ...demand, delegations: [{ ...reported('api'), preparedAt: 1_000, linkedAt: 2_000 }] })[0]?.active).toBeUndefined()
    for (const incorrect of [
      { ...row, execution: { ...row.execution, runId: 'another-run' } },
      { ...row, execution: { ...row.execution, hostId: 'another-host' } },
      { ...row, execution: { ...row.execution, agentSessionId: 'another-session' } },
      { ...row, observation: { ...row.observation, stale: true } }
    ]) {
      expect(goalExecutionRows({ ...demand, responsibility: { ...responsibility, executions: [incorrect] } })[0]?.active).toBeUndefined()
    }
  })

  it('derive columns and the highlight from the owner derivation only', () => {
    const projection = goalPlanProjection(goal({ plan: plan(nodes) }))!
    expect(goalPlanColumns(projection).map(column => column.map(item => item.node.id))).toEqual([['api', 'docs'], ['ui'], ['release']])
    expect(goalPlanHighlight(projection)).toBe('api')
  })
})

describe('plan graph navigation and list progress', () => {
  it('keeps dependencies in each dependent card when completed prerequisites make it ready', async () => {
    seed(goal({ plan: plan(nodes, [pass('api')]), delegations: [reported('api')] }))
    await dom.render(<GlobalBoardSurface />)
    expect(graph()!.querySelector('[data-goal-plan-node="ui"]')!.getAttribute('data-goal-plan-state')).toBe('ready')
    expect(graph()!.querySelector('[data-goal-plan-node="ui"] .goal-plan-node__depends')!.textContent).toBe('Depends on · Node api')
    expect(graph()!.querySelector('[data-goal-plan-node="release"] .goal-plan-node__depends')!.textContent).toBe('Depends on · Node ui, Node docs')
    // Each name is its own wrapping unit, so a line never splits a dependency's name.
    expect([...graph()!.querySelectorAll('[data-goal-plan-node="release"] .goal-plan-dependency')].map(name => name.textContent)).toEqual(['Node ui', 'Node docs'])
  })
  it('names the exact configured remote Host while retaining its machine route in the title', async () => {
    const prior = useAppStore.getState(), original = prior.sessions.find(session => session.kind === 'agent')!
    if (original.kind !== 'agent' || !prior.config) throw new Error('An actual preview configuration and Agent snapshot are required')
    const { toolExecution: _tools, ...source } = original
    try {
      seed(goal({ plan: plan(nodes), delegations: [{ ...reported('api'), hostId: 'owner-host', workerHostId: 'worker-host' }] }))
      useAppStore.setState({ config: { ...prior.config, hosts: [...prior.config.hosts, { id: 'worker-host', kind: 'ssh', label: 'Recovery worker', hostname: 'worker.invalid' }] },
        sessions: [{ ...source, id: 'remote-worker', hostId: 'worker-host', control: { ...source.control, hostId: 'worker-host', agentSessionId: 'worker-api' } }] })
      await dom.render(<GlobalBoardSurface />)
      const who = graph()!.querySelector('[data-goal-plan-detail="api"] .goal-delivery__byline .goal-plan-node__who')!
      expect(who.textContent).toContain('Remote · Recovery worker')
      expect(who.getAttribute('title')).toContain('worker-host')
    } finally { await act(async () => useAppStore.setState({ config: prior.config, sessions: prior.sessions })) }
  })
  it('reads the exact original thread on demand and preserves it when a later read fails', async () => {
    const original = attempt('api')
    const envelope = { messageId: original.sourceMessageId, threadId: original.threadId, senderSessionId: original.ownerAgentSessionId,
      recipientSessionId: original.workerAgentSessionId, senderRunId: original.ownerRunId, recipientRunId: original.workerRunId,
      body: 'Original plan assignment', operationId: original.operationId, replyTo: null }
    const record = { hostId: original.hostId, dispatch: { sourceMessageId: original.sourceMessageId, threadId: original.threadId,
      ownerAgentSessionId: original.ownerAgentSessionId, workerAgentSessionId: original.workerAgentSessionId },
      source: { envelope, delivery: { state: 'delivered' } }, replies: [], identityDiagnostics: [] } as unknown as Awaited<ReturnType<typeof api.sessions.dispatch>>
    const read = vi.spyOn(api.sessions, 'dispatch').mockResolvedValue(record)
    try {
      seed(goal({ plan: plan(nodes), delegations: [original] }))
      await dom.render(<GlobalBoardSurface />)
      await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-node="api"] .goal-plan-node__head')!.click())
      expect(read).not.toHaveBeenCalled()
      const button = graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-thread="s-api"]')!
      await act(async () => button.click())
      expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: 'mote' }, 's-api')
      expect(graph()!.querySelector('[aria-label="Original plan thread"] [data-message-id="s-api"]')).not.toBeNull()
      await act(async () => button.click())
      read.mockRejectedValueOnce(new Error('Original journal temporarily unavailable.'))
      await act(async () => button.click())
      expect(graph()!.querySelector('[aria-label="Original plan thread"]')!.textContent).toContain('Original journal temporarily unavailable.')
      expect(graph()!.querySelector('[data-message-id="s-api"]')).not.toBeNull()
      read.mockResolvedValueOnce({ ...record, source: { ...record.source, envelope: { ...record.source.envelope, threadId: 'different-thread' } } })
      await act(async () => [...graph()!.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Read again')!.click())
      expect(graph()!.querySelector('[aria-label="Original plan thread"]')!.textContent).toContain('did not match this plan attempt')
      expect(graph()!.querySelector('[data-message-id="s-api"]')).not.toBeNull()
    } finally { read.mockRestore() }
  })

  it('opens the exact executor and owner Agents of a node attempt, and names a failed open in place', async () => {
    seed(goal({ plan: plan(nodes), delegations: [{ ...reported('api'), hostId: 'owner-host', workerHostId: 'remote-host' }] }))
    await dom.render(<GlobalBoardSurface />)
    const open = vi.spyOn(useAppStore.getState(), 'executeControl').mockResolvedValue({ operation: 'focus', navigation: { state: 'applied' }, issues: [] } as never)
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-node="api"] .goal-plan-node__head')!.click())
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-open="executor"]')!.click())
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-open="owner"]')!.click())
    expect(open.mock.calls.map(call => call[0])).toEqual([
      expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'remote-host', agentSessionId: 'worker-api' }, inputPolicy: 'preserve' }),
      expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'owner-host', agentSessionId: 'mote' }, inputPolicy: 'preserve' })
    ])
    open.mockRejectedValueOnce(new Error('The original Agent is not open on this Mac.'))
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-open="executor"]')!.click())
    expect(graph()!.querySelector('[role="status"]')!.textContent).toBe('The original Agent is not open on this Mac.')
    // A node without an attempt offers no Agent to open.
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-node="docs"] .goal-plan-node__head')!.click())
    expect(graph()!.querySelector('[data-goal-plan-detail="docs"] [data-goal-plan-open]')).toBeNull()
    open.mockRestore()
  })

  it('reads the exact Host names in coordination and keeps the assignment index compact', async () => {
    const original = useAppStore.getState().sessions.find(session => session.kind === 'agent')!
    if (original.kind !== 'agent') throw new Error('An actual preview Agent snapshot is required')
    const review = { ...pass('api'), reviewer: { kind: 'agent' as const, id: 'worker-api', hostId: 'unobserved-host' } }
    seed(goal({ plan: plan(nodes, [review]), delegations: [{ ...reported('api'), hostId: 'owner-host', workerHostId: 'worker-host' }] }))
    useAppStore.setState({ sessions: [
      { ...original, id: 'local-presentation', hostId: 'worker-host', control: { ...original.control, hostId: 'worker-host', agentSessionId: 'worker-api' },
        workPlacement: { agentHostId: 'worker-host', resourceHostId: 'tool-host' },
        toolExecution: { bindingId: 'remote-tools', resourceHostId: 'tool-host', resourceRuntimeId: 'original-tool-runtime', workspacePath: '/project/work' } },
      { ...original, id: 'other-presentation', hostId: 'another-host', control: { ...original.control, hostId: 'another-host', agentSessionId: 'worker-api' } }
    ], agentNames: { 'local-presentation': 'Exact execution lead', 'other-presentation': 'Another Agent' } })
    await dom.render(<GlobalBoardSurface />)
    await act(async () => graph()!.querySelector<HTMLButtonElement>('[data-goal-plan-node="api"] .goal-plan-node__head')!.click())
    const who = graph()!.querySelector('[data-goal-plan-detail="api"] .goal-delivery__byline .goal-plan-node__who')!
    expect(who.textContent).toContain('Exact execution lead')
    expect(who.textContent).toContain('Tools · tool-host')
    expect(who.textContent).not.toContain('Another Agent')
    expect(who.getAttribute('title')).toContain('/project/work')
    await act(async () => graph()!.querySelector<HTMLButtonElement>('.goal-plan__assignment-toggle')!.click())
    const assignment = graph()!.querySelector('[aria-label="Task assignments"] button')!
    expect(assignment.textContent).toContain('Exact execution lead')
    expect(assignment.textContent).not.toContain('Tools')
    const author = (event: string) => dom.container.querySelector(`[data-goal-coordination="${event}"] .goal-supervisor-rail__author`)
    expect(author('report:d-api')?.textContent).toBe('Exact execution lead')
    const timelineOwner = () => graph()!.querySelector('[data-goal-time-row="d-api"] .goal-execution-time__assignee')!
    expect(timelineOwner().textContent).toBe('Exact execution lead')
    await act(async () => useAppStore.setState({ agentNames: { 'local-presentation': 'Atlas · Original owner', 'other-presentation': 'Another Agent' } }))
    expect(timelineOwner().textContent).toBe('Atlas')
    expect(timelineOwner().getAttribute('title')).toContain('Atlas · Original owner · worker-api · worker-host')
    expect(author('report:d-api')?.getAttribute('title')).toBe('Agent worker-api · Host worker-host')
    expect(author('review:rv-api')?.textContent).toBe('Agent worker-api · Host unobserved-host')
  })

  it('shows done over live nodes as a ring in the Goal row', async () => {
    useAppStore.setState({ demands: { goal: goal({ plan: plan([...nodes, node('gone', [], { cancelled: true })], [pass('api')]), delegations: [reported('api')] }) }, selectedDemandId: null, mainSurface: 'board' })
    await dom.render(<GlobalBoardSurface />)
    const ring = dom.container.querySelector<HTMLElement>('[data-demand-id="goal"] [data-goal-plan-ring]')!
    expect(ring.dataset.goalPlanRing).toBe('1/4')
    expect(ring.getAttribute('aria-label')).toBe('1 of 4 Tickets passed')
  })

  it('draws a dependency as a smooth left-to-right curve between its anchors', () => {
    expect(goalPlanEdgePath({ x: 10, y: 20 }, { x: 110, y: 60 })).toBe('M 10 20 C 60 20, 60 60, 110 60')
    expect(goalPlanEdgePath({ x: 0, y: 0 }, { x: 20, y: 0 })).toBe('M 0 0 C 10 0, 10 0, 20 0')
  })
})


describe('Goal continuous reading', () => {
  const addressed = () => goal({ description: 'Original outcome with precise spacing.  ', address: formatGoalAddress('goal', 'original-runtime', 'original-namespace'),
    activities: [{ id: 'original-progress', kind: 'progress', message: 'Read the original outcome', createdAt: 1, actorId: 'worker' }] })
  const button = (text: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text)!

  it('keeps the original Brief editor and draft mounted while moving between reading anchors', async () => {
    const record = addressed(); seed(record)
    await dom.render(<GlobalBoardSurface />)
    await act(async () => editGoalDraft(record.id, 'description', 'Keep this unsaved original Brief.  '))
    const editor = dom.container.querySelector('[aria-label="Goal description"]')!
    expect(editor).not.toBeNull()
    const detail = dom.container.querySelector<HTMLElement>('.goals-detail')!
    const planSection = dom.container.querySelector<HTMLElement>('[data-goal-reading-section="plan"]')!
    planSection.style.scrollMarginTop = '52px'
    vi.spyOn(planSection, 'getBoundingClientRect').mockReturnValue({ top: 780 } as DOMRect)
    vi.spyOn(detail, 'getBoundingClientRect').mockReturnValue({ top: 20 } as DOMRect)
    detail.scrollTop = 83; dom.container.scrollTop = 12
    await chooseGoalSection(detail, 'plan')
    expect(detail.scrollTop).toBe(791)
    expect(document.activeElement).toBe(planSection)
    await chooseGoalSection(detail, 'activity')
    await chooseGoalSection(detail, 'overview')
    expect(dom.container.querySelector('[aria-label="Goal description"]')).toBe(editor)
    expect(useAppStore.getState().goalEditDrafts.goal?.description?.value).toBe('Keep this unsaved original Brief.  ')
    expect(dom.container.scrollTop).toBe(12)
    expect(dom.container.querySelectorAll('[aria-label="Goal plan"]')).toHaveLength(1)
  })

  it('reveals an exact Plan entry once without moving input or replaying scroll after a later observation', async () => {
    const record = addressed(); seed(record)
    await dom.render(<GlobalBoardSurface />)
    const detail = dom.container.querySelector<HTMLElement>('.goals-detail')!
    const section = dom.container.querySelector<HTMLElement>('[data-goal-reading-section="plan"]')!
    const input = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Goal title"]')!
    section.style.scrollMarginTop = '52px'
    vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ top: 780 } as DOMRect)
    vi.spyOn(detail, 'getBoundingClientRect').mockReturnValue({ top: 20 } as DOMRect)
    detail.scrollTop = 83; input.focus()
    const entry = { goalId: record.id, runtimeId: record.address!.runtimeId, namespace: record.address!.namespace, section: 'plan' as const, phase: 'ready' as const, token: 'original-plan-entry' }
    await act(async () => useAppStore.setState({ goalReadingEntry: entry }))
    expect(detail.scrollTop).toBe(791)
    expect(document.activeElement).toBe(input)
    detail.scrollTop = 300
    await act(async () => useAppStore.setState({ demands: { goal: { ...record, updatedAt: record.updatedAt + 1 } } }))
    expect(detail.scrollTop).toBe(300)
    expect(dom.container.querySelector('[data-goal-reading-section="plan"]')).toBe(section)
    await act(async () => useAppStore.setState({ goalReadingEntry: { ...entry, namespace: 'different-original-store', token: 'foreign-plan-entry' } }))
    expect(detail.scrollTop).toBe(300)
    expect(document.activeElement).toBe(input)
  })

  it('copies the owner-provided Goal and Plan addresses through the shared clipboard and keeps failure visible', async () => {
    const record = addressed(); seed(record)
    const write = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    await dom.render(<GlobalBoardSurface />)
    await copyOriginalGoalLink(dom.container)
    expect(write).toHaveBeenLastCalledWith(record.address!.goalUrl)
    const actions = await openGoalMenu(dom.container.querySelector<HTMLButtonElement>('button[aria-label="Goal actions"]')!)
    expect(actions.textContent).toContain('Goal link copied')
    await pressGoalMenuKey(actions, 'Escape')
    await vi.waitFor(() => expect(actions.isConnected).toBe(false))
    await act(async () => button('Copy plan link').click())
    expect(write).toHaveBeenLastCalledWith(record.address!.planUrl)
    expect(button('Plan link copied')).toBeDefined()
    write.mockRejectedValueOnce(Error('The original clipboard write was not confirmed.'))
    await copyOriginalGoalLink(dom.container)
    expect(dom.container.textContent).toContain('Link could not be copied. The original clipboard write was not confirmed.')
    expect(useAppStore.getState().selectedDemandId).toBe(record.id)
  })

  it('keeps a pending source read from scrolling and cancels it on a later explicit reading anchor', async () => {
    const record = addressed(); seed(record)
    await dom.render(<GlobalBoardSurface />)
    const detail = dom.container.querySelector<HTMLElement>('.goals-detail')!
    const section = dom.container.querySelector<HTMLElement>('[data-goal-reading-section="plan"]')!
    vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ top: 780 } as DOMRect)
    vi.spyOn(detail, 'getBoundingClientRect').mockReturnValue({ top: 20 } as DOMRect)
    detail.scrollTop = 83
    const entry = { goalId: record.id, runtimeId: record.address!.runtimeId, namespace: record.address!.namespace, section: 'plan' as const, phase: 'pending' as const, token: 'pending-original-source' }
    await act(async () => useAppStore.setState({ goalReadingEntry: entry }))
    expect(detail.scrollTop).toBe(83)
    await chooseGoalSection(detail, 'activity')
    expect(useAppStore.getState().goalReadingEntry).toBeNull()
    expect(dom.container.querySelector('[data-goal-reading-section="plan"]')).toBe(section)
    expect(document.activeElement).toBe(dom.container.querySelector('[data-goal-reading-section="activity"]'))
  })
})

describe('Reading a branching plan', () => {
  const branches = Array.from({ length: 35 }, (_, index) => node('task-' + index, ['api']))
  const tickets = [node('api'), ...branches, node('ui', branches.map(item => item.id), { criterionIds: ['ui'] })]
  it('starts at the actual evidence request even after every Ticket passed, with one reader for the same submission', async () => {
    seed(goal({ status: 'in_review', plan: plan(tickets, tickets.map(item => pass(item.id))), delegations: tickets.map(item => reported(item.id)),
      grounding: { alignmentRevision: 1, submissionId: 'original', acceptedAt: null, summary: 'Review the whole release', checks: [
        { criterionId: 'api', outcome: 'gap', note: 'One route missing', evidence: ['log:4'] },
        { criterionId: 'ui', outcome: 'unknown', note: 'Run on device', evidence: [] }
      ] } }))
    await dom.render(<GlobalBoardSurface />)
    const main = dom.container.querySelector('.goals-detail__main')!
    expect(dom.container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('37 of 37 Tickets passed')
    const report = main.querySelector('[data-goal-grounding-submission="original"]')!
    expect(main.firstElementChild?.contains(report)).toBe(true)
    expect(main.querySelectorAll('[data-goal-grounding-submission]')).toHaveLength(1)
    expect(report.querySelector('[data-goal-evidence-next] [data-goal-grounding]')).not.toBeNull()
    expect(report.querySelector('[data-goal-outcome="gap"]')?.textContent).toContain('API')
    await act(async () => report.querySelector<HTMLButtonElement>('[data-goal-show-unverified]')!.click())
    expect(document.activeElement).toBe(report.querySelector('[data-goal-outcome="unknown"]'))
    const disclosure = report.querySelector<HTMLDetailsElement>('.goal-review__disclosure')!
    disclosure.open = true
    await chooseGoalSection(dom.container.querySelector('.goals-detail')!, 'plan')
    expect(document.activeElement).toBe(main.querySelector('[data-goal-reading-section="plan"]'))
    const heading = graph()!.querySelector('.goal-plan__heading')!
    expect(heading.textContent).toContain('37/37 Tickets passed')
    const result = heading.querySelector<HTMLButtonElement>('.goal-review-link')!
    expect(result.textContent).toContain('1 gap')
    expect(result.textContent).toContain('1 unverified')
    await act(async () => result.click())
    expect(document.activeElement, 'The graph must return to the very same report, including the expanded criteria.').toBe(report)
    expect(disclosure.open).toBe(true)
  })

  it('moves keyboard focus within a level and along actual dependencies without selecting a Ticket', async () => {
    seed(goal({ plan: plan(tickets) }))
    await dom.render(<GlobalBoardSurface />)
    const root = graph()!
    const head = (id: string) => root.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${id}"] .goal-plan-node__head`)!
    const move = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, shiftKey }))
    await act(async () => { head('task-12').focus(); move('ArrowDown', true) })
    expect(document.activeElement).toBe(head('task-12'))
    await act(async () => { move('ArrowDown') })
    expect(document.activeElement).toBe(head('task-13'))
    await act(async () => { move('ArrowLeft') })
    expect(document.activeElement).toBe(head('api'))
    await act(async () => { move('ArrowRight') })
    expect(document.activeElement).toBe(head('task-0'))
    expect(root.querySelector('.goal-plan__reading')).toBeNull()
  })

  it('traces a dense branch without measuring the other cards, redrawing the edges or opening work', async () => {
    seed(goal({ plan: plan(tickets) }))
    await dom.render(<GlobalBoardSurface />)
    const root = graph()!
    const edge = () => root.querySelector<SVGPathElement>('path[data-goal-plan-edge="api>task-12"]')!
    const original = edge()
    const cards = [...root.querySelectorAll<HTMLElement>('[data-goal-plan-node]')]
    const measures = cards.map(card => vi.spyOn(card, 'getBoundingClientRect'))
    try {
      const task = root.querySelector<HTMLButtonElement>('[data-goal-plan-node="task-12"] button')!
      await act(async () => { task.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })) })
      expect(original.dataset.goalPath).toBe('upstream')
      expect(root.querySelector('path[data-goal-plan-edge="task-12>ui"]')?.getAttribute('data-goal-path')).toBe('downstream')
      expect(root.querySelector('path[data-goal-plan-edge="task-13>ui"]')?.hasAttribute('data-goal-path')).toBe(false)
      expect(root.querySelector('[data-goal-trace-for="task-12"]')?.textContent).toContain('Node task-12')
      await act(async () => { task.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })) })
      expect(root.querySelector('[data-goal-trace-for]')).toBeNull()
      expect(original.dataset.goalPath).toBeUndefined()
      expect(edge()).toBe(original)
      expect(root.querySelector('.goal-plan__reading')).toBeNull()
      expect(measures.reduce((count, measure) => count + measure.mock.calls.length, 0)).toBe(0)
    } finally { for (const measure of measures) measure.mockRestore() }
  })

  it('shows direct names, including a shortcut that is also reachable through another neighbor', async () => {
    const tasks = [node('api'), ...branches, node('ui', ['task-0']), node('release', ['ui', 'task-0']), node('deployed', ['release'])]
    seed(goal({ plan: plan(tasks) }))
    await dom.render(<GlobalBoardSurface />)
    const root = graph()!
    const head = (id: string) => root.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${id}"] .goal-plan-node__head`)!
    const neighbors = (side: string) => [...root.querySelectorAll(`[data-goal-trace-side="${side}"] .goal-plan__trace-title`)]
      .map(title => [title.querySelector('.goal-plan-node__ordinal')?.textContent, title.lastChild?.textContent])
    const direct = () => [...root.querySelectorAll<SVGPathElement>('path[data-goal-direct]')].map(path => path.dataset.goalPlanEdge).sort()
    await act(async () => head('task-0').focus())
    expect(neighbors('upstream')).toEqual([['01', 'Node api']])
    expect(neighbors('current')).toEqual([['02', 'Node task-0']])
    expect(neighbors('downstream')).toEqual([['37', 'Node ui'], ['38', 'Node release']])
    expect(direct(), 'Only incident edges are direct, including the shortcut.').toEqual(['api>task-0', 'task-0>release', 'task-0>ui'])
    expect(root.querySelector('[data-goal-plan-node="release"]')?.hasAttribute('data-goal-direct')).toBe(true)
    expect(root.querySelector('[data-goal-plan-node="deployed"]')?.getAttribute('data-goal-path')).toBe('downstream')
    expect(root.querySelector('[data-goal-plan-node="deployed"]')?.hasAttribute('data-goal-direct')).toBe(false)
    await act(async () => head('release').focus())
    expect(direct()).toEqual(['release>deployed', 'task-0>release', 'ui>release'])
    expect(root.querySelector('[data-goal-plan-node="api"]')?.hasAttribute('data-goal-direct')).toBe(false)
    await act(async () => head('release').blur())
    expect(direct()).toEqual([])
    expect(root.querySelector('.goal-plan__reading')).toBeNull()
  })

  it('draws the real branch, merge and skip edges by default and keeps the same Ticket through both views', async () => {
    const tasks = [node('api'), ...branches, node('ui', ['task-3', 'task-12']), node('release', ['ui', 'task-0', 'api'])]
    seed(goal({ plan: plan(tasks) }))
    await dom.render(<GlobalBoardSurface />)
    const root = graph()!
    const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('[aria-label="Plan view"] button')]
    const drawn = () => [...root.querySelectorAll<SVGPathElement>('path[data-goal-plan-edge]')].map(edge => edge.dataset.goalPlanEdge).sort()
    const links = tasks.flatMap(t => t.dependsOn.map(parent => parent + '>' + t.id)).sort()
    expect(buttons().map(button => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([['Graph', 'true'], ['List', 'false']])
    expect(drawn()).toEqual(links)
    const task = () => root.querySelector<HTMLButtonElement>('[data-goal-plan-node="release"] .goal-plan-node__head')!
    const currentTickets = () => [...root.querySelectorAll<HTMLElement>('[data-goal-plan-node][aria-current="true"]')].map(row => row.dataset.goalPlanNode)
    expect(currentTickets()).toEqual([])
    await act(async () => task().click())
    expect(currentTickets()).toEqual(['release'])
    const reader = root.querySelector('.goal-plan__reading')!
    expect(reader.textContent).toContain('Deliver release')
    expect(reader.querySelectorAll('.goal-plan-neighbors button')).toHaveLength(3)
    const ordinal = () => task().querySelector('.goal-plan-node__ordinal')?.textContent
    expect(ordinal()).toBe('38')
    expect(reader.querySelector('.goal-plan__reading-header .goal-plan-node__ordinal')?.textContent).toBe('38')
    expect([...reader.querySelectorAll('.goal-plan-neighbors .goal-plan-node__ordinal')].map(el => el.textContent)).toEqual(['37', '02', '01'])
    await act(async () => buttons()[1]!.click())
    expect(ordinal()).toBe('38')
    expect(buttons()[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(drawn()).toEqual([])
    expect(root.querySelectorAll('[data-goal-plan-node]')).toHaveLength(tasks.length)
    expect(task().getAttribute('aria-expanded')).toBe('true')
    const neighbor = root.querySelector<HTMLButtonElement>('[data-goal-plan-node="ui"] .goal-plan-node__head')!
    await act(async () => { neighbor.focus(); neighbor.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
    expect(document.activeElement).toBe(neighbor)
    expect(currentTickets()).toEqual(['release'])
    expect(root.querySelector('[data-goal-trace], [data-goal-path]')).toBeNull()
    expect(root.querySelector('.goal-plan__reading')).toBe(reader)
    await act(async () => buttons()[0]!.click())
    expect(drawn()).toEqual(links)
    expect(currentTickets()).toEqual(['release'])
    expect(document.activeElement).toBe(neighbor)
    expect(root.querySelector('[data-goal-trace]')?.getAttribute('data-goal-trace')).toBe('ui')
    await act(async () => neighbor.blur())
    expect(root.querySelector('[data-goal-trace]')?.getAttribute('data-goal-trace')).toBe('release')
    expect(task().getAttribute('aria-expanded')).toBe('true')
    expect(root.querySelector('.goal-plan__reading')).toBe(reader)
    expect(root.querySelector('.goal-execution-time')).toBeNull()
    await act(async () => reader.querySelector<HTMLButtonElement>('.goal-plan__reading-header button')!.click())
    expect(document.activeElement).toBe(task())
    expect(currentTickets()).toEqual([])
  })

  it('jumps to a level, follows each direct edge in both directions and returns to the exact Ticket', async () => {
    seed(goal({ plan: plan(tickets) }))
    await dom.render(<GlobalBoardSurface />)
    const root = graph()!
    const head = (id: string) => root.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${id}"] .goal-plan-node__head`)!
    expect(root.querySelectorAll('[data-goal-plan-node]')).toHaveLength(tickets.length)
    expect(root.querySelectorAll('[data-goal-plan-edge]')).toHaveLength(70)
    expect(root.querySelector('.goal-execution-time')).toBeNull()
    const jump = root.querySelector<HTMLButtonElement>('[aria-label="Show level 2, 0 of 35 passed"]')!
    await act(async () => jump.click())
    expect(document.activeElement).toBe(head('task-0'))
    await act(async () => head('task-0').click())
    const neighbors = () => [...root.querySelectorAll<HTMLButtonElement>('.goal-plan-neighbors button')]
    expect(neighbors().map(item => item.querySelector('.goal-plan-node__mark + span')?.textContent)).toEqual(['Node api', 'Node ui'])
    await act(async () => neighbors()[1]!.click())
    expect(head('ui').getAttribute('aria-expanded')).toBe('true')
    expect(neighbors()).toHaveLength(35)
    await act(async () => neighbors()[22]!.click())
    expect(head('task-22').getAttribute('aria-expanded')).toBe('true')
    await act(async () => root.querySelector<HTMLButtonElement>('.goal-plan__reading-header button')!.click())
    expect(document.activeElement).toBe(head('task-22'))
    await act(async () => root.querySelector<HTMLButtonElement>('.goal-plan-history')!.click())
    expect(root.querySelector('.goal-execution-time')).not.toBeNull()
  })
})

it('a deep chain uses the level index and an unavailable projection retains every original dependency without progress', async () => {
  const chain = Array.from({ length: 12 }, (_, i) => node('step-' + i, i ? ['step-' + (i - 1)] : []))
  const record = goal({ plan: plan(chain) })
  seed(record)
  await dom.render(<GlobalBoardSurface />)
  const root = graph()!
  expect(root.querySelectorAll('.goal-plan-levels__steps button')).toHaveLength(chain.length)
  expect(root.querySelectorAll('[data-goal-plan-edge]')).toHaveLength(chain.length - 1)
  const next = root.querySelector<HTMLButtonElement>('.goal-plan__guide button')!
  await act(async () => next.click())
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Node step-0')
  const { planState: _unavailable, ...original } = record
  await act(async () => seed(original))
  expect(root.querySelectorAll('[data-goal-plan-node]')).toHaveLength(chain.length)
  expect(root.querySelector('.goal-plan-levels')).toBeNull()
  expect(root.querySelector('[data-goal-plan-edge]')).toBeNull()
  expect(root.querySelector('[aria-label="Plan view"]')).toBeNull()
  expect(root.querySelector('[data-goal-plan-states-unavailable]')).not.toBeNull()
  expect(root.querySelector('[data-goal-plan-node="step-11"] .goal-plan-node__depends')?.textContent).toContain('Node step-10')
})
