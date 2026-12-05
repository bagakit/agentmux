const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { act, useEffect } from 'react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const terminalObservation = vi.hoisted(() => ({ refresh: vi.fn(async () => {}) }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ session, readOnly, interactiveResize, onObservationRefresh }: {
  session: { id: string }; readOnly?: boolean; interactiveResize: boolean; onObservationRefresh?(refresh: (() => Promise<void>) | null): void
}) => {
  useEffect(() => { onObservationRefresh?.(terminalObservation.refresh); return () => onObservationRefresh?.(null) }, [onObservationRefresh])
  return <div data-private-terminal data-session={session.id} data-read-only={String(readOnly)} data-interactive-resize={String(interactiveResize)} />
} }))
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { api } from '../src/renderer/src/lib/api'
import * as workbench from '../src/renderer/src/store'
import { useAppStore, agentRegionExecution, rereadAgentRegionExecution } from '../src/renderer/src/store'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { createWorkbenchTab, addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { recoveryOperationId, recoveryReferenceNote, createRecoveryAgent, analyzeWithRecoveryMote, inspectRecoveryRequest, rereadUnobservedSession, unobservedRecoveryReference, ownsRecoverySource, type RecoverySource } from '../src/renderer/src/lib/session-recovery-actions'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AgentLaunchInput, AgentLaunchResult, ScratchTopicSnapshot } from '../src/shared/contracts'
import type { AgentMuxAgentCreationInspection, AgentInputSubmissionReceipt } from '@agentmux/core'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const dom = composerDOM(), source: RecoverySource = { hostId: 'local', agentSessionId: 'original', workspaceId: 'workspace', tabId: 'original-tab', regionId: 'original-region', displayWorkspaceId: 'workspace', groupId: 'original-group', diagnostic: 'Native identity is not confirmed.' }
const scratch = { id: SCRATCH_WORKSPACE_ID, name: 'No Project', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' as const }
const topic: ScratchTopicSnapshot = { id: 'review-mote', directoryPath: 'review-mote', topicPath: 'review-mote/topic.md', title: 'Review Mote', summary: '', collaborators: [], soul: { path: 'review-mote/SOUL.md', content: 'Review', version: 'v1' }, moteArchive: { state: 'active', version: 'v1' } }
let dispose: (() => void) | undefined
function launched(input: AgentLaunchInput): AgentLaunchResult {
  const template = composerSession(input.agentSessionId!), hostId = input.hostId ?? 'local'
  const session = { ...template, executorId: input.executorId, hostId, workspacePath: input.workspacePath,
    control: { ...template.control, hostId } }
  return { created: { ...agentCreationFixture(session), creation: { createOperationId: input.createOperationId!, initialPrompt: 'confirmed' } }, session,
    timeline: { agentSessionId: session.id, revision: 0, items: [] }, projectionFailures: [] }
}
const chosenMote = { topicId: topic.id, tabId: 'mote-tab', regionId: 'mote-region', hostId: 'local', agentSessionId: 'chosen-mote', label: topic.title }
function analysisReceipt(submissionId: string, runId = 'run-chosen-mote'): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId: chosenMote.agentSessionId, expectedRun: { runId }, submissionId }
  const ref = { key, waitGeneration: 1 }
  return { key, ref, persistence: 'confirmed', status: 'terminal-confirmed', observation: 'closed',
    control: { ref, state: 'dispatch-authorized', at: 1, gateId: 'analysis' }, admission: null }
}
async function selectAnalysisMote() {
  await mount(); await button('Analyze…')
  await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(item => item.parentElement?.textContent?.includes('Chosen Mote'))!.click())
  const option = [...document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.options].find(item => item.text.includes('Review Mote'))!
  await choose('Analysis Mote', option.value)
}

beforeEach(async () => {
  terminalObservation.refresh.mockClear()
  vi.stubGlobal('crypto', webcrypto); localStorage.clear()
  vi.spyOn(api.config, 'get').mockResolvedValue({ ...composerConfig, workspaces: [...composerConfig.workspaces, scratch], executors: { ...composerConfig.executors, claude: { ...composerConfig.executors.codex!, providerId: 'claude', label: 'Claude' } } })
  vi.spyOn(api.providers, 'list').mockResolvedValue({ catalog: [], catalogsByHost: {}, warnings: [] }); vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'timeline').mockImplementation(async ref => ({ agentSessionId: ref.agentSessionId, revision: 0, items: [] }))
  vi.spyOn(api.sessions, 'refresh').mockImplementation(async control => useAppStore.getState().sessions.find(item => item.id === (control.kind === 'agent' ? control.agentSessionId : control.runId))!)
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ items: [], source: 'unavailable' } as never)
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic])
  vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launched(input))
  // Core's answer before any launch ran: no creation. Each test starts from it, not from a fake an earlier test left behind.
  vi.spyOn(api.sessions, 'creation').mockRejectedValue(new Error('The original creation has no confirmed Session or prepared start. Inspect the same operation without replaying.'))
  dispose = await useAppStore.getState().initialize()
  const original = { ...composerSession('original'), processState: 'exited' as const,
    status: { state: 'error' as const, source: 'run-process' as const, observedAt: 2, continuity: 'unavailable' as const, continuityReason: 'native-handle-unavailable' as const } }
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: 'original' })
  const target = { ...createWorkbenchTab('mote-tab', { regionId: 'mote-region', kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, sessionId: 'chosen-mote' }), topicId: topic.id }
  await act(async () => useAppStore.setState({ sessions: [original, { ...composerSession('chosen-mote'), workspacePath: _hygiene_fixturePath("scratch"), status: { state: 'waiting', source: 'native-hook', observedAt: 1 } }],
    tabs: { [tab.id]: tab, [target.id]: target }, layouts: { workspace: createWorkspaceLayout('original-group', ['original-tab']), [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', ['mote-tab']) },
    activeWorkspaceId: 'workspace', mainSurface: 'workbench', viewModes: { original: 'terminal' }, spatialRequests: {},
    timelines: { original: { agentSessionId: 'original', revision: 0, items: [] }, 'chosen-mote': { agentSessionId: 'chosen-mote', revision: 0, items: [] } },
    pendingAgentLaunches: {}, recoveryCandidates: [], agentComposerDrafts: { original: 'Original unsent draft', 'chosen-mote': 'Mote unsent draft' }, agentSteerQueues: {},
    scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: { scope: JSON.stringify(['local', _hygiene_fixturePath("scratch")]), revision: 0, reading: false, error: null, topics: [topic] } } }))
})
afterEach(() => { dispose?.(); dispose = undefined })
async function mount() { await dom.render(<SessionPane sessionId="original" surfaceKind="agent" visible interactiveResize={false} linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }} />) }
async function button(text: string) { const item = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text); expect(item, text).toBeDefined(); await act(async () => { item!.click(); await new Promise(resolve => setTimeout(resolve, 20)) }) }
async function cancelTakeover() { const cancel = document.querySelector<HTMLButtonElement>('[aria-label="Cancel takeover"]'); expect(cancel).not.toBeNull(); await act(async () => { cancel!.click(); await new Promise(resolve => setTimeout(resolve, 160)) }); expect(document.querySelector('.session-takeover')).toBeNull() }
async function choose(label: string, value: string) { const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!; expect(select).not.toBeNull(); await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 0)) }) }
function preserved(originalTab: unknown, drafts: unknown) { expect(useAppStore.getState().tabs['original-tab']).toBe(originalTab); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts); expect(useAppStore.getState().activeWorkspaceId).toBe('workspace'); expect(useAppStore.getState().sessions.some(item => item.id === 'original')).toBe(true) }

