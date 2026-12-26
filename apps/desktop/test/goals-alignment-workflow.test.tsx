const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { act, createElement, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDemandStore } from '@agentmux/demand'
import type { DemandAlignmentProposal, DemandGroundingProposal } from '@agentmux/demand/goals'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { GRAPHITE_THEME, mountThemeRuntime, previewTheme } from '@agentmux/client-ui/theme'
import { semanticIconHref } from '@agentmux/client-ui/icons'
import { goalFreshness } from '../src/renderer/src/lib/goal-freshness'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useAppStore, currentCoreSpatialGraph, prepareRendererUpdate } from '../src/renderer/src/store'
import { readGoalDiscussionBinding } from '../../host/src/goal-discussion-bindings'
import { serializeMoteQuickMode } from '../../host/src/mote-quick-mode'
import { join } from 'node:path'
import { openHostGoalDiscussionFixture } from './helpers/host-goal-discussion-fixture'
import type { HostGoalTransport } from './helpers/host-goal-transport'

const initial = useAppStore.getState()
let discussion: Awaited<ReturnType<typeof openHostGoalDiscussionFixture>>
const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }], workspaces: [{ id: 'repo', name: 'Repo', path: _hygiene_fixturePath("repo"), hostId: 'local', kind: 'folder' }, { id: SCRATCH_WORKSPACE_ID, name: 'Scratch', path: _hygiene_fixturePath("scratch"), hostId: 'local', kind: 'scratch' }], executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } }, appearance: { terminalTheme: 'graphite' } } as unknown as AppConfig
const intent = '  Keep the exact original work.\n  A healthy Agent must remain available.  '
const proposal: DemandAlignmentProposal = { summary: 'Return to the same work after restart.', criteria: [{ id: 'tabs', text: 'The same tabs and splits return.' }, { id: 'agent', text: 'The original healthy Agent can resume.' }], openQuestions: [] }
function report(outcome: 'met' | 'gap' | 'unknown' = 'met'): DemandGroundingProposal { return { alignmentRevision: 1, summary: 'Workspace restored; both criteria were checked.', checks: [{ criterionId: 'tabs', outcome: 'met', evidence: ['artifacts/restart.log:12'], note: 'The saved tab and split identities match.' }, { criterionId: 'agent', outcome, evidence: ['artifacts/session.log:8'], note: outcome === 'gap' ? 'The draft returned, but automatic resume still needs a retry.' : 'The original Session identity is retained.' }] } }
// Exact public Goal acknowledgement requests the renderer sent to the original Host owner.
const confirmed = (...revisions: number[]) => revisions.map(expectedRevision => ({ operation: 'demand.confirm', demandId: 'goal', expectedRevision }))
const accepted = (submission: string, acceptGaps: boolean) => ({ operation: 'demand.accept', demandId: 'goal', expectedAlignmentRevision: 1, expectedSubmissionId: submission, acceptGaps })
let disposeTheme: () => void
let host: HostGoalTransport, temporaryRoot: string, owner: HostGoalTransport['demands'], root: Root, container: HTMLDivElement
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  disposeTheme = mountThemeRuntime(window)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  useAppStore.setState({ ...initial, config, demands: {}, selectedDemandId: null, sessions: [], tabs: {}, layouts: {}, mainSurface: 'board', demandPmoTabIds: {} })
  discussion = await openHostGoalDiscussionFixture(config)
  host = discussion.host; owner = host.demands; temporaryRoot = owner.root
})
afterEach(async () => { try { await act(async () => root.unmount()); await discussion.dispose() } finally { disposeTheme(); container.remove(); vi.restoreAllMocks(); useAppStore.setState(initial, true) } })
async function mount() { await act(async () => root.render(createElement(GlobalBoardSurface))) }
async function save(alignment?: DemandAlignmentProposal, confirmed = false, grounding?: DemandGroundingProposal) {
  await seedStoredDemand(owner, { id: 'goal', title: 'Restore my work', description: intent, status: 'in_progress', projectId: workspaceProjectId(config.workspaces[0]!), projectName: 'Repo', sessionIds: ['healthy-run'] })
  await useAppStore.getState().refreshDemand('goal')
  // Source is a retained Renderer presentation field; the Host Demand domain has no source field.
  useAppStore.setState(state => ({ demands: { ...state.demands, goal: { ...state.demands.goal!, source: 'session' } } }))
  if (alignment) await useAppStore.getState().updateDemand('goal', { alignment })
  if (confirmed) await useAppStore.getState().confirmDemandGoal('goal', 1)
  if (grounding) await useAppStore.getState().updateDemand('goal', { grounding })
  useAppStore.setState({ selectedDemandId: 'goal' })
  host.clear()
}
function button(label: string) { const action = ['Clarify goal', 'Discuss changes'].includes(label) ? '[data-goal-grill]' : label === 'Ask agent to check work' ? '[data-goal-grounding]' : null; const node = (action ? container.querySelector<HTMLButtonElement>(action) : null) ?? [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label); expect(node, label).toBeDefined(); return node! }
async function click(label: string, waitForTransport = true) {
  const target = button(label)
  await act(async () => { target.click() })
  if (!waitForTransport) return
  // A discussion may enqueue another Host read after the initial render.
  await act(async () => { await host.settle() })
  await eventually(() => expect(target.isConnected && target.disabled, label).toBe(false))
}
async function eventually(assertion: () => unknown | Promise<unknown>) { await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }); await assertion() }) }
async function openReportedEvidence() {
  const report = container.querySelector<HTMLElement>('.goal-review--report')!
  await act(async () => report.querySelector<HTMLElement>('.goal-review__disclosure > summary')!.click())
  const evidence = [...report.querySelectorAll<HTMLElement>('.goal-review__evidence > summary')]
  expect(evidence.length).toBeGreaterThan(0)
  await act(async () => { for (const item of evidence) item.click() })
  await eventually(() => expect(report.querySelectorAll('.goals-evidence')).toHaveLength(evidence.length))
}
// The Goals list groups rows by whose turn it is; read this Goal's own row, never whichever row is first.
function intentReading() { return container.querySelector('.goals-intent__reading')?.textContent }
function next() { return container.querySelector('[data-demand-id="goal"] .goals-row__next')?.textContent }
function expectReloadOnly() {
  const recovery = container.querySelector('[data-goal-acknowledgement-failure]')
  expect(recovery).toBeTruthy()
  expect([...recovery!.querySelectorAll('button')].map(node => node.textContent?.trim())).toEqual(['Reload current proposal'])
  expect([...container.querySelectorAll('.goals-detail .primary-button')].map(node => node.textContent?.trim())).toEqual(['Reload current proposal'])
  expect(container.querySelector('[data-goal-confirm], [data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
  expect(container.querySelector('[data-demand-id="goal"] .goals-row__next')?.textContent).toBe('Acknowledgement unconfirmed')
  expect(container.querySelector('[data-demand-id="goal"]')?.getAttribute('aria-label')).toBe('Open goal Restore my work. Acknowledgement unconfirmed')
}


describe('mounted Goals → actual Renderer store → durable Demand owner', () => {
  it('prioritizes the proposal, waits for human confirmation and accepts the exact current report without forging business status', async () => {
    await save(proposal); await mount()
    expect(container.querySelector('[data-goal-summary]')?.textContent).toBe(proposal.summary)
    expect([...container.querySelectorAll('[data-goal-success-criterion]')].map(node => node.textContent)).toEqual(proposal.criteria.map(criterion => criterion.text))
    // The original intent follows the proposal as rendered reading; Edit opens the exact original text.
    expect(container.querySelector('[aria-label="Goal brief"] .goals-intent__reading')?.textContent).toContain('Keep the exact original work.')
    await click('Edit goal description', false)
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Goal description"]')?.value).toBe(intent)
    await click('Done', false)
    expect(next()).toContain('Goal ready for confirmation'); expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeNull()
    let finish!: () => void
    finish = host.once('demand.confirm', { kind: 'hold-request' }).release
    await click('Confirm goal', false)
    expect(button('Saving…').disabled).toBe(true); expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeNull()
    expect(useAppStore.getState().demands.goal!.alignment!.confirmedAt).toBeNull()
    await act(async () => { finish(); await host.settle() }); await eventually(() => expect(container.querySelector('[data-goal-confirmation-state]')?.getAttribute('data-goal-confirmation-state')).toBe('confirmed'))
    expect(host.bodies('demand.confirm')).toEqual(confirmed(1))
    expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeGreaterThan(0); expect(next()).toContain('Goal confirmed · No Supervisor')
    await act(async () => useAppStore.getState().updateDemand('goal', { grounding: report() }))
    const submission = (await owner.get('goal'))!.grounding!.submissionId
    expect([...container.querySelectorAll('[data-goal-outcome]')].map(node => node.getAttribute('data-goal-outcome'))).toEqual(['met', 'met'])
    expect(container.textContent).toContain('Agent report · Not accepted yet'); expect(next()).toContain('Your turn · Review results')
    expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
    const accept = button('Accept and keep open')
    expect(accept.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref('action.accept-results'))
    expect([...container.querySelectorAll('[data-goal-outcome="met"] [data-semantic-icon="status.completed"] use')].map(use => use.getAttribute('href'))).toEqual([semanticIconHref('status.completed'), semanticIconHref('status.completed')])
    const custom = structuredClone(GRAPHITE_THEME); custom.id = 'custom.goal-review'; custom.name = 'Goal review'
    custom.icons = { 'action.accept-results': { kind: 'paths', paths: [{ d: 'M4 4H20V20H4Z' }] }, 'status.completed': { kind: 'paths', paths: [{ d: 'M12 3L21 20H3Z' }] } }
    await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
    expect(button('Accept and keep open')).toBe(accept)
    expect(document.getElementById(semanticIconHref('action.accept-results').slice(1))?.querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z')
    expect(document.getElementById(semanticIconHref('status.completed').slice(1))?.querySelector('path')?.getAttribute('d')).toBe('M12 3L21 20H3Z')
    expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
    await click('Accept and keep open'); await eventually(async () => expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeGreaterThan(0))
    expect(host.bodies('demand.accept')).toEqual([accepted(submission, false)])
    const restored = (await openDemandStore({ root: temporaryRoot }).get('goal'))!
    expect(restored).toMatchObject({ description: intent, status: 'in_progress', sessionIds: ['healthy-run'], alignment: { revision: 1, confirmedAt: expect.any(Number) }, grounding: { submissionId: submission, acceptedAt: expect.any(Number), checks: report().checks } })
    expect(container.querySelector('[data-goal-result-state]')?.getAttribute('data-goal-result-state')).toBe('accepted'); expect(next()).toBe('Accepted · Goal open')
  })

  it('shows the original intent and one clarification block without empty proposal or result sections', async () => {
    await save(); await mount()
    const discussion = button('Open discussion for Restore my work')
    expect(discussion.querySelector('[data-semantic-icon="object.agent-messaging"][aria-hidden="true"]')).not.toBeNull()
    expect(button('Clarify goal').disabled).toBe(false)
    expect(host.executed('demand.confirm')).toEqual([])
    expect(intentReading()).toContain('A healthy Agent must remain available.')
    expect(container.querySelectorAll('.goals-clarification')).toHaveLength(1)
    expect(container.querySelector('.goals-alignment')).toBeNull(); expect(container.querySelector('.goals-grounding')).toBeNull()
    expect(container.querySelector('[data-goal-result-state]')).toBeNull(); expect(next()).toBe('Goal needs an outline')
    expect(container.querySelector('.goals-clarification')?.textContent).toContain('Starts a dedicated discussion in your primary Mote')
    expect(container.querySelector('[data-demand-id]')?.getAttribute('aria-label')).toBe('Open goal Restore my work. Goal needs an outline')
    expect(container.querySelector('.goals-row__facts')?.textContent).toContain('Repo')
    expect(container.querySelector('.goals-row__next svg')).toBeNull()
    expect((await owner.get('goal'))!).toMatchObject({ description: intent, status: 'in_progress', sessionIds: ['healthy-run'] })
  })

  it('distinguishes a missing Supervisor from a confirmed plan and keeps result checks secondary', async () => {
    await save(proposal, true); await mount()
    expect(next()).toBe('Goal confirmed · No Supervisor')
    expect(container.querySelector('.goals-no-results')?.textContent).toContain('When the work is ready, ask for a check against the goal.')
    expect(container.querySelector('.goals-grounding')).toBeNull()
    expect(button('Ask agent to check work').classList.contains('primary-button')).toBe(false)
    expect(button('Open discussion for Restore my work').classList.contains('primary-button')).toBe(false)
    expect(container.querySelector('[data-goal-finite-start]')).toBeTruthy()
    expect(container.querySelector('[data-goal-accept]')).toBeNull()
    expect(container.textContent).not.toContain('Start work')
    expect((await owner.get('goal'))!).toMatchObject({ status: 'in_progress', alignment: { confirmedAt: expect.any(Number) } })
    expect((await owner.get('goal'))!.grounding).toBeUndefined()
  })

  it.each([
    ['absent proposal', undefined, false], ['unconfirmed proposal', proposal, false], ['confirmed proposal', proposal, true],
  ] as const)('calls a done goal with %s unverified when no report exists', async (_label, alignment, confirmed) => {
    await save(alignment, confirmed); await useAppStore.getState().updateDemand('goal', { status: 'done' }); await mount()
    expect([...container.querySelectorAll('[data-demand-id]')].map(node => node.getAttribute('data-demand-id'))).toEqual(['goal'])
    expect(next()).toBe('Marked done · No verification report')
    expect(container.querySelector('.goals-detail [data-goal-closeout-handoff]')).not.toBeNull()
    expect(container.querySelector(confirmed ? '[data-goal-grounding]' : alignment ? '[data-goal-confirm]' : '[data-goal-grill]')?.classList.contains('primary-button')).toBe(false)
    expect(container.querySelector('[data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
    const restored = (await openDemandStore({ root: temporaryRoot }).get('goal'))!
    expect(restored.status).toBe('done'); expect(restored.grounding).toBeUndefined()
    if (alignment) expect(restored.alignment!.confirmedAt).toEqual(confirmed ? expect.any(Number) : null)
  })

  it('keeps a report without a proposal directly readable while explaining why it cannot be accepted', async () => {
    await save(proposal, true, report())
    // Existing incomplete durable record: normal submission requires a goal; reading must still preserve its report.
    const snapshot = await owner.snapshot(); delete snapshot.demands[0]!.alignment
    await writeFile(owner.storePath, JSON.stringify(snapshot)); await useAppStore.getState().refreshDemand('goal'); await mount()
    await click('Read results')
    expect(document.activeElement).toBe(container.querySelector('[data-goal-grounding-submission]'))
    expect(container.querySelector('[data-goal-result-summary]')?.textContent).toBe(report().summary)
    expect([...container.querySelectorAll('[data-goal-outcome]')].map(node => node.getAttribute('data-goal-outcome'))).toEqual(['met', 'met'])
    await openReportedEvidence()
    expect([...container.querySelectorAll('.goals-evidence code')].map(node => node.getAttribute('title'))).toEqual(report().checks.flatMap(check => check.evidence))
    expect(container.querySelector('.goals-grounding')?.textContent).toContain('Define the goal and success criteria before accepting this report.')
    expect(container.querySelector('[data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
    expect(container.querySelector('[data-goal-grill]')?.textContent).toContain('Clarify goal'); expect(container.textContent).not.toContain('vundefined')
    expect(host.executed('demand.accept')).toEqual([])
    expect((await owner.get('goal'))!).toMatchObject({ description: intent, grounding: { checks: report().checks, acceptedAt: null } })
  })

  it('keeps the original Goal and input after Host preparation fails and distinguishes request from navigation failure', async () => {
    await save(); await mount()
    const held = host.once('demand.discuss', { kind: 'hold-request' })
    const configured = useAppStore.getState().config!, originalGoal = await owner.get('goal')
    await click('Clarify goal', false); await held.reached
    expect(button('Sending request…').disabled).toBe(true)
    await act(async () => { useAppStore.setState({ config: { ...configured, executors: {} } }); held.release(); await host.settle() })
    await eventually(() => expect(container.querySelector('.goals-detail')?.textContent).toContain('Goal request delivery is unconfirmed. Your goal and current work are kept.'))
    expect(await owner.get('goal')).toEqual(originalGoal)
    expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')).toBeNull()
    expect(discussion.core.start).toHaveBeenCalledTimes(1) // Only the already-existing primary Mote.
    expect(intentReading()).toContain('A healthy Agent must remain available.')
    await click('Open discussion for Restore my work')
    await eventually(() => expect(container.querySelector('.goals-detail')?.textContent).toContain('The discussion could not be opened.'))
    expect(button('Retry opening discussion')).toBeTruthy()
    expect(container.querySelector('[data-goal-grill]')).toBeTruthy()
    // Restore the original executor and explicitly choose it for new discussions in this Mote.
    await writeFile(join(discussion.topic.physicalDirectoryPath!, 'MOTE.md'), serializeMoteQuickMode('', { executorId: discussion.primary.executorId }))
    await act(async () => { await host.settle(); useAppStore.setState({ config: configured }) })
    await click('Retry opening discussion')
    await eventually(() => expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')?.recipient.kind).toBe('agent'))
    expect(container.querySelector('.goals-detail')?.textContent).not.toContain('The discussion could not be opened.')
    expect(discussion.core.start).toHaveBeenCalledTimes(2)
    const bound = readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')!
    if (bound.recipient.kind !== 'agent') throw new Error('The original discussion Agent is not confirmed')
    const created = await discussion.core.core.inspectAgentCreation(bound.recipient.agentSessionId)
    expect(created.creation?.initialPrompt).toBe('not-requested') // Opening does not silently send the failed clarification.
  })

  it('accepts a real reported gap only through the explicit action and keeps the gap and its evidence', async () => {
    await save(proposal, true, report('gap')); await mount()
    expect(container.querySelector('[data-goal-accept]')).toBeNull(); expect(next()).toContain('Your turn · Review reported gaps')
    expect(container.textContent).toContain('Reported gap'); expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
    const submission = (await owner.get('goal'))!.grounding!.submissionId
    await click('Accept gaps and keep open'); await eventually(() => expect(next()).toBe('Accepted with gaps · Goal open'))
    expect(host.bodies('demand.accept')).toEqual([accepted(submission, true)])
    expect((await owner.get('goal'))!.grounding!.checks).toEqual(report('gap').checks)
    expect(container.querySelector('[data-goal-result-state]')?.getAttribute('data-goal-result-state')).toBe('accepted-with-gaps')
    expect(container.textContent).toContain('Those gaps remain part of the record')
  })

  it.each([
    ['unknown', report('unknown'), 'Results need checking'],
    ['missing check', { ...report(), checks: [report().checks[0]!] }, 'Results need checking'],
    ['missing evidence', { ...report(), checks: report().checks.map(check => ({ ...check, evidence: [] })) }, 'Results need checking'],
    ['unlocatable evidence', { ...report(), checks: report().checks.map(check => ({ ...check, evidence: ['trust me'] })) }, 'Results need checking'],
    ['unexplained gap', { ...report('gap'), checks: report('gap').checks.map(check => ({ ...check, note: '' })) }, 'Results need checking'],
    ['empty checks', { ...report(), checks: [] }, 'Results need checking'],
  ] as const)('keeps %s reported and cannot accept it as a normal result or a gap', async (_label, grounding, expected) => {
    await save(proposal, true, { ...grounding, checks: [...grounding.checks] }); await mount()
    expect(container.querySelectorAll('[data-goal-criterion-id]')).toHaveLength(2)
    expect(container.querySelector('[data-goal-accept]')).toBeNull(); expect(container.querySelector('[data-goal-accept-gaps]')).toBeNull()
    expect(next()).toBe(expected); expect(host.executed('demand.accept')).toEqual([]); expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
  })

  it.each([
    ['open questions', { ...proposal, openQuestions: ['Should resume happen automatically or after a click?'] }, 'Open questions · Clarify the goal'],
    ['empty criteria', { ...proposal, criteria: [] }, 'Success criteria needed'],
  ] as const)('shows %s before confirmation without letting status manufacture acknowledgement', async (_label, alignment, expected) => {
    await save({ ...alignment, criteria: [...alignment.criteria], openQuestions: [...alignment.openQuestions] }); await mount()
    expect(container.querySelector('[data-goal-confirm]')).toBeNull(); expect(container.querySelector('[data-goal-accept]')).toBeNull()
    expect(container.querySelector('[data-goal-alignment-revision]')?.getAttribute('data-goal-alignment-revision')).toBe('1')
    expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeNull(); expect(host.executed('demand.confirm')).toEqual([])
    expect(next()).toBe(expected); expect(container.querySelector('.goals-alignment .goals-section-heading .goals-caption')?.textContent).toBe(_label === 'open questions' ? 'Questions to clarify' : 'Define success criteria')
    expect([...container.querySelectorAll('.goals-detail .primary-button')].map(node => node.textContent?.trim())).toEqual([_label === 'open questions' ? 'Ask Mote to clarify' : 'Discuss changes in goal discussion'])
  })

  it('keeps an earlier accepted report visible but stale when the target changes, and preserves same-content acknowledgements', async () => {
    await save(proposal, true, report()); const submission = (await owner.get('goal'))!.grounding!.submissionId
    await useAppStore.getState().acceptDemandResult('goal', 1, submission)
    const before = (await owner.get('goal'))!
    await useAppStore.getState().updateDemand('goal', { alignment: proposal, grounding: report() })
    expect((await owner.get('goal'))!.alignment).toEqual(before.alignment); expect((await owner.get('goal'))!.grounding).toEqual(before.grounding)
    await useAppStore.getState().updateDemand('goal', { alignment: { ...proposal, criteria: [...proposal.criteria, { id: 'draft', text: 'Unsent drafts return exactly.' }] } }); await mount()
    expect(container.querySelectorAll('[data-goal-outcome="stale"]')).toHaveLength(3)
    expect(container.querySelector('[data-goal-result-state]')?.getAttribute('data-goal-result-state')).toBe('stale')
    expect(container.querySelector('[data-goal-accept]')).toBeNull(); expect(container.querySelector('[data-goal-accept-gaps]')).toBeNull()
    expect(container.textContent).toContain('previous acceptance does not apply'); expect(next()).toContain('Goal ready for confirmation')
    await click('Confirm goal'); await eventually(() => expect(next()).toBe('Results need updating'))
    expect((await owner.get('goal'))!.grounding!.acceptedAt).toBe(before.grounding!.acceptedAt)
  })

  it('rejects an unread concurrent goal revision, reloads through the owner, and requires another human confirmation', async () => {
    await save(proposal); await mount()
    const unchanged = useAppStore.getState().demands.goal
    await openDemandStore({ root: temporaryRoot }).proposeAlignment('goal', { ...proposal, summary: 'A different target from another caller.' })
    await click('Confirm goal'); await eventually(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')?.textContent).toContain('changed'))
    expect(host.bodies('demand.confirm')).toEqual(confirmed(1)); expect(useAppStore.getState().demands.goal).toEqual(unchanged); expectReloadOnly()
    // Reload reads the exact Goal from its original owner (demand.show); that read fails once before reaching it.
    host.once('demand.show', { kind: 'reject', error: new Error('Owner unavailable') })
    await click('Reload current proposal'); await eventually(() => expect(container.textContent).toContain('Reload failed: Owner unavailable'))
    expect(useAppStore.getState().demands.goal).toEqual(unchanged); expectReloadOnly()
    await click('Reload current proposal'); await eventually(() => expect(container.querySelector('[data-goal-summary]')?.textContent).toBe('A different target from another caller.'))
    expect(host.executed('demand.confirm')).toHaveLength(1); expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeNull()
    expect(useAppStore.getState().demands.goal).toMatchObject({ description: intent, source: 'session', sessionIds: ['healthy-run'], alignment: { revision: 2, confirmedAt: null } })
    await click('Confirm goal'); await eventually(async () => expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeGreaterThan(0))
    expect(host.bodies('demand.confirm')).toEqual(confirmed(1, 2))
  })

  it('rejects an unread report submission and never retries approval of the replacement during reload', async () => {
    await save(proposal, true, report()); await mount(); const oldSubmission = (await owner.get('goal'))!.grounding!.submissionId
    await openDemandStore({ root: temporaryRoot }).proposeGrounding('goal', { ...report('gap'), summary: 'A newly reported gap.' })
    await click('Accept and keep open'); await eventually(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')?.textContent).toContain('changed'))
    expect(host.bodies('demand.accept')).toEqual([accepted(oldSubmission, false)]); expectReloadOnly()
    expect(useAppStore.getState().demands.goal!.grounding!.acceptedAt).toBeNull()
    await click('Reload current proposal'); await eventually(() => expect(container.querySelector('[data-goal-result-summary]')?.textContent).toBe('A newly reported gap.'))
    expect(host.executed('demand.accept')).toHaveLength(1); expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
    expect(container.querySelector('[data-goal-accept]')).toBeNull()
    await click('Accept gaps and keep open'); await eventually(async () => expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeGreaterThan(0))
    expect(host.bodies('demand.accept').at(-1)).toEqual(accepted((await owner.get('goal'))!.grounding!.submissionId, true))
  })

  it('retains an unconfirmed receipt, reloads and requires a new explicit acceptance of the same reviewed report', async () => {
    await save(proposal, true, report()); await mount(); const submission = (await owner.get('goal'))!.grounding!.submissionId
    host.once('demand.accept', { kind: 'reject', error: new Error('Receipt unavailable') })
    await click('Accept and keep open'); await eventually(() => expect(container.textContent).toContain('Result acceptance is unconfirmed'))
    expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull(); expect(useAppStore.getState().demands.goal!.grounding!.acceptedAt).toBeNull()
    expectReloadOnly(); await click('Reload current proposal')
    expect(host.executed('demand.accept')).toHaveLength(1); expect(button('Accept and keep open')).toBeTruthy()
    await click('Accept and keep open'); await eventually(() => expect(next()).toBe('Accepted · Goal open'))
    expect(host.bodies('demand.accept')).toEqual([accepted(submission, false), accepted(submission, false)])
  })

  it('keeps recovery primary when changed owner facts arrive while its receipt failure is retained', async () => {
    await save(proposal); await mount()
    host.once('demand.confirm', { kind: 'reject', error: new Error('Receipt unavailable') })
    await click('Confirm goal'); expectReloadOnly()
    await act(async () => useAppStore.getState().updateDemand('goal', { alignment: { ...proposal, openQuestions: ['Should the original Agent resume automatically?'] } }))
    expectReloadOnly(); expect(button('Discuss changes').classList.contains('primary-button')).toBe(false)
    expect(button('Discuss changes').disabled).toBe(false)
    await owner.proposeAlignment('goal', proposal); await owner.confirmAlignment('goal', 3)
    // Another caller changed the original Goal; the Host owner fences writes on updatedAt, so this write carries the owner's current one.
    await act(async () => useAppStore.getState().updateDemand('goal', { description: intent }, undefined, (await owner.get('goal'))!.updatedAt))
    expectReloadOnly(); expect(button('Open discussion for Restore my work').classList.contains('primary-button')).toBe(false)
    expect(button('Open discussion for Restore my work').disabled).toBe(false)
    await click('Reload current proposal')
    expect(container.querySelector('[data-goal-acknowledgement-failure]')).toBeNull()
    expect(next()).toBe('Goal confirmed · No Supervisor'); expect(button('Open discussion for Restore my work').classList.contains('primary-button')).toBe(false)
    expect(host.bodies('demand.confirm')).toEqual(confirmed(1))
    expect((await owner.get('goal'))!).toMatchObject({ description: intent, sessionIds: ['healthy-run'], alignment: { revision: 3, confirmedAt: expect.any(Number) } })
  })

  it.each(['confirm', 'accept'] as const)('reads a durable successful %s after a lost receipt without sending a second acknowledgement', async (kind) => {
    await save(proposal, kind === 'accept', kind === 'accept' ? report() : undefined)
    const healthyRun = { id: 'healthy-run', label: 'Original Agent', hostId: 'local', providerId: 'codex', workspacePath: config.workspaces[0]!.path, kind: 'agent', control: { kind: 'agent', hostId: 'local', agentSessionId: 'healthy-run', run: { runId: 'original-healthy-run' } }, processState: 'running', status: { state: 'working', observedAt: _reshape_fixtureEpoch(0, 0, 1) }, capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' } } as SessionSnapshot
    useAppStore.setState({ sessions: [healthyRun] }); await mount()
    const reviewed = useAppStore.getState().demands.goal!
    // The original Host owner commits; only the receipt back to the renderer is lost.
    const readsBefore = host.executed('demand.show').length
    const lost = host.once(kind === 'confirm' ? 'demand.confirm' : 'demand.accept', { kind: 'lose-receipt', error: new Error('Receipt lost after the owner committed') })
    await click(kind === 'confirm' ? 'Confirm goal' : 'Accept and keep open')
    await eventually(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')?.textContent).toContain('is unconfirmed'))
    expectReloadOnly()
    expect((await lost.committed).operation).toBe(kind === 'confirm' ? 'demand.confirm' : 'demand.accept')
    const committed = (await openDemandStore({ root: temporaryRoot }).get('goal'))!
    const savedAt = kind === 'confirm' ? committed.alignment!.confirmedAt : committed.grounding!.acceptedAt
    expect(savedAt).toBeGreaterThan(0)
    const observed = useAppStore.getState().demands.goal!
    const observedAt = kind === 'confirm' ? observed.alignment?.confirmedAt : observed.grounding?.acceptedAt
    if (observedAt != null) {
      // A separate authenticated Host read is allowed to observe its real commit, never a fabricated ACK.
      expect(observedAt).toBe(savedAt)
      expect(observed.updatedAt).toBe(committed.updatedAt)
      expect(observed.activities).toEqual(committed.activities)
      expect(host.executed('demand.show').length).toBeGreaterThan(readsBefore)
      if (kind === 'confirm') {
        const { confirmedBy, ...content } = observed.alignment!
        expect(confirmedBy).toMatchObject({ kind: 'user', id: expect.any(String) })
        expect({ ...content, confirmedAt: null }).toEqual(reviewed.alignment)
      } else expect(observed.alignment).toEqual(reviewed.alignment)
      expect(kind === 'accept' ? { ...observed.grounding!, acceptedAt: null } : observed.grounding).toEqual(reviewed.grounding)
      expect({ id: observed.id, title: observed.title, description: observed.description, sessionIds: observed.sessionIds, status: observed.status })
        .toEqual({ id: reviewed.id, title: reviewed.title, description: reviewed.description, sessionIds: reviewed.sessionIds, status: reviewed.status })
    } else expect(observed).toEqual(reviewed)
    expect(kind === 'confirm' ? reviewed.alignment!.confirmedAt : reviewed.grounding!.acceptedAt).toBeNull()
    await click('Reload current proposal')
    expect(container.querySelector('[data-goal-acknowledgement-failure]')).toBeNull()
    expect(kind === 'confirm' ? useAppStore.getState().demands.goal!.alignment!.confirmedAt : useAppStore.getState().demands.goal!.grounding!.acceptedAt).toBe(savedAt)
    expect(next()).toBe(kind === 'confirm' ? 'Goal confirmed · No Supervisor' : 'Accepted · Goal open')
    expect(container.textContent).toContain(kind === 'confirm' ? 'Goal confirmed' : 'Accepted by you')
    expect(container.querySelector('[data-goal-confirm], [data-goal-accept], [data-goal-accept-gaps]')).toBeNull()
    expect(host.executed('demand.confirm')).toHaveLength(kind === 'confirm' ? 1 : 0)
    expect(host.executed('demand.accept')).toHaveLength(kind === 'accept' ? 1 : 0)
    expect(useAppStore.getState().sessions).toEqual([healthyRun])
    expect((await owner.get('goal'))!).toMatchObject({ description: intent, status: 'in_progress', sessionIds: ['healthy-run'] })
    if (kind === 'accept') expect((await owner.get('goal'))!.grounding!.submissionId).toBe(reviewed.grounding!.submissionId)
  })

  it.each(['grill', 'grounding'] as const)('keeps the exact canonical discussion Run and original %s input when readiness is unavailable', async mode => {
    await save(mode === 'grounding' ? proposal : undefined, mode === 'grounding'); await mount()
    await click('Open discussion for Restore my work')
    await eventually(() => expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')?.recipient.kind).toBe('agent'))
    const binding = readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')!
    if (binding.recipient.kind !== 'agent') throw new Error('The original discussion Agent is not confirmed')
    const original = discussion.core.core.agentSession(binding.recipient.agentSessionId)
    const native = (discussion.core.core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence
    vi.mocked(native.wait).mockRejectedValueOnce(new Error('Prompt readiness not observed'))
    await click(mode === 'grill' ? 'Clarify goal' : 'Ask agent to check work')
    await eventually(() => expect(container.querySelector('.goals-detail')?.textContent).toContain(
      mode === 'grounding' ? 'Delivery is unconfirmed.' : 'Prompt readiness not observed'))
    if (mode === 'grounding') {
      expect(container.querySelector('[data-goal-verification] .launcher-mote__target')).toBeNull()
      expect(container.querySelector('[data-goal-verification]')?.textContent).not.toContain('Prompt readiness not observed')
      await click('Check and continue')
      const checks = host.bodies('demand.discuss').filter(request => request.mode === 'grounding')
      expect(checks).toHaveLength(2)
      expect(checks[1]).toEqual(checks[0])
    }
    const request = host.executed('demand.discuss').at(-1)!, writes = [...discussion.core.writes]
    const key = { kind: 'prompt' as const, agentSessionId: original.agentSessionId, expectedRun: original.run, submissionId: request.requestId }
    const retained = await discussion.core.core.inspectAgentPromptSubmission(key)
    expect(retained).not.toBeNull()
    expect(retained?.admission?.intent?.message).toMatchObject({ userContent: mode === 'grill' ? 'Clarify this existing Goal.' : 'Inspect this existing Goal and its actual results.', systemContext: expect.stringContaining('Use amux goal inspect --help with this Goal') })
    expect(retained?.admission?.acknowledged).not.toBe(true)
    await expect(host.hostGoals.execute(request, {})).rejects.toBeTruthy()
    expect(discussion.core.writes).toEqual(writes) // Reconciliation never repeats the unknown original input.
    expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')).toEqual(binding)
    expect(discussion.core.core.agentSession(original.agentSessionId).run).toEqual(original.run)
    expect((await owner.get('goal'))!.description).toBe(intent)
    if (mode === 'grounding') expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeGreaterThan(0)
    expect((await owner.get('goal'))!.grounding).toBeUndefined()
  })

  it('keeps unbound local evidence readable and copyable without guessing its Project workspace', async () => {
    await save(proposal, true, report())
    const read = vi.spyOn(api.files, 'read'), publicRead = vi.spyOn(api.files, 'readPublic')
    const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    await mount()
    await openReportedEvidence()
    expect(container.querySelectorAll('.goals-evidence__open')).toHaveLength(0)
    expect(container.textContent).toContain('Original reference · File source not recorded')
    await click('Copy evidence location artifacts/restart.log:12')
    expect(copy).toHaveBeenCalledExactlyOnceWith('artifacts/restart.log:12')
    expect(read).not.toHaveBeenCalled(); expect(publicRead).not.toHaveBeenCalled()
    expect((await owner.get('goal'))!.grounding!.acceptedAt).toBeNull()
    expect(useAppStore.getState().selectedDemandId).toBe('goal'); expect((await owner.get('goal'))!.sessionIds).toEqual(['healthy-run'])
  })

  it('keeps a failed acknowledgement attached across navigation, then reloads before a new explicit acceptance', async () => {
    await save(proposal, true, report()); await seedStoredDemand(owner, { id: 'other', title: 'Another real goal' }); await useAppStore.getState().refreshDemand('other'); await mount()
    const submission = (await owner.get('goal'))!.grounding!.submissionId
    host.once('demand.accept', { kind: 'reject', error: new Error('Receipt unavailable') })
    await click('Accept and keep open'); await eventually(() => expect(container.textContent).toContain('Result acceptance is unconfirmed'))
    expectReloadOnly(); await click('Back to goals')
    expect(container.querySelector('.goals-detail')).toBeNull()
    expect(container.querySelector('[data-demand-id="goal"] .goals-row__next')?.textContent).toBe('Acknowledgement unconfirmed')
    expect(host.executed('demand.accept')).toHaveLength(1)
    await act(async () => (container.querySelector('[data-demand-id="goal"]') as HTMLElement).click())
    expectReloadOnly(); expect(host.executed('demand.accept')).toHaveLength(1)
    await act(async () => (container.querySelector('[data-demand-id="other"]') as HTMLElement).click())
    expect(container.querySelector('[data-goal-acknowledgement-failure]')).toBeNull()
    await act(async () => (container.querySelector('[data-demand-id="goal"]') as HTMLElement).click())
    expect(container.querySelector('[data-goal-acknowledgement-failure]')?.textContent).toContain('Receipt unavailable')
    expectReloadOnly(); await click('Reload current proposal')
    expect(host.executed('demand.accept')).toHaveLength(1); expect(button('Accept and keep open')).toBeTruthy()
    await click('Accept and keep open'); await eventually(() => expect(next()).toBe('Accepted · Goal open'))
    expect(host.bodies('demand.accept')).toEqual([accepted(submission, false), accepted(submission, false)])
  })

  it('keeps pending acknowledgement attached to its Goal and prevents duplicate requests when returning to it', async () => {
    await save(proposal); await seedStoredDemand(owner, { id: 'other', title: 'Another real goal' }); await useAppStore.getState().refreshDemand('other'); await mount()
    let finish!: () => void
    finish = host.once('demand.confirm', { kind: 'hold-request' }).release
    await click('Confirm goal', false)
    await act(async () => (container.querySelector('[data-demand-id="other"]') as HTMLElement).click())
    await act(async () => (container.querySelector('[data-demand-id="goal"]') as HTMLElement).click())
    expect(button('Saving…').disabled).toBe(true); await click('Saving…', false)
    expect(host.bodies('demand.confirm')).toEqual(confirmed(1))
    await act(async () => { finish(); await host.settle() })
    expect(next()).toBe('Goal confirmed · No Supervisor'); expect((await owner.get('goal'))!.alignment!.confirmedAt).toBeGreaterThan(0)
  })

  it('does no default render work for unrelated Session output while a current report is visible', async () => {
    await save(proposal, true, report()); const related = { id: 'healthy-run', kind: 'agent', hostId: 'local', providerId: 'codex', control: { kind: 'agent', hostId: 'local', agentSessionId: 'healthy-run', run: { runId: 'original-healthy-run' } }, label: 'Original Agent', status: { state: 'waiting' }, workspacePath: _hygiene_fixturePath("repo"), capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' } } as SessionSnapshot
    const unrelated = { ...related, id: 'unrelated', control: { kind: 'agent', hostId: 'local', agentSessionId: 'unrelated', run: { runId: 'unrelated-run' } } } as SessionSnapshot; useAppStore.setState({ sessions: [related, unrelated] })
    const commits = vi.fn(); await act(async () => root.render(createElement(Profiler, { id: 'goals', onRender: commits }, createElement(GlobalBoardSurface))))
    expect(container.querySelectorAll('.goal-review--report [data-goal-criterion-id]')).toHaveLength(2)
    expect(useAppStore.getState().demands.goal?.sessionIds).toEqual([related.id])
    await act(async () => { await host.settle(); await prepareRendererUpdate() })
    const count = commits.mock.calls.length; expect(count).toBeGreaterThan(0)
    await act(async () => useAppStore.setState({ sessions: [related, { ...unrelated, latestOutputBytes: 99999, updatedAt: _reshape_fixtureEpoch(0, 0, 9) }], tabs: { ...useAppStore.getState().tabs } }))
    expect(commits.mock.calls.length).toBe(count)
  })
})

it('suggests the launcher choice independently of the active Mote Tab and honors the saved Mote configuration', async () => {
  await save(proposal, true)
  const current = useAppStore.getState().config!, launcher = useLauncherState.getState()
  await writeFile(join(discussion.topic.physicalDirectoryPath!, 'MOTE.md'), serializeMoteQuickMode('', { executorId: discussion.primary.executorId }))
  useAppStore.setState({ config: { ...current, executors: { ...current.executors, alternate: { ...current.executors[discussion.primary.executorId]!, label: 'Launcher choice' } } } })
  useLauncherState.setState({ executors: { [SCRATCH_WORKSPACE_ID]: 'alternate' } })
  try {
    await useAppStore.getState().requestDemandPmoTask('goal', 'grounding')
    expect(host.bodies('demand.discuss')).toMatchObject([{ initialExecutorId: 'alternate', mode: 'grounding' }])
    expect((await owner.get('goal'))?.discussionIntent?.executorId).toBe(discussion.primary.executorId)
  } finally { useLauncherState.setState(launcher, true) }
})

it('requests a check for the exact Goal before offering acceptance of unverified results', async () => {
  await save(proposal, true, report('unknown'))
  await useAppStore.getState().updateDemand('goal', { status: 'in_review' })
  await mount()
  const verify = container.querySelector<HTMLButtonElement>('[data-goal-evidence-next] [data-goal-grounding]')!
  const held = host.once('demand.discuss', { kind: 'hold-request' })
  await click(verify.textContent!.trim(), false)
  await held.reached
  expect(verify.disabled).toBe(true)
  await act(async () => { held.release(); await host.settle() })
  expect(host.bodies('demand.discuss')).toEqual([expect.objectContaining({ demandId: 'goal', mode: 'grounding' })])
  expect(host.bodies('demand.discuss')[0]).not.toHaveProperty('executorId')
  await eventually(() => expect(container.querySelector('[data-goal-verification]')?.textContent).toContain('Open conversation'))
  expect(host.bodies('demand.accept')).toEqual([])
  expect((await owner.get('goal'))!.grounding!.checks).toEqual(report('unknown').checks)
})


async function chooseVerifier(label: string) {
  const trigger = container.querySelector('[data-goal-verification] [aria-label^="Choose recipient:"]')!
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === label)
  expect(item, label).toBeDefined()
  await act(async () => item!.click())
}

it.each(['existing', 'new', 'mote'] as const)('sends a separate check to the chosen %s without replacing the original discussion', async kind => {
  await save(proposal, true, report('unknown')); await mount()
  await click('Open discussion for Restore my work')
  await eventually(() => expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')?.recipient.kind).toBe('agent'))
  const original = readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')
  await act(async () => useAppStore.setState({ demandPmoTabIds: { goal: 'retained-unavailable-tab' } }))
  host.clear()
  await chooseVerifier(kind === 'existing' ? 'Existing Agent' : kind === 'new' ? 'New Agent' : discussion.topic.title)
  if (kind !== 'mote') {
    expect(button('Ask agent to check work').disabled).toBe(true)
    if (kind === 'existing') {
      const request = container.querySelector('[data-goal-verification]')!
      expect(request.querySelector('[aria-label="Existing Agent"]')?.textContent).toContain('Choose an Agent')
      expect(request.querySelector('p[role="status"]')?.textContent).toContain('Choose who should check the goal and its evidence.')
      expect(request.textContent).not.toContain('location is unconfirmed')
    }
    const label = kind === 'existing' ? 'Existing Agent' : 'Verification Agent'
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!.click())
    const value = kind === 'existing' ? JSON.stringify(['local', discussion.primary.agentSessionId]) : discussion.primary.executorId
    const option = [...document.querySelectorAll<HTMLElement>('.selection-field__menu [role="option"]')].find(item => item.dataset.value === value)
    expect(option, value).toBeDefined()
    await act(async () => option!.click())
    if (kind === 'existing') expect(container.querySelector('[data-goal-verification] p[role="status"]')?.textContent)
      .toContain('Sends the goal and evidence to the selected Agent.')
  }
  expect(host.bodies('demand.discuss')).toHaveLength(0)
  expect(button('Ask agent to check work').disabled).toBe(false)
  await click('Ask agent to check work')
  await eventually(() => expect(container.querySelector('[data-goal-verification]')?.textContent).toContain('Open conversation'))
  const target = kind === 'existing'
    ? { kind: 'agent', hostId: 'local', agentSessionId: discussion.primary.agentSessionId, tabId: 'primary-tab', regionId: 'primary-region' }
    : { kind: kind === 'new' ? 'new-agent' : 'mote', spaceId: expect.any(String), zoneId: expect.any(String), ...(kind === 'new' ? { executorId: discussion.primary.executorId } : {}) }
  expect(host.bodies('demand.discuss')).toEqual([expect.objectContaining({ verificationTarget: target, mode: 'grounding', demandId: 'goal' })])
  expect(readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'goal')).toEqual(original)
  expect(useAppStore.getState().demandPmoTabIds.goal).toBe('retained-unavailable-tab')
  await click('Open conversation')
  expect(host.bodies('demand.discuss')).toHaveLength(1)
  expect(host.bodies('demand.accept')).toHaveLength(0)
})

it('rejects the old inferred Executor without dispatch, then permits an explicit check with a fresh identity', async () => {
  await save(proposal, true, report('unknown'))
  const old = { goalId: 'goal', mode: 'grounding' as const, requestId: 'old-check', executorId: 'other-executor' }
  useAppStore.setState({ goalDiscussionRequests: { [JSON.stringify(['goal', 'grounding'])]: old } })
  await mount()
  await click('Check and continue')
  await eventually(() => expect(container.querySelector('[data-goal-verification="rejected"]')?.textContent).toContain('Not sent'))
  expect(host.executed('demand.discuss')[0]).toMatchObject({ requestId: old.requestId, executorId: old.executorId })
  expect(discussion.core.start).toHaveBeenCalledTimes(1)
  expect(container.textContent).not.toContain('Error invoking remote method')
  await chooseVerifier(discussion.topic.title)
  await click('Ask agent to check work')
  await eventually(() => expect(container.querySelector('[data-goal-verification="sent"]')).not.toBeNull())
  const requests = host.executed('demand.discuss')
  expect(requests).toHaveLength(2)
  expect(requests[1]?.requestId).not.toBe(old.requestId)
  expect(requests[1]?.verificationTarget).toMatchObject({ kind: 'mote' })
  expect(requests[1]).not.toHaveProperty('executorId')
  expect(requests[1]).not.toHaveProperty('initialExecutorId')
})

it.each(['saved', 'lost receipt'] as const)('closes a reviewed Goal with the original unverified check and a reason (%s)', async mode => {
  await save(proposal, true, report('unknown'))
  await useAppStore.getState().updateDemand('goal', { status: 'in_review' })
  await mount()
  const submission = (await owner.get('goal'))!.grounding!.submissionId
  await click('Review results')
  expect(document.activeElement?.getAttribute('data-goal-grounding-submission')).toBe(submission)
  await act(async () => container.querySelector<HTMLElement>('.goal-review__early > summary')!.click())
  await click('Finish with unverified results')
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain(proposal.criteria[1]!.text)
  expect(dialog.textContent).toContain('This ends follow-up.')
  expect(dialog.querySelector('details')?.hasAttribute('open')).toBe(false)
  const submit = dialog.querySelector<HTMLButtonElement>('[data-confirm-label="Finish and keep unverified results"]')!
  expect(submit.disabled).toBe(true)
  expect(host.bodies('demand.accept')).toHaveLength(0)
  const input = dialog.querySelector<HTMLTextAreaElement>('textarea')!
  const reason = 'The original pre-Stop input observation was not recorded.'
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '  ' + reason + '  ')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(submit.disabled).toBe(false)
  if (mode === 'lost receipt') host.once('demand.accept', { kind: 'lose-receipt' })
  await act(async () => { submit.click(); await host.settle() })
  expect(host.bodies('demand.accept')).toEqual([{ ...accepted(submission, false),
    finish: true, expectedWorkRound: 0, unknownResults: [{ criterionId: 'agent', reason }] }])
  expect((await owner.get('goal'))!).toMatchObject({ status: 'done', grounding: { submissionId: submission,
    unknownDecision: { checks: [{ criterionId: 'agent', reason }] }, checks: report('unknown').checks } })
  if (mode === 'lost receipt') {
    await eventually(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')).not.toBeNull())
    await click('Reload current proposal', false)
  }
  await eventually(() => expect(container.querySelector('[data-goal-result-state="closed-unverified"]')).not.toBeNull())
  if (mode === 'saved') await eventually(() => expect(document.activeElement).toBe(container.querySelector('[data-goal-result-state="closed-unverified"]')))
  expect(host.executed('demand.accept')).toHaveLength(1)
})

it('opens the Goal card context menu and copies its original link without selecting it', async () => {
  await save(proposal, true)
  const goal = useAppStore.getState().demands.goal!
  expect(goal.address?.goalUrl).toBeTruthy()
  await owner.revisePlan('goal', { operationId: 'card-workflow', expectedRevision: 0, alignmentRevision: 1, nodes: [
    { id: 'prepare', title: 'Prepare', outcome: 'Ready materials', executor: null, dependsOn: [], criterionIds: ['tabs'], check: 'Inspect materials' },
    { id: 'verify', title: 'Verify', outcome: 'Verified work', executor: null, dependsOn: ['prepare'], criterionIds: ['agent'], check: 'Inspect original Session' },
  ] }, { kind: 'user', id: 'reviewer' })
  await useAppStore.getState().refreshDemand('goal')
  const unrelated = {
    id: 'unrelated', kind: 'agent', hostId: 'local', providerId: 'codex', label: 'Unrelated Agent',
    control: { kind: 'agent', hostId: 'local', agentSessionId: 'unrelated', run: { runId: 'unrelated-run' } },
  } as SessionSnapshot
  useAppStore.setState({ selectedDemandId: null, sessions: [unrelated] })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const commits = vi.fn()
  await act(async () => root.render(createElement(Profiler, { id: 'goal-board', onRender: commits }, createElement(GlobalBoardSurface))))
  await click('Board view', false)
  const card = container.querySelector<HTMLElement>('[data-demand-id="goal"]')!
  const preview = card.querySelector('[data-goal-workflow-preview]')!
  expect([...preview.querySelectorAll('[data-ticket-state]')].map(node => node.getAttribute('data-ticket-state'))).toEqual(['ready', 'waiting'])
  expect(preview.querySelector('path')?.getAttribute('d')?.match(/M /gu)).toHaveLength(3)
  await act(async () => { await host.settle(); await prepareRendererUpdate() })
  const beforeUnrelatedOutput = commits.mock.calls.length
  await act(async () => useAppStore.setState({ sessions: [{ ...unrelated, latestOutputBytes: 99999 }] }))
  expect(commits.mock.calls.length).toBe(beforeUnrelatedOutput)
  await act(async () => card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 24, clientY: 80 })))
  const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Copy goal link')!
  expect(menuItem).toBeDefined()
  await act(async () => menuItem.click())
  await eventually(() => expect(copy).toHaveBeenCalledExactlyOnceWith(goal.address!.goalUrl))
  expect(useAppStore.getState().selectedDemandId).toBeNull()
  expect(card.querySelector('[role="status"]')?.textContent).toBe('Goal link copied')

  const pulse = '.goal-card-workflow__pulse'
  expect(preview.querySelector(pulse)).toBeNull()
  await act(async () => {
    await owner.update('goal', { supervisorSessionId: 'supervisor', assigneeSessionIds: ['supervisor', 'healthy-run'] })
    await owner.prepareDelegation('goal', {
      operationId: 'card-workflow-attempt', sourceMessageId: 'card-workflow-source',
      hostId: 'local', ownerAgentSessionId: 'supervisor', workerAgentSessionId: 'healthy-run',
      ownerRunId: 'supervisor-run', workerRunId: 'worker-run', threadId: 'workflow-thread',
      text: 'Prepare materials', alignmentRevision: 1, criterionIds: ['tabs'],
      planNodeId: (await owner.get('goal'))!.plan!.nodes[0]!.id,
    }, 'supervisor')
    await useAppStore.getState().refreshDemand('goal')
  })
  expect(card.querySelector('[data-ticket-state="unknown"]')).not.toBeNull()
  expect(card.querySelector(pulse)).toBeNull()

  await act(async () => {
    await owner.linkDelegation('goal', 'card-workflow-attempt', 'card-workflow-source', 'supervisor')
    await useAppStore.getState().refreshDemand('goal')
  })
  const working = card.querySelector('[data-ticket-state="working"]')!
  expect(card.querySelectorAll(pulse)).toHaveLength(1)
  expect(working.previousElementSibling).toBe(card.querySelector(pulse))
  expect(card.querySelector('[data-ticket-state="waiting"]')).not.toBeNull()
})

it('Goal freshness shows the original key times, keeps stale work visible and pages old finished records', async () => {
  const now = Date.now(), day = 86_400_000
  const archived = Array.from({ length: 21 }, (_, index) => `older-${index}`)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 40 * day)
  try {
    await seedStoredDemand(owner, { id: 'stale-active', title: 'Stale active', status: 'in_progress' })
    await seedStoredDemand(owner, { id: 'unverified', title: 'Still needs review', status: 'done' })
    clock.mockReturnValue(now - 45 * day)
    await seedStoredDemand(owner, { id: 'older-0', title: 'An accepted delivery', status: 'in_progress' })
    clock.mockReturnValue(now - 40 * day)
    await owner.proposeAlignment('older-0', proposal)
    await owner.confirmAlignment('older-0', 1)
    const saved = await owner.proposeGrounding('older-0', report())
    await owner.acceptGrounding('older-0', 1, saved.demand.grounding!.submissionId, false,
      { operationId: 'finish-old-goal', expectedWorkRound: 0, by: { kind: 'user', id: 'reviewer' } })
    for (const id of archived.slice(1)) await seedStoredDemand(owner, { id, title: id, status: 'cancelled' })
    clock.mockReturnValue(now - 10 * day)
    await seedStoredDemand(owner, { id: 'aging-active', title: 'Aging active', status: 'backlog' })
  } finally { clock.mockRestore() }
  await owner.update('stale-active', { title: 'Old goal with a recent edit' })
  await owner.update('older-0', { title: 'An accepted delivery with a recent edit' })
  await seedStoredDemand(owner, { id: 'recent-done', title: 'Recently finished', status: 'done' })
  await seedStoredDemand(owner, { id: 'cancelled-without-time', title: 'Cancellation time unavailable', status: 'cancelled' })
  await owner.mutate('update', snapshot => {
    const stored = snapshot.demands.find(goal => goal.id === 'cancelled-without-time')!
    delete stored.cancelledAt
    return stored
  })
  const sameDay = (await seedStoredDemand(owner, { id: 'same-day', title: 'Finished the same day', status: 'cancelled' })).demand
  const ids = ['stale-active', 'aging-active', 'recent-done', 'unverified', 'cancelled-without-time', 'same-day', ...archived]
  await Promise.all(ids.map(id => useAppStore.getState().refreshDemand(id)))
  await mount()
  await click('Board view', false)
  expect(container.querySelector('[data-demand-id="stale-active"]')?.getAttribute('data-goal-freshness')).toBe('stale')
  expect(container.querySelector('[data-demand-id="aging-active"]')?.getAttribute('data-goal-freshness')).toBe('aging')
  expect(container.querySelector('[data-demand-id="recent-done"]')?.getAttribute('data-goal-freshness')).toBe('fresh')
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-demand-id="${id}"]`)!
  const stamp = (id: string) => row(id).querySelector('.goal-freshness-stamp')!
  const iso = (at: number) => new Date(at).toISOString()
  const times = (element: Element) => [...element.querySelectorAll('time')].map(node => node.dateTime)
  expect(stamp('stale-active').textContent).toContain('Stale Created')
  expect(stamp('stale-active').querySelector('time')?.dateTime).toBe(iso(now - 40 * day))
  expect(stamp('recent-done').textContent).toContain('Fresh Created')
  expect(stamp('cancelled-without-time').textContent).toContain('End unrecorded')
  expect(times(stamp('cancelled-without-time'))).toHaveLength(1)
  expect(times(stamp('same-day'))).toEqual([iso(sameDay.createdAt), iso(sameDay.cancelledAt!)])
  expect(row('aging-active').getAttribute('aria-describedby')).toContain(stamp('aging-active').id)
  await act(async () => row('aging-active').click())
  const banner = () => container.querySelector('.goal-freshness-banner')!
  expect(banner().getAttribute('data-goal-freshness')).toBe('aging')
  expect(times(banner().querySelector('summary')!)).toEqual([iso(now - 10 * day)])
  await act(async () => banner().querySelector('summary')!.click())
  expect((banner() as HTMLDetailsElement).open).toBe(true)
  expect([...banner().querySelectorAll('dt')].map(node => node.textContent)).toEqual(['Stale on'])
  expect(times(banner())).toEqual([iso(now - 10 * day), iso(now + 20 * day)])
  await click('Back to goals', false)
  expect(container.querySelector('.goals-board [data-demand-id="unverified"]')?.textContent).toContain('No verification report')
  expect(container.querySelectorAll('.goals-history [data-demand-id]')).toHaveLength(0)
  const list = container.querySelector('.goals-collection')!
  Object.defineProperties(list, { scrollTop: { value: 450 }, scrollHeight: { value: 1000 }, clientHeight: { value: 500 } })
  await act(async () => list.dispatchEvent(new Event('scroll')))
  expect(container.querySelectorAll('.goals-history [data-demand-id]')).toHaveLength(20)
  await click('Load more history', false)
  expect(container.querySelectorAll('.goals-history [data-demand-id]')).toHaveLength(21)
  const acceptedGoal = (await owner.get('older-0'))!
  const endedAt = acceptedGoal.closures![0]!.recordedAt
  expect(endedAt).toBeGreaterThan(acceptedGoal.createdAt)
  expect(acceptedGoal.updatedAt).toBeGreaterThan(endedAt)
  expect(stamp('older-0').textContent).toContain('Ended')
  expect(times(stamp('older-0'))).toEqual([iso(acceptedGoal.createdAt), iso(endedAt)])
  await act(async () => row('older-0').click())
  expect(banner().getAttribute('data-goal-freshness')).toBe('history')
  expect(times(banner().querySelector('summary')!)).toEqual([iso(acceptedGoal.createdAt), iso(endedAt)])
  expect([...banner().querySelectorAll('dt')].map(node => node.textContent)).toEqual(['History since'])
  expect(times(banner())).toEqual([iso(acceptedGoal.createdAt), iso(endedAt), iso(endedAt + 30 * day)])
  expect(acceptedGoal.status).toBe('done')
  expect((await owner.get('stale-active'))?.status).toBe('in_progress')
  const complex = { status: 'in_progress' as const, createdAt: now - 32 * day, updatedAt: now,
    planState: { revision: 1, done: 0, total: 4, nodes: [], next: [] } }
  const fixed = { agingDays: 7, staleDays: 30, historyDays: 30, daysPerDoubling: 0 }
  expect(goalFreshness(complex, fixed, now).stage).toBe('stale')
  expect(goalFreshness(complex, { ...fixed, daysPerDoubling: 2 }, now)).toMatchObject({ stage: 'aging', threshold: { stage: 'stale', at: now + 2 * day, reached: false } })
  expect(goalFreshness({ ...complex, status: 'cancelled' }, { ...fixed, historyDays: 7 }, now)).toMatchObject({
    stage: 'fresh', threshold: { stage: 'history', at: now + 7 * day, reached: false }
  })
  expect(goalFreshness({ ...complex, status: 'cancelled', updatedAt: now - 32 * day }, { ...fixed, historyDays: 60 }, now)).toMatchObject({
    stage: 'fresh', basis: { kind: 'last-saved' }, threshold: { stage: 'history', at: now + 28 * day, reached: false }
  })
  const recordedAt = now - day
  const referredClosure = { ...complex, status: 'done' as const, closures: [{
    operationId: 'referenced-closeout', reason: 'Existing result verified', by: { kind: 'user' as const, id: 'reviewer' },
    expectedUpdatedAt: now - 2 * day, recordedAt, originalAt: now - 60 * day, activityId: 'original-closure-activity'
  }] }
  expect(goalFreshness(referredClosure, fixed, now)).toMatchObject({
    stage: 'history', basis: { kind: 'closed', at: now - 60 * day }, lifetime: { createdAt: complex.createdAt, endedAt: recordedAt }
  })
})
