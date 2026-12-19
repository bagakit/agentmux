// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import type { AgentSessionRecoveryCandidate, RuntimeEndpointWarning, RuntimeSnapshot, SessionSnapshot } from '../src/shared/contracts'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { hydratePersistedTab } from '../src/renderer/src/lib/workbench-persistence'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { createClientUiRoot } from './helpers/client-ui-render'
import type { Root } from 'react-dom/client'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import { deferred } from './helpers/deferred'

const initial = useAppStore.getState(), id = 'original-session'
const observedAt = fixtureEpoch(1)
const endpoint: RuntimeEndpointWarning = { hostId: 'local', availability: 'unverified', step: 'Confirming semantic Host',
  code: 'CONTROL_PROTOCOL_ERROR', message: 'The original Host identity is unconfirmed.', recovery: 'Reconnect the original Host.' }
const empty = (): RuntimeSnapshot => ({ sessions: [], recoveryCandidates: [], observedHostIds: ['local'], runtimeOwnershipWarnings: ['local'] })
function recent(): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { ...composerSession(id), processState: 'exited', status: { state: 'done', source: 'native-hook', observedAt },
    semanticStatus: { state: 'done', source: 'native-hook', observedAt, stateEnteredAt: observedAt - 10_000 } }
}
function candidate(): AgentSessionRecoveryCandidate {
  const { control, hostId, workspacePath, providerId, executorId, capabilities, label, createdAt, updatedAt, semanticStatus } = recent()
  return { agentSessionId: control.agentSessionId, run: control.run, hostId, workspacePath, providerId, executorId,
    capabilities, label, createdAt, updatedAt, semanticStatus: semanticStatus! }
}
function unavailable() {
  return { kind: 'unavailable', reason: 'native-handle-unavailable', agentSessionId: id, previousRun: recent().control.run,
    evidence: { kind: 'run-ended', state: 'exited', observedAt } } as const
}
function expectRecovery(trigger: 'startup' | 'manual') {
  expect(api.sessions.recover).toHaveBeenCalledExactlyOnceWith(recent().control, recent().workspacePath,
    expect.stringMatching(/\S/), { trigger })
}
let directory: string, dispose: (() => void) | undefined, root: Root | undefined, container: HTMLDivElement
let releases: Array<() => void>
let original: Pick<ReturnType<typeof useAppStore.getState>, 'tabs' | 'layouts' | 'agentComposerDrafts'>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); useAppStore.setState(initial, true); releases = []
  vi.spyOn(Date, 'now').mockReturnValue(observedAt)
  vi.spyOn(useAppStore.persist, 'hasHydrated').mockReturnValue(true)
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader()); vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: id, source: { providerId: 'codex', nativeSessionId: 'fixture-native' }, items: [], nextCursor: null })
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: id, revision: 0, items: [] })
  directory = await mkdtemp(join(tmpdir(), 'agentmux-owner-warning-'))
  const spatial = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.read())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commit(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(callback => spatial.subscribe(callback))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => spatial.retainDisplayLabels(input))
  const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: 'workspace', sessionId: id })
  const spaceId = directoryIdentity('local', recent().workspacePath); tab.space = { spaceId, zoneId: workspaceZoneId(spaceId, 'workspace') }
  original = { tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('original-group', [tab.id]) }, agentComposerDrafts: { [id]: 'Keep original unsent draft' } }
  useAppStore.setState({ config: composerConfig, loading: true, restoredWorkbench: { tabs: original.tabs, layouts: original.layouts },
    agentComposerDrafts: original.agentComposerDrafts, activeWorkspaceId: 'workspace' })
  await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ ...useAppStore.getState(), config: composerConfig,
    tabs: { [tab.id]: hydratePersistedTab(tab) }, layouts: original.layouts, sessions: [recent()] }, []) })
  container = document.createElement('div'); document.body.append(container)
})
afterEach(async () => {
  dispose?.(); dispose = undefined; releases.forEach(release => release())
  if (root) { await act(async () => root!.unmount()); root = undefined }
  container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  await rm(directory, { recursive: true, force: true })
})
function retained() {
  const state = useAppStore.getState()
  expect(state.tabs).toEqual(original.tabs); expect(state.layouts).toEqual(original.layouts)
  expect(state.agentComposerDrafts).toEqual(original.agentComposerDrafts)
  expect(state.runtimeOwnershipWarnings).toEqual(['local'])
}
async function mount() {
  root = createClientUiRoot(container)
  await act(async () => root!.render(<><div data-original-pane><SessionPane sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }} /></div><GlobalSystemNotices /></>))
  const pane = container.querySelector<HTMLElement>('[data-original-pane]')!
  const notices = container.querySelector<HTMLElement>('[aria-label="System notifications"]')!
  const toggle = new Event('toggle')
  Object.defineProperty(toggle, 'newState', { value: 'open' })
  await act(async () => { notices.dispatchEvent(toggle) })
  expect(notices.dataset.state).toBe('open')
  const resume = [...pane.querySelectorAll('button')].filter(button => button.textContent?.trim() === 'Restore original')
  expect(resume).toHaveLength(1)
  expect(resume[0]!.disabled).toBe(false)
  return { pane, notices, resume: resume[0]! }
}