describe('actual SessionPane explicit recovery actions', () => {
  it('shows the original repair receipt when the original Session is observed after reopening', async () => {
    const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValue({
      state: 'operation', operationId: 'original-native-repair', native: 'committed', ui: 'committed'
    })
    const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair')
    await mount()
    await button('Check Runtime repair')
    expect(read).toHaveBeenCalledWith({ tabId: 'original-tab', regionId: 'original-region', agentSessionId: 'original' }, true)
    expect(dom.container.textContent).toContain('Runtime repaired.')
    expect(dom.container.textContent).toContain('original-native-repair')
    expect(request).not.toHaveBeenCalled()
  })

  it.each(['exited', 'interrupted'] as const)('renders the original executable failure for an %s Run and preserves its operation', async processState => {
    useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'original' ? { ...session, processState } : session) }))
    const original = useAppStore.getState().sessions.find(item => item.id === 'original')!
    const continuity = { operationId: 'missing-executable', agentSessionId: 'original', trigger: 'manual',
      previousRun: original.control.kind === 'agent' ? original.control.run : { runId: 'unused' },
      admittedAt: 1, observedAt: 2, rechecks: 0, kind: 'unavailable', reason: 'provider-unavailable',
      evidence: { kind: 'run-ended', state: 'interrupted', observedAt: 2 }, policy: {},
      error: `The configured executable "${_hygiene_fixturePath('private/exact wrapper')}" was not found.`, errorCode: 'AGENT_NOT_FOUND' } as const
    vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'unavailable', agentSessionId: 'original',
      previousRun: continuity.previousRun, reason: 'provider-unavailable', continuity } as never)
    await act(async () => { await useAppStore.getState().recoverSession('original', continuity.operationId) })
    const projected = useAppStore.getState().sessions.find(item => item.id === 'original')!
    expect(projected.continuity).toEqual(continuity)
    expect(projected.continuityOperations?.[continuity.operationId]).toEqual(continuity)
    await mount()
    expect(dom.container.textContent).toContain('AGENT_NOT_FOUND: ' + continuity.error)
    expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it('opens, selects and cancels without any create or send; native restore missing identity remains explicit', async () => {
    await mount(); const restore = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('Re-read original'))!
    expect(restore.disabled).toBe(false); expect(dom.container.textContent).toContain('Recovery identity is unconfirmed.'); expect(dom.container.textContent).not.toContain('never recorded')
    const takeoverTrigger = dom.container.querySelector<HTMLButtonElement>('[data-takeover-session-id="original"][data-takeover-region-id="original-region"]')!
    expect(takeoverTrigger).not.toBeNull(); takeoverTrigger.focus()
    await button('Take over'); expect(document.querySelector('.session-takeover')).not.toBeNull()
    expect(document.querySelector('.session-takeover .agent-picks')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('[aria-label="Original history source"]')).toBeNull()
    await cancelTakeover(); expect(document.activeElement).toBe(takeoverTrigger)
    await button('Analyze…'); await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Chosen Mote'))!.click()); await button('Cancel')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled(); expect(useAppStore.getState().agentSteerQueues).toEqual({})
  })
  it('lost create ACK and complete dialog/Pane remount read the original request and never launch another Agent', async () => {
    let receipt!: AgentLaunchResult
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => { receipt = launched(input); throw new Error('lost create ACK') })
    vi.spyOn(api.sessions, 'creation').mockImplementation(async (host, id) => { if (!receipt) throw new Error('The original creation has no confirmed Session or prepared start. Inspect the same operation without replaying.'); expect(host).toBe('local'); expect(id).toBe(receipt.created.agentSessionId); return receipt.created })
    await mount(); await button('Analyze…'); await choose('Recovery Executor', 'codex'); await button('Create analysis Agent')
    expect(document.body.textContent).toContain('Creation is unconfirmed'); const originalId = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0].createOperationId
    await button('Cancel'); await dom.render(null); await mount(); await button('Analyze…'); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Recovery Executor"]')!.value).toBe('codex'); expect(document.querySelector<HTMLSelectElement>('[aria-label="Recovery Executor"]')!.disabled).toBe(true)
    // Admission asked Core once before launching; the explicit check is the one further read.
    const reads = vi.mocked(api.sessions.creation).mock.calls.length
    await button('Check original request'); expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1); expect(api.sessions.creation).toHaveBeenCalledTimes(reads + 1)
    expect(useAppStore.getState().spatialRequests[originalId!]!.agentSessionId).toBe(receipt.created.agentSessionId)
    expect(useAppStore.getState().pendingAgentLaunches[receipt.created.agentSessionId]?.created?.agentSessionId ?? useAppStore.getState().sessions.find(item => item.id === receipt.created.agentSessionId)?.id).toBe(receipt.created.agentSessionId)
  })
  it('repeated clicks while a create reply is pending retain one admitted request and refuse another target after remount', async () => {
    let release!: () => void
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => { await new Promise<void>(resolve => { release = resolve }); return launched(input) })
    await mount(); await button('Analyze…'); await choose('Recovery Executor', 'codex'); await button('Create analysis Agent')
    const busy = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Checking…')!; await act(async () => { busy.click(); busy.click() })
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1); await act(async () => release())
  })
  it('refuses another Core creation operation on the reserved SID without respawn or replacing its projection', async () => {
    let receipt!: AgentLaunchResult
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => { receipt = launched(input); throw new Error('lost ACK') })
    vi.spyOn(api.sessions, 'creation').mockImplementation(async () => ({ ...receipt.created, creation: { createOperationId: 'another-operation', initialPrompt: 'confirmed' } }))
    await mount(); await button('Analyze…'); await choose('Recovery Executor', 'codex'); await button('Create analysis Agent'); await button('Check original request')
    expect(document.body.textContent).toContain('original creation operation identity')
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1); expect(useAppStore.getState().pendingAgentLaunches[receipt.created.agentSessionId]?.created).toBeUndefined()
  })
  it('a late creation read cannot confirm or attach a replaced reserved Region', async () => {
    let receipt!: AgentLaunchResult, release!: () => void
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => { receipt = launched(input); throw new Error('lost ACK') })
    vi.spyOn(api.sessions, 'creation').mockImplementation(async () => { if (!receipt) throw new Error('The original creation has no confirmed Session or prepared start. Inspect the same operation without replaying.'); await new Promise<void>(resolve => { release = resolve }); return receipt.created })
    await mount(); await button('Analyze…'); await choose('Recovery Executor', 'codex'); await button('Create analysis Agent')
    const pending = inspectRecoveryRequest(source, 'analyze')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const state = useAppStore.getState(), binding = state.spatialRequests[await recoveryOperationId(source, 'analyze')]!, tab = state.tabs[binding.tabId]!
    await act(async () => useAppStore.setState({ tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { ...tab.regions,
      [binding.regionId]: { ...tab.regions[binding.regionId]!, kind: 'agent', phase: 'attached', sessionId: 'replacement' } } } } }))
    release(); const result = await pending
    expect(result?.kind).toBe('unknown'); expect(result?.report?.outcome).toBe('unknown'); expect(result?.report?.to).toBeNull()
    expect(useAppStore.getState().tabs[tab.id]!.regions[binding.regionId]).toMatchObject({ sessionId: 'replacement' })
    expect(useAppStore.getState().pendingAgentLaunches[receipt.created.agentSessionId]?.created).toBeUndefined()
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)
  })
  it('explicit original Restore still calls the original public lifecycle path without creating a new SID', async () => {
    const original = useAppStore.getState().sessions[0]!
    useAppStore.setState({ sessions: [{ ...original, status: { ...original.status, continuityReason: 'provider-unavailable' } }, ...useAppStore.getState().sessions.slice(1)] })
    vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'agent-unavailable', continuity: 'unavailable', reason: 'provider-unavailable' } as never)
    await mount(); expect([...dom.container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Restore original')?.querySelector('[data-semantic-icon="action.resume-session"]')).not.toBeNull(); await button('Restore original'); expect(api.sessions.recover).toHaveBeenCalledWith(original.control, _hygiene_fixturePath("repo"), expect.any(String), { trigger: 'manual' }); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it('analysis Agent reads first and has no authorization to execute the original work', async () => {
    await mount(); await button('Analyze…'); await choose('Recovery Executor', 'codex'); await choose('Original history source', 'native'); await button('Create analysis Agent')
    await act(async () => { await vi.waitFor(() => expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)) })
    const input = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0]
    expect(input.agentMuxNote).toContain(JSON.stringify({ hostId: 'local', agentSessionId: 'original', historySource: 'native', mode: 'analyze' }))
    expect(input.agentMuxNote).toContain('This task ends with the analysis')
    expect(input.prompt).toContain('Finish after reporting your findings')
  })
  it('delivers a first request despite unreadable history and checks only its exact input after a lost ACK', async () => {
    const id = await recoveryOperationId(source, 'analyze')
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('lost ACK'))
    vi.mocked(api.sessions.timeline).mockRejectedValue(new Error('History unavailable'))
    await selectAnalysisMote(); await button('Send analysis')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(api.sessions.timeline).not.toHaveBeenCalledWith({ hostId: 'local', agentSessionId: chosenMote.agentSessionId })
    const receipt = analysisReceipt(id)
    vi.mocked(api.sessions.inspectInput).mockClear().mockResolvedValueOnce(analysisReceipt(id, 'another-run'))
      .mockResolvedValueOnce({ ...receipt, ref: analysisReceipt('another-message').ref })
      .mockResolvedValueOnce(receipt)
      .mockResolvedValueOnce({ ...receipt, nativeAdoption: { state: 'observed', recordId: 'accepted' } })
    await button('Check original request')
    expect(document.body.textContent).toContain('Delivery to the original Mote is unconfirmed')
    await button('Check original request')
    expect(document.body.textContent).toContain('Delivery to the original Mote is unconfirmed')
    await button('Check original request')
    expect(document.body.textContent).toContain('Written to the original terminal')
    expect(document.body.textContent).not.toContain('The Agent accepted')
    await button('Check original request')
    expect(document.body.textContent).toContain('The Agent accepted')
    await button('Check original request')
    expect(document.body.textContent).toContain('The Agent accepted')
    expect(api.sessions.inspectInput).toHaveBeenCalledTimes(4)
    expect(submit).toHaveBeenCalledTimes(1)
  })
  it('only an unadmitted analysis may continue after reopening the original workface', async () => {
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(analysisReceipt(await recoveryOperationId(source, 'analyze')))
    const admit = useAppStore.getState().enqueueAgentSteer
    useAppStore.setState({ enqueueAgentSteer: () => false })
    try {
      await selectAnalysisMote(); await choose('Original history source', 'native'); await button('Send analysis')
      expect(document.body.textContent).toContain('Analysis not sent')
      expect(submit).not.toHaveBeenCalled()
      await button('Cancel'); await dom.render(null)
    } finally { useAppStore.setState({ enqueueAgentSteer: admit }) }
    await mount(); await button('Analyze…')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Original history source"]')!.value).toBe('native')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.disabled).toBe(true)
    await button('Continue analysis')
    expect(document.body.textContent).toContain('Written to the original terminal')
    expect(vi.mocked(api.sessions.inspectInput)).not.toHaveBeenCalled()
    await button('Check original request')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![2]).toBe(await recoveryOperationId(source, 'analyze'))
  })
  it.each([0, 1024])('checks a lost response by one frozen input with %i unrelated queues', async count => {
    const id = await recoveryOperationId(source, 'analyze')
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('Lost input receipt'))
    await expect(analyzeWithRecoveryMote(source, chosenMote, 'native', () => true)).rejects.toThrow('Lost input receipt')
    const original = useAppStore.getState().spatialRequests[id]!
    const unrelated = Object.fromEntries(Array.from({ length: count }, (_, index) => [`peer-${index}`, []]))
    useAppStore.setState({ agentSteerQueues: unrelated, sessions: useAppStore.getState().sessions.map(session =>
      session.kind === 'agent' && session.id === chosenMote.agentSessionId
        ? { ...session, control: { ...session.control, run: { runId: 'next-run' } } } : session) })
    vi.mocked(api.sessions.timeline).mockClear()
    vi.mocked(api.sessions.inspectInput).mockClear().mockResolvedValue(analysisReceipt(id))
    expect(await inspectRecoveryRequest(source, 'analyze')).toMatchObject({ requestId: id, message: expect.stringContaining('Written to the original terminal') })
    expect(api.sessions.inspectInput).toHaveBeenCalledExactlyOnceWith(composerSession('chosen-mote').control, analysisReceipt(id).key, true)
    expect(api.sessions.timeline).not.toHaveBeenCalled()
    expect(useAppStore.getState().spatialRequests[id]).toBe(original)
    expect(submit).toHaveBeenCalledTimes(1)
  })
  it('sends analysis only to the exact chosen Mote using one original operation identity and keeps both drafts', async () => {
    const old = useAppStore.getState().tabs['original-tab'], drafts = useAppStore.getState().agentComposerDrafts
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    await mount(); await button('Analyze…'); await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Chosen Mote'))!.click())
    const selected = [...document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.options].find(option => option.text.includes('Review Mote'))!
    await choose('Analysis Mote', selected.value); await button('Send analysis')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled(); expect(submit, JSON.stringify(useAppStore.getState().agentSteerQueues)).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: 'chosen-mote' }); expect(submit.mock.calls[0]![2]).toBe(await recoveryOperationId(source, 'analyze')); expect(submit.mock.calls[0]![6]).toContain('Original Agent Session reference')
    preserved(old, drafts)
  })
  it('a real Store queue removal before its drain dispatches nothing and cannot become a delivery receipt', async () => {
    const enqueue = useAppStore.getState().enqueueAgentSteer, submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    useAppStore.setState({ enqueueAgentSteer: (...args) => { const admitted = enqueue(...args); useAppStore.setState(state => { const queue=(state.agentSteerQueues[args[0]] ?? []).filter(entry=>entry.operationId!==args[3]); const agentSteerQueues={...state.agentSteerQueues}; if(queue.length)agentSteerQueues[args[0]]=queue;else delete agentSteerQueues[args[0]];return {agentSteerQueues} }); return admitted } })
    try {
      await mount(); await button('Analyze…'); await choose('Original history source', 'native')
      await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Chosen Mote'))!.click())
      const option = [...document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.options].find(item => item.text.includes('Review Mote'))!
      await choose('Analysis Mote', option.value); await button('Send analysis')
      expect(submit).not.toHaveBeenCalled(); expect(useAppStore.getState().agentSteerQueues).toEqual({})
      await vi.waitFor(() => expect(document.body.textContent).toContain('no longer in the pending queue'))
      const id = await recoveryOperationId(source, 'analyze'), binding = useAppStore.getState().spatialRequests[id]!
      expect(binding).toMatchObject({ operation: 'agent.message', createAgent: false,
        recovery: { hostId: 'local', agentSessionId: 'original', historySource: 'native' },
        recoveryRecipient: { topicId: topic.id, tabId: 'mote-tab', regionId: 'mote-region', hostId: 'local', agentSessionId: 'chosen-mote' } })
      const stored = JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state
      expect(stored.spatialRequests[id]).toEqual(binding)
      const inspected = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'read-message-intent', operation: 'space.inspect', target: { requestId: id } })
      expect(inspected.operation).toBe('space.inspect'); if (inspected.operation === 'space.inspect') expect(inspected.request).toMatchObject({ known: true, report: null })
      await button('Cancel'); await dom.render(null); await mount(); await button('Analyze…')
      expect(document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.value).toBe(option.value)
      expect(document.querySelector<HTMLSelectElement>('[aria-label="Original history source"]')!.value).toBe('native')
      await button('Check original request'); expect(submit).not.toHaveBeenCalled(); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
      expect(api.sessions.inspectInput).toHaveBeenLastCalledWith(composerSession('chosen-mote').control, analysisReceipt(await recoveryOperationId(source, 'analyze')).key, true)
    } finally { useAppStore.setState({ enqueueAgentSteer: enqueue }) }
  })
  it('an ACK with an empty local queue remains unknown until Core confirms the exact operation, retaining its recipient across remount', async () => {
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async () => { useAppStore.setState({ agentSteerQueues: {} }); return undefined })
    await mount(); await button('Analyze…'); await choose('Original history source', 'native')
    await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Chosen Mote'))!.click())
    const option = [...document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.options].find(item => item.text.includes('Review Mote'))!
    await choose('Analysis Mote', option.value); await button('Send analysis')
    expect(submit).toHaveBeenCalledTimes(1); expect(useAppStore.getState().agentSteerQueues).toEqual({})
    expect(document.body.textContent).toContain('no typed receipt')
    await button('Cancel'); await dom.render(null); await mount(); await button('Analyze…')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.value).toBe(option.value)
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Original history source"]')!.value).toBe('native')
    const id = await recoveryOperationId(source, 'analyze')
    vi.mocked(api.sessions.inspectInput).mockResolvedValue(analysisReceipt(id))
    await button('Check original request'); expect(document.body.textContent).toContain('Written to the original terminal')
    expect(submit).toHaveBeenCalledTimes(1); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it('a Core delivered witness after lost send ACK/remount settles the same message with zero resend', async () => {
    const id = await recoveryOperationId(source, 'analyze'), mote = { topicId: topic.id, tabId: 'mote-tab', regionId: 'mote-region', hostId: 'local', agentSessionId: 'chosen-mote', label: topic.title }
    vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('lost send ACK'))
    await act(async () => { await expect(analyzeWithRecoveryMote(source, mote, 'captured', () => true)).rejects.toThrow('lost send ACK') })
    expect(useAppStore.getState().agentSteerQueues['chosen-mote']![0]!.operationId).toBe(id)
    vi.mocked(api.sessions.inspectInput).mockResolvedValue(analysisReceipt(id))
    const result = await analyzeWithRecoveryMote(source, mote, 'native', () => true)
    expect(result.kind).toBe('confirmed'); expect(api.sessions.submitPrompt, JSON.stringify(useAppStore.getState().agentSteerQueues)).toHaveBeenCalledTimes(1); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it('Mote lost ACK survives complete Pane remount with its original source and exact recipient, not a replacement Topic', async () => {
    vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('lost send ACK'))
    await mount(); await button('Analyze…'); await choose('Original history source', 'native')
    await act(async () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Chosen Mote'))!.click())
    const option = [...document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.options].find(item => item.text.includes('Review Mote'))!
    await choose('Analysis Mote', option.value); await button('Send analysis'); await button('Cancel'); await dom.render(null); await mount(); await button('Analyze…')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Analysis Mote"]')!.value).toBe(option.value)
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Original history source"]')!.value).toBe('native')
    const state = useAppStore.getState(), originalTarget = state.tabs['mote-tab']!
    await act(async () => useAppStore.setState({ tabs: { ...state.tabs, 'mote-tab': { ...originalTarget, topicId: 'new-topic' } }, scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics: [{ ...topic, id: 'new-topic' }] } } }))
    const check = await analyzeWithRecoveryMote(source, { topicId: 'new-topic', tabId: 'mote-tab', regionId: 'mote-region', hostId: 'local', agentSessionId: 'chosen-mote', label: topic.title }, 'captured', () => true)
    expect(check.kind).toBe('unknown'); expect(api.sessions.inspectInput).toHaveBeenLastCalledWith(composerSession('chosen-mote').control, analysisReceipt(await recoveryOperationId(source, 'analyze')).key, true)
    expect(useAppStore.getState().spatialRequests[check.requestId]!.recoveryRecipient?.topicId).toBe(topic.id)
    expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it.each(['source', 'topic', 'tab', 'region', 'run'] as const)('rejects late %s replacement during reservation, without queue admission or input', async changed => {
    let release!: () => void
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    const retain = workbench.retainRecoveryMessageIntent
    vi.spyOn(workbench, 'retainRecoveryMessageIntent').mockImplementationOnce(async (...args) => {
      const result = await retain(...args)
      await new Promise<void>(resolve => { release = resolve })
      return result
    })
    const mote = { topicId: topic.id, tabId: 'mote-tab', regionId: 'mote-region', hostId: 'local', agentSessionId: 'chosen-mote', label: topic.title }
    const pending = analyzeWithRecoveryMote(source, mote, 'captured', () => true)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const state = useAppStore.getState(), target = state.tabs['mote-tab']!
    if (changed === 'run') useAppStore.setState({ sessions: state.sessions.map(session => session.kind === 'agent' && session.id === 'chosen-mote'
      ? { ...session, control: { ...session.control, run: { runId: 'replacement-run' } } } : session) })
    else if (changed === 'source') useAppStore.setState({ tabs: { ...state.tabs, 'original-tab': createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: 'replacement' }) } })
    else if (changed === 'topic') useAppStore.setState({ tabs: { ...state.tabs, 'mote-tab': { ...target, topicId: 'another-topic' } } })
    else if (changed === 'tab') useAppStore.setState({ tabs: { 'original-tab': state.tabs['original-tab']! } })
    else useAppStore.setState({ tabs: { ...state.tabs, 'mote-tab': addWorkbenchRegion(target, 'mote-region', 'right', { regionId: 'other-region', kind: 'launcher', workspaceId: SCRATCH_WORKSPACE_ID }) } })
    release(); await expect(pending).rejects.toThrow(/changed|replacement/); expect(useAppStore.getState().agentSteerQueues).toEqual({}); expect(submit).not.toHaveBeenCalled(); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })
  it('scopes stable correlation to the exact original Host/SID/Region', async () => {
    const id = await recoveryOperationId(source, 'analyze'); expect(await recoveryOperationId({ ...source }, 'analyze')).toBe(id)
    for (const other of [{ ...source, hostId: 'remote' }, { ...source, agentSessionId: 'other' }, { ...source, regionId: 'other-region' }]) expect(await recoveryOperationId(other, 'analyze')).not.toBe(id)
  })
  it.each(['native', 'captured'] as const)('reads the emitted %s reference with the public CLI, preserving its exact Host and Session', async historySource => {
    const original = { ...source, hostId: "remote'host", agentSessionId: 'exact-original' }
    const note = recoveryReferenceNote(original, 'analyze', historySource)
    const line = note.split('\n')[0]!
    const ref = JSON.parse(line.slice('Original Agent Session reference: '.length))
    expect(ref).toEqual({ hostId: original.hostId, agentSessionId: original.agentSessionId, historySource, mode: 'analyze' })
    expect(note).toContain('--host from hostId, --session from agentSessionId and --source from historySource')
    const parsed = await parseAgentMuxCliInvocation(['agent', 'history', '--host', ref.hostId, '--session', ref.agentSessionId, '--source', ref.historySource])
    expect(parsed.command.method).toBe('agent.history')
    expect(parsed.params).toEqual({ hostId: original.hostId, agentSessionId: original.agentSessionId, source: historySource })
  })
})


