// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DemandAlignmentProposal, DemandGroundingProposal } from '@agentmux/demand/goals'
import type { AppConfig } from '../src/shared/contracts'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { editGoalDraft } from '../src/renderer/src/lib/goal-edit-drafts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { openHostGoalTransport } from './helpers/host-goal-transport'
import { injectedContextCore } from './helpers/injected-context-core'
import { AgentMuxCreationAuthority, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const initial = useAppStore.getState()
const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Original Host' }], workspaces: [
  { id: 'repo', name: 'Original repo', path: fixturePath('goal-review-repo'), hostId: 'local', kind: 'folder' },
  { id: SCRATCH_WORKSPACE_ID, name: 'Original Mote', path: fixturePath('goal-review-scratch'), hostId: 'local', kind: 'scratch' }
], executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } }, appearance: { terminalTheme: 'graphite' } } as unknown as AppConfig
const proposal: DemandAlignmentProposal = { summary: 'Keep the same original work.', criteria: [{ id: 'tabs', text: 'The original tabs return.' }, { id: 'draft', text: 'The unsent draft stays exact.' }], openQuestions: [] }
const report = (): DemandGroundingProposal => ({ alignmentRevision: 1, summary: 'The original work was checked.', checks: [
  { criterionId: 'tabs', outcome: 'met', evidence: ['artifacts/tabs.log:12'], note: 'The same Tab identities were read.' },
  { criterionId: 'draft', outcome: 'met', evidence: ['artifacts/draft.log:8'], note: 'Exact spacing was retained.' }
] })
let core: Awaited<ReturnType<typeof injectedContextCore>>, coreRoot: string, host: Awaited<ReturnType<typeof openHostGoalTransport>>, root: Root, container: HTMLDivElement, disposeTheme: () => void
let disposeFixture: () => Promise<void>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  disposeTheme = mountThemeRuntime(window)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  useAppStore.setState({ ...initial, config, demands: {}, selectedDemandId: null, sessions: [], tabs: {}, layouts: {}, mainSurface: 'board',
    goalEditDrafts: {}, demandPmoTabIds: {} })
  coreRoot = await mkdtemp(join(tmpdir(), 'amux-goal-review-'))
  const creationAuthority = new AgentMuxCreationAuthority({ stateDirectory: coreRoot, runtimeId: randomUUID() })
  core = await injectedContextCore(coreRoot, undefined, () => ({ creationAuthority }))
  disposeFixture = () => core.dispose()
  const authority = await core.core.agentCreationAuthority()
  // Real Core authority owns the Runtime ID; only this private Host instance identity is controlled.
  const privateOwner = { runtimeId: authority.runtimeId, ownerInstanceId: randomUUID(), protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION,
    processId: process.pid, ctxmux: null, availability: 'connected' as const }
  const runtime = { client: core.core, ownerIdentity: () => privateOwner } as AgentMuxHeadlessRuntime
  host = await openHostGoalTransport({ config: () => useAppStore.getState().config, runtime: () => runtime })
  disposeFixture = () => host.dispose(() => core.dispose())
})
afterEach(async () => {
  try { await act(async () => root.unmount()); expect(core.writes).toEqual([]) }
  finally {
    try { await disposeFixture() }
    finally { await rm(coreRoot, { recursive: true, force: true }); disposeTheme(); container.remove(); vi.restoreAllMocks(); vi.unstubAllEnvs(); useAppStore.setState(initial, true) }
  }
})
async function seed(options: { confirmed?: boolean; grounding?: DemandGroundingProposal; alignment?: DemandAlignmentProposal | null; done?: boolean } = {}) {
  await seedStoredDemand(host.demands, { id: 'review-reading', title: 'Read one current result', description: 'Keep this original intent.  ', status: 'in_progress', projectId: null, projectName: null, sessionIds: [] })
  await useAppStore.getState().refreshDemand('review-reading')
  if (options.alignment !== null) await useAppStore.getState().updateDemand('review-reading', { alignment: options.alignment ?? proposal })
  if (options.confirmed) await useAppStore.getState().confirmDemandGoal('review-reading', 1)
  if (options.grounding) await useAppStore.getState().updateDemand('review-reading', { grounding: options.grounding })
  if (options.done) await useAppStore.getState().updateDemand('review-reading', { status: 'done' })
  useAppStore.setState({ selectedDemandId: 'review-reading' }); host.clear()
}
async function mount() { await act(async () => root.render(<GlobalBoardSurface />)) }
const body = () => container.querySelector<HTMLElement>('.goals-detail')!
const disclosure = () => body().querySelector<HTMLDetailsElement>('.goal-review__disclosure')!
const criteria = () => [...body().querySelectorAll<HTMLElement>('[data-goal-success-criterion]')]
const checks = () => [...body().querySelectorAll<HTMLElement>('[data-goal-criterion-id]')]
const evidence = () => [...body().querySelectorAll<HTMLElement>('.goals-evidence code')]
const action = (selector: string) => body().querySelector<HTMLButtonElement>(selector)!
async function click(node: HTMLElement) { await act(async () => { node.click(); await host.settle() }); await vi.waitFor(() => expect(body().querySelector('button:disabled')?.textContent).not.toBe('Saving…')) }
async function expandReport(report = body().querySelector<HTMLElement>('.goal-review--report')!) {
  const details = report.querySelector<HTMLDetailsElement>('.goal-review__disclosure')!
  if (!details.open) await click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  return details
}
async function expandEvidence(section: HTMLElement) {
  for (const details of section.querySelectorAll<HTMLDetailsElement>('.goal-review__evidence')) {
    await click(details.querySelector('summary')!)
    await vi.waitFor(() => expect(details.querySelector('.goals-evidence')).not.toBeNull())
  }
}
const current = () => useAppStore.getState().demands['review-reading']!
async function retainedExtraCheck(check: DemandGroundingProposal['checks'][number]) {
  // The public writer correctly rejects unknown criterion IDs. Reading an existing
  // durable report must still retain such a legacy/additional check without authorizing it.
  const snapshot = await host.demands.snapshot()
  snapshot.demands[0]!.grounding!.checks.push(check)
  await writeFile(host.demands.storePath, JSON.stringify(snapshot))
  await useAppStore.getState().refreshDemand('review-reading')
}