describe('actual canonical restore consumers with cleanup provenance warning', () => {
  it('cold start resumes recent native done facts and keeps the cleanup warning and exact workface', async () => {
    const session = composerSession(id)
    session.control = { ...session.control, run: { runId: 'resumed-run' } }
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...empty(), sessions: [recent()] })
    vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'resumed', session })
    const stop = vi.spyOn(api.sessions, 'stop'), input = vi.spyOn(api.sessions, 'write')
    dispose = await useAppStore.getState().initialize()
    await vi.waitFor(() => expect(useAppStore.getState().sessions).toMatchObject([
      { id, processState: 'running', control: session.control }
    ]))
    expectRecovery('startup')
    retained()
    expect(stop).not.toHaveBeenCalled(); expect(input).not.toHaveBeenCalled()
  })

  it('a late canonical cut projects honest pending detail and requests original recovery despite cleanup warning', async () => {
    const later = deferred<RuntimeSnapshot>(), recovery = deferred<Awaited<ReturnType<typeof api.sessions.recover>>>()
    releases.push(() => later.resolve(empty()), () => recovery.resolve(unavailable()))
    const snapshot = vi.spyOn(api.sessions, 'snapshot').mockResolvedValueOnce(empty()).mockReturnValue(later.promise)
    const recover = vi.spyOn(api.sessions, 'recover').mockReturnValue(recovery.promise)
    dispose = await useAppStore.getState().initialize()
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2))
    expect(recover).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions).toEqual([])
    retained()
    later.resolve({ ...empty(), recoveryCandidates: [candidate()] })
    await vi.waitFor(() => expectRecovery('startup'))
    expect(useAppStore.getState().sessions).toMatchObject([{ id, control: recent().control, runUnobserved: true,
      processState: 'interrupted', status: { state: 'disconnected', detail: expect.stringContaining('Core will check its exact Run') } }])
    expect(useAppStore.getState().sessions[0]?.status.detail).not.toContain('unverified')
    retained()
    recovery.resolve(unavailable())
    await vi.waitFor(() => expect(useAppStore.getState().error).toContain('no verified Provider handle for native resume'))
    expect(useAppStore.getState().errorNoticeContext?.subject).toEqual(recent().control)
    expect(useAppStore.getState().sessions[0]?.control).toEqual(recent().control)
    expectRecovery('startup')
    retained()
  })

  it.each(['initial', 'late'] as const)('does not auto resume with an actually unverified Host on the %s cut', async cut => {
    const recover = vi.spyOn(api.sessions, 'recover')
    const unverified = { ...empty(), observedHostIds: [], recoveryCandidates: [candidate()], runtimeEndpointWarnings: [endpoint] }
    const later = deferred<RuntimeSnapshot>()
    releases.push(() => later.resolve(unverified))
    const snapshot = vi.spyOn(api.sessions, 'snapshot').mockResolvedValue(unverified)
    if (cut === 'late') snapshot.mockResolvedValueOnce(empty()).mockReturnValueOnce(later.promise)
    dispose = await useAppStore.getState().initialize()
    if (cut === 'late') {
      await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2))
      expect(recover).not.toHaveBeenCalled()
      expect(useAppStore.getState().sessions).toEqual([])
      later.resolve(unverified)
    }
    await vi.waitFor(() => expect(useAppStore.getState().sessions).toMatchObject([
      { id, control: recent().control, status: { state: 'disconnected', detail: endpoint.message } }
    ]))
    expect(recover).not.toHaveBeenCalled()
    retained()
  })

  it('SessionPane uses actual Host availability for detail while its manual Resume invokes original Store recovery independently', async () => {
    useAppStore.setState({ loading: false, sessions: [recent()], tabs: original.tabs, layouts: original.layouts,
      runtimeOwnershipWarnings: ['local'], runtimeEndpointWarnings: [], recoveryCandidates: [], timelines: {} })
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue(unavailable())
    const read = vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...empty(), sessions: [recent()] })
    const { pane, notices, resume } = await mount()
    expect(pane.textContent).toContain('Agent process exited')
    expect(pane.textContent).not.toContain('Session state unconfirmed')
    expect(notices.textContent).toContain('Runtime launch record is unavailable')
    expect(notices.textContent).not.toContain('Connection could not be verified')
    expect(recover).not.toHaveBeenCalled()
    await act(async () => resume.click())
    expectRecovery('manual')
    expect(read).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions[0]?.status.continuityReason).toBe('native-handle-unavailable')
    retained()
  })

  it('SessionPane keeps the real endpoint-unverified explanation and manual action without claiming Host confirmation', async () => {
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [candidate()],
      observedHostIds: [], runtimeOwnershipWarnings: [], runtimeEndpointWarnings: [endpoint] })
    const recover = vi.spyOn(api.sessions, 'recover')
    dispose = await useAppStore.getState().initialize()
    await vi.waitFor(() => expect(useAppStore.getState().sessions[0]?.status.detail).toBe(endpoint.message))
    const { pane, notices } = await mount()
    expect(pane.textContent).toContain('Session state unconfirmed')
    expect(pane.textContent).toContain(endpoint.message)
    expect(notices.textContent).toContain('Connection could not be verified')
    expect(notices.textContent).not.toContain('Runtime launch record is unavailable')
    expect(recover).not.toHaveBeenCalled()
  })
})