const identity = { agentSessionId: 'original', tabId: 'original-tab', regionId: 'original-region', displayWorkspaceId: 'workspace', groupId: 'original-group' }
async function unobservedOriginal(hostId = 'exact-original-host') {
  const state = useAppStore.getState(), original = state.sessions.find(item => item.id === 'original')!
  const observed = { ...original, kind: 'agent' as const, hostId, control: { ...original.control, kind: 'agent' as const, hostId, agentSessionId: 'original' } }
  useAppStore.setState({ sessions: state.sessions.filter(item => item.id !== 'original'),
    config: { ...state.config!, hosts: [...state.config!.hosts, { id: hostId, kind: 'ssh', label: 'Original execution owner', hostname: 'private-fixture-host' }] } })
  vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Unexpected native recovery'))
  vi.spyOn(api.sessions, 'launchTerminal').mockRejectedValue(new Error('Unexpected Run launch'))
  vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('Unexpected input'))
  await new Promise(resolve => setTimeout(resolve, 0))
  const result = observed as Extract<typeof original, { kind: 'agent' }>
  vi.spyOn(api.spatial, 'read').mockResolvedValue(graphFor(result)); await rereadAgentRegionExecution(identity)
  return result
}
function candidate(original: Awaited<ReturnType<typeof unobservedOriginal>>) {
  return { agentSessionId: original.id, hostId: original.control.hostId, workspacePath: original.workspacePath, providerId: original.providerId, executorId: original.executorId, capabilities: original.capabilities, label: original.label, createdAt: 1, updatedAt: 2, run: original.control.run }
}
function observe(original: Awaited<ReturnType<typeof unobservedOriginal>>) {
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue({ ...agentCreationFixture(original), hostId: 'local' })
  vi.mocked(api.sessions.refresh).mockResolvedValue(original)
  return creation
}
function noLifecycle() {
  expect(api.sessions.launchAgent).not.toHaveBeenCalled(); expect(api.sessions.launchTerminal).not.toHaveBeenCalled()
  expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
}
function graphFor(original: Awaited<ReturnType<typeof unobservedOriginal>>) {
  const state = useAppStore.getState()
  return { schemaVersion: 1 as const, revision: 20, graph: desktopSpatialGraph({ ...state, sessions: [...state.sessions, original] }, [topic]) }
}