it('the actual workspace reads each current criterion, reported check and original evidence exactly once', async () => {
  await seed({ confirmed: true, grounding: report() }); await mount()
  expect(disclosure().open, 'The original report opens as a summary, without its evidence list').toBe(false)
  expect(evidence()).toHaveLength(0)
  expect(body().querySelector('.goal-review__counts')?.textContent).toContain('2 reported met')
  await expandEvidence(await expandReport())
  expect(criteria().map(node => node.textContent)).toEqual(proposal.criteria.map(item => item.text))
  expect(checks().map(node => node.dataset.goalCriterionId)).toEqual(['tabs', 'draft'])
  expect(evidence().map(node => node.title)).toEqual(report().checks.flatMap(item => item.evidence))
  for (const criterion of proposal.criteria) expect(body().textContent!.split(criterion.text)).toHaveLength(2)
  expect(disclosure().open).toBe(true)
  expect(action('[data-goal-accept]')).toBeTruthy()
  expect(host.executed('demand.accept')).toEqual([])
})

it.each([['List', false], ['Board', false], ['Board', true]] as const)('opens the exact human review from %s and returns to the original row (unverified=%s)', async (view, unverified) => {
  const grounding = report()
  if (unverified) grounding.checks[1] = { criterionId: 'draft', outcome: 'unknown', evidence: [], note: 'The original draft could not be inspected.' }
  await seed({ confirmed: true, grounding })
  await useAppStore.getState().updateDemand('review-reading', { status: 'in_review' })
  useAppStore.setState({ selectedDemandId: null })
  host.clear()
  await mount()
  await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${view} view"]`)!.click())
  const goalRow = () => container.querySelector<HTMLElement>('[data-demand-id="review-reading"]')!
  expect(goalRow().textContent).toContain(unverified ? '1 result needs verification' : 'Your turn · Review results')
  expect(goalRow().getAttribute('aria-label')).toContain('Review results for Read one current result')
  if (view === 'Board') await act(async () => { goalRow().focus(); goalRow().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  else await act(async () => goalRow().click())
  const focusedReport = body().querySelector<HTMLElement>('[data-goal-grounding-submission]')!
  expect(document.activeElement).toBe(focusedReport)
  expect(body().querySelector('[data-goal-outline-trigger]')?.textContent).toBe('Goal result')
  expect(focusedReport.dataset.goalGroundingSubmission).toBe(current().grounding?.submissionId)
  expect(focusedReport.textContent).toContain(unverified ? 'Evidence needed' : 'Ready for your review')
  if (unverified) {
    expect(action('[data-goal-finish]')).toBeNull()
    const next = focusedReport.querySelector('[data-goal-evidence-next]')!
    const verify = next.querySelector('[data-goal-grounding]')!
    expect(verify.classList.contains('primary-button')).toBe(true)
    expect(verify.textContent).toBe('Request verification')
    expect([...next.querySelectorAll('button')].map(button => button.textContent!.trim())).toEqual([
      verify.textContent!.trim(), 'Goal discussion', 'Finish with unverified results'
    ])
    expect(next.querySelectorAll('.primary-button')).toHaveLength(1)
    expect(goalRow().dataset.goalRowStage).toBe('attention')
    await click(action('[data-goal-show-unverified]'))
    expect(disclosure().open).toBe(false)
    const check = body().querySelector('[data-goal-criterion-id="draft"]')!
    expect(document.activeElement).toBe(check)
    expect(check.closest('details')).toBeNull()
    expect(check.textContent).toContain('Unverified')
    expect(check.querySelector('p')?.textContent).toBe('The original draft could not be inspected.')
    await click(action('[data-goal-return-to-request]'))
    expect(document.activeElement).toBe(verify)
    const early = next.querySelector('details')!
    expect(early.open).toBe(false)
    await click(early.querySelector('summary')!)
    expect(early.open).toBe(true)
    expect(early.textContent).toContain('stops follow-up')
  } else expect(action('[data-goal-finish]').textContent).toContain('Accept and finish')
  expect(host.executed('demand.accept')).toEqual([])
  await act(async () => action('[aria-label="Back to goals"]').click())
  await vi.waitFor(() => expect(document.activeElement).toBe(goalRow()))
})

it('keeps unconfirmed current standards before Confirm and retains the same evidence tree after the real confirmation receipt', async () => {
  await seed({ grounding: report() }); await mount()
  const read = [...body().querySelectorAll('button')].find(button => button.textContent === 'Read success criteria')!
  await click(read)
  expect(disclosure().open).toBe(true)
  await expandEvidence(disclosure())
  const confirm = action('[data-goal-confirm]'), held = body().querySelector('.goals-evidence')
  for (const criterion of criteria()) expect(criterion.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(action('[data-goal-accept]')).toBeNull()
  await click(confirm)
  expect(host.bodies('demand.confirm')).toEqual([{ operation: 'demand.confirm', demandId: 'review-reading', expectedRevision: 1 }])
  expect((await host.demands.get('review-reading'))!.alignment!.confirmedAt).toBeGreaterThan(0)
  expect(body().querySelector('.goals-evidence')).toBe(held)
  expect(checks()).toHaveLength(2); expect(evidence()).toHaveLength(2)
})

it('keeps current criteria once and preserves the previous revision report, outcomes and extra evidence independently', async () => {
  await seed({ confirmed: true, grounding: report() })
  await useAppStore.getState().updateDemand('review-reading', { alignment: { ...proposal, criteria: [...proposal.criteria, { id: 'read', text: 'Current reading position survives.' }] } })
  await retainedExtraCheck({ criterionId: 'earlier-extra', outcome: 'unknown', evidence: ['artifacts/earlier.log:9'], note: 'Earlier scope remains unknown.' })
  await mount()
  expect(criteria().map(node => node.textContent)).toEqual([...proposal.criteria.map(item => item.text), 'Current reading position survives.'])
  expect(body().querySelectorAll('[data-goal-outcome="stale"]')).toHaveLength(3)
  const previous = body().querySelector<HTMLDetailsElement>('.goals-previous-report')!
  expect(previous).not.toBeNull()
  await expandEvidence(await expandReport())
  expect(previous.querySelector('summary')?.textContent).toContain('v1')
  expect(previous.querySelectorAll('[data-goal-criterion-id]')).toHaveLength(3)
  expect(previous.textContent).toContain('Earlier scope remains unknown.')
  expect(previous.textContent).toContain('Reported criterion: earlier-extra')
  expect([...previous.querySelectorAll('code')].map(node => node.title)).toContain('artifacts/earlier.log:9')
  for (const criterion of proposal.criteria) expect(body().textContent!.split(criterion.text)).toHaveLength(2)
  expect(action('[data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
})

it('shows additional checks, missing current checks, unknown results and absent evidence without granting acceptance', async () => {
  await seed({ confirmed: true, grounding: { ...report(), checks: [
    { criterionId: 'tabs', outcome: 'unknown', evidence: [], note: 'The original source remains unobserved.' }
  ] } })
  await retainedExtraCheck({ criterionId: 'extra', outcome: 'met', evidence: ['artifacts/extra.log:3'], note: 'Additional report retained.' })
  await mount()
  await expandEvidence(await expandReport())
  expect(checks().map(node => node.dataset.goalOutcome)).toEqual(['unknown', 'missing', 'met'])
  expect(body().textContent).toContain('No evidence provided.')
  expect(body().textContent).toContain('Missing check')
  expect(body().querySelector('.goal-review__extra-checks')?.textContent).toContain('Reported criterion: extra')
  expect(evidence().map(node => node.title)).toEqual(['artifacts/extra.log:3'])
  expect(action('[data-goal-accept], [data-goal-accept-gaps], [data-goal-finish]')).toBeNull()
  expect((await host.demands.get('review-reading'))!.grounding!.checks).toHaveLength(2)
})

it.each(['en-US', 'zh-CN'])('keeps a durable report without a definition readable through the public reload, without claiming current criteria (%s)', async language => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language)
  await seed({ confirmed: true, grounding: report() })
  const snapshot = await host.demands.snapshot(); delete snapshot.demands[0]!.alignment
  await writeFile(host.demands.storePath, JSON.stringify(snapshot)); await useAppStore.getState().refreshDemand('review-reading'); await mount()
  const zh = language === 'zh-CN'
  expect(body().querySelector('.goal-outcome')?.textContent).toContain(zh ? '本轮暂无报告' : 'No report for this round')
  await click(action('[data-goal-open-report]'))
  expect(disclosure().open).toBe(true)
  expect(body().querySelector('.goal-review--report h2')?.textContent).toBe(zh ? '以往成果' : 'Goal result')
  await expandEvidence(disclosure())
  expect(criteria()).toHaveLength(0); expect(checks()).toHaveLength(2); expect(evidence()).toHaveLength(2)
  expect(body().textContent).toContain(zh ? '请先明确目标和验收标准，再验收报告。' : 'Define the goal and success criteria before accepting this report.')
  expect(action('[data-goal-accept]')).toBeNull()
})

it('keeps an accepted report readable after reopening without attributing acceptance to the new round', async () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN')
  const grounding = report()
  grounding.checks[0]!.evidence = ['https://example.invalid/original']
  await seed({ confirmed: true, grounding }); await mount()
  await click(action('[data-goal-finish]'))
  const accepted = current().grounding!
  expect(accepted.acceptedAt).toBeGreaterThan(0)
  expect(body().querySelector('.goal-review__status')?.textContent).toBe('本轮已验收')
  await host.demands.update('review-reading', { status: 'in_progress' })
  await act(async () => useAppStore.getState().refreshDemand('review-reading'))
  expect(current()).toMatchObject({ workRound: 1, grounding: accepted })
  expect(body().querySelector('.goal-review--report h2')?.textContent).toBe('目标成果')
  expect(body().querySelector('.goal-review__status')?.textContent).toBe('已验收')
  expect(body().querySelector('.goal-outcome .goals-evidence')?.getAttribute('aria-label')).toBe('成果报告的证据')
  await click(action('[data-goal-open-report]'))
  expect(disclosure().open).toBe(true)
  expect(action('[data-goal-accept]')).toBeNull()
  expect(action('[data-goal-finish]').textContent).toContain('结束目标')
  expect(host.executed('demand.accept')).toHaveLength(1)
})

it('presents a normal confirmed goal without a report as one closed compact reading, preserving its secondary recovery actions', async () => {
  await seed({ confirmed: true }); await mount()
  expect(disclosure().open).toBe(false)
  expect(disclosure().querySelector('summary')?.textContent).toContain('Goal confirmed · 2 success criteria')
  expect(body().querySelector('.goal-review--compact')).toBeTruthy()
  expect(body().querySelector('.goals-no-results')?.closest('.goal-review__body')).toBeNull()
  const discussion = document.querySelector<HTMLButtonElement>('.goals-detail__overview-heading [aria-label="Open discussion for Read one current result"]')!
  expect(discussion).not.toBeNull()
  expect(discussion.closest('details:not([open])')).toBeNull()
  expect(discussion.disabled).toBe(false)
  discussion.focus(); expect(document.activeElement).toBe(discussion)
  expect(body().querySelector('.goals-grounding')).toBeNull()
  expect(action('[data-goal-grounding]').classList.contains('primary-button')).toBe(false)
  expect(action('[data-goal-grounding]').closest('details:not([open])')).toBeNull()
  expect(action('[data-goal-accept]')).toBeNull()
})

it.each(['absent', 'unconfirmed', 'confirmed'] as const)('keeps Done with %s definition and no report visibly unverified', async kind => {
  await seed({ alignment: kind === 'absent' ? null : proposal, confirmed: kind === 'confirmed', done: true }); await mount()
  expect(body().querySelector('.goal-review--compact')).toBeNull()
  expect(body().querySelector('[data-goal-detail-stage]')?.textContent).toBe('Marked done · No verification report')
  expect([...body().querySelectorAll('button')].some(button => button.textContent === 'Read results')).toBe(false)
  const next = action(kind === 'absent' ? '[data-goal-grill]' : kind === 'unconfirmed' ? '[data-goal-confirm]' : '[data-goal-grounding]')
  expect(body().querySelector('[data-goal-closeout-handoff]')).not.toBeNull()
  expect(next.classList.contains('primary-button')).toBe(false)
  expect(next.closest('details:not([open])')).toBeNull()
  if (kind === 'absent') {
    expect(next.textContent).toBe('Draft criteria from brief')
    const brief = body().querySelector('[data-goal-reading-section="overview"]')!
    expect(brief.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
  expect(action('[data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
})

it('keeps evidence nodes, the original editor and its draft while the native reading disclosure closes and reopens', async () => {
  await seed({ confirmed: true, grounding: report() }); await mount()
  await expandEvidence(await expandReport())
  await act(async () => editGoalDraft('review-reading', 'description', 'Unsent original review draft.  '))
  const editor = body().querySelector('[aria-label="Goal description"]'), held = body().querySelector('.goals-evidence'), panel = disclosure(), summary = panel.querySelector<HTMLElement>('summary')!
  expect(editor).toBeTruthy(); summary.focus()
  await act(async () => summary.click())
  expect(panel.open).toBe(false); expect(document.activeElement).toBe(summary)
  expect(body().querySelector('.goals-evidence')).toBe(held)
  await act(async () => summary.click())
  expect(panel.open).toBe(true); expect(body().querySelector('.goals-evidence')).toBe(held)
  expect(body().querySelector('[aria-label="Goal description"]')).toBe(editor)
  expect(useAppStore.getState().goalEditDrafts['review-reading']?.description?.value).toBe('Unsent original review draft.  ')
})

it('retains the original public acceptance failure, reloads the same report and requires a new explicit acceptance', async () => {
  await seed({ confirmed: true, grounding: report() }); await mount()
  const submissionId = current().grounding!.submissionId
  host.once('demand.accept', { kind: 'reject', error: new Error('Original acceptance receipt unavailable') })
  await click(action('[data-goal-accept]'))
  expect(body().querySelector('[data-goal-acknowledgement-failure]')?.textContent).toContain('Original acceptance receipt unavailable')
  expect(action('[data-goal-accept]')).toBeNull()
  const reload = [...body().querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Reload current proposal')!
  expect(reload.classList.contains('primary-button')).toBe(true)
  await click(reload)
  expect(host.bodies('demand.accept')).toHaveLength(1)
  expect(current().grounding!.acceptedAt).toBeNull()
  await click(action('[data-goal-accept]'))
  expect(host.bodies('demand.accept')).toEqual(Array.from({ length: 2 }, () => ({ operation: 'demand.accept', demandId: 'review-reading', expectedAlignmentRevision: 1, expectedSubmissionId: submissionId, acceptGaps: false })))
  expect((await host.demands.get('review-reading'))!.grounding!.acceptedAt).toBeGreaterThan(0)
})

it('takes the original board entry to a scope check before acceptance without writing a decision', async () => {
  await seed({ confirmed: true, grounding: report() })
  await useAppStore.getState().updateDemand('review-reading', { status: 'in_review' })
  const record = current()
  useAppStore.setState({ selectedDemandId: null, demands: { [record.id]: { ...record,
    resultScope: { submissionId: record.grounding!.submissionId, ticketOnly: ['tabs'] } } } })
  // The subsequent detail read repeats this submission without the scope observation.
  host.clear()
  await mount()
  const entry = container.querySelector<HTMLButtonElement>('[data-goal-next-entry="review-reading"]')!
  expect(entry.textContent).toBe('Check coverage')
  await click(entry)
  const cover = body().querySelector('.goal-review__cover[data-goal-scope-review]')!
  expect(cover.querySelector('h3')?.textContent).toBe('Check the full goal')
  expect(cover.textContent).toContain('One criterion has only been checked')
  expect(cover.querySelector('[aria-label^="Choose recipient:"]')).not.toBeNull()
  expect(action('[data-goal-scope-review] [data-goal-grounding]').classList.contains('primary-button')).toBe(true)
  expect(action('[data-goal-finish]').classList.contains('primary-button')).toBe(false)
  expect(action('[data-goal-accept]').disabled).toBe(false)
  const detail = body(), target = detail.querySelector<HTMLElement>('[data-goal-grounding-submission]')!
  expect(document.activeElement).toBe(target)
  vi.spyOn(detail, 'getBoundingClientRect').mockReturnValue({ top: 20, bottom: 620, height: 600 } as DOMRect)
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 250, bottom: 520, height: 270 } as DOMRect)
  await act(async () => {
    detail.scrollTop += 36
    detail.dispatchEvent(new Event('scroll'))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  expect(detail.querySelector('[data-goal-outline-trigger]')?.textContent).toBe('Goal result')
  await expandReport()
  expect(checks().filter(row => row.textContent?.includes('Ticket evidence only')).map(row => row.dataset.goalCriterionId)).toEqual(['tabs'])
  expect(host.executed('demand.accept')).toHaveLength(0)
})