describe('actual unobserved SessionPane original reference', () => {
  it('offers repair beside Check original and inspects an unconfirmed result without resubmitting', async () => {
    const original = await unobservedOriginal('local')
    useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const target = { tabId: identity.tabId, regionId: identity.regionId, agentSessionId: identity.agentSessionId }
    const pending = { state: 'operation', operationId: 'original-native-repair', native: 'unknown', ui: 'unknown' } as const
    const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValueOnce({
      state: 'available', sourceSchema: 6, previousOperationId: 'earlier-completed-repair'
    })
      .mockResolvedValue({ ...pending, native: 'committed', ui: 'committed' })
    const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair').mockResolvedValue(pending)
    await mount()
    expect(dom.container.textContent).toContain('Check original')
    expect(dom.container.textContent).toContain('Runtime state schema 6')
    expect(dom.container.textContent).toContain('Previous repair earlier-completed-repair')
    expect(read).toHaveBeenCalledWith(target)

    await button('Review local Runtime repair…')
    expect(request).toHaveBeenCalledExactlyOnceWith(target)
    expect(dom.container.textContent).toContain(pending.operationId)
    expect(dom.container.textContent).toContain('Runtime repair result is unconfirmed.')

    await button('Check Runtime repair')
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith(target)
    expect(request).toHaveBeenCalledTimes(1)
    expect(dom.container.textContent).toContain('Runtime repaired.')
    expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
    noLifecycle()
  })

  it('ends an unclaimed repair only through its explicit action', async () => {
    const original = await unobservedOriginal('local')
    useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const target = { tabId: identity.tabId, regionId: identity.regionId, agentSessionId: identity.agentSessionId }
    const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValue({
      state: 'operation', operationId: 'unclaimed-runtime-repair', native: 'unknown', ui: 'unknown', canRetireUnstarted: true
    })
    const retire = vi.spyOn(api.ui, 'retireUnstartedNativeRuntimeRepair').mockResolvedValue({
      state: 'operation', operationId: 'unclaimed-runtime-repair', native: 'unchanged', ui: 'not-started'
    })
    const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair')
    await mount()
    await button('Check Runtime repair')
    expect(read).toHaveBeenLastCalledWith(target)
    expect(retire).not.toHaveBeenCalled()
    await button('End unclaimed repair')
    expect(retire).toHaveBeenCalledExactlyOnceWith(target)
    expect(request).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('Review local Runtime repair…')
    expect(dom.container.textContent).toContain('unclaimed-runtime-repair')
    noLifecycle()
  })

  it('keeps a remote original outside the local repair surface', async () => {
    const original = await unobservedOriginal()
    useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValue({ state: 'available', sourceSchema: 6 })
    await mount()
    expect(dom.container.textContent).toContain('Check original')
    expect(dom.container.textContent).not.toContain('Review local Runtime repair')
    expect(read).not.toHaveBeenCalled()
  })

  it('explains the missing original artifact and uses the existing reviewed recovery path', async () => {
    const original = await unobservedOriginal('local')
    useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const missing = 'The original Runtime artifact receipt is missing.'
    vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValue({ state: 'unavailable', sourceSchema: 6, detail: missing })
    const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair').mockResolvedValue(null)
    await mount()
    expect(dom.container.textContent).toContain(missing)
    expect(dom.container.textContent).toContain('Check original')
    expect(dom.container.textContent).not.toContain('Review local Runtime repair…')
    await button('Select migration review…')
    expect(request).toHaveBeenCalledExactlyOnceWith({ tabId: identity.tabId, regionId: identity.regionId, agentSessionId: identity.agentSessionId })
    noLifecycle()
  })

  it('rechecks Native eligibility with the original observation after startup is unconfirmed', async () => {
    const original = await unobservedOriginal('local')
    useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValueOnce(null)
      .mockResolvedValue({ state: 'available', sourceSchema: 6 })
    const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair')
    await mount()
    expect(dom.container.textContent).not.toContain('Review local Runtime repair…')
    await button('Check original')
    expect(read).toHaveBeenCalledTimes(2)
    expect(dom.container.textContent).toContain('Review local Runtime repair…')
    expect(request).not.toHaveBeenCalled()
    noLifecycle()
  })

  it.each<{ kind: 'prepared-agent-creation' | 'closed-agent-creation'; healthy: boolean }>([
    { kind: 'prepared-agent-creation', healthy: false }, { kind: 'closed-agent-creation', healthy: false },
    { kind: 'prepared-agent-creation', healthy: true }, { kind: 'closed-agent-creation', healthy: true }
  ])('$kind without a confirmed Session Run keeps the original workface and healthy=$healthy projection', async ({ kind, healthy }) => {
    const original = await unobservedOriginal()
    const healthySession: typeof original = { ...original, processState: 'running', status: { state: 'waiting', source: 'native-hook', observedAt: 3 } }
    const created: AgentLaunchResult['created'] = { ...agentCreationFixture(original), creation: { createOperationId: 'original-unobserved-create', initialPrompt: 'unknown' } }
    const state = useAppStore.getState()
    useAppStore.setState({ recoveryCandidates: [candidate(original)],
      sessions: healthy ? [...state.sessions, healthySession] : state.sessions,
      pendingAgentLaunches: { original: { request: { executorId: 'codex', hostId: original.control.hostId, prompt: 'Original admitted request' }, events: [], overflowed: false, created, projectionFailures: [] } } })
    const inspection: AgentMuxAgentCreationInspection = { kind, agentSessionId: original.id, hostId: original.control.hostId,
      providerId: original.providerId, executorId: original.executorId, workspacePath: original.workspacePath,
      creation: { createOperationId: 'original-unobserved-create', initialPrompt: 'unknown' },
      observation: { runtimeId: 'original-creation-runtime', retainedRun: original.control.run } }
    const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(inspection), before = useAppStore.getState()
    if (healthy) await expect(rereadUnobservedSession(identity, () => true)).rejects.toThrow('The original Session Run is not confirmed by this creation observation.')
    else {
      await mount(); await button('Check original')
      expect(dom.container.textContent).toContain('The original Session Run is not confirmed by this creation observation.')
      expect(dom.container.textContent).not.toContain('The original Session was closed.')
    }
    expect(creation).toHaveBeenCalledExactlyOnceWith('exact-original-host', 'original')
    expect(api.sessions.refresh).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs['original-tab']).toBe(before.tabs['original-tab'])
    expect(useAppStore.getState().layouts).toBe(before.layouts)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(useAppStore.getState().pendingAgentLaunches).toBe(before.pendingAgentLaunches)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    if (healthy) expect(useAppStore.getState().sessions.find(item => item.id === original.id)).toBe(healthySession)
    noLifecycle()
  })
  it('a confirmed Agent creation still reads and adopts its exact original Session Run', async () => {
    const original = await unobservedOriginal(); useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    const creation = observe(original), before = useAppStore.getState()
    await mount(); await button('Check original')
    expect(creation).toHaveBeenCalledExactlyOnceWith('exact-original-host', 'original')
    expect(api.sessions.refresh).toHaveBeenCalledExactlyOnceWith(original.control)
    expect(useAppStore.getState().sessions.find(item => item.id === original.id)).toEqual(original)
    expect(useAppStore.getState().tabs['original-tab']).toBe(before.tabs['original-tab'])
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    noLifecycle()
  })

  it('the retired-history recovery caller opens the same central picker and leaves history and drafts intact on cancel', async () => {
    const state = useAppStore.getState(), originalTab = state.tabs['original-tab'], drafts = state.agentComposerDrafts
    const original = state.sessions.find(item => item.id === 'original')!
    const retained = [{ agentSessionId: 'original', hostId: 'local', state: 'retired' as const, retiredAt: 10,
      history: { providerId: 'codex', executorId: 'codex', workspacePath: _hygiene_fixturePath("repo"), createdAt: 1 } }]
    vi.spyOn(api.sessions, 'historySources').mockImplementation(async request => request?.observation ? { sources: retained, warnings: [] } : retained)
    vi.spyOn(api.spatial, 'read').mockResolvedValue(graphFor(original as Awaited<ReturnType<typeof unobservedOriginal>>))
    await act(async () => useAppStore.setState({ sessions: state.sessions.filter(item => item.id !== 'original') }))
    await mount()
    await vi.waitFor(() => expect(dom.container.querySelector('[data-agent-surface-mode]')?.getAttribute('data-agent-surface-mode')).toBe('retained-history'))
    await button('Take over'); expect(document.querySelector('.session-takeover .agent-picks')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.querySelector('[aria-label="Original history source"]')).toBeNull()
    await cancelTakeover()
    expect(dom.container.querySelector('[data-agent-surface-mode]')?.getAttribute('data-agent-surface-mode')).toBe('retained-history')
    expect(useAppStore.getState().tabs['original-tab']).toBe(originalTab); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(api.sessions.launchAgent).not.toHaveBeenCalled(); expect(useAppStore.getState().sessions.some(item => item.id === 'original')).toBe(false)
  })
  it('a known candidate without a current Session offers choices and re-reads only its exact original Host', async () => {
    const original = await unobservedOriginal(); useAppStore.setState({ recoveryCandidates: [candidate(original)] }); const creation = observe(original)
    const tab = useAppStore.getState().tabs['original-tab'], drafts = useAppStore.getState().agentComposerDrafts
    await mount(); await button('Take over'); await cancelTakeover(); await button('Analyze…'); await button('Cancel'); noLifecycle()
    expect([...dom.container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Check original')?.querySelector('[data-semantic-icon="action.refresh"]')).not.toBeNull()
    await button('Check original'); expect(creation).toHaveBeenCalledWith('exact-original-host', 'original')
    expect(api.sessions.refresh).toHaveBeenCalledWith(original.control); expect(useAppStore.getState().sessions.find(item => item.id === 'original')).toEqual(original)
    expect(useAppStore.getState().tabs['original-tab']).toBe(tab); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts); noLifecycle()
  })
  it('an accepted create without snapshot offers choices and never uses the server-local receipt as the endpoint', async () => {
    const original = await unobservedOriginal(); const created = { ...agentCreationFixture(original), hostId: 'local', creation: { createOperationId: 'original-admitted-operation', initialPrompt: 'confirmed' as const } }
    useAppStore.setState({ pendingAgentLaunches: { original: { request: { executorId: 'codex', hostId: 'exact-original-host', workspacePath: _hygiene_fixturePath("original"), prompt: 'Original submitted request' }, events: [], overflowed: false, created, projectionFailures: [{ step: 'session', message: 'Original snapshot unavailable.' }] } } })
    const creation = observe(original); await mount(); expect(dom.container.querySelector('[data-agent-surface-mode]')?.getAttribute('data-agent-surface-mode')).toBe('unconfirmed')
    await button('Take over'); await cancelTakeover(); await button('Analyze…'); await button('Cancel')
    creation.mockResolvedValue({ ...agentCreationFixture(original), creation: { createOperationId: 'another-operation', initialPrompt: 'confirmed' } })
    await button('Check original'); expect(dom.container.textContent).toContain('original creation operation is not confirmed'); expect(api.sessions.refresh).not.toHaveBeenCalled(); noLifecycle()
    creation.mockResolvedValue({ ...agentCreationFixture(original), creation: { createOperationId: 'original-admitted-operation', initialPrompt: 'confirmed' } })
    await button('Check original'); expect(creation).toHaveBeenCalledWith('exact-original-host', 'original'); expect(api.sessions.refresh).toHaveBeenCalledWith(original.control); noLifecycle()
  })
  it('the preserved Core Region execution keeps its Host after display moves and rejects another SID or Region', async () => {
    const original = await unobservedOriginal(), graph = graphFor(original)
    vi.spyOn(api.spatial, 'read').mockResolvedValue(graph); await rereadAgentRegionExecution(identity)
    expect(agentRegionExecution({ ...identity, agentSessionId: 'replacement' })).toBeNull(); expect(agentRegionExecution({ ...identity, regionId: 'replacement-region' })).toBeNull()
    await mount(); await button('Take over'); expect(document.querySelector('.session-takeover')).not.toBeNull(); expect(agentRegionExecution(identity)?.hostId).toBe('exact-original-host'); await cancelTakeover(); noLifecycle()
  })
  it('a missing Host explicitly re-reads the existing Core owner, preserving original layout and drafts', async () => {
    const original = await unobservedOriginal(), graph = graphFor(original), creation = observe(original)
    const unknown = { ...graph, graph: { ...graph.graph, regions: graph.graph.regions.map(region => region.regionId === identity.regionId ? { ...region, execution: null } : region) } }
    const read = vi.mocked(api.spatial.read); read.mockResolvedValue(unknown); await rereadAgentRegionExecution(identity)
    read.mockClear(); read.mockResolvedValue(graph); const state = useAppStore.getState()
    await mount(); expect(dom.container.textContent).toContain('original execution Host is not confirmed'); expect(dom.container.textContent).not.toContain('Take over')
    await button('Check original'); expect(read).toHaveBeenCalledTimes(1); expect(creation).toHaveBeenCalledWith('exact-original-host', 'original')
    expect(useAppStore.getState().tabs['original-tab']).toBe(state.tabs['original-tab']); expect(useAppStore.getState().layouts).toBe(state.layouts); expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts); noLifecycle()
  })
  it('conflicting original Hosts remain unknown and an empty re-read cannot erase the confirmed spatial reference', async () => {
    const original = await unobservedOriginal(), graph = graphFor(original); const read = vi.spyOn(api.spatial, 'read').mockResolvedValue(graph)
    await rereadAgentRegionExecution(identity); useAppStore.setState({ recoveryCandidates: [{ ...candidate(original), hostId: 'other-original-host' }] }); const creation = observe(original)
    read.mockResolvedValue(null); await mount(); expect(dom.container.textContent).toContain('Original Host references conflict'); expect(dom.container.textContent).not.toContain('Take over')
    await button('Check original'); expect(dom.container.textContent).toContain('original Core spatial document was not returned'); expect(agentRegionExecution(identity)?.hostId).toBe('exact-original-host'); expect(creation).not.toHaveBeenCalled(); noLifecycle()
  })
  it('a failed exact original read retains its real error and both explicit alternatives', async () => {
    const original = await unobservedOriginal(); useAppStore.setState({ recoveryCandidates: [candidate(original)] })
    vi.spyOn(api.sessions, 'creation').mockRejectedValue(new Error('Original Host is unavailable: observation receipt missing.'))
    await mount(); await button('Check original'); expect(dom.container.textContent).toContain('Original Host is unavailable: observation receipt missing.')
    expect(dom.container.textContent).toContain('Take over'); expect(dom.container.textContent).toContain('Analyze…'); expect(api.sessions.refresh).not.toHaveBeenCalled(); noLifecycle()
  })
  it('a late original creation read cannot query or attach to a replaced Region', async () => {
    const original = await unobservedOriginal(); useAppStore.setState({ recoveryCandidates: [candidate(original)] }); let release!: () => void
    vi.spyOn(api.sessions, 'creation').mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve }); return agentCreationFixture(original) })
    const pending = rereadUnobservedSession(identity, () => true); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const state = useAppStore.getState(), tab = state.tabs['original-tab']!
    useAppStore.setState({ tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { ...tab.regions, 'original-region': { ...tab.regions['original-region']!, kind: 'agent', phase: 'attached', sessionId: 'replacement' } } } } })
    release(); await expect(pending).rejects.toThrow('original observation scope'); expect(api.sessions.refresh).not.toHaveBeenCalled(); expect(useAppStore.getState().sessions.some(item => item.id === 'original')).toBe(false); noLifecycle()
  })
  it('a late Session read is refused after the original Host or creation intent changes', async () => {
    const original = await unobservedOriginal(); useAppStore.setState({ recoveryCandidates: [candidate(original)] }); observe(original); let release!: () => void
    vi.mocked(api.sessions.refresh).mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve }); return original })
    const pending = rereadUnobservedSession(identity, () => true); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    useAppStore.setState({ pendingAgentLaunches: { original: { request: { executorId: 'codex', hostId: 'exact-original-host', prompt: 'A different admitted request' }, events: [], overflowed: false } } })
    release(); await expect(pending).rejects.toThrow('creation intent changed'); expect(useAppStore.getState().sessions.some(item => item.id === 'original')).toBe(false); noLifecycle()
  })
  it('a late Core document read cannot adopt facts from a replacement document owner', async () => {
    const original = await unobservedOriginal(), graph = graphFor(original), state = useAppStore.getState()
    let release!: () => void
    vi.mocked(api.spatial.read).mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve }); return graph })
    const pending = rereadAgentRegionExecution(identity)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    dispose?.(); dispose = undefined
    vi.mocked(api.spatial.read).mockResolvedValue(graph)
    dispose = await useAppStore.getState().initialize()
    useAppStore.setState({ tabs: state.tabs, layouts: state.layouts, sessions: state.sessions, agentComposerDrafts: state.agentComposerDrafts, recoveryCandidates: state.recoveryCandidates, pendingAgentLaunches: state.pendingAgentLaunches })
    release(); await expect(pending).rejects.toThrow('Core spatial owner changed')
    expect(useAppStore.getState().tabs).toBe(state.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts); noLifecycle()
  })
  it('a normal accepted intent removal during an exact read does not refuse the same confirmed Session', async () => {
    const original = await unobservedOriginal(), created = agentCreationFixture(original)
    useAppStore.setState({ pendingAgentLaunches: { original: { request: { executorId: 'codex', hostId: original.control.hostId, prompt: 'Original admitted input' }, events: [], overflowed: false, created, projectionFailures: [] } } })
    let release!: () => void
    vi.spyOn(api.sessions, 'creation').mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve }); return created })
    vi.mocked(api.sessions.refresh).mockResolvedValue(original)
    const pending = rereadUnobservedSession(identity, () => true)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    useAppStore.setState({ pendingAgentLaunches: {} }); release(); await expect(pending).resolves.toBeUndefined()
    expect(useAppStore.getState().sessions.find(item => item.id === original.id)).toEqual(original); noLifecycle()
  })

  it('new unknown references recheck original Host without restricting existing Core-history-only references', async () => {
    const original = await unobservedOriginal(), unknown = unobservedRecoveryReference(identity).source!
    expect(unknown.observation).toBe('unconfirmed'); expect(ownsRecoverySource(unknown)).toBe(true)
    const { observation: _observation, ...historyReference } = unknown
    void _observation
    useAppStore.setState({ recoveryCandidates: [{ ...candidate(original), hostId: 'another-original-host' }] })
    expect(ownsRecoverySource(unknown)).toBe(false); expect(ownsRecoverySource(historyReference)).toBe(true); noLifecycle()
  })
  it('an explicit analysis cannot admit a creation after its new unknown reference becomes conflicting', async () => {
    const original = await unobservedOriginal(), unknown = unobservedRecoveryReference(identity).source!
    const pending = createRecoveryAgent(unknown, 'analyze', 'codex', 'captured', () => true)
    useAppStore.setState({ recoveryCandidates: [{ ...candidate(original), hostId: 'another-original-host' }] })
    await expect(pending).rejects.toThrow('original Session or this selection changed'); noLifecycle()
  })

})

describe('original Session identity recheck', () => {
  beforeEach(() => {
    vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Unexpected native resume'))
    vi.spyOn(api.sessions, 'stop').mockRejectedValue(new Error('Unexpected stop'))
    vi.spyOn(api.sessions, 'launchTerminal').mockRejectedValue(new Error('Unexpected launch'))
    vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('Unexpected input'))
    vi.spyOn(api.sessions, 'write').mockRejectedValue(new Error('Unexpected raw input'))
  })
  function noEffects() { noLifecycle(); expect(api.sessions.stop).not.toHaveBeenCalled(); expect(api.sessions.write).not.toHaveBeenCalled() }
  function original() { return useAppStore.getState().sessions.find(session => session.id === 'original')! }
  it('rechecks the exact original Session through its actual button with zero lifecycle or input', async () => {
    const state = useAppStore.getState(), session = original(), queue = { original: [{ operationId: 'original-unknown-input', text: 'Keep the unconfirmed input', status: 'deferred' as const, awaitingExplicitSend: true as const }] }
    useAppStore.setState({ agentSteerQueues: queue })
    await mount(); await button('Re-read original')
    expect(api.sessions.refresh).toHaveBeenCalledExactlyOnceWith(session.control)
    preserved(state.tabs['original-tab'], state.agentComposerDrafts)
    expect(useAppStore.getState().agentSteerQueues).toBe(queue); noEffects()
  })
  it('identity recheck bypasses a mounted terminal-only observation callback', async () => {
    const session = original()
    useAppStore.setState({ sessions: [{ ...session, processState: 'running', status: { ...session.status, state: 'disconnected' } }] })
    await mount(); expect(dom.container.querySelector('[data-private-terminal]')).not.toBeNull()
    await button('Re-read original')
    expect(api.sessions.refresh).toHaveBeenCalledExactlyOnceWith(session.control)
    expect(terminalObservation.refresh).not.toHaveBeenCalled(); noEffects()
  })
  it('confirmed exit remains primary and original output is explicitly read-only during recovery', async () => {
    const session = original()
    useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, exitReason: 'crashed', exitCode: 17 } }] })
    await mount()
    const stage = dom.container.querySelector('.full-page-loading')!
    expect(stage.querySelector('h1,h2,h3')?.textContent).toBe('Agent process exited')
    expect(stage.textContent).toContain('Exit code 17.'); expect(stage.textContent).toContain('Recovery identity is unconfirmed')
    await button('Read original output')
    const terminal = dom.container.querySelector('[data-private-terminal]')!
    expect(terminal).not.toBeNull()
    expect(terminal.getAttribute('data-session')).toBe('original'); expect(terminal.getAttribute('data-read-only')).toBe('true')
    expect(terminal.getAttribute('data-interactive-resize')).toBe('false')
    expect(dom.container.textContent).toContain('Exit code 17.'); expect(dom.container.textContent).toContain('Recovery identity is unconfirmed')
    await button('Back to recovery'); expect(dom.container.querySelector('[data-private-terminal]')).toBeNull(); noEffects()
  })
  it('a failed recheck keeps the original exit, drafts and reachable retry without input replay', async () => {
    const state = useAppStore.getState(), session = original()
    useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, exitReason: 'crashed', exitCode: 17 } }] })
    vi.mocked(api.sessions.refresh).mockRejectedValueOnce(new Error('Original owner metadata is unavailable'))
    await mount(); await button('Re-read original')
    expect(dom.container.textContent).toContain('Agent process exited'); expect(dom.container.textContent).toContain('Exit code 17.')
    expect(dom.container.textContent).toContain('Original owner metadata is unavailable')
    expect([...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Re-read original')?.disabled).toBe(false)
    preserved(state.tabs['original-tab'], state.agentComposerDrafts); noEffects()
  })
  it('an unconfirmed metadata read keeps recheck until Core confirms the original native identity', async () => {
    const session = original(), observed = { ...session, status: { state: 'error' as const, source: 'run-process' as const, observedAt: _historyFixtureEpoch(0, 0, 3), exitReason: 'crashed' as const, exitCode: 17 } }
    vi.mocked(api.sessions.refresh).mockResolvedValueOnce(observed)
    await mount(); await button('Re-read original')
    expect(dom.container.textContent).toContain('Recovery identity is unconfirmed')
    expect(dom.container.textContent).toContain('Exit code 17.')
    vi.mocked(api.sessions.refresh).mockResolvedValueOnce({ ...observed, nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'confirmed-original-native' }, nativeHandlePersistence: 'confirmed' })
    await button('Re-read original')
    expect(dom.container.textContent).not.toContain('Recovery identity is unconfirmed')
    expect(dom.container.textContent).toContain('Restore original'); noEffects()
  })
  it('adopts a canonical new Run only from the same original SID and Host without replacing its workface', async () => {
    const state = useAppStore.getState(), session = original()
    vi.mocked(api.sessions.refresh).mockResolvedValueOnce({ ...session, processState: 'running', status: { state: 'running', source: 'run-process', observedAt: _historyFixtureEpoch(0, 0, 3) }, control: { ...session.control, run: { runId: 'canonical-new-run' } } })
    await mount(); await button('Re-read original')
    expect(original().control.run.runId).toBe('canonical-new-run'); expect(dom.container.textContent).not.toContain('Agent process exited')
    preserved(state.tabs['original-tab'], state.agentComposerDrafts); noEffects()
  })
  it.each(['sid', 'host'] as const)('refuses a foreign %s canonical reply without adopting its facts', async changed => {
    const state = useAppStore.getState(), session = original()
    vi.mocked(api.sessions.refresh).mockResolvedValueOnce({ ...session, ...(changed === 'sid' ? { id: 'foreign' } : { hostId: 'foreign' }),
      control: { ...session.control, ...(changed === 'host' ? { hostId: 'foreign' } : {}), run: { runId: 'foreign-run' } } })
    await mount(); await button('Re-read original')
    expect(original()).toBe(session); expect(dom.container.textContent).toContain('another original owner')
    preserved(state.tabs['original-tab'], state.agentComposerDrafts); noEffects()
  })
  it('a late read cannot adopt into a replaced original Region even if another view still shows the Session', async () => {
    const session = original(), state = useAppStore.getState(); let release!: (value: typeof session) => void
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => await new Promise(resolve => { release = resolve }))
    const pending = useAppStore.getState().refreshSession('original'); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const tab = state.tabs['original-tab']!, replacement = { ...tab.regions['original-region']!, kind: 'agent' as const, phase: 'attached' as const, sessionId: 'replacement' }
    const other = createWorkbenchTab('other-original-view', { regionId: 'other-original-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: 'original' })
    useAppStore.setState({ tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { ...tab.regions, 'original-region': replacement } }, [other.id]: other } })
    release({ ...session, control: { ...session.control, run: { runId: 'late-canonical' } } }); await pending
    expect(original()).toBe(session); expect(useAppStore.getState().tabs[tab.id]!.regions['original-region']).toBe(replacement); noEffects()
  })
  it('closing all original bindings and reopening the same Region and SID does not revive its old pending read', async () => {
    const session = original(), state = useAppStore.getState(); let release!: (value: typeof session) => void
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => await new Promise(resolve => { release = resolve }))
    const pending = useAppStore.getState().refreshSession('original'); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const remaining = Object.fromEntries(Object.entries(state.tabs).filter(([, tab]) => !Object.values(tab.regions).some(view => 'sessionId' in view && view.sessionId === 'original')))
    useAppStore.setState({ tabs: remaining }); expect(useAppStore.getState().tabs['original-tab']).toBeUndefined(); useAppStore.setState({ tabs: state.tabs })
    release({ ...session, control: { ...session.control, run: { runId: 'late-before-close' } } }); await pending
    expect(original()).toBe(session); noEffects()
  })
  it('closing a duplicate view still adopts through another continuously retained original binding', async () => {
    const session = original(), state = useAppStore.getState(); let release!: (value: typeof session) => void
    const duplicate = createWorkbenchTab('continuous-original-view', { regionId: 'continuous-original-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: 'original' })
    useAppStore.setState({ tabs: { ...state.tabs, [duplicate.id]: duplicate } })
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => await new Promise(resolve => { release = resolve }))
    const pending = useAppStore.getState().refreshSession('original'); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const { ['original-tab']: _closed, ...remaining } = useAppStore.getState().tabs
    useAppStore.setState({ tabs: remaining })
    release({ ...session, control: { ...session.control, run: { runId: 'retained-canonical-run' } } }); await pending
    expect(original().control.run.runId).toBe('retained-canonical-run'); expect(useAppStore.getState().tabs['original-tab']).toBeUndefined(); noEffects()
  })
  it('ordinary focus and presentation changes keep the same original recheck usable', async () => {
    const session = original(), state = useAppStore.getState(); let release!: (value: typeof session) => void
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => await new Promise(resolve => { release = resolve }))
    const pending = useAppStore.getState().refreshSession('original'); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const tab = state.tabs['original-tab']!
    useAppStore.setState({ agentFocus: 'chosen-mote', tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { ...tab.regions, 'original-region': { ...tab.regions['original-region']! } } } } })
    release({ ...session, control: { ...session.control, run: { runId: 'fresh-current-run' } } }); await pending
    expect(original().control.run.runId).toBe('fresh-current-run'); expect(useAppStore.getState().agentFocus).toBe('chosen-mote'); noEffects()
  })
  it('a late read cannot resurrect a Session removed by explicit retirement', async () => {
    const session = original(); let release!: (value: typeof session) => void
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => await new Promise(resolve => { release = resolve }))
    const pending = useAppStore.getState().refreshSession('original'); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    useAppStore.setState(state => ({ sessions: state.sessions.filter(item => item.id !== 'original') }))
    release(session); await pending
    expect(useAppStore.getState().sessions.some(item => item.id === 'original')).toBe(false); noEffects()
  })
})

describe('a Session Core holds no native conversation for', () => {
  beforeEach(() => {
    vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Unexpected native resume'))
    vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('Unexpected input'))
    vi.spyOn(api.sessions, 'write').mockRejectedValue(new Error('Unexpected raw input'))
    vi.spyOn(api.sessions, 'launchTerminal').mockRejectedValue(new Error('Unexpected launch'))
    useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'original' ? { ...session,
      status: { ...session.status, continuityReason: 'native-conversation-absent' as const, detail: 'AgentMux holds no native conversation for this ended Session to continue.' } } : session) }))
  })
  const primary = () => [...dom.container.querySelectorAll<HTMLButtonElement>('button.primary-button')]
  it('offers one solid action to start a new conversation and no doomed re-read or restore', async () => {
    await mount()
    expect(primary().map(item => item.textContent?.trim())).toEqual(['Start a new conversation here'])
    const labels = [...dom.container.querySelectorAll('button')].map(item => item.textContent?.trim())
    expect(labels).not.toContain('Re-read original'); expect(labels).not.toContain('Restore original')
    expect(labels).toContain('Take over'); expect(labels).toContain('Analyze…')
    // One plain statement of Core's fact: no failure phase, no second notice saying the same thing.
    expect(dom.container.querySelector('.full-page-loading')?.getAttribute('data-loading-phase')).not.toBe('failed')
    expect(dom.container.querySelectorAll('.service-window')).toHaveLength(0)
    noLifecycle()
  })
  it('opens the original Executor in a new Tab beside the original, sends nothing, and keeps the original work', async () => {
    // A later Tab in the same Group separates "beside the original" from "at the end".
    const later = createWorkbenchTab('later-tab', { regionId: 'later-region', kind: 'launcher', workspaceId: 'workspace' })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [later.id]: later }, layouts: { ...state.layouts, workspace: createWorkspaceLayout('original-group', ['original-tab', 'later-tab']) } }))
    const state = useAppStore.getState(), originalTab = state.tabs['original-tab'], drafts = state.agentComposerDrafts
    await mount(); await button('Start a new conversation here')
    await vi.waitFor(() => expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1))
    const input = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0]
    expect(input).toMatchObject({ executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo") })
    expect(input.prompt).toBeUndefined(); expect(input.agentMuxNote).toBeUndefined()
    const binding = useAppStore.getState().spatialRequests[await recoveryOperationId(source, 'start-new')]!
    expect(binding).toMatchObject({ operation: 'agent.open', createAgent: true, recovery: { hostId: 'local', agentSessionId: 'original', mode: 'start-new', executorId: 'codex' } })
    expect(useAppStore.getState().layouts.workspace!.groups[0]!.tabOrder).toEqual(['original-tab', binding.tabId, 'later-tab'])
    expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.submitPrompt).not.toHaveBeenCalled(); expect(api.sessions.write).not.toHaveBeenCalled()
    preserved(originalTab, drafts)
  })
  it('starts beside the original Topic using its physical directory and retains the Topic preparation owner', async () => {
    const directoryPath = 'topic--launcher--original'
    const physicalDirectoryPath = _hygiene_fixturePath('topics/' + directoryPath)
    const originalTopic: ScratchTopicSnapshot = { id: 'launcher:original', directoryPath, physicalDirectoryPath,
      identityDirectoryPath: _hygiene_fixturePath('scratch/' + directoryPath), topicPath: directoryPath + '/topic.md',
      title: 'Original', summary: '', collaborators: [] }
    const tab = { ...createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached',
      workspaceId: scratch.id, sessionId: 'original' }), topicId: originalTopic.id }
    vi.mocked(api.scratch.listTopics).mockResolvedValue([originalTopic])
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => launched({ ...input, workspacePath: physicalDirectoryPath }))
    useAppStore.setState(state => ({
      activeWorkspaceId: scratch.id, tabs: { [tab.id]: tab },
      layouts: { [scratch.id]: createWorkspaceLayout('original-group', [tab.id]) },
      scratchTopicSnapshots: { [scratch.id]: { ...state.scratchTopicSnapshots[scratch.id]!, topics: [originalTopic] } },
      sessions: state.sessions.map(session => session.id === 'original' ? { ...session, workspacePath: physicalDirectoryPath } : session)
    }))
    await dom.render(<SessionPane sessionId="original" surfaceKind="agent" visible interactiveResize={false}
      linkOrigin={{ workspaceId: scratch.id, tabGroupId: 'original-group', tabId: tab.id, regionId: 'original-region' }} />)
    await button('Start a new conversation here')
    expect(api.sessions.launchAgent, dom.container.textContent ?? '').toHaveBeenCalledTimes(1)
    const input = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0]
    expect(input).toMatchObject({ hostId: scratch.hostId, workspacePath: scratch.path, scratchTopicId: originalTopic.id,
      expectedTopicPath: physicalDirectoryPath })
    expect(input.prompt).toBeUndefined()
    const state = useAppStore.getState(), binding = state.spatialRequests[input.createOperationId!]!
    expect(state.tabs[binding.tabId]?.topicId).toBe(originalTopic.id)
    expect(state.layouts[scratch.id]!.groups[0]!.tabOrder).toEqual([tab.id, binding.tabId])
    expect(state.agentComposerDrafts.original).toBe('Original unsent draft')
  })
  it.each(['held', 'replaced'])('continues an unissued creation only on explicit action at the original Region (%s)', async placement => {
    const execute = useAppStore.getState().executeControl
    const intercept = vi.spyOn(useAppStore.getState(), 'executeControl').mockImplementation((request, signal, options) =>
      execute(request, signal, request.operation === 'agent.open' ? { ...options, authorize: launch => !launch } : options))
    await mount(); await button('Start a new conversation here')
    const requestId = await recoveryOperationId(source, 'start-new')
    const original = useAppStore.getState().spatialRequests[requestId]!
    expect(original.originalFailure).toMatchObject({ step: 'target', code: 'RECOVERY_SOURCE_CHANGED' })
    const before = useAppStore.getState(), order = before.layouts.workspace!.groups[0]!.tabOrder
    expect(before.layouts.workspace!.groups[0]!.activeTabId).toBe(source.tabId)
    await button('Start a new conversation here')
    intercept.mockRestore()
    await inspectRecoveryRequest(source, 'start-new')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
    if (placement === 'replaced') {
      const tab = createWorkbenchTab(original.tabId, { regionId: original.regionId, kind: 'agent', phase: 'launching',
        workspaceId: source.workspaceId, sessionId: 'replacement' })
      await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab } })))
      await button('Start a new conversation here')
      expect(api.sessions.launchAgent).not.toHaveBeenCalled()
      expect(useAppStore.getState().tabs[tab.id]).toMatchObject(tab)
      return
    }
    vi.mocked(api.sessions.launchAgent).mockRejectedValue(new Error('Original receipt unknown'))
    await button('Start a new conversation here')
    expect(api.sessions.launchAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentSessionId: original.agentSessionId, createOperationId: requestId
    }))
    const after = useAppStore.getState()
    expect(after.spatialRequests[requestId]).toMatchObject({ tabId: original.tabId, regionId: original.regionId })
    expect(after.layouts.workspace!.groups[0]!.tabOrder).toEqual(order)
    await dom.render(null); await mount(); await button('Start a new conversation here')
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)
  })
  it('repeated clicks and a remount reuse the one original creation', async () => {
    let release!: () => void
    vi.mocked(api.sessions.launchAgent).mockImplementation(async input => { await new Promise<void>(resolve => { release = resolve }); return launched(input) })
    await mount(); await button('Start a new conversation here')
    const busy = primary()[0]!; expect(busy.disabled).toBe(true); await act(async () => { busy.click(); busy.click() })
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)
    await act(async () => release()); await vi.waitFor(() => expect(primary()[0]?.disabled).toBe(false))
    // A remount derives the same operation and only inspects the original creation.
    await dom.render(null); await mount(); await button('Start a new conversation here')
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)
    expect(Object.keys(useAppStore.getState().spatialRequests)).toEqual([await recoveryOperationId(source, 'start-new')])
  })
  it.each(['local', 'remote'] as const)('keeps the original %s execution after its presentation moved to another directory', async hostId => {
    const executorId = hostId === 'remote' ? 'remote-only' : 'codex', cwd = _hygiene_fixturePath('original-execution')
    const launchOptions = { sandbox: 'read-only' }
    useAppStore.setState(state => ({ config: { ...state.config!,
      hosts: [...state.config!.hosts, { id: 'remote', kind: 'ssh', label: 'Remote', hostname: 'fixture.invalid' }],
      workspaces: [...state.config!.workspaces, { id: 'execution', hostId, name: 'Original execution', path: cwd, kind: 'folder' }] },
      sessions: state.sessions.map(session => session.id === 'original' && session.kind === 'agent' ? { ...session, hostId, executorId,
        workspacePath: cwd, control: { ...session.control, hostId }, launchOptions,
        ...(hostId === 'remote' ? { creation: { createOperationId: 'remote-original-create', initialPrompt: 'confirmed' as const, executorRevision: 'original-executor-revision' } } : {}) } : session) }))
    // Both scenarios display in the local Project; one differs in cwd and the other also in Host.
    const state = useAppStore.getState(), originalTab = state.tabs['original-tab'], drafts = state.agentComposerDrafts
    await mount(); await button('Start a new conversation here')
    await vi.waitFor(() => expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1))
    const input = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0]
    expect(input).toMatchObject({ executorId, hostId, workspacePath: cwd, launchOptions })
    expect(input.executorRevision).toBe(hostId === 'remote' ? 'original-executor-revision' : undefined)
    expect(input.prompt).toBeUndefined(); expect(input.agentMuxNote).toBeUndefined()
    const binding = Object.values(useAppStore.getState().spatialRequests)[0]!
    expect(binding).toMatchObject({ executionHostId: hostId, recovery: { hostId, agentSessionId: 'original', executorId } })
    expect(useAppStore.getState().layouts.workspace!.groups[0]!.tabOrder).toEqual(['original-tab', binding.tabId])
    expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
    preserved(originalTab, drafts)
  })
  it('rechecks the original execution before dispatch when it changes during the new conversation action', async () => {
    const execute = useAppStore.getState().executeControl
    const changed = vi.spyOn(useAppStore.getState(), 'executeControl').mockImplementation(async (...args) => {
      useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'original' ? {
        ...session, workspacePath: _hygiene_fixturePath('changed-execution') } : session) }))
      return execute(...args)
    })
    const state = useAppStore.getState(), originalTab = state.tabs['original-tab'], drafts = state.agentComposerDrafts
    await mount(); await button('Start a new conversation here')
    expect(changed).toHaveBeenCalled()
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('original recovery selection changed')
    preserved(originalTab, drafts)
    changed.mockRestore()
  })
})

describe('ended Run with an unconfirmed original recovery identity', () => {
  it.each(['confirmed', 'unknown'] as const)('can re-read original and start separately with %s original input delivery', async initialPrompt => {
    const original = { ...useAppStore.getState().sessions.find(item => item.id === 'original')!, creation: { createOperationId: 'failed-original-create', initialPrompt } }
    useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.id === original.id ? original : item) }))
    const saved = useAppStore.getState(), before = saved.tabs['original-tab'], draft = saved.agentComposerDrafts
    const recover = vi.spyOn(api.sessions, 'recover'), submit = vi.spyOn(api.sessions, 'submitPrompt'), write = vi.spyOn(api.sessions, 'write')
    await mount()
    expect(dom.container.textContent).toContain('Agent process exited')
    expect(dom.container.textContent).toContain('Recovery identity is unconfirmed.')
    expect(dom.container.textContent).not.toContain('No conversation to continue')
    await button('Re-read original')
    expect(api.sessions.refresh).toHaveBeenCalledExactlyOnceWith(original.control)
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
    await button('Start a new conversation here')
    await vi.waitFor(() => expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1))
    const input = vi.mocked(api.sessions.launchAgent).mock.calls[0]![0]
    expect(input).toMatchObject({ hostId: 'local', executorId: 'codex', workspacePath: original.workspacePath })
    expect(input.agentSessionId).not.toBe(original.id)
    expect(input.prompt).toBeUndefined(); expect(input.agentMuxNote).toBeUndefined()
    expect(recover).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions.find(item => item.id === 'original')).toMatchObject({ control: original.control, creation: original.creation })
    preserved(before, draft)
  })

  it.each(['running', 'unobserved'] as const)('offers no new conversation based on stale recovery status when the original Run is %s', async availability => {
    useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.id === 'original' ? { ...item,
      ...(availability === 'running' ? { processState: 'running' as const } : { runUnobserved: true as const }) } : item) }))
    await mount()
    expect(dom.container.textContent).not.toContain('Start a new conversation here')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
  })

  it('reports a distinct tool Workspace requirement without starting an ordinary Agent', async () => {
    useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.id === 'original' && item.kind === 'agent' ? { ...item,
      toolExecution: { bindingId: 'original-tool-grant', resourceHostId: 'original-tool-host', resourceRuntimeId: 'original-tool-runtime', workspacePath: item.workspacePath } } : item) }))
    await mount(); await button('Start a new conversation here')
    expect(dom.container.textContent).toContain('uses a separate tool Workspace')
    expect(dom.container.textContent).toContain('Re-read original')
    expect(api.sessions.launchAgent).not.toHaveBeenCalled()
    expect(useAppStore.getState().spatialRequests).toEqual({})
  })
})
