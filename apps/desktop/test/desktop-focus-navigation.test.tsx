const { fixturePath: _reshape_fixturePath, fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { fixturePath as _hygiene_fixturePath } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { chooseGoalSection } from './helpers/goal-reading-menu'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { webcrypto } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { deriveBoundGoalId, formatGoalAddress } from '@agentmux/core/sharing'
import { openDemandStore } from '@agentmux/demand'
import { parseAgentMuxControlReceipt, parseAgentMuxControlRequest, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../../../packages/core/src/control-host'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc'
import type { AgentMuxControlRequest, AgentMuxControlResult, AgentMuxDesktopFocusResult, AgentMuxDesktopFocusTarget } from '@agentmux/core/control'
import type { AppConfig, SessionSnapshot, AgentMuxPreloadApi, DesktopControlRequest, DesktopControlCancellation, DesktopControlResponse } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { SpatialLinkIngress } from '../src/main/spatial-link-ingress'
import { DesktopControlIpcBridge } from '../src/main/control-ipc-bridge'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { createRendererControlApi } from '../src/renderer/src/lib/control-api'
import { callPublicGoalControl } from '@agentmux/core'
import { publicGoalRecord } from '@agentmux/host/goal-projection'
import { goalLinkBuildPlugin, goalLinkOwnerFixture } from './helpers/goal-link-owner'
import { App } from '../src/renderer/src/App'
import { checkpointSpatialWorkbench, useAppStore } from '../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab, focusWorkbenchTabRegion, removeWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { desktopWorkbenchObservationSchema } from '../src/shared/client-observation'
import { restoreWorkbenchSpaceSelection } from '../src/renderer/src/lib/desktop-focus-navigation'
import { desktopPresentationCommitted, readGoalReadingPresentation } from '../src/renderer/src/lib/desktop-presentation'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { pinPmoTeamsTopicFloating, readPmoTeamsTopicFloatingState, requestMoteGroupFloatingOpen, requestPmoTeamsTopicFloatingClose,
  requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingPreview, updateMoteFloatingPreference, usePmoTeamsTopicFloatingState } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { installNativePopover } from './fixtures/mote-workface'
import { installCollaborationCanvasGeometry } from './helpers/collaboration-canvas-dom'
import { installCollaborationLayoutLoopback } from './helpers/collaboration-layout-loopback'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { workbenchProjectionSlotId, workbenchRegionProjectionSlotId } from '../src/renderer/src/lib/workbench-projection'
import { moteWorkbenchProjection } from '../src/renderer/src/lib/mote-workbench-projection'
import { openHostGoalTransport } from './helpers/host-goal-transport'
import type { SettingsNavigationRequest } from '../src/renderer/src/components/SettingsNavigation'

const incomingAppFixture = vi.hoisted(() => ({
  open: undefined as undefined | ((section: 'hosts' | 'network-node', executorId?: string, field?: string, hostId?: string) => void),
  request: undefined as SettingsNavigationRequest | undefined
}))

// Actual App/Store/Workbench/SessionPane/TerminalView focus owners run. The Run API,
// terminal DOM paint/addons and geometry are isolated leaves; native proof covers real I/O.
vi.mock('react-resizable-panels', async () => {
  // The browser build registers real Panels in happy-dom; the Node build registers none.
  const { createRequire } = await import('node:module')
  return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
})
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    fixtureInput: HTMLTextAreaElement | null = null
    open(host: HTMLElement) { this.element = document.createElement('div'); this.element.className = 'xterm'
      this.fixtureInput = document.createElement('textarea'); this.fixtureInput.className = 'xterm-helper-textarea'; this.element.append(this.fixtureInput); host.append(this.element) }
    refresh() {}
    focus() { this.fixtureInput?.focus() }
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', () => ({ TerminalViewportSynchronizer: class {
  beginReplay() {} endReplay() {} acceptOwnerSize() {} setInteractiveResize() {} setVisible() {} observeViewport() {}
  async startLiveSynchronization() {} dispose() {}
} }))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({ TerminalContextMenu: ({ children }: { children: ReactNode }) => children }))
// Observe the real App provider and route props without replacing either owner or the rendered Panel.
vi.mock('../src/renderer/src/components/ProjectRail', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/components/ProjectRail')>()
  const { createElement, useContext } = await import('react')
  const { SettingsNavigation } = await import('../src/renderer/src/components/SettingsNavigation')
  return { ProjectRail: (props: Parameters<typeof actual.ProjectRail>[0]) => {
    incomingAppFixture.open = useContext(SettingsNavigation)?.open
    return createElement(actual.ProjectRail, props)
  } }
})
vi.mock('../src/renderer/src/components/SettingsPanel', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/components/SettingsPanel')>()
  const { createElement } = await import('react')
  return { ...actual, SettingsPanel: (props: Parameters<typeof actual.SettingsPanel>[0]) => {
    incomingAppFixture.request = props.navigationRequest
    return createElement(actual.SettingsPanel, props)
  } }
})

const initial = useAppStore.getState()
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }],
  executors: { fixture: { label: 'Fixture', providerId: 'codex', command: 'fixture', args: [], env: {}, injectAgentMuxGuide: false } },
  workspaces: [{ id: 'source', name: 'Source', hostId: 'local', path: _hygiene_fixturePath("source"), kind: 'folder' },
    { id: 'target', name: 'Target', hostId: 'local', path: _hygiene_fixturePath("target"), kind: 'folder' },
    { id: 'empty', name: 'Empty directory', hostId: 'local', path: _hygiene_fixturePath("empty"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const space = directoryIdentity('local', _hygiene_fixturePath("target")), zone = workspaceZoneId(space, 'target')
function agent(id: string, workspace: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { id, kind: 'agent', hostId: 'local', executorId: 'fixture', providerId: 'codex', workspacePath: _reshape_fixturePath(workspace), label: id,
    createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1), agentSessionUpdatedAt: _reshape_fixtureEpoch(0, 0, 1), processState: 'running', latestOutputBytes: 0,
    status: { state: 'running', source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1) },
    capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run:${id}` } } }
}
const source = agent('source-agent', 'source'), target = agent('target-agent', 'target')
const sourceTab = createWorkbenchTab('source-tab', { kind: 'agent', phase: 'attached', workspaceId: 'source', regionId: 'source-region', sessionId: source.id })
const targetTab = createWorkbenchTab('target-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target', regionId: 'target-region', sessionId: target.id })
const goal = (id: string, sessionIds: string[] = []) => ({ id, title: id, description: '', status: 'in_progress' as const,
  priority: 'normal' as const, projectId: null, projectName: null, sessionIds, source: 'default-topic' as const, createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1) })
let root: Root, container: HTMLDivElement, outside: HTMLTextAreaElement, dispose: (() => void) | undefined, restorePopover: (() => void) | undefined
let fixtureDirectory: string | undefined
const fixtureWrites = new Set<Promise<unknown>>()
function trackFixtureWrite<T>(write: Promise<T>): Promise<T> {
  fixtureWrites.add(write)
  void write.then(() => fixtureWrites.delete(write), () => fixtureWrites.delete(write))
  return write
}
// The first Core publication assigns Space/Zone addresses and may adopt a new layout
// object. Establish that baseline before checking navigation for reference changes.
async function confirmInitialPlacement() {
  await act(async () => { await checkpointSpatialWorkbench() })
}
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 35)) }) }
async function expectCapturePage(page: { surface: string; ready: boolean; settings: boolean }, personal?: boolean) {
  const root = document.documentElement
  await vi.waitFor(() => {
    root.dispatchEvent(new Event('agentmux-capture-observe'))
    expect(root.dataset.capturePagePending).toBeUndefined()
    expect(root.dataset.captureSettingsPending).toBeUndefined()
    expect(JSON.parse(root.dataset.capturePage ?? 'null')).toMatchObject(page)
    if (personal !== undefined) expect(JSON.parse(root.dataset.captureSettings ?? 'null')).toMatchObject({ personal })
    else expect(root.dataset.captureSettings).toBeUndefined()
  }, { timeout: 5_000 })
}
async function control(target: AgentMuxDesktopFocusTarget, inputPolicy: 'preserve' | 'target' = 'preserve') {
  let pending!: Promise<unknown>
  await act(async () => {
    pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: crypto.randomUUID(),
      operation: 'focus', target, inputPolicy }))
    await Promise.resolve()
  })
  const result = await pending as AgentMuxDesktopFocusResult
  const { operation, ...body } = result
  expect(parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'private', operation, ok: true, result: body })).toMatchObject({ result: body })
  await settle()
  return result
}
async function confirmColdPresentation(result: AgentMuxDesktopFocusResult, selector: string) {
  expect(result).toMatchObject({ navigation: { state: 'applied' }, presentation: { provenance: 'observed', blockers: [], tabId: null, regionId: null },
    input: { policy: 'preserve', outcome: 'preserved' }, save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true } })
  if (result.presentation.state === 'pending') {
    expect(result).toMatchObject({ partial: true,
      issues: [expect.objectContaining({ step: 'presentation', code: 'DESKTOP_PRESENTATION_PARTIAL' })] })
  } else expect(result).toMatchObject({ presentation: { state: 'main-visible' }, partial: false })
  const shown = await vi.waitFor(() => {
    const node = container.querySelector<HTMLElement>(selector)
    expect(node).not.toBeNull()
    expect(node!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
    return node!
  }, { timeout: 5_000 })
  const receipt = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'inspect.client' })
  if (receipt.operation !== 'inspect.client') throw new Error('Wrong observation operation')
  // A focus receipt may include its requested reading section. Inspect observes the current surface.
  const { goal, ...surface } = result.presentation
  if (goal) {
    expect(goal.goalId).toBe(result.navigation.selection.goalId)
    expect(readGoalReadingPresentation({ goalId: goal.goalId })).toEqual(goal)
  }
  expect(desktopWorkbenchObservationSchema.parse(receipt.observation).desktop).toMatchObject({ selection: result.navigation.selection,
    presentation: { ...surface, state: 'main-visible' }, input: result.input.after })
  return shown
}
async function arrangePrimaryInputMote(twoRegions = false) {
  const mote = { ...agent('primary-input-agent', 'scratch'), workspacePath: _hygiene_fixturePath("scratch/topic--launcher--leader") }
  const first = createWorkbenchTab('primary-input-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID,
    regionId: 'primary-input-region', sessionId: mote.id })
  const regions = twoRegions ? addWorkbenchRegion(first, 'primary-input-region', 'right', { kind: 'agent', phase: 'attached',
    workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'primary-input-right', sessionId: mote.id }) : first
  const tab = { ...regions, layout: { ...regions.layout, activeRegionId: 'primary-input-region' }, topicId: PMO_TEAMS_TOPIC_ID }
  const topic = { id: PMO_TEAMS_TOPIC_ID, title: 'Private primary input', summary: '', collaborators: [],
    directoryPath: mote.workspacePath, topicPath: `${mote.workspacePath}/topic.md`,
    soul: { path: `${mote.workspacePath}/SOUL.md`, content: '# Private identity', version: 'v1' } }
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic]); vi.spyOn(api.scratch, 'ensureTopic').mockResolvedValue(topic)
  await act(async () => useAppStore.setState(state => ({ config: { ...config, workspaces: [...config.workspaces,
    { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] },
    sessions: [...state.sessions, mote], tabs: { ...state.tabs, [tab.id]: tab },
    layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('primary-input-group', [tab.id]) },
    viewModes: { ...state.viewModes, [mote.id]: 'activity' }, agentComposerDrafts: { ...state.agentComposerDrafts, [mote.id]: 'Primary unsent draft' } })))
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTabId: tab.id })); await settle()
  const floating = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating]')!
  const input = floating.querySelector<HTMLElement>('[data-workbench-region-id="primary-input-region"] [role="textbox"]')!
  return { mote, tab, floating, input }
}
// A real second external Activity presentation keeps the original Mote body secondary
// under the current default projection rule. This changes setup, never the input oracle.
async function showSecondActivityPresentation(tabId: string, groupId = 'primary-input-group', regionId = 'primary-input-region') {
  const state = useAppStore.getState()
  const catalog = spatialCatalog(state, await api.scratch.listTopics(SCRATCH_WORKSPACE_ID))
  const entities = catalog.tabs.filter(entity => entity.tabId === tabId)
  expect(entities).toHaveLength(1)
  expect(typeof entities[0]!.zoneId).toBe('string')
  const reference = { displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId, tabId, regionId }
  expect(catalog.locations.some(location => location.displayWorkspaceId === reference.displayWorkspaceId &&
    location.groupId === groupId && location.tabId === tabId && location.regionId === regionId)).toBe(true)
  await act(async () => {
    state.setSurveyZoneSelection({ zoneId: entities[0]!.zoneId!, selection: [reference], active: reference })
    state.setMainSurface('survey')
  })
  await settle()
}
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  restorePopover = installNativePopover()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({}) })
  window.localStorage.clear()
  useAppStore.setState({ ...initial, restoredWorkbench: null, config: null }, true)
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'amux-focus-'))
  const spatial = new AgentMuxSpatialStateStore(join(fixtureDirectory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => trackFixtureWrite(spatial.commit(value)))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => trackFixtureWrite(spatial.retainDisplayLabels(values)))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  if (!__AGENTMUX_WEB_PREVIEW__) {
    const userState = new WorkbenchUserStateStore(join(fixtureDirectory, 'workbench.json'))
    vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => userState.read())
    vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => trackFixtureWrite(userState.importIfAbsent(value)))
    vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => trackFixtureWrite(userState.write(value)))
  }
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'attach').mockImplementation(async control => ({ attachmentId: `attachment:${control.run.runId}`,
    session: control.run.runId === source.control.run.runId ? source : target, currentSize: { cols: 80, rows: 24 }, gap: null,
    terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0, replay: [] }))
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  dispose = await useAppStore.getState().initialize()
  useAppStore.setState({ initialize: vi.fn(async () => () => {}), loading: false, config, sessions: [source, target],
    tabs: { [sourceTab.id]: sourceTab, [targetTab.id]: targetTab },
    layouts: { source: createWorkspaceLayout('source-group', [sourceTab.id]), target: createWorkspaceLayout('target-group', [targetTab.id]), empty: createWorkspaceLayout('empty-group') },
    activeWorkspaceId: 'source', mainSurface: 'workbench', workbenchSpaceSelection: null, workbenchNavigationInputPolicy: null,
    demands: { first: goal('first', [source.id]), exact: goal('exact') }, selectedDemandId: 'first',
    agentFocus: { execution: { sessionId: source.id, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { [source.id]: 'Unsent original draft' } })
  container = document.createElement('div'); outside = document.createElement('textarea'); outside.value = 'Keep user input'
  document.body.append(container, outside); root = createRoot(container)
  await act(async () => root.render(createElement(App))); await settle(); outside.focus(); outside.setSelectionRange(2, 5)
})
afterEach(async () => {
  await act(async () => root.unmount()); dispose?.(); dispose = undefined
  while (fixtureWrites.size) await Promise.allSettled([...fixtureWrites])
  restorePopover?.(); restorePopover = undefined
  container.remove(); outside.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear()
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true })
    fixtureDirectory = undefined
  }
})

describe('actual Desktop navigation and content-free observation owners', () => {
  it.each([false, true])('keeps the original focus receipt through its exact checkpoint ACK (held past the observer budget: %s)', async held => {
    const before = useAppStore.getState()
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'stop')]
    let deliverRequest!: (request: DesktopControlRequest) => void
    let deliverCancellation!: (cancellation: DesktopControlCancellation) => void
    const cancellations: DesktopControlCancellation[] = [], responses: DesktopControlResponse[] = [], ownerResults: AgentMuxControlResult[] = []
    let release!: () => void, entered!: () => void
    const checkpoint = new Promise<void>(resolve => { release = resolve })
    const checkpointEntered = new Promise<void>(resolve => { entered = resolve })
    vi.mocked(api.ui.requestStorageFlush).mockImplementation(async () => { entered(); if (held) await checkpoint })
    const bridge = new DesktopControlIpcBridge({ isAvailable: () => true,
      sendRequest: request => deliverRequest(request),
      sendCancellation: cancellation => { cancellations.push(cancellation); deliverCancellation(cancellation) } })
    const preload: AgentMuxPreloadApi['control'] = {
      onRequest: listener => { deliverRequest = listener; return () => {} },
      onCancellation: listener => { deliverCancellation = listener; return () => {} },
      respond: response => { responses.push(response); bridge.accept(response) }
    }
    let ownerFinished!: () => void
    const finished = new Promise<void>(resolve => { ownerFinished = resolve })
    const stop = createRendererControlApi(preload).onRequest(async (request, signal) => {
      try {
        const result = await useAppStore.getState().executeControl(request as AgentMuxControlRequest, signal)
        ownerResults.push(result); return result
      } finally { ownerFinished() }
    })
    const request = parseAgentMuxControlRequest({ schemaVersion: 5, requestId: held ? 'held-original-focus' : 'normal-original-focus',
      operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'preserve' })
    let observed: Promise<{ value: AgentMuxControlResult } | { error: unknown }> | undefined
    let readerSettled = false
    try {
      await act(async () => {
        observed = bridge.execute(request).then(value => { readerSettled = true; return { value } }, error => { readerSettled = true; return { error } })
      })
      await checkpointEntered
      expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: 'target-tab', regionId: 'target-region' })
      if (held) {
        // Release independently of the defect: a corrected reader must not need
        // its own timeout in order for this test to let the original ACK return.
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 2_100))
          expect(readerSettled).toBe(false); expect(cancellations).toEqual([])
          expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: 'target-tab', regionId: 'target-region' })
          expect(document.activeElement).toBe(outside); expect(useAppStore.getState().sessions).toBe(before.sessions)
          release(); await finished; await Promise.resolve()
        })
      }
      const outcome = await observed
      expect(ownerResults).toHaveLength(1)
      expect(ownerResults[0]).toMatchObject({ operation: 'focus', navigation: { state: 'applied', selection: { space: { regionId: 'target-region' } } },
        input: { policy: 'preserve', outcome: 'preserved' }, save: { clientStateWritten: true, storageFlushRequested: true } })
      expect(useAppStore.getState().sessions).toBe(before.sessions)
      expect(useAppStore.getState().sessions.map(session => session.control.run)).toEqual(before.sessions.map(session => session.control.run))
      expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
      expect(document.activeElement).toBe(outside)
      expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
      for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
      // The admitted navigation and exact save have finished at the original owner.
      // An observation deadline must not make this original reply disappear.
      expect(cancellations).toEqual([])
      expect(responses).toEqual([{ requestId: request.requestId, ok: true, result: ownerResults[0] }])
      expect(outcome).toEqual({ value: ownerResults[0] })
    } finally { await act(async () => { release(); if (observed) await finished }); bridge.dispose(); stop() }
  })
  it('opens Human Context without sharing the directory, reading a conversation or taking input', async () => {
    const displayName = 'Private conversation label'
    const read = vi.spyOn(api.userContext, 'call').mockResolvedValue({ sources: [{
      source: { adapterId: 'saved', accountId: 'private-owner', channelId: 'private-channel' },
      displayName, revision: 'original', enabled: true, retention: 'full', coverage: 'unknown',
      issue: null, collectedAt: null, more: false, range: null
    }], next: null })
    await control({ kind: 'space', regionId: 'source-region' })
    const before = useAppStore.getState()
    const workface = structuredClone({ layouts: before.layouts, selection: before.workbenchSpaceSelection })
    const result = await control({ kind: 'surface', surface: 'human-context' })
    expect(result.navigation.selection).toMatchObject({ surface: 'human-context', mainSurface: 'human-context', focusView: null })
    const page = await confirmColdPresentation(result, '[data-desktop-surface="human-context"] [data-human-context-view]')
    await vi.waitFor(() => expect(page.textContent).toContain(displayName))
    await expectCapturePage({ surface: 'human-context', ready: true, settings: false })
    const inspection = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'inspect.client' })
    expect(JSON.stringify([result, inspection])).not.toMatch(/Private conversation label|private-owner|private-channel/u)
    expect(document.activeElement).toBe(outside)
    expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
    const restored = await control({ kind: 'surface', surface: 'space' })
    expect(restored.presentation).toMatchObject({ state: 'main-visible', regionId: 'source-region' })
    await expectCapturePage({ surface: 'space', ready: true, settings: false })
    expect(page.hidden).toBe(true)
    expect(read.mock.calls.map(([method]) => method)).toEqual(['context.sources'])
    const after = useAppStore.getState()
    expect({ layouts: after.layouts, selection: after.workbenchSpaceSelection }).toEqual(workface)
    expect(after.sessions).toBe(before.sessions)
    expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(document.activeElement).toBe(outside)
  })
  it('withholds capture readiness during documentation and startup failure, then confirms the original page', async () => {
    const work = { surface: 'space', ready: true, settings: false }
    await expectCapturePage(work)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-documentation-open]')!.click())
    await expectCapturePage({ ...work, ready: false })
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close documentation"]')!.click())
    await expectCapturePage(work)
    const original = useAppStore.getState().config
    await act(async () => useAppStore.setState({ config: null, error: 'Startup failed' }))
    expect(container.querySelector('[data-desktop-surface]')).toBeNull()
    await expectCapturePage({ ...work, ready: false })
    await act(async () => useAppStore.setState({ config: original, error: null }))
    await expectCapturePage(work)
  })
  it('distinguishes a Survey sidebar from tools covering the same page in a narrow window', async () => {
    const resize = async (width: number) => {
      vi.stubGlobal('innerWidth', width)
      await act(async () => { window.dispatchEvent(new Event('resize')) })
    }
    await resize(1280)
    await control({ kind: 'surface', surface: 'survey' })
    await act(async () => useAppStore.getState().setSurveyToolsOpen(true))
    const survey = { surface: 'survey', settings: false, ready: true }
    await expectCapturePage(survey)
    const navigation = container.querySelector<HTMLElement>('[data-knowledge-surface="survey"] .survey-navigation')!
    expect(navigation.hasAttribute('inert')).toBe(false)
    await resize(960)
    expect(navigation.hasAttribute('inert')).toBe(true)
    await expectCapturePage({ ...survey, ready: false })
    await act(async () => useAppStore.getState().setSurveyToolsOpen(false))
    await expectCapturePage(survey)
  })
  it('protects a personal Settings summary and observes the public replacement without disturbing input', async () => {
    const profile = { displayName: 'Private profile name', about: '', avatar: '', shareWithAgents: false }
    const covered = { surface: 'space', settings: true, ready: false }
    await control({ kind: 'settings', sectionId: 'overview' })
    await expectCapturePage(covered, false)
    const overview = JSON.parse(document.documentElement.dataset.captureSettings!)
    await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, profile } })))
    expect(container.querySelector('[data-settings-overview]')?.textContent).toContain(profile.displayName)
    await expectCapturePage(covered, true)
    expect(JSON.parse(document.documentElement.dataset.captureSettings!).epoch).toBeGreaterThan(overview.epoch)
    expect(document.documentElement.dataset.captureSettings).not.toContain(profile.displayName)
    await control({ kind: 'settings', sectionId: 'appearance' })
    await expectCapturePage(covered, false)
    await control({ kind: 'settings', sectionId: null })
    await expectCapturePage({ surface: 'space', settings: false, ready: true })
    expect(document.activeElement).toBe(outside)
    expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
  })
  it('retains Focus List and Map owners, exact original workface and input across actual App navigation', async () => {
    installCollaborationCanvasGeometry(); installCollaborationLayoutLoopback()
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    await control({ kind: 'space', regionId: 'source-region' })
    const original = useAppStore.getState(), originalLayouts = structuredClone(original.layouts)
    const originalChoice = structuredClone(original.workbenchSpaceSelection)
    const toolsPreference = original.toolsOpen
    await act(async () => useAppStore.getState().focusExecutionSession(null, undefined, { navigate: false }))
    const first = await control({ kind: 'surface', surface: 'focus', view: 'list' })
    expect(first.navigation.selection).toMatchObject({ surface: 'focus', focusView: 'list' })
    const focus = await confirmColdPresentation(first, '[data-desktop-focus-view="list"]')
    expect(focus.hidden).toBe(false)
    expect(focus.querySelector('[data-surface-tools-toggle]')).toBeNull()
    expect(useAppStore.getState().toolsOpen).toBe(toolsPreference)
    const switcher = focus.querySelector<HTMLElement>('[aria-label="Focus view"]')!
    expect([...switcher.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual(['List', 'Cards', 'Map'])
    expect(switcher.querySelector('[aria-label="Cards"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => switcher.querySelector<HTMLButtonElement>('[aria-label="List"]')!.click())
    expect(switcher.querySelector('[aria-label="List"]')?.getAttribute('aria-pressed')).toBe('true')
    const entered = await control({ kind: 'surface', surface: 'focus', view: 'map' })
    expect(entered.navigation.selection).toMatchObject({ surface: 'focus', focusView: 'map' })
    const map = await confirmColdPresentation(entered, '[data-desktop-focus-view="map"]')
    expect(map.hidden).toBe(false)
    expect(focus.contains(map)).toBe(true)
    expect(focus.querySelector('[aria-label="Focus view"]')).toBe(switcher)
    expect(switcher.querySelector('[aria-label="Map"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-desktop-focus-view="list"]')).toBeNull()
    expect(map.querySelector('[data-surface-tools-toggle]')).toBeNull()
    expect(useAppStore.getState().toolsOpen).toBe(toolsPreference)
    const target = useAppStore.getState().collaborationMapTarget
    expect(target).not.toBeNull()
    expect((await control({ kind: 'surface', surface: 'focus', view: 'list' })).presentation.state).toBe('main-visible')
    expect(map.hidden).toBe(true)
    expect(container.querySelector('[data-desktop-focus-view="list"]')).toBe(focus)
    expect(switcher.querySelector('[aria-label="List"]')?.getAttribute('aria-pressed')).toBe('true')
    expect((await control({ kind: 'surface', surface: 'focus', view: 'map' })).presentation.state).toBe('main-visible')
    expect(container.querySelector('[data-desktop-focus-view="map"]')).toBe(map)
    expect(useAppStore.getState().collaborationMapTarget).toBe(target)
    const spaceNavigation = container.querySelector<HTMLButtonElement>('footer [aria-label="Space: show terminal and file workbench"]')
    expect(spaceNavigation).not.toBeNull()
    expect(spaceNavigation!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
    await act(async () => spaceNavigation!.click()); await settle()
    expect(map.hidden).toBe(true); expect(useAppStore.getState().focusView).toBe('map')
    expect(useAppStore.getState().mainSurface).toBe('workbench')
    expect(spaceNavigation!.getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('[data-workspace-id="source"][data-visible="true"]')).not.toBeNull()
    const focusNavigation = container.querySelector<HTMLButtonElement>('footer [aria-label^="Focus: show execution contexts."]')
    expect(focusNavigation).not.toBeNull()
    await act(async () => focusNavigation!.click()); await settle()
    expect(map.hidden).toBe(false)
    expect(focus.querySelector('[aria-label="Focus view"]')).toBe(switcher)
    expect(switcher.querySelector('[aria-label="Map"]')?.getAttribute('aria-pressed')).toBe('true')
    const current = useAppStore.getState()
    expect(current.tabs).toBe(original.tabs)
    expect(current.layouts).toEqual(originalLayouts)
    expect(current.workbenchSpaceSelection).toEqual(originalChoice)
    expect(current.agentComposerDrafts).toBe(original.agentComposerDrafts)
    expect(document.activeElement).toBe(outside)
    expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
    expect(container.querySelectorAll('[data-agent-reading-host]').length).toBeLessThanOrEqual(1)
    // A secondary Space action must replace a previous Focus intent with the current exact area.
    const unrelated = { kind: 'focus' as const, subject: { hostId: 'unrelated-host', agentSessionId: 'unrelated-agent' }, name: 'Other work' }
    await act(async () => useAppStore.getState().openCollaborationMap(unrelated))
    await control({ kind: 'surface', surface: 'space' })
    await act(async () => { useAppStore.getState().setWorkspaceTool('agents'); useAppStore.setState({ toolsOpen: true }) })
    await settle()
    const locate = container.querySelector<HTMLButtonElement>('.surface-tool-dock:not([hidden]) [aria-label="Locate Space in Focus map"]')
    expect(locate).not.toBeNull()
    await act(async () => locate!.click()); await settle()
    expect(useAppStore.getState().mainSurface).toBe('agents')
    expect(useAppStore.getState().focusView).toBe('map')
    expect(container.querySelector('[data-desktop-focus-view="map"]')).toBe(map)
    const located = useAppStore.getState().collaborationMapTarget
    expect(located).not.toBe(unrelated)
    expect(located).toMatchObject({ kind: 'focus', subject: { hostId: source.control.hostId, agentSessionId: source.control.agentSessionId } })
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual(originalChoice)
    expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
    await control({ kind: 'space', zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("empty")), 'empty') })
    const areaChoice = structuredClone(useAppStore.getState().workbenchSpaceSelection)
    expect(areaChoice).toMatchObject({ workspaceId: 'empty', tabId: null, regionId: null })
    const locateArea = container.querySelector<HTMLButtonElement>('.surface-tool-dock:not([hidden]) [aria-label="Locate Space in Focus map"]')
    expect(locateArea).not.toBeNull()
    await act(async () => locateArea!.click()); await settle()
    expect(useAppStore.getState().collaborationMapTarget).toMatchObject({ kind: 'space', workspaceId: 'empty', choice: areaChoice })
    expect(container.querySelector('[data-desktop-focus-view="map"]')).toBe(map)
  })

  it('reads presentation for cold requests and adds no readers, observers or Runtime subscriptions for unrelated output facts', async () => {
    const presentation = await import('../src/renderer/src/lib/desktop-presentation')
    const read = vi.spyOn(presentation, 'readDesktopPresentation')
    const query = vi.spyOn(document, 'querySelector')
    const observe = vi.spyOn(window.MutationObserver.prototype, 'observe')
    const subscriptions = vi.spyOn(api.sessions, 'onEvent')
    const mailboxPages = vi.spyOn(api.sessions, 'listMessages')
    const expressions = vi.spyOn(await import('../src/renderer/src/lib/region-focus'), 'regionFocusExpression')
    const targetExpressions = () => expressions.mock.calls.filter(([, regionId]) => regionId === 'target-region').length
    const sourceExpressions = () => expressions.mock.calls.filter(([, regionId]) => regionId === 'source-region').length
    const desktopQueries = () => query.mock.calls.filter(([selector]) => selector.startsWith('[data-desktop-surface=')).length
    const result = await control({ kind: 'space', regionId: 'target-region' })
    expect(result.presentation.state).toBe('main-visible')
    expect(read.mock.calls.length).toBeGreaterThan(0)
    expect(desktopQueries()).toBeGreaterThan(0)
    expect(container.querySelectorAll('.xterm-helper-textarea').length).toBeGreaterThan(0)
    // Revealing the target opens one incoming mailbox reader for that exact Session.
    expect(subscriptions).toHaveBeenCalledTimes(1)
    expect(mailboxPages).toHaveBeenCalledExactlyOnceWith({ hostId: target.control.hostId, agentSessionId: target.control.agentSessionId },
      { direction: 'incoming', limit: 25 })
    subscriptions.mockClear()
    mailboxPages.mockClear()
    const original = useAppStore.getState(), reads = read.mock.calls.length, queries = desktopQueries()
    const targetRenders = targetExpressions(), sourceRenders = sourceExpressions()
    expect(targetRenders).toBeGreaterThan(0)
    observe.mockClear()
    for (let revision = 1; revision <= 35; revision++) await act(async () => useAppStore.setState(state => ({
      sessions: state.sessions.map(session => session.id === source.id ? { ...session, latestOutputBytes: revision * 4096 } : session),
      timelines: { ...state.timelines, [source.id]: { agentSessionId: source.id, sourceHostId: source.hostId, revision, items: [] } }
    })))
    await settle()
    expect(useAppStore.getState().sessions).toHaveLength(2)
    expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.latestOutputBytes).toBe(35 * 4096)
    expect(useAppStore.getState().tabs).toBe(original.tabs)
    expect(useAppStore.getState().layouts).toBe(original.layouts)
    expect(read.mock.calls.length).toBe(reads)
    expect(desktopQueries()).toBe(queries)
    expect(sourceExpressions()).toBe(sourceRenders)
    expect(targetExpressions()).toBe(targetRenders)
    expect(observe).not.toHaveBeenCalled()
    expect(subscriptions).not.toHaveBeenCalled()
    expect(mailboxPages).not.toHaveBeenCalled()
    const inspected = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'cost-read-only-inspect', operation: 'inspect.client' })
    if (inspected.operation !== 'inspect.client') throw new Error('Wrong operation')
    expect(desktopWorkbenchObservationSchema.parse(inspected.observation).desktop.selection.space?.regionId).toBe('target-region')
    expect(read.mock.calls.length).toBe(reads + 1)
    expect(desktopQueries()).toBeGreaterThan(queries)
    expect(observe).not.toHaveBeenCalled()
    expect(subscriptions).not.toHaveBeenCalled()
    expect(mailboxPages).not.toHaveBeenCalled()
    // A deliberate Region change proves the parked source's focus expression is still observed.
    expect((await control({ kind: 'space', regionId: 'source-region' })).presentation.state).toBe('main-visible')
    expect(sourceExpressions()).toBeGreaterThan(sourceRenders)
  })
  it('selects a child-derived Space and preserves the actual external input while new target terminals mount', async () => {
    const healthySessions = useAppStore.getState().sessions
    // The original target View exists before navigation, but its terminal is not mounted
    // until Core facts arrive. This exercises the real first-mount focus owner rather
    // than relying on an already hydrated terminal's visibility change.
    await act(async () => useAppStore.setState({ sessions: [source] })); await settle()
    const before = useAppStore.getState(), launch = vi.spyOn(api.sessions, 'launchAgent'), stop = vi.spyOn(api.sessions, 'stop')
    const result = await control({ kind: 'space', regionId: 'target-region' })
    expect(result.navigation).toMatchObject({ state: 'applied', selection: { surface: 'space', space: {
      spaceId: space, zoneId: zone, workspaceId: 'target', tabId: 'target-tab', groupId: 'target-group', regionId: 'target-region' } } })
    expect(result.presentation).toMatchObject({ provenance: 'observed', state: 'main-visible' })
    expect(result.input).toMatchObject({ policy: 'preserve', outcome: 'preserved', before: { scope: 'main' }, after: { scope: 'main' } })
    expect(document.activeElement).toBe(outside); expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
    expect(useAppStore.getState().sessions).toBe(before.sessions); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
    await act(async () => useAppStore.setState({ sessions: healthySessions })); await settle()
    expect(container.querySelector('[data-workbench-region-id="target-region"] .xterm-helper-textarea')).not.toBeNull()
    expect(document.activeElement).toBe(outside)
    expect([outside.value, outside.selectionStart, outside.selectionEnd]).toEqual(['Keep user input', 2, 5])
    expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  })
  it('does not grant default input to a newly mounted target when the current DOM has no input owner', async () => {
    const healthySessions = useAppStore.getState().sessions
    await act(async () => useAppStore.setState({ sessions: [source] })); await settle()
    outside.blur()
    expect(document.activeElement).toBe(document.body)
    const result = await control({ kind: 'space', regionId: 'target-region' })
    expect(result.input.policy).toBe('preserve')
    expect(result.input.outcome).not.toBe('transferred')
    expect(document.activeElement).toBe(document.body)
    await act(async () => useAppStore.setState({ sessions: healthySessions })); await settle()
    expect(container.querySelector('[data-workbench-region-id="target-region"] .xterm-helper-textarea')).not.toBeNull()
    expect(document.activeElement).toBe(document.body)
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
  })
  it('opens an exact Goal and retains its independent selection on Goals reentry without PMO launch', async () => {
    const launch = vi.spyOn(api.sessions, 'launchAgent'), send = vi.spyOn(api.sessions, 'submitPrompt')
    expect(container.querySelector('[data-desktop-goals-view]')).toBeNull()
    const result = await control({ kind: 'goal', goalId: 'exact' })
    expect(result.navigation.selection).toMatchObject({ surface: 'goals', mainSurface: 'board', goalId: 'exact' })
    await confirmColdPresentation(result, '[data-goal-detail-id="exact"]')
    for (const surface of ['space', 'focus', 'survey'] as const) await control({ kind: 'surface', surface })
    const reentered = await control({ kind: 'surface', surface: 'goals' })
    expect(reentered.navigation.selection).toMatchObject({ surface: 'goals', goalId: 'exact' })
    expect(reentered.presentation.state).toBe('main-visible')
    expect(container.querySelector('[data-goal-detail-id="exact"]')).not.toBeNull()
    expect(useAppStore.getState().selectedDemandId).toBe('exact')
    expect(launch).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled(); expect(document.activeElement).toBe(outside)
  })
  it('keeps original Work and execution history when the actual Goal row selects a uniquely linked other Agent', async () => {
    await control({ kind: 'space', regionId: 'source-region' })
    await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, exact: goal('exact', [target.id]) } })))
    await control({ kind: 'surface', surface: 'goals' })
    const original = useAppStore.getState(), select = vi.spyOn(original, 'selectMainRegion')
    const row = [...container.querySelectorAll<HTMLButtonElement>('.goals-row')]
      .find(button => button.querySelector('strong')?.textContent === 'exact')
    expect(row).toBeDefined()
    await act(async () => row!.click())
    expect(container.querySelector('[data-goal-detail-id="exact"]')).not.toBeNull()
    const after = useAppStore.getState()
    expect(after.selectedDemandId).toBe('exact')
    expect(after.workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
    expect(after.activeWorkspaceId).toBe(original.activeWorkspaceId)
    expect(after.agentFocus).toBe(original.agentFocus)
    expect(after.agentComposerDrafts).toBe(original.agentComposerDrafts)
    expect(select).not.toHaveBeenCalled()
  })
  it('executes public Goal focus through typed RPC and compiled CLI into the original App without selecting its linked Agent', async () => {
    await control({ kind: 'space', regionId: 'source-region' })
    await act(async () => useAppStore.setState(state => ({ demands: { ...state.demands, exact: goal('exact', [target.id]) } })))
    const original = useAppStore.getState(), select = vi.spyOn(original, 'selectMainRegion')
    const controls = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'stop')]
    const directory = await mkdtemp(join(tmpdir(), 'goal-focus-consumer-'))
    const cli = join(directory, 'amux.mjs')
    const require = createRequire(import.meta.url), core = dirname(require.resolve('../../../packages/core/package.json'))
    await symlink(join(core, 'node_modules'), join(directory, 'node_modules'), 'dir')
    await require(join(core, 'node_modules/esbuild')).build({ entryPoints: [join(core, 'src/agentmux.ts')],
      outfile: cli, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' })
    const requests: string[] = []
    const server = new AgentMuxControlServer({ socketPath: join(directory, 'control.sock'), coreClients: () => [], async execute(request) {
      requests.push(request.operation)
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(request); await Promise.resolve() })
      return await pending
    } })
    await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const receipt = await client.call('goal.focus', { goalId: 'exact' })
      expect(receipt.navigation.selection).toMatchObject({ surface: 'goals', goalId: 'exact' })
      expect(receipt.presentation.state).toBe('main-visible')
      expect(container.querySelector('[data-goal-detail-id="exact"]')).not.toBeNull()
      await act(async () => useAppStore.getState().setSelectedDemand('first'))
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [cli, 'goal', 'focus', '--goal', 'exact'], { env: objectCliEnvironment(directory), stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = '', stderr = ''
        const timer = setTimeout(() => { child.kill(); reject(new Error('Original CLI request exceeded its bounded deadline.')) }, 10_000)
        child.stdout.on('data', value => { stdout += value }); child.stderr.on('data', value => { stderr += value })
        child.on('error', error => { clearTimeout(timer); reject(error) })
        child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
      })
      const output = JSON.parse(result.stdout)
      expect(result.stderr).toBe('')
      expect(output).toMatchObject({ ok: true, operation: 'goal.focus', result: { navigation: { selection: { surface: 'goals', goalId: 'exact' } } } })
      expect(result.code).toBe(output.result.partial ? 1 : 0)
      expect(useAppStore.getState().selectedDemandId).toBe('exact')
      expect(container.querySelector('[data-goal-detail-id="exact"]')).not.toBeNull()
      const absent = await client.call('goal.focus', { goalId: 'unavailable-goal' })
      expect(absent).toMatchObject({ partial: true, navigation: { state: 'rejected', selection: { goalId: 'exact' } }, issues: expect.arrayContaining([expect.objectContaining({ code: 'GOAL_UNKNOWN' })]) })
      const after = useAppStore.getState()
      expect(after.workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
      expect(after.activeWorkspaceId).toBe(original.activeWorkspaceId)
      expect(after.agentFocus).toBe(original.agentFocus)
      expect(after.agentComposerDrafts).toBe(original.agentComposerDrafts)
      expect(document.activeElement).toBe(outside)
      expect([outside.selectionStart, outside.selectionEnd]).toEqual([2, 5])
      expect(requests).toEqual(['focus', 'focus', 'focus'])
      expect(select).not.toHaveBeenCalled()
      for (const operation of controls) expect(operation).not.toHaveBeenCalled()
    } finally { await client.dispose(); await server.stop(); await rm(directory, { recursive: true }) }
  }, 30_000)
  it('rejects a late Goal navigation after the user has selected a later surface', async () => {
    const address = formatGoalAddress('exact', 'original-runtime', 'original-goal-store')
    const ownerResult: Extract<AgentMuxControlResult, { operation: 'demand.show' }> = { operation: 'demand.show', demand: { ...goal('exact'), address, assigneeSessionIds: [],
      supervisorSessionId: null, participations: [], activities: [], decisions: [], tags: [], executorId: null,
      plannedStartAt: null, targetAt: null, parentDemandId: null }, goalContinuations: [] }
    const read = vi.spyOn(api.goals, 'execute')
    const survey = container.querySelector<HTMLButtonElement>('footer [aria-label="Survey: browse and explore"]')!
    const space = container.querySelector<HTMLButtonElement>('footer [aria-label="Space: show terminal and file workbench"]')!
    for (const returnToSpace of [false, true]) {
      await control({ kind: 'space', regionId: 'source-region' })
      let release!: (result: typeof ownerResult) => void
      const ownerRead = new Promise<typeof ownerResult>(resolve => { release = resolve })
      read.mockClear().mockImplementationOnce(() => ownerRead)
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => {
        pending = useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'focus',
          target: { kind: 'goal', goalId: 'exact', runtimeId: address.runtimeId, namespace: address.namespace }, inputPolicy: 'preserve' })
      })
      try {
        expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: 'demand.show', demandId: 'exact' }))
        expect(useAppStore.getState()).toMatchObject({ mainSurface: 'workbench', selectedDemandId: 'first' })
        await act(async () => survey.click())
        expect(useAppStore.getState().mainSurface).toBe('survey')
        if (returnToSpace) await act(async () => space.click())
        const selectedInput = await vi.waitFor(() => {
          const node = container.querySelector<HTMLElement>(returnToSpace ? '[data-workbench-region-id="source-region"] .xterm-helper-textarea'
            : '[data-knowledge-surface="survey"] [aria-label="Search or enter a web address"]')
          expect(node).not.toBeNull()
          expect(node!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
          return node!
        })
        await act(async () => selectedInput.focus())
        const original = useAppStore.getState()
        expect(original.mainSurface).toBe(returnToSpace ? 'workbench' : 'survey')
        expect(document.activeElement).toBe(selectedInput)
        release(ownerResult)
        const result = await pending
        expect(result).toMatchObject({ operation: 'focus', partial: true,
          navigation: { state: 'rejected', selection: { surface: returnToSpace ? 'space' : 'survey', goalId: 'first' } },
          issues: expect.arrayContaining([expect.objectContaining({ code: 'NAVIGATION_CHANGED' })]) })
        expect(useAppStore.getState().agentFocus).toBe(original.agentFocus)
        expect(useAppStore.getState().selectedDemandId).toBe('first')
        expect(useAppStore.getState().workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
        expect(document.activeElement).toBe(selectedInput)
      } finally { release(ownerResult); await pending }
    }
  })
  it('transfers input only through the exact mounted Terminal owner and cancels an old intent on later explicit navigation', async () => {
    const result = await control({ kind: 'space', tabId: 'target-tab' }, 'target')
    expect(result.input).toMatchObject({ outcome: 'transferred', after: { ownerKind: 'terminal', tabId: 'target-tab', regionId: 'target-region', sessionId: target.id } })
    expect(document.activeElement?.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id')).toBe('target-region')
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
    await act(async () => useAppStore.getState().focusRegion('target', 'target-tab', 'target-region', 'keyboard'))
    await act(async () => useAppStore.getState().setMainSurface('survey'))
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
    await settle(); expect(useAppStore.getState().mainSurface).toBe('survey')
  })
  it('does not replay a pending exact input handoff after later user navigation and delayed Session facts', async () => {
    await act(async () => useAppStore.setState({ sessions: [source] }))
    let pending!: Promise<unknown>
    await act(async () => {
      pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'late-native',
        operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }))
      await Promise.resolve()
    })
    expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region')
    await act(async () => useAppStore.getState().setMainSurface('survey'))
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
    await act(async () => useAppStore.setState({ sessions: [source, target] }))
    const result = await pending as AgentMuxDesktopFocusResult
    expect(result.navigation.state).toBe('unconfirmed'); expect(result.input.outcome).not.toBe('transferred')
    expect(useAppStore.getState().mainSurface).toBe('survey'); expect(useAppStore.getState().regionCaretFocus).toBeNull()
    await settle()
    expect(document.activeElement?.closest('[data-workbench-region-id]')).toBeNull()
  })
  it('hands a pending exact input request to the original Terminal when its Session facts permit the first mount', async () => {
    await confirmInitialPlacement()
    const healthySessions = useAppStore.getState().sessions
    const launch = vi.spyOn(api.sessions, 'launchAgent'), stop = vi.spyOn(api.sessions, 'stop')
    await act(async () => useAppStore.setState({ sessions: [source] })); await settle()
    expect(container.querySelector('[data-workbench-region-id="target-region"] .xterm-helper-textarea')).toBeNull()
    outside.focus()
    const beforeTabs = useAppStore.getState().tabs
    let pending!: Promise<unknown>
    await act(async () => {
      pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'first-mount-target',
        operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }))
      await Promise.resolve()
    })
    expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region')
    expect(document.activeElement).toBe(outside)
    await act(async () => useAppStore.setState({ sessions: healthySessions })); await settle()
    const targetInput = container.querySelector('[data-workbench-region-id="target-region"] .xterm-helper-textarea')
    expect(targetInput).not.toBeNull()
    const result = await pending as AgentMuxDesktopFocusResult
    expect(result.navigation.state).toBe('applied')
    expect(result.input).toMatchObject({ policy: 'target', outcome: 'transferred',
      after: { ownerKind: 'terminal', regionId: 'target-region', sessionId: target.id, connected: true, visible: true, inert: false } })
    expect(document.activeElement).toBe(targetInput)
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
    expect(useAppStore.getState().tabs).toEqual(beforeTabs)
    expect(useAppStore.getState().sessions).toBe(healthySessions)
    expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  })
  it('selects a zero-Tab Zone without automatic prewarm, detection or a new Session/Tab', async () => {
    await confirmInitialPlacement()
    const warm = vi.spyOn(useAppStore.getState(), 'prewarmTerminal'), terminal = vi.spyOn(api.sessions, 'launchTerminal')
    const detect = vi.spyOn(api.executors, 'detect')
    const before = useAppStore.getState().tabs
    const emptySpace = directoryIdentity('local', _hygiene_fixturePath("empty"))
    const result = await control({ kind: 'space', zoneId: workspaceZoneId(emptySpace, 'empty') })
    expect(result.navigation.selection.space).toMatchObject({ spaceId: emptySpace, workspaceId: 'empty', tabId: null, regionId: null })
    expect(useAppStore.getState().tabs).toBe(before)
    expect(result.presentation.state).toBe('main-visible'); expect(document.activeElement).toBe(outside)
    expect(warm).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled(); expect(detect).not.toHaveBeenCalled()
    expect(container.querySelectorAll('[data-workspace-id="empty"][data-visible="true"]')).toHaveLength(1)
    // The durable exact choice is restored without transient input intent. Visibility still
    // does not authorize prewarm; ordinary process restart is separately covered by Native.
    await act(async () => useAppStore.setState({ workbenchNavigationInputPolicy: null })); await settle()
    expect(warm).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled()
  })
  it('lets the actual human new-tab action authorize its normal launcher after display-only Control navigation', async () => {
    await control({ kind: 'space', regionId: 'target-region' })
    const prewarm = vi.spyOn(useAppStore.getState(), 'prewarmTerminal')
    await act(async () => useAppStore.getState().openLauncher({ workspaceId: 'target', tabGroupId: 'target-group', reveal: true })); await settle()
    expect(useAppStore.getState().workbenchNavigationInputPolicy).toBeNull()
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: space, zoneId: zone, workspaceId: 'target', groupId: 'target-group' })
    const { layouts, tabs } = useAppStore.getState()
    const group = layouts.target!.groups[0]!
    expect(group.tabOrder).toHaveLength(2)
    const launcher = tabs[group.activeTabId!]!
    const regionId = launcher.layout.activeRegionId
    expect(launcher.regions[regionId]).toMatchObject({ kind: 'launcher', workspaceId: 'target' })
    expect(prewarm).toHaveBeenCalledWith('target', `region:${regionId}`, _hygiene_fixturePath("target"))
    expect(container.querySelector('.launch-surface')).not.toBeNull()
  })
  it('returns typed multi-Zone candidates and rejects mismatched parents without changing the durable workface', async () => {
    const sourceSpace = directoryIdentity('local', _hygiene_fixturePath("source"))
    // Start from the same durable addresses the background spatial writer publishes.
    useAppStore.setState({ tabs: {
      [sourceTab.id]: { ...sourceTab, space: { spaceId: sourceSpace, zoneId: workspaceZoneId(sourceSpace, 'source') } },
      [targetTab.id]: { ...targetTab, space: { spaceId: space, zoneId: zone } }
    }, config: { ...config, workspaces: [...config.workspaces,
      { id: 'worktree', name: 'Worktree', hostId: 'local', path: _hygiene_fixturePath("target-worktree"), repoPath: _hygiene_fixturePath("target"), kind: 'worktree', branch: 'task' }] } })
    const before = useAppStore.getState()
    const ambiguous = await control({ kind: 'space', spaceId: space })
    expect(ambiguous.navigation.state).toBe('rejected')
    expect(ambiguous.issues.find(issue => issue.code === 'SPACE_ZONE_REQUIRED')?.candidates).toEqual([
      { zoneId: zone }, { zoneId: workspaceZoneId(space, 'worktree') } ])
    const mismatch = await control({ kind: 'space', spaceId: directoryIdentity('local', _hygiene_fixturePath("source")), regionId: 'target-region' })
    expect(mismatch.navigation.state).toBe('rejected')
    expect(useAppStore.getState().tabs).toStrictEqual(before.tabs); expect(useAppStore.getState().layouts).toStrictEqual(before.layouts)
    expect(useAppStore.getState().activeWorkspaceId).toBe(before.activeWorkspaceId)
  })
  it('reads actual App overlay/input facts through strict inspect without changing state or invoking input/lifecycle', async () => {
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Settings"]')
    expect(button).toBeTruthy()
    await act(async () => button!.click()); await settle()
    const field = document.querySelector<HTMLInputElement>('[aria-label="Search settings"]')
    expect(field).toBeTruthy(); field!.focus(); const beforeElement = document.activeElement
    const result = await control({ kind: 'goal', goalId: 'exact' })
    expect(result.presentation).toMatchObject({ state: 'covered', blockers: ['settings'] }); expect(result.partial).toBe(true)
    expect(document.activeElement).toBe(beforeElement)
    const before = useAppStore.getState(), change = vi.fn(), release = useAppStore.subscribe(change)
    const snapshot = vi.spyOn(api.sessions, 'snapshot'), write = vi.spyOn(api.sessions, 'write'), launch = vi.spyOn(api.sessions, 'launchAgent'), resize = vi.spyOn(api.sessions, 'resize')
    const inspect = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'inspect-only', operation: 'inspect.client' })
    if (inspect.operation !== 'inspect.client') throw new Error('Wrong operation')
    const observed = desktopWorkbenchObservationSchema.parse(inspect.observation)
    expect(observed.desktop.presentation.state).toBe('covered'); expect(observed.desktop.overlays.settings).toBe(true)
    expect(JSON.stringify(observed)).not.toContain('Unsent original draft')
    expect(useAppStore.getState()).toBe(before); expect(change).not.toHaveBeenCalled(); expect(document.activeElement).toBe(beforeElement)
    expect(snapshot).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled(); expect(resize).not.toHaveBeenCalled(); release()
  })
  it('reads current selection/input after a delayed read-only directory lookup while the user navigates', async () => {
    const focused = await control({ kind: 'space', regionId: 'source-region' }, 'target')
    expect(focused.input.outcome).toBe('transferred')
    let release!: (topics: []) => void
    const topics = new Promise<[]>(resolve => { release = resolve })
    const readTopics = vi.spyOn(api.scratch, 'listTopics').mockImplementationOnce(() => topics).mockResolvedValue([])
    let directoryRead!: Promise<void>
    await act(async () => {
      useAppStore.setState({ config: { ...config, workspaces: [...config.workspaces,
        { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] } })
      directoryRead = useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID)
    })
    const inspect = async () => {
      const current = useAppStore.getState(), input = document.activeElement
      expect(current.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]).toMatchObject({ reading: true, topics: null })
      const result = await current.executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'inspect.client' })
      if (result.operation !== 'inspect.client') throw new Error('Wrong observation operation')
      expect(document.activeElement).toBe(input)
      expect(useAppStore.getState()).toBe(current)
      expect(readTopics).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID)
      return desktopWorkbenchObservationSchema.parse(result.observation)
    }
    try {
      const before = await inspect()
      expect(before).toMatchObject({ mainSurface: 'workbench', desktop: { selection: { surface: 'space', space: { regionId: 'source-region' } },
        presentation: { state: 'main-visible' }, input: { scope: 'main', ownerKind: 'terminal', sessionId: source.id, regionId: 'source-region' } } })
      const survey = container.querySelector<HTMLButtonElement>('footer [aria-label="Survey: browse and explore"]')!
      await act(async () => survey.click())
      const surveyInput = await vi.waitFor(() => {
        const input = container.querySelector<HTMLInputElement>('[data-knowledge-surface="survey"] [aria-label="Search or enter a web address"]')
        expect(input).not.toBeNull()
        return input!
      })
      await act(async () => surveyInput.focus())
      expect(document.activeElement).toBe(surveyInput)
      const observed = await inspect()
      expect(observed).toMatchObject({ mainSurface: 'survey', desktop: { selection: { surface: 'survey', space: before.desktop.selection.space },
        presentation: { state: 'main-visible' }, input: { scope: 'main', ownerKind: 'other', sessionId: null, regionId: null,
          connected: true, visible: true, inert: false } } })
    } finally {
      await act(async () => { release([]); await directoryRead })
    }
  })
  async function remountApp() {
    await act(async () => root.unmount())
    expect(readPmoTeamsTopicFloatingState()).toBeNull()
    root = createRoot(container)
    await act(async () => root.render(createElement(App))); await settle()
  }
  const floatingPage = () => document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating] [data-mote-section]')?.dataset.moteSection
  it('restores a pinned exact member without replaying its entry, and forgets it on explicit Main entry', async () => {
    vi.spyOn(api.moteDialogue, 'read').mockRejectedValue(new Error('Private role observation unavailable'))
    const { tab, mote } = await arrangePrimaryInputMote(true)
    const reference = readPmoTeamsTopicFloatingState()!.reference!
    expect(reference).toMatchObject({ tabId: tab.id, regionId: 'primary-input-region' })
    expect(readPmoTeamsTopicFloatingState()!.conversationEntry).toEqual(expect.any(Number))
    const saved = () => JSON.parse(desktopUserFragments.read('moteFloating')!)
    expect(saved()).toMatchObject({ open: true, reference, conversationIntent: 'member' })
    expect(saved()).not.toHaveProperty('conversationEntry')
    const writes = vi.spyOn(desktopUserFragments, 'write')
    await remountApp()
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, preview: false, reference, conversationIntent: 'member' })
    expect(readPmoTeamsTopicFloatingState()!.conversationEntry).toBeUndefined()
    const input = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating] [data-workbench-region-id="primary-input-region"] [role="textbox"]')!
    expect(input.textContent).toBe('Primary unsent draft')
    expect(input.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
    expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
    expect(writes.mock.calls.filter(([name]) => name === 'moteFloating')).toHaveLength(0)
    const discussion = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating] [data-surface-mode="discussion"]')!
    await act(async () => discussion.click())
    expect(saved().reference).toEqual(reference)
    expect(saved()).not.toHaveProperty('conversationIntent')
    expect(writes.mock.calls.filter(([name]) => name === 'moteFloating')).toHaveLength(1)
    await remountApp()
    expect(readPmoTeamsTopicFloatingState()?.conversationIntent).toBeUndefined()
    expect(floatingPage()).toBe('discussion')
    expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
  })
  it('keeps the pinned member below a group, then previews the default dialogue after closing', async () => {
    const { mote } = await arrangePrimaryInputMote(true)
    const reference = readPmoTeamsTopicFloatingState()!.reference!
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'resume'),
      vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'submitPrompt')]
    await act(async () => requestMoteGroupFloatingOpen('private-group', PMO_TEAMS_TOPIC_ID))
    await remountApp()
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, groupSelection: { groupId: 'private-group' },
      conversationIntent: 'member', reference })
    await act(async () => updateMoteFloatingPreference(() => ({ groupSelection: undefined }))); await settle()
    expect(floatingPage()).toBe('threads')
    expect(readPmoTeamsTopicFloatingState()!.conversationEntry).toBeUndefined()
    await act(async () => requestPmoTeamsTopicFloatingClose()); await settle()
    const closed = desktopUserFragments.read('moteFloating')
    await act(async () => requestPmoTeamsTopicFloatingPreview()); await settle()
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ preview: true, open: false })
    expect(floatingPage()).toBe('discussion')
    expect(desktopUserFragments.read('moteFloating')).toBe(closed)
    await act(async () => pinPmoTeamsTopicFloating()); await settle()
    expect(floatingPage()).toBe('discussion')
    expect(JSON.parse(desktopUserFragments.read('moteFloating')!)).not.toHaveProperty('conversationIntent')
    expect(readPmoTeamsTopicFloatingState()!.conversationEntry).toBeUndefined()
    expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
    for (const operation of lifecycle) expect(operation).not.toHaveBeenCalled()
  })
  it.each(['unavailable', 'transferred'] as const)('keeps the existing Mote composer after the original mode switch while a different target is pending and %s', async outcome => {
    const { mote, tab, floating, input: firstInput } = await arrangePrimaryInputMote()
    await act(async () => firstInput.focus())
    await control({ kind: 'space', regionId: 'primary-input-region' })
    await act(async () => useAppStore.getState().setViewMode(mote.id, 'terminal')); await settle()
    await control({ kind: 'space', regionId: 'primary-input-region' }, 'target')
    await act(async () => useAppStore.getState().setViewMode(mote.id, 'activity')); await settle()
    await showSecondActivityPresentation(tab.id)
    const input = floating.querySelector<HTMLElement>('[data-workbench-region-id="primary-input-region"] [role="textbox"]')!
    expect(input.textContent).toBe('Primary unsent draft')
    // Commit the floating slot’s focusin selection before the next control request.
    await act(async () => input.focus())
    expect(input.closest('[data-workbench-primary-tab-id]')).toBeNull()
    const primary = document.querySelector<HTMLElement>('[data-workbench-primary-tab-id="primary-input-tab"]')!
    const secondary = input.closest<HTMLElement>('.retained-workbench-view')!
    expect(primary.dataset.workbenchPrimaryTabId).toBe(tab.id)
    expect(floating.contains(primary)).toBe(false); expect(floating.contains(secondary)).toBe(true)
    const parent = secondary.parentElement, occurrence = primary.dataset.workbenchPrimaryReference
    const primaryParent = primary.parentElement
    expect(parent?.id).toBeTruthy(); expect(occurrence).toBeTruthy()
    expect(secondary.dataset.workbenchViewReference).toBe(workbenchRegionProjectionSlotId('view', {
      displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'primary-input-group', tabId: tab.id, regionId: 'primary-input-region' }))
    const selection = document.getSelection()!, range = document.createRange()
    range.setStart(input.firstChild!.firstChild!, 3); range.collapse(true); selection.removeAllRanges(); selection.addRange(range)
    const caret = { node: selection.anchorNode, offset: selection.anchorOffset }
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '组' }))
    const targetInput = document.querySelector<HTMLTextAreaElement>('[data-workbench-region-id="target-region"] .xterm-helper-textarea')!
    const targetRegion = targetInput.closest<HTMLElement>('[data-workbench-region-id]')!
    expect(targetInput).toBeTruthy(); expect(targetRegion.dataset.workbenchRegionId).toBe('target-region')
    const wasInert = targetRegion.hasAttribute('inert'); targetRegion.setAttribute('inert', '')
    const events: string[] = []
    const onFocus = (event: Event) => { if (event.target === input) events.push(event.type) }
    document.addEventListener('focusin', onFocus); document.addEventListener('focusout', onFocus)
    const focus = vi.spyOn(input, 'focus'), blur = vi.spyOn(input, 'blur')
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'submitPrompt')]
    let pending: Promise<AgentMuxControlResult> | undefined
    const originalInputIsKept = () => {
      expect(document.activeElement).toBe(input); expect(secondary.parentElement).toBe(parent)
      expect(primary.parentElement).toBe(primaryParent)
      expect(primary.dataset.workbenchPrimaryReference).toBe(occurrence); expect(floating.contains(secondary)).toBe(true)
      expect(selection.anchorNode).toBe(caret.node); expect(selection.anchorOffset).toBe(caret.offset)
      expect(input.textContent).toBe('Primary unsent draft'); expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
      expect(events).toEqual([]); expect(focus).not.toHaveBeenCalled(); expect(blur).not.toHaveBeenCalled()
    }
    try {
      await act(async () => {
        pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
          requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }))
        await Promise.resolve()
      })
      await settle()
      expect(useAppStore.getState().workbenchNavigationInputPolicy).toBe('target')
      expect(useAppStore.getState().workbenchSpaceSelection?.regionId).toBe('target-region')
      expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region')
      originalInputIsKept()
      if (outcome === 'transferred') { targetRegion.removeAttribute('inert'); await settle() }
      let result!: AgentMuxControlResult
      await act(async () => { result = await pending! })
      await settle()
      expect(useAppStore.getState().regionCaretFocus).toBeNull()
      if (result.operation !== 'focus') throw new Error('Wrong exact input operation')
      expect(result.input.outcome).toBe(outcome)
      if (outcome === 'unavailable') {
        expect(result.partial).toBe(true); originalInputIsKept()
        // Clearing a failed nonce leaves the explicit typed selection intact.
        // Later original facts must not move the healthy input host either.
        await act(async () => useAppStore.setState({ sessions: [...useAppStore.getState().sessions] })); await settle()
        originalInputIsKept()
        const preserved = await control({ kind: 'goal', goalId: 'exact' })
        expect(preserved.input).toMatchObject({ policy: 'preserve', outcome: 'preserved', after: { sessionId: mote.id, regionId: 'primary-input-region' } })
        originalInputIsKept()
      } else {
        expect(document.activeElement).toBe(targetInput)
        expect(result.input.after).toMatchObject({ ownerKind: 'terminal', tabId: 'target-tab', regionId: 'target-region', sessionId: target.id })
        expect(events).toEqual(['focusout']); expect(focus).not.toHaveBeenCalled()
        expect(input.textContent).toBe('Primary unsent draft'); expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
      }
      for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
    } finally {
      if (pending) await act(async () => { await pending })
      if (!wasInert) targetRegion.removeAttribute('inert')
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组' }))
      document.removeEventListener('focusin', onFocus); document.removeEventListener('focusout', onFocus)
    }
  })
  it('retains the exact primary Activity input host while Space receives a secondary presentation, without compensating focus', async () => {
    const { mote, tab, floating, input } = await arrangePrimaryInputMote()
    // Exercise the physical owner directly. The public receipt parser and the
    // projection reader have separate owning coverage and the original Native gate.
    const physicalControl = async (inputPolicy: 'preserve' | 'target' = 'preserve') => {
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
        requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'primary-input-region' }, inputPolicy })); await Promise.resolve() })
      const result = await pending; await settle()
      if (result.operation !== 'focus') throw new Error('Unexpected physical owner operation')
      return result
    }
    expect(input).not.toBeNull(); expect(input.textContent).toBe('Primary unsent draft')
    input.focus()
    const primary = input.closest<HTMLElement>('[data-workbench-primary-tab-id]')!
    expect(primary?.dataset.workbenchPrimaryTabId).toBe(tab.id)
    const parent = primary.parentElement, occurrence = primary.dataset.workbenchPrimaryReference
    const selection = document.getSelection()!, range = document.createRange()
    range.setStart(input.firstChild!.firstChild!, 3); range.collapse(true); selection.removeAllRanges(); selection.addRange(range)
    const caret = { node: selection.anchorNode, offset: selection.anchorOffset }
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '组' }))
    const events: string[] = []
    const onFocus = (event: Event) => { if (event.target === input) events.push(event.type) }
    document.addEventListener('focusin', onFocus); document.addEventListener('focusout', onFocus)
    const focus = vi.spyOn(input, 'focus'), blur = vi.spyOn(input, 'blur')
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'submitPrompt')]
    try {
      const result = await physicalControl()
      expect(result.input, JSON.stringify(result.input)).toMatchObject({ policy: 'preserve', outcome: 'preserved', after: { scope: 'floating', ownerKind: 'composer', sessionId: mote.id } })
      expect(document.activeElement).toBe(input); expect(primary.parentElement).toBe(parent)
      expect(primary.dataset.workbenchPrimaryReference).toBe(occurrence)
      expect(floating.contains(primary)).toBe(true)
      expect(selection.anchorNode).toBe(caret.node); expect(selection.anchorOffset).toBe(caret.offset)
      expect(events).toEqual([]); expect(focus).not.toHaveBeenCalled(); expect(blur).not.toHaveBeenCalled()
      expect(input.textContent).toBe('Primary unsent draft')
      const homeInput = [...document.querySelectorAll<HTMLElement>('[data-workbench-region-id="primary-input-region"] [role="textbox"]')]
        .find(editor => !floating.contains(editor))!
      expect(homeInput).toBeTruthy(); expect(homeInput.textContent).toBe('Primary unsent draft')
      expect(homeInput.closest('[data-agent-surface-mode="activity"]')).toBeTruthy()
      expect(homeInput.closest('[data-workbench-primary-tab-id]')).toBeNull()
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组' }))
      // Explicit input reaches the exact Space occurrence while both original
      // content presentations retain their hosts and drafts.
      focus.mockRestore(); blur.mockRestore()
      await act(async () => outside.focus())
      expect(document.activeElement).toBe(outside)
      const transferred = await physicalControl('target')
      expect(transferred.input).toMatchObject({ policy: 'target', outcome: 'transferred',
        after: { scope: 'main', ownerKind: 'composer', tabId: tab.id, regionId: 'primary-input-region', sessionId: mote.id } })
      expect(transferred.presentation.state).toBe('main-visible'); expect(transferred.partial).toBe(false)
      expect(document.activeElement).toBe(input); expect(input.isConnected).toBe(true)
      expect(floating.contains(primary)).toBe(false)
      expect([...document.querySelectorAll<HTMLElement>('[data-workbench-primary-tab-id]')]
        .filter(node => node.dataset.workbenchPrimaryTabId === tab.id)).toEqual([primary])
      const spaceParent = primary.parentElement
      const currentSelection = document.getSelection()!, currentRange = document.createRange()
      currentRange.setStart(input.firstChild!.firstChild!, 4); currentRange.collapse(true)
      currentSelection.removeAllRanges(); currentSelection.addRange(currentRange)
      const currentCaret = { node: currentSelection.anchorNode, offset: currentSelection.anchorOffset }
      const currentFocus = vi.spyOn(input, 'focus'), currentBlur = vi.spyOn(input, 'blur')
      const preserved = await physicalControl()
      expect(preserved.input).toMatchObject({ policy: 'preserve', outcome: 'preserved',
        after: { scope: 'main', tabId: tab.id, regionId: 'primary-input-region', sessionId: mote.id } })
      expect(document.activeElement).toBe(input); expect(primary.parentElement).toBe(spaceParent)
      expect(currentSelection.anchorNode).toBe(currentCaret.node); expect(currentSelection.anchorOffset).toBe(currentCaret.offset)
      expect(input.textContent).toBe('Primary unsent draft')
      expect(currentFocus).not.toHaveBeenCalled(); expect(currentBlur).not.toHaveBeenCalled()
      // Closing Mote keeps the exact primary already handed to Space.
      const close = floating.querySelector<HTMLButtonElement>('[aria-label="Close Mote"]')!
      await act(async () => close.click()); await settle()
      expect(primary.isConnected).toBe(true); expect(primary.parentElement).toBe(spaceParent)
      expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
      for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('focusin', onFocus); document.removeEventListener('focusout', onFocus)
    }
  })
  it('transfers an explicit Activity input request from another editor to the exact original Region', async () => {
    await act(async () => useAppStore.getState().setViewMode(target.id, 'activity')); await settle()
    const selector = '[data-workbench-region-id="target-region"] .composer__editor [role="textbox"]'
    const priorInput = document.querySelector<HTMLElement>(selector)
    expect(document.activeElement).toBe(outside)
    const receipt = await control({ kind: 'space', regionId: 'target-region' }, 'target')
    const after = document.querySelector<HTMLElement>(selector)
    expect(after).toBeTruthy()
    if (priorInput) expect(after).toBe(priorInput)
    expect(document.activeElement).toBe(after)
    expect(receipt).toMatchObject({ partial: false, presentation: { state: 'main-visible' }, input: {
      outcome: 'transferred', after: { scope: 'main', ownerKind: 'composer', tabId: targetTab.id, regionId: 'target-region', sessionId: target.id }
    } })
  })
  it('lets a later native input cancel the original Activity handoff before its editor becomes editable', async () => {
    const selector = '[data-workbench-region-id="target-region"] .composer__editor [contenteditable="true"]'
    await act(async () => {
      useAppStore.getState().setViewMode(target.id, 'activity')
      useAppStore.setState({ sessions: [source], agentComposerDrafts: { [target.id]: 'Exact retained draft' } })
    })
    const later = document.createElement('textarea')
    later.value = 'Later input'
    document.body.append(later)
    let pending: Promise<AgentMuxControlResult> | undefined
    try {
      await act(async () => {
        pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
          requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }))
        await Promise.resolve()
      })
      await vi.waitFor(() => expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region'))
      expect(document.querySelector(selector)).toBeNull()
      await act(async () => later.focus())
      expect(useAppStore.getState().regionCaretFocus).toBeNull()
      await act(async () => useAppStore.setState({ sessions: [source, target] }))
      const editor = await vi.waitFor(() => {
        const input = document.querySelector<HTMLElement>(selector)
        expect(input).toBeTruthy()
        return input!
      })
      const result = await pending
      expect(result).toMatchObject({ operation: 'focus', input: { policy: 'target', outcome: 'unavailable' }, partial: true })
      expect(document.activeElement).toBe(later)
      expect(later.value).toBe('Later input')
      expect(editor.textContent).toBe('Exact retained draft')
      expect(useAppStore.getState().tabs[targetTab.id]?.regions['target-region']).toEqual(targetTab.regions['target-region'])
    } finally {
      if (pending) await act(async () => { await pending })
      later.remove()
    }
  })
  it('does not retry a pending Activity input for mutations inside an unrelated terminal', async () => {
    await act(async () => useAppStore.getState().setViewMode(target.id, 'activity')); await settle()
    await control({ kind: 'space', regionId: 'target-region' })
    const editor = document.querySelector<HTMLElement>('[data-workbench-region-id="target-region"] .composer__editor [role="textbox"]')!
    const heldRegion = editor.closest<HTMLElement>('[data-workbench-region-id]')!
    const sourceTerminal = document.querySelector<HTMLElement>('[data-workbench-region-id="source-region"] .xterm')!
    expect(sourceTerminal).toBeTruthy()
    const noise = document.createElement('div')
    await act(async () => { sourceTerminal.append(noise); heldRegion.setAttribute('inert', '') })
    const visibility = vi.spyOn(editor, 'closest')
    let pending: Promise<AgentMuxControlResult> | undefined
    try {
      await act(async () => {
        pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
          requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }))
        await Promise.resolve()
      })
      await vi.waitFor(() => expect(visibility.mock.calls.some(([selector]) => selector.includes('[inert]'))).toBe(true))
      const nonce = useAppStore.getState().regionCaretFocus
      expect(nonce?.regionId).toBe('target-region')
      for (const count of [1, 64]) {
        visibility.mockClear()
        await act(async () => {
          for (let i = 0; i < count; i++) noise.append(document.createElement('span'))
          await Promise.resolve()
        })
        expect(visibility.mock.calls.filter(([selector]) => selector.includes('[inert]'))).toHaveLength(0)
        expect(useAppStore.getState().regionCaretFocus).toBe(nonce)
      }
      await act(async () => { heldRegion.removeAttribute('inert') })
      const result = await pending
      expect(result).toMatchObject({ operation: 'focus', input: {
        outcome: 'transferred', after: { ownerKind: 'composer', regionId: 'target-region', sessionId: target.id }
      } })
      expect(document.activeElement).toBe(editor)
    } finally {
      heldRegion.removeAttribute('inert')
      noise.remove()
      if (pending) await act(async () => { await pending })
    }
  })
  it('waits for the exact primary Activity editor while the floating copy of the same Region can accept input', async () => {
    const { tab, mote, floating } = await arrangePrimaryInputMote()
    await control({ kind: 'space', regionId: 'primary-input-region' }, 'target')
    const selector = '[data-workbench-region-id="primary-input-region"] .composer__editor [role="textbox"]'
    const primary = document.querySelector<HTMLElement>('[data-workbench-primary-tab-id="primary-input-tab"] ' + selector)!
    const secondary = floating.querySelector<HTMLElement>(selector)!
    expect(primary).toBeTruthy(); expect(secondary).toBeTruthy(); expect(secondary).not.toBe(primary)
    await act(async () => outside.focus())
    const region = primary.closest<HTMLElement>('[data-workbench-region-id]')!
    region.setAttribute('inert', '')
    const wrongFocus = vi.fn()
    secondary.addEventListener('focus', wrongFocus)
    let pending: Promise<AgentMuxControlResult> | undefined
    try {
      await act(async () => {
        pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
          requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'primary-input-region' }, inputPolicy: 'target' }))
        await Promise.resolve()
      })
      await settle()
      expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('primary-input-region')
      expect(document.activeElement).toBe(outside)
      expect(wrongFocus).not.toHaveBeenCalled()
      await act(async () => region.removeAttribute('inert'))
      const result = await pending
      expect(result).toMatchObject({ operation: 'focus', input: { outcome: 'transferred', after: {
        ownerKind: 'composer', scope: 'main', tabId: tab.id, regionId: 'primary-input-region', sessionId: mote.id
      } } })
      expect(document.activeElement).toBe(primary)
      expect(wrongFocus).not.toHaveBeenCalled()
    } finally {
      secondary.removeEventListener('focus', wrongFocus)
      region.removeAttribute('inert')
      if (pending) await act(async () => { await pending })
    }
  })
  it('keeps an aborted Activity handoff closed through the original checkpoint ACK', async () => {
    await act(async () => useAppStore.getState().setViewMode(target.id, 'activity')); await settle()
    await control({ kind: 'space', regionId: 'target-region' })
    const editor = document.querySelector<HTMLElement>('[data-workbench-region-id="target-region"] .composer__editor [role="textbox"]')!
    const region = editor.closest<HTMLElement>('[data-workbench-region-id]')!
    region.setAttribute('inert', '')
    const abort = new AbortController()
    let entered!: () => void, release!: () => void
    const saving = new Promise<void>(resolve => { entered = resolve })
    const checkpoint = new Promise<void>(resolve => { release = resolve })
    vi.mocked(api.ui.requestStorageFlush).mockImplementation(async () => { entered(); await checkpoint })
    let pending: Promise<AgentMuxControlResult> | undefined
    try {
      await act(async () => {
        pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
          requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'space', regionId: 'target-region' }, inputPolicy: 'target' }), abort.signal)
        await Promise.resolve()
      })
      await vi.waitFor(() => expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region'))
      abort.abort()
      expect(useAppStore.getState().regionCaretFocus).toBeNull()
      await saving
      await act(async () => region.removeAttribute('inert'))
      await settle()
      expect(document.activeElement).toBe(outside)
      expect(useAppStore.getState().regionCaretFocus).toBeNull()
      release()
      expect(await pending).toMatchObject({ operation: 'focus', navigation: { state: 'unconfirmed' },
        input: { policy: 'target', outcome: 'unavailable' }, save: { clientStateWritten: true, storageFlushRequested: true } })
      expect(document.activeElement).toBe(outside)
    } finally {
      release()
      region.removeAttribute('inert')
      if (pending) await act(async () => { await pending })
    }
  })
  it('keeps the original borrowed Mote Composer, draft and composition through Space/Goal/Surface navigation', async () => {
    const mote = { ...agent('mote-agent', 'scratch'), workspacePath: _hygiene_fixturePath("scratch/topic--launcher--leader") }
    const tab = { ...createWorkbenchTab('mote-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID,
      regionId: 'mote-region', sessionId: mote.id }), topicId: PMO_TEAMS_TOPIC_ID }
    const topic = { id: PMO_TEAMS_TOPIC_ID, title: 'Private Mote', summary: '', collaborators: [],
      directoryPath: mote.workspacePath, topicPath: `${mote.workspacePath}/topic.md`,
      soul: { path: `${mote.workspacePath}/SOUL.md`, content: '# Private identity', version: 'v1' } }
    const emptyTopic = { id: 'view:empty-topic', title: 'Private empty Topic', summary: '', collaborators: [],
      directoryPath: _hygiene_fixturePath("scratch/topic--view--empty-topic"), topicPath: _hygiene_fixturePath("scratch/topic--view--empty-topic/topic.md") }
    vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic, emptyTopic]); vi.spyOn(api.scratch, 'ensureTopic').mockResolvedValue(topic)
    await act(async () => useAppStore.setState(state => ({ config: { ...config, workspaces: [...config.workspaces,
      { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] },
      sessions: [...state.sessions, mote], tabs: { ...state.tabs, [tab.id]: tab },
      layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', [tab.id]) },
      viewModes: { ...state.viewModes, [mote.id]: 'activity' }, agentComposerDrafts: { ...state.agentComposerDrafts, [mote.id]: 'Original Mote draft' } })))
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTabId: tab.id })); await settle()
    const editor = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating] [data-workbench-region-id="mote-region"] [role="textbox"]')
    expect(editor).toBeTruthy(); expect(editor!.textContent).toBe('Original Mote draft')
    editor!.focus(); editor!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '组' }))
    const originalNode = editor, draft = useAppStore.getState().agentComposerDrafts[mote.id]
    const originalPrimary = originalNode!.closest<HTMLElement>('[data-workbench-primary-tab-id]')!
    const originalHost = originalPrimary.parentElement, originalReference = originalPrimary.dataset.workbenchPrimaryReference
    const launch = vi.spyOn(api.sessions, 'launchAgent'), stop = vi.spyOn(api.sessions, 'stop'), send = vi.spyOn(api.sessions, 'submitPrompt')
    for (const target of [{ kind: 'space', regionId: 'target-region' }, { kind: 'goal', goalId: 'exact' },
      { kind: 'surface', surface: 'survey' }, { kind: 'surface', surface: 'focus' }] as const) {
      const result = await control(target)
      expect(result.input).toMatchObject({ outcome: 'preserved', after: { scope: 'floating', ownerKind: 'composer', sessionId: mote.id } })
      expect(result.floating).toMatchObject({ state: 'pinned', tabId: tab.id, regionId: 'mote-region', sessionId: mote.id, presentation: 'visible' })
      expect(document.activeElement).toBe(originalNode); expect(editor!.textContent).toBe('Original Mote draft')
    }
    const borrowed = await control({ kind: 'space', regionId: 'mote-region' })
    expect(borrowed.presentation.state).toBe('floating'); expect(borrowed.partial).toBe(true)
    expect(originalPrimary.querySelectorAll('[data-workbench-region-id="mote-region"]')).toHaveLength(1)
    expect(originalPrimary.parentElement).toBe(originalHost)
    expect(originalPrimary.dataset.workbenchPrimaryReference).toBe(originalReference)
    expect(originalPrimary.closest('[data-pmo-teams-topic-floating]')).toBeTruthy()
    expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe(draft)
    const home = document.getElementById(workbenchProjectionSlotId('workbench-tab-slot', { displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-group', tabId: tab.id }))
    expect(home).toBeTruthy()
    const notice = home!.querySelector('[data-workbench-borrowed-view-notice] .service-window')
    expect(notice).toBeTruthy()
    expect(notice!.textContent).toContain('Selected View is in Mote')
    expect(notice!.textContent).toContain('This Tab is selected here. Its original View remains in the floating window.')
    expect(notice!.textContent).toContain('Close Mote to return this View to Space.')
    const buttons = notice!.querySelectorAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-label')).toBe('Copy diagnostics')
    expect(notice!.querySelector('input, textarea, select, [contenteditable], [role="textbox"], a[href], [tabindex]:not(button)')).toBeNull()
    const secondary = home!.querySelector<HTMLElement>('[data-workbench-region-id="mote-region"] [role="textbox"]')
    expect(secondary).toBeTruthy()
    expect(secondary!.closest('[data-workbench-primary-tab-id]')).toBeNull()
    expect(secondary!.textContent).toBe('Original Mote draft')
    expect(home!.closest('[inert]')).toBeNull()
    expect(document.activeElement).toBe(originalNode)
    await control({ kind: 'space', regionId: 'mote-region' })
    expect(home!.querySelector('[data-workbench-borrowed-view-notice] .service-window')).toBe(notice)
    expect(document.activeElement).toBe(originalNode)
    const empty = await control({ kind: 'space', spaceId: directoryIdentity('local', emptyTopic.directoryPath) })
    const address = empty.navigation.selection.space, state = useAppStore.getState()
    expect(address).toMatchObject({ workspaceId: SCRATCH_WORKSPACE_ID, topicId: emptyTopic.id, tabId: null, regionId: null })
    const prewarm = vi.spyOn(useAppStore.getState(), 'prewarmTerminal'), detect = vi.spyOn(api.executors, 'detect')
    await act(async () => editor!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))); await settle()
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual(address)
    expect(useAppStore.getState().workbenchNavigationInputPolicy).toBe('preserve')
    expect(useAppStore.getState().tabs).toBe(state.tabs); expect(useAppStore.getState().layouts).toBe(state.layouts)
    expect(useAppStore.getState().agentFocus.pmo.sessionId).toBe(mote.id)
    expect(document.activeElement).toBe(originalNode); expect(editor!.textContent).toBe('Original Mote draft')
    const inspected = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'mote-pointer-observe', operation: 'inspect.client' })
    if (inspected.operation !== 'inspect.client') throw new Error('Wrong operation')
    expect(desktopWorkbenchObservationSchema.parse(inspected.observation).desktop.selection.space).toEqual(address)
    expect(prewarm).not.toHaveBeenCalled(); expect(detect).not.toHaveBeenCalled()
    editor!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组' }))
    await control({ kind: 'space', regionId: 'mote-region' })
    const close = document.querySelector<HTMLButtonElement>('[data-pmo-teams-topic-floating] [aria-label="Close Mote"]')
    expect(close).toBeTruthy()
    await act(async () => close!.click()); await settle()
    const returnedHome = document.getElementById(home!.id)
    expect(returnedHome).not.toBeNull()
    expect(returnedHome!.querySelector('[data-workbench-borrowed-view-notice]')).toBeNull()
    expect(returnedHome!.querySelector('[data-workbench-region-id="mote-region"] [role="textbox"]')).toBe(originalNode)
    const primaryEditors = [...document.querySelectorAll<HTMLElement>(
      '[data-workbench-primary-tab-id="mote-tab"] [data-workbench-region-id="mote-region"] [role="textbox"]')]
    expect(primaryEditors).toEqual([originalNode])
    expect(originalNode!.isConnected).toBe(true)
    expect(originalNode!.textContent).toBe('Original Mote draft')
    expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled()
  })
  it.each(['none', 'other-tab', 'same-tab'] as const)('selects the exact Region inside a borrowed split Mote without changing the main address or native input (retained=%s)', async (heldSource) => {
    const left = { ...agent('mote-left-agent', 'scratch'), workspacePath: _hygiene_fixturePath("scratch/topic--launcher--leader") }
    const right = { ...agent('mote-right-agent', 'scratch'), workspacePath: left.workspacePath }
    let split = addWorkbenchRegion(createWorkbenchTab('mote-split-tab', { kind: 'agent', phase: 'attached',
      workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-left-region', sessionId: left.id }), 'mote-left-region', 'right',
      { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-right-region', sessionId: right.id })
    if (heldSource === 'same-tab') split = addWorkbenchRegion(split, 'mote-right-region', 'left',
      { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-peer-region', sessionId: left.id })
    const tab = { ...split, layout: { ...split.layout, activeRegionId: 'mote-left-region' }, topicId: PMO_TEAMS_TOPIC_ID }
    const peerTab = heldSource === 'same-tab' ? { ...createWorkbenchTab('mote-other-group-tab', {
      kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-other-group-region', sessionId: right.id
    }), topicId: PMO_TEAMS_TOPIC_ID } : null
    const splitLayout = createWorkspaceLayout('mote-split-group', [tab.id])
    if (peerTab) {
      const peerGroup = createWorkspaceLayout('mote-other-group', [peerTab.id])
      splitLayout.root = { type: 'split', direction: 'horizontal', ratio: 0.5, first: splitLayout.root, second: peerGroup.root }
      splitLayout.groups.push(...peerGroup.groups)
    }
    const splitSlot = workbenchProjectionSlotId('mote-floating-tab-slot', {
      displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-split-group', tabId: tab.id
    })
    const splitEditors = () => [...document.getElementById(splitSlot)!.querySelectorAll<HTMLElement>('[data-workbench-region-id] [role="textbox"]')]
    const topic = { id: PMO_TEAMS_TOPIC_ID, title: 'Private split Mote', summary: '', collaborators: [], directoryPath: left.workspacePath,
      topicPath: `${left.workspacePath}/topic.md`, soul: { path: `${left.workspacePath}/SOUL.md`, content: '# Private identity', version: 'v1' } }
    const empty = { id: 'view:empty-topic', title: 'Private empty Topic', summary: '', collaborators: [],
      directoryPath: _hygiene_fixturePath("scratch/topic--view--empty-topic"), topicPath: _hygiene_fixturePath("scratch/topic--view--empty-topic/topic.md") }
    vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic, empty]); vi.spyOn(api.scratch, 'ensureTopic').mockResolvedValue(topic)
    await act(async () => useAppStore.setState(state => ({ config: { ...config, workspaces: [...config.workspaces,
      { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] },
      sessions: [...state.sessions, left, right], tabs: { ...state.tabs, [tab.id]: tab, ...(peerTab ? { [peerTab.id]: peerTab } : {}) },
      layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: splitLayout },
      viewModes: { ...state.viewModes, [left.id]: 'activity', [right.id]: 'activity' },
      agentComposerDrafts: { ...state.agentComposerDrafts, [left.id]: 'Left original draft', [right.id]: 'Right original draft' } })))
    await act(async () => useAppStore.getState().selectWorkspace(SCRATCH_WORKSPACE_ID)); await settle()
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTabId: tab.id })); await settle()
    await showSecondActivityPresentation(tab.id, 'mote-split-group', 'mote-left-region')
    const peerInput = () => document.getElementById(workbenchProjectionSlotId('mote-floating-tab-slot', {
      displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-other-group', tabId: 'mote-other-group-tab'
    }))?.querySelector<HTMLElement>('[data-workbench-region-id="mote-other-group-region"] [role="textbox"]')
    const originalPeerInput = peerInput()
    if (peerTab) expect(originalPeerInput).toBeTruthy()
    const originalEditors = splitEditors()
    expect(originalEditors).toHaveLength(heldSource === 'same-tab' ? 3 : 2)
    const originalRight = originalEditors.find(editor => editor.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id') === 'mote-right-region')!
    const originalView = originalRight.closest<HTMLElement>('.retained-workbench-view')!, originalParent = originalView.parentElement
    originalEditors.find(editor => editor.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id') === 'mote-left-region')!.focus()
    const heldRegionId = heldSource === 'same-tab' ? 'mote-left-region' : 'target-region'
    await control(heldSource === 'none' ? { kind: 'space', spaceId: directoryIdentity('local', empty.directoryPath) }
      : { kind: 'space', regionId: heldRegionId })
    if (heldSource === 'same-tab') {
      // The real second presentation stays visible through the original public Surface owner.
      // This preserves the already-selected Space address while the unrelated Region moves.
      await control({ kind: 'surface', surface: 'survey' })
    }
    if (heldSource !== 'none') {
      let moved!: AgentMuxControlResult
      await act(async () => { moved = await useAppStore.getState().executeControl(parseAgentMuxControlRequest({
        schemaVersion: 5, requestId: 'mote-retained-public-move', operation: 'space.mv',
        fromRegionId: heldRegionId, expectedAgentSessionId: heldSource === 'same-tab' ? left.id : target.id,
        destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("empty")), 'empty') }, focus: false })) })
      await settle(); expect(moved.operation).toBe('space.mv')
      if (moved.operation !== 'space.mv') throw new Error('Wrong operation')
      expect(moved.outcome).toBe('moved')
      if (peerTab) {
        expect(readPmoTeamsTopicFloatingState()?.reference?.regionId).toBe(heldRegionId)
        expect(peerInput()).toBe(originalPeerInput)
        expect(originalPeerInput!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
      }
    }
    const leftRegionId = heldSource === 'same-tab' ? 'mote-peer-region' : 'mote-left-region'
    const editors = splitEditors()
    expect(editors).toHaveLength(2)
    const leftEditor = editors.find(editor => editor.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id') === leftRegionId)!
    const rightEditor = editors.find(editor => editor.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id') === 'mote-right-region')!
    expect(leftEditor).toBeTruthy(); expect(rightEditor).toBeTruthy(); leftEditor.focus()
    const rightView = rightEditor.closest<HTMLElement>('.retained-workbench-view')!, rightParent = rightView.parentElement
    if (heldSource !== 'none') {
      expect(rightEditor).toBe(originalRight)
      expect(rightView).toBe(originalView)
      expect(rightParent).toBe(originalParent)
    }
    expect(rightView.dataset.workbenchPrimaryTabId).toBeUndefined()
    expect(rightParent?.id).toBe(workbenchProjectionSlotId('mote-floating-tab-slot', {
      displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-split-group', tabId: tab.id }))
    const before = useAppStore.getState(), address = before.workbenchSpaceSelection
    expect(address).toMatchObject(heldSource === 'same-tab' ? { workspaceId: SCRATCH_WORKSPACE_ID, tabId: tab.id, regionId: null }
      : heldSource === 'other-tab' ? { workspaceId: 'target', tabId: null, regionId: null }
      : { topicId: empty.id, tabId: null, regionId: null })
    if (heldSource !== 'none') expect(before.retainedSpatialFocus).toMatchObject({
      tabId: heldSource === 'same-tab' ? tab.id : 'target-tab', regionId: heldRegionId })
    else expect(before.retainedSpatialFocus).toBeNull()
    expect(before.tabs[tab.id]?.layout.activeRegionId).toBe(leftRegionId)
    const launch = vi.spyOn(api.sessions, 'launchAgent'), stop = vi.spyOn(api.sessions, 'stop')
    const prewarm = vi.spyOn(before, 'prewarmTerminal'), detect = vi.spyOn(api.executors, 'detect')
    await act(async () => {
      rightEditor.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      rightEditor.focus() // Only the native pointer default action is a happy-dom leaf.
    }); await settle()
    const current = useAppStore.getState()
    expect(current.workbenchSpaceSelection).toEqual(address); expect(current.workbenchNavigationInputPolicy).toBe('preserve')
    expect(current.activeWorkspaceId).toBe(before.activeWorkspaceId); expect(current.mainSurface).toBe(before.mainSurface)
    // Core spatial ACK may hydrate equal objects; all Group/Tab IDs, selection and geometry stay exact.
    expect(current.layouts).toStrictEqual(before.layouts); expect(current.retainedSpatialFocus).toBe(before.retainedSpatialFocus)
    expect(current.tabs[tab.id]?.layout.activeRegionId).toBe(leftRegionId)
    expect(readPmoTeamsTopicFloatingState()?.reference?.regionId).toBe('mote-right-region')
    expect(current.agentFocus.pmo.sessionId).toBe(right.id); expect(current.regionCaretFocus).toBeNull()
    const inspected = await current.executeControl({ schemaVersion: 5, requestId: 'mote-split-observe', operation: 'inspect.client' })
    if (inspected.operation !== 'inspect.client') throw new Error('Wrong operation')
    expect(desktopWorkbenchObservationSchema.parse(inspected.observation).desktop).toMatchObject({ selection: { space: address },
      floating: { tabId: tab.id, regionId: 'mote-right-region', sessionId: right.id }, input: { regionId: 'mote-right-region', sessionId: right.id } })
    expect(rightEditor.closest('[data-workbench-region-id]')?.classList.contains('workbench-region--active')).toBe(true)
    expect(leftEditor.closest('[data-workbench-region-id]')?.classList.contains('workbench-region--active')).toBe(false)
    expect(document.activeElement).toBe(rightEditor); expect(leftEditor.isConnected).toBe(true); expect(rightEditor.isConnected).toBe(true)
    expect(rightEditor.closest('.retained-workbench-view')).toBe(rightView); expect(rightView.parentElement).toBe(rightParent)
    if (peerTab) expect(peerInput()).toBe(originalPeerInput)
    expect(rightView.dataset.workbenchPrimaryTabId).toBeUndefined()
    expect(rightView.dataset.workbenchViewReference).toBe(workbenchRegionProjectionSlotId('view', {
      displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-split-group', tabId: tab.id, regionId: 'mote-right-region' }))
    expect([leftEditor.textContent, rightEditor.textContent]).toEqual(['Left original draft', 'Right original draft'])
    expect(current.sessions).toBe(before.sessions); expect(current.agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(prewarm).not.toHaveBeenCalled(); expect(detect).not.toHaveBeenCalled()
  })
  it.each(['bad-parent', 'conflicting-location', 'existing-region-unobserved'] as const)('does not replace a retained Region with the current Tab selection when %s', async kind => {
    const { tab, input } = await arrangePrimaryInputMote(true)
    input.focus(); await control({ kind: 'space', regionId: 'primary-input-region' })
    const before = useAppStore.getState(), floating = readPmoTeamsTopicFloatingState()!
    const original = floating.reference!
    expect(original).toEqual({ displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'primary-input-group', tabId: tab.id, regionId: 'primary-input-region' })
    const currentTab = kind === 'existing-region-unobserved' ? focusWorkbenchTabRegion(tab, 'primary-input-right')
      : removeWorkbenchRegion(tab, 'primary-input-region')!
    const catalog = spatialCatalog({ ...before, tabs: { ...before.tabs, [tab.id]: currentTab } }, await api.scratch.listTopics(SCRATCH_WORKSPACE_ID))
    const current = { ...original, regionId: currentTab.layout.activeRegionId }
    const exact = catalog.locations.filter(location => location.displayWorkspaceId === current.displayWorkspaceId &&
      location.groupId === current.groupId && location.tabId === current.tabId && location.regionId === current.regionId)
    expect(exact).toHaveLength(1)
    const observed = kind === 'conflicting-location' ? { ...catalog, locations: [...catalog.locations, { ...exact[0]!, zoneId: 'unconfirmed-other-zone' }] }
      : kind === 'existing-region-unobserved' ? { ...catalog, locations: catalog.locations.filter(location => location.regionId !== original.regionId) } : catalog
    const reference = kind === 'bad-parent' ? { ...original, groupId: 'unconfirmed-parent' } : original
    const result = moteWorkbenchProjection(observed, { ...before.tabs, [currentTab.id]: currentTab }, { ...floating, reference }, () => {}, before.layouts)
    expect(result.projection).toBeNull(); expect(result.retainedTabId).toBe(tab.id); expect(result.issue).toBeTruthy()
    expect(readPmoTeamsTopicFloatingState()).toBe(floating); expect(floating.reference).toBe(original)
    expect(useAppStore.getState()).toBe(before)
  })
  it.each(['unknown-parent', 'bad-parent'] as const)('keeps original Mote input but does not route a local click through an %s', async kind => {
    const { mote, tab, floating } = await arrangePrimaryInputMote(true)
    const originalReference = readPmoTeamsTopicFloatingState()!.reference!
    const reference = kind === 'unknown-parent' ? null : { ...originalReference, groupId: 'missing-parent-group' }
    const stateHost = document.createElement('div'), stateRoot = createRoot(stateHost)
    let update!: ReturnType<typeof usePmoTeamsTopicFloatingState>[1]
    function OriginalFloatingStateOwner() { [, update] = usePmoTeamsTopicFloatingState(); return null }
    document.body.append(stateHost)
    await act(async () => stateRoot.render(createElement(OriginalFloatingStateOwner)))
    await act(async () => update({ reference }))
    await act(async () => stateRoot.unmount()); stateHost.remove(); await settle()
    const right = floating.querySelector<HTMLElement>('[data-workbench-region-id="primary-input-right"] [role="textbox"]')!
    expect(right).toBeTruthy(); expect(right.isConnected).toBe(true)
    await confirmInitialPlacement()
    const before = useAppStore.getState(), held = readPmoTeamsTopicFloatingState()
    const localFocus = vi.spyOn(before, 'focusRegion')
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'stop')]
    await act(async () => {
      right.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      right.focus() // Controlled native pointer default only.
    }); await settle()
    expect(localFocus).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[tab.id]?.layout.activeRegionId).toBe('primary-input-region')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().layouts).toBe(before.layouts)
    expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
    expect(readPmoTeamsTopicFloatingState()).toBe(held); expect(held?.reference).toEqual(reference)
    expect(document.activeElement).toBe(right); expect(right.isConnected).toBe(true)
    expect(right.textContent).toBe('Primary unsent draft')
    expect(useAppStore.getState().agentComposerDrafts[mote.id]).toBe('Primary unsent draft')
    for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
  })
  it('observes the original surviving same-Zone projection after a confirmed user close while preserving the healthy Session', async () => {
    const sibling = { ...createWorkbenchTab('target-sibling-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'target-sibling-region', sessionId: target.id }), space: { spaceId: space, zoneId: zone } }
    await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [sibling.id]: sibling },
      layouts: { ...state.layouts, target: createWorkspaceLayout('target-group', [targetTab.id, sibling.id]) } })))
    await control({ kind: 'space', regionId: 'target-region' })
    const sessions = useAppStore.getState().sessions, stop = vi.spyOn(api.sessions, 'stop')
    await closeSelectedTabKeepingSession(targetTab.id)
    expect(useAppStore.getState().tabs['target-tab']).toBeUndefined()
    expect(useAppStore.getState().layouts.target!.groups[0]!.activeTabId).toBe(sibling.id)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: space, zoneId: zone,
      workspaceId: 'target', tabId: sibling.id, regionId: 'target-sibling-region' })
    expect(useAppStore.getState().sessions).toBe(sessions); expect(stop).not.toHaveBeenCalled()
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'closed-observe', operation: 'inspect.client' })
    if (result.operation !== 'inspect.client') throw new Error('Wrong operation')
    expect(desktopWorkbenchObservationSchema.parse(result.observation).desktop.selection.space).toMatchObject({
      spaceId: space, zoneId: zone, tabId: sibling.id, regionId: 'target-sibling-region' })
  })
  it('retains the exact Topic parent and the peer workface after a confirmed close with no same-Topic successor', async () => {
    const topic = { id: 'view:chosen', title: 'Chosen', summary: '', collaborators: [],
      directoryPath: _hygiene_fixturePath("scratch/topic--view--chosen"), topicPath: _hygiene_fixturePath("scratch/topic--view--chosen/topic.md") }
    const peer = { ...topic, id: 'view:peer', title: 'Peer', directoryPath: _hygiene_fixturePath("scratch/topic--view--peer"), topicPath: _hygiene_fixturePath("scratch/topic--view--peer/topic.md") }
    const chosenTab = { ...createWorkbenchTab('chosen-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID,
      regionId: 'chosen-region', sessionId: target.id }), topicId: topic.id }
    const peerTab = { ...createWorkbenchTab('peer-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID,
      regionId: 'peer-region', sessionId: source.id }), topicId: peer.id }
    vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic, peer])
    await act(async () => useAppStore.setState(state => ({ config: { ...config, workspaces: [...config.workspaces,
      { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] },
      tabs: { ...state.tabs, [chosenTab.id]: chosenTab, [peerTab.id]: peerTab },
      layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('topics-group', [chosenTab.id, peerTab.id]) } })))
    const selected = (await control({ kind: 'space', regionId: 'chosen-region' })).navigation.selection.space!
    // Core save hydration may add the exact original Zone descriptor. Closing a
    // peer must preserve that authoritative descriptor and the complete body.
    const originalPeer = useAppStore.getState().tabs[peerTab.id]!
    expect(originalPeer).toMatchObject(peerTab)
    const sessions = useAppStore.getState().sessions, stop = vi.spyOn(api.sessions, 'stop'), prewarm = vi.spyOn(useAppStore.getState(), 'prewarmTerminal')
    await closeSelectedTabKeepingSession(chosenTab.id)
    const parent = { ...selected, tabId: null, groupId: null, regionId: null }
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual(parent)
    expect(useAppStore.getState().layouts[SCRATCH_WORKSPACE_ID]!.groups[0]!.activeTabId).toBeNull()
    expect(useAppStore.getState().tabs[peerTab.id]).toEqual(originalPeer)
    expect(useAppStore.getState().layouts[SCRATCH_WORKSPACE_ID]!.groups[0]!.tabOrder).toEqual([peerTab.id])
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'closed-topic-observe', operation: 'inspect.client' })
    if (result.operation !== 'inspect.client') throw new Error('Wrong operation')
    expect(desktopWorkbenchObservationSchema.parse(result.observation).desktop.selection.space).toEqual(parent)
    expect(useAppStore.getState().sessions).toBe(sessions); expect(stop).not.toHaveBeenCalled(); expect(prewarm).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(outside)
  })
  it('keeps last-View approval on the original Run when other views do not own that Session', async () => {
    const last = agent('last-close-agent', 'target')
    const lastTab = createWorkbenchTab('last-close-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'last-close-region', sessionId: last.id })
    const otherHost = { ...agent('remote-target', 'target'), hostId: 'remote',
      control: { kind: 'agent' as const, hostId: 'remote', agentSessionId: last.id, run: { runId: 'remote-run' } } }
    const foreign = createWorkbenchTab('foreign-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'foreign-region', sessionId: otherHost.id })
    const sourcePreview = { ...createWorkbenchTab('preview-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'preview-region', sessionId: last.id }), source: {
      reference: { runtimeId: 'other-runtime', spaceId: 'foreign-space' },
      zoneId: 'foreign-zone', workspaceId: 'foreign-workspace', tabId: 'foreign-original'
    } }
    await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, last, otherHost],
      tabs: { ...state.tabs, [lastTab.id]: lastTab, [foreign.id]: foreign, [sourcePreview.id]: sourcePreview },
      layouts: { ...state.layouts, target: createWorkspaceLayout('target-group', [lastTab.id, foreign.id]) },
      viewModes: { ...state.viewModes, [last.id]: 'activity', [otherHost.id]: 'activity' }
    })))
    const owner = await connectWorkbenchCloseApiOwner()
    try {
      const stop = vi.spyOn(api.sessions, 'stop')
      const originalTarget = { kind: 'tab-occurrence' as const, displayWorkspaceId: 'target', groupId: 'target-group', tabId: lastTab.id }
      const current = useAppStore.getState()
      expect(current.tabs[sourcePreview.id]?.source).toEqual(sourcePreview.source)
      expect(current.tabs[foreign.id]?.regions['foreign-region']).toMatchObject({ sessionId: otherHost.id })
      const prepare = useAppStore.getState().prepareWorkbenchClose
      const stopping = await prepare({ target: originalTarget, keepAgentSessions: false })
      const closeFacts = JSON.stringify(Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)
        .filter(region => region.kind === 'agent' && region.sessionId === last.id)
        .map(region => ({ tabId: tab.id, source: tab.source, region }))))
      expect(stopping, closeFacts).toMatchObject({ phase: 'prepared', diskDurability: 'confirmed', plan: { projection: {
        surfaces: [{ owner: { runId: last.control.run.runId }, blocker: null }],
        resources: [{ kind: 'session', sessionId: last.id, control: last.control }]
      } } })
      const keeping = await prepare({ target: originalTarget, keepAgentSessions: true })
      expect(keeping.plan.projection.resources).toEqual([])
      expect(useAppStore.getState().tabs[lastTab.id]).toBeTruthy()
      expect(stop).not.toHaveBeenCalled()
    } finally {
      await owner.dispose()
    }
  })
  it('retains the newly last View when the other View closes after the original reservation', async () => {
    const originalAgent = agent('racing-close-agent', 'target')
    const originalTab = createWorkbenchTab('racing-original-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'racing-original-region', sessionId: originalAgent.id })
    const sibling = createWorkbenchTab('concurrent-close-tab', { kind: 'agent', phase: 'attached', workspaceId: 'target',
      regionId: 'concurrent-close-region', sessionId: originalAgent.id })
    await act(async () => useAppStore.setState(state => ({
      sessions: [...state.sessions, originalAgent],
      tabs: { ...state.tabs, [originalTab.id]: originalTab, [sibling.id]: sibling },
      layouts: { ...state.layouts, target: createWorkspaceLayout('target-group', [originalTab.id, sibling.id]) },
      viewModes: { ...state.viewModes, [originalAgent.id]: 'activity' }
    })))
    await control({ kind: 'space', regionId: 'racing-original-region' })
    const owner = await connectWorkbenchCloseApiOwner()
    try {
      const state = useAppStore.getState(), localTab = state.tabs[originalTab.id]
      const targetOf = (tabId: string) => ({ kind: 'tab-occurrence' as const, displayWorkspaceId: 'target', groupId: 'target-group', tabId })
      const original = await state.prepareWorkbenchClose({ target: targetOf(originalTab.id), keepAgentSessions: false })
      expect(original.plan.projection.resources).toEqual([])
      const originalCommit = state.executeWorkbenchClose
      const stop = vi.spyOn(api.sessions, 'stop')
      const interposedCommit = vi.fn<typeof originalCommit>(async request => {
        if (request.operation === 'workbench.close.commit' && request.record.operationId === original.operationId) {
          expect(useAppStore.getState().closingWorkbenchViews[originalTab.id]?.operationId).toBe(original.operationId)
          const siblingClose = await state.prepareWorkbenchClose({ target: targetOf(sibling.id), keepAgentSessions: true })
          await state.applyWorkbenchClose(siblingClose)
          expect(useAppStore.getState().tabs[sibling.id]).toBeUndefined()
          expect(Object.values(useAppStore.getState().tabs).filter(tab => Object.values(tab.regions)
            .some(region => region.kind === 'agent' && region.phase === 'attached' && region.sessionId === originalAgent.id))
            .map(tab => tab.id)).toEqual([originalTab.id])
        }
        return originalCommit(request)
      })
      useAppStore.setState({ executeWorkbenchClose: interposedCommit })
      let applied: boolean | undefined
      try {
        await act(async () => { applied = await state.applyWorkbenchClose(original) })
        expect(interposedCommit).toHaveBeenCalledWith(expect.objectContaining({
          operation: 'workbench.close.commit', record: expect.objectContaining({ operationId: original.operationId })
        }))
      } finally {
        useAppStore.setState({ executeWorkbenchClose: originalCommit })
      }
      const result = await api.workbenchClose.call('space.close.inspect', { operationId: original.operationId })
      expect(result, JSON.stringify(result)).toMatchObject({ operation: { phase: 'settled', outcome: 'partial', diskDurability: 'confirmed',
        clientProjection: { applied: false, retainedRegions: ['racing-original-region'] } } })
      expect(applied).toBe(false)
      expect(useAppStore.getState().tabs[originalTab.id]).toEqual(localTab)
      expect(useAppStore.getState().sessions).toBe(state.sessions)
      expect(stop).not.toHaveBeenCalled()
    } finally {
      await owner.dispose()
    }
  })
  it('keeps exact durable projection/choice through unknown snapshots and does not replace it with another Agent', async () => {
    const selected = (await control({ kind: 'space', regionId: 'target-region' })).navigation.selection.space!
    const originalTabs = useAppStore.getState().tabs, originalLayouts = useAppStore.getState().layouts
    useAppStore.setState({ sessions: [] })
    expect(restoreWorkbenchSpaceSelection(selected)).toEqual(selected)
    const result = await control({ kind: 'space', regionId: 'target-region' })
    expect(result.navigation.state).toBe('unchanged')
    expect(result.navigation.selection.space).toEqual(selected)
    expect(useAppStore.getState().tabs).toEqual(originalTabs); expect(useAppStore.getState().layouts).toEqual(originalLayouts)
    const unknown = await control({ kind: 'space', zoneId: 'unknown-zone' })
    expect(unknown.navigation.state).toBe('rejected'); expect(useAppStore.getState().tabs).toEqual(originalTabs)
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selected)
    // Confirm the two original durable owners; known Topic discovery may add its own Tabs.
    expect(Object.keys(useAppStore.getState().tabs[sourceTab.id]!.regions)).toEqual(['source-region'])
    expect(Object.keys(useAppStore.getState().tabs[targetTab.id]!.regions)).toEqual(['target-region'])
    expect(useAppStore.getState().tabs[targetTab.id]!.regions['target-region']).toEqual(targetTab.regions['target-region'])
    expect(useAppStore.getState().sessions).toEqual([])
  })
})

async function closeSelectedTabKeepingSession(tabId: string) {
  const owner = await connectWorkbenchCloseApiOwner()
  try {
    const apply = vi.spyOn(useAppStore.getState(), 'applyWorkbenchClose')
    const close = document.querySelector<HTMLElement>(
      `[data-desktop-surface="space"] button[data-workbench-tab-id="${tabId}"] .workbench-tab__close`)
    expect(close).not.toBeNull()
    await act(async () => { close!.click(); await owner.settle() })
    const keep = [...document.querySelectorAll<HTMLButtonElement>('.confirmation-dialog button')]
      .find(button => button.textContent === 'Keep Session & Close')
    if (keep) await act(async () => { keep.click(); await owner.settle() })
    expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ plan: expect.objectContaining({
      target: expect.objectContaining({ kind: 'tab-occurrence', tabId })
    }) }))
    const operationId = apply.mock.calls[0]![0].operationId
    await act(async () => { await apply.mock.results[0]!.value })
    const receipt = await api.workbenchClose.call('space.close.inspect', { operationId })
    expect(receipt, JSON.stringify(receipt)).toMatchObject({ operation: {
      operationId, phase: 'settled', diskDurability: 'confirmed',
      outcome: __AGENTMUX_WEB_PREVIEW__ ? 'unknown' : 'applied',
      clientProjection: { applied: true, retainedRegions: [], save: {
        layoutApplied: true, clientStateWritten: true, storageFlushRequested: true,
        diskDurability: __AGENTMUX_WEB_PREVIEW__ ? 'unconfirmed' : 'confirmed'
      } },
      spatialContribution: { save: {
        layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed'
      } }
    } })
    expect(await apply.mock.results[0]!.value).toBe(!__AGENTMUX_WEB_PREVIEW__)
    await settle()
  } finally {
    await owner.dispose()
  }
}

it('keeps both original Mote regions after human Focus navigation cancels a pending input', async () => {
  const { mote, tab, floating, input: initialInput } = await arrangePrimaryInputMote(true)
  await act(async () => initialInput.focus()); await control({ kind: 'space', regionId: 'primary-input-region' })
  await act(async () => useAppStore.getState().setViewMode(mote.id, 'terminal')); await settle()
  await control({ kind: 'space', regionId: 'primary-input-region' }, 'target')
  await act(async () => useAppStore.getState().setViewMode(mote.id, 'activity')); await settle()
  await showSecondActivityPresentation(tab.id)
  const read = (id: string) => {
    const region = floating.querySelector<HTMLElement>(`[data-workbench-region-id="${id}"]`)!
    const input = region.querySelector<HTMLElement>('[role="textbox"]')!
    return { id, region, input, host: input.closest<HTMLElement>('[data-workbench-view-reference]')!, value: input.textContent }
  }
  const left = read('primary-input-region'), right = read('primary-input-right')
  expect(left.host).toBe(right.host); expect(left.host.dataset.workbenchPrimaryTabId).toBeUndefined()
  await act(async () => left.input.focus())
  const primaries = [...document.querySelectorAll<HTMLElement>('[data-workbench-primary-tab-id]')].filter(node => node.dataset.workbenchPrimaryTabId === tab.id)
  expect(primaries).toHaveLength(1)
  const primary = primaries[0]!, primaryParent = primary.parentElement, secondaryParent = left.host.parentElement
  const beforeDrafts = useAppStore.getState().agentComposerDrafts
  const targetInput = document.querySelector<HTMLTextAreaElement>('[data-workbench-region-id="target-region"] .xterm-helper-textarea')!
  const targetRegion = targetInput.closest<HTMLElement>('[data-workbench-region-id]')!; targetRegion.setAttribute('inert','')
  const lifecycle=[vi.spyOn(api.sessions,'launchAgent'),vi.spyOn(api.sessions,'stop'),vi.spyOn(api.sessions,'submitPrompt')]
  let pending: Promise<AgentMuxControlResult> | undefined
  try {
    await act(async () => { pending=useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion:5,requestId:crypto.randomUUID(),
      operation:'focus',target:{kind:'space',regionId:'target-region'},inputPolicy:'target' })); await Promise.resolve() }); await settle()
    expect(useAppStore.getState().regionCaretFocus?.regionId).toBe('target-region')
    const buttons=document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Primary surfaces"] button.surface-navigation__focus')
    expect(buttons).toHaveLength(1);expect(buttons[0]!.disabled).toBe(false)
    await act(async () => buttons[0]!.click())
    const search = await vi.waitFor(async () => {
      await act(async () => {})
      const input = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')
      expect(input).not.toBeNull()
      expect(input!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
      return input!
    }, { timeout: 5_000 })
    search.focus()
    let result!:AgentMuxControlResult;await act(async()=>{result=await pending!});expect(result.operation).toBe('focus')
    if(result.operation!=='focus')throw Error('Wrong operation')
    expect(result.navigation.state).toBe('unconfirmed');expect(result.navigation.selection.surface).toBe('focus');expect(result.input.outcome).not.toBe('transferred')
    targetRegion.removeAttribute('inert');await settle()
    expect(document.activeElement).toBe(search);expect(search.isConnected).toBe(true);expect(useAppStore.getState().regionCaretFocus).toBeNull()
    expect(useAppStore.getState().workbenchNavigationInputPolicy).toBeNull()
    for(const one of [left,right]) { const current=read(one.id);expect(current.region).toBe(one.region);expect(current.input).toBe(one.input)
      expect(one.region.isConnected).toBe(true);expect(one.input.isConnected).toBe(true);expect(current.input.textContent).toBe(one.value) }
    expect(useAppStore.getState().agentComposerDrafts).toEqual(beforeDrafts)
    for(const call of lifecycle)expect(call).not.toHaveBeenCalled()
    expect(primary.parentElement).toBe(primaryParent)
    expect(left.host.parentElement).toBe(secondaryParent)
    const beforeReturnParent = search.parentElement
    const returnFocusEvents: string[] = []
    const observeEditableFocus = (event: Event) => { const element = event.target; if(element instanceof HTMLElement &&
      (element.isContentEditable || element.matches('input,textarea'))) returnFocusEvents.push(element.tagName) }
    document.addEventListener('focusin',observeEditableFocus)
    try {
      const returned = await control({ kind:'space', regionId:'target-region' })
      expect([...document.querySelectorAll('[aria-label="Search contexts"]')]).toEqual([search])
      expect(search.isConnected).toBe(true); expect(search.parentElement).toBe(beforeReturnParent)
      expect(search.closest('[hidden], [aria-hidden="true"]')).toBeTruthy(); expect(search.closest('[inert]')).toBeTruthy()
      const active = document.activeElement
      if (active instanceof HTMLElement && (active.isContentEditable || active.matches('input,textarea'))) expect(active).toBe(search)
      expect(useAppStore.getState().regionCaretFocus).toBeNull()
      expect(returned.navigation.state).toBe('applied');expect(returned.presentation.state).toBe('main-visible')
      expect(returned.input.policy).toBe('preserve');expect(returned.input.outcome).toBe('unavailable');expect(returned.partial).toBe(true)
      expect(returned.input.before).toEqual({provenance:'observed',scope:'main',ownerKind:'other',tabId:null,regionId:null,
        sessionId:null,connected:true,visible:true,inert:false})
      expect(returned.input.after).toEqual({provenance:'observed',scope:'main',ownerKind:'other',tabId:null,regionId:null,
        sessionId:null,connected:true,visible:false,inert:true})
      expect(returnFocusEvents).toEqual([])
      expect(useAppStore.getState().agentComposerDrafts).toEqual(beforeDrafts)
      for(const call of lifecycle)expect(call).not.toHaveBeenCalled()
    } finally { document.removeEventListener('focusin',observeEditableFocus) }
  } finally { if(pending)await act(async()=>{await pending});targetRegion.removeAttribute('inert') }
})

describe('Settings semantic navigation', () => {
  it('normalizes canonical and legacy incoming through the real App provider without replacing invalid targets', async () => {
    const before = useAppStore.getState()
    await act(async () => useAppStore.setState({ config: { ...before.config!, hosts: [
      { id: 'remote-first', kind: 'ssh', label: 'Remote first', hostname: 'remote.invalid', runtimeId: 'remote-runtime' },
      { id: 'local', kind: 'local', label: 'This device' }
    ] } }))
    expect(incomingAppFixture.open).toBeTypeOf('function')
    for (const [section, hostId] of [['network-node', 'local'], ['hosts', undefined]] as const) {
      await act(async () => incomingAppFixture.open!(section, undefined, 'incoming', hostId))
      expect(incomingAppFixture.request).toMatchObject({ section: 'network-node', hostId: 'local', field: 'incoming' })
      await vi.waitFor(async () => {
        await act(async () => {})
        expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: 'local', visible: true })
        const connections = container.querySelector<HTMLElement>('[data-settings-pane="network-node"] [data-cluster-node-panel="incoming"]')!
        expect(connections.hidden).toBe(false)
        const visible = [...connections.querySelectorAll<HTMLElement>('[data-settings-field="incoming"]')]
          .filter(target => target.isConnected && !target.closest('[hidden], [inert]'))
        expect(visible).toHaveLength(1)
        expect(document.activeElement).toBe(visible[0])
      }, { timeout: 5000 })
      expect(container.querySelector('[data-settings-target-issue]')).toBeNull()
    }
    await act(async () => incomingAppFixture.open!('network-node', undefined, 'incoming', 'remote-first'))
    await settle()
    expect(incomingAppFixture.request).toMatchObject({ section: 'network-node', hostId: 'remote-first', field: 'incoming' })
    expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: null, visible: true })
    expect(container.querySelector('[data-settings-pane="network-node"] .host-local-incoming')).toBeNull()
    expect(container.querySelector('[data-settings-pane="network-node"] [role=status]')?.textContent).toContain('requested local Host is unavailable')
    await act(async () => incomingAppFixture.open!('hosts', undefined, 'incoming', 'missing-host'))
    await settle()
    expect(incomingAppFixture.request).toMatchObject({ section: 'network-node', hostId: 'missing-host', field: 'incoming' })
    expect(container.querySelector('[data-settings-pane="network-node"] [data-settings-host="local"]')).toBeNull()
    expect(container.querySelector('[data-settings-pane="network-node"] [role=status]')?.textContent).toContain('requested local Host is unavailable')
    expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
    await control({ kind: 'settings', sectionId: null })
  })
  it('Host-qualified links select the actual Host resources and retain original work and drafts', async () => {
    // Keep the RPC receipt independent of Vite's first transform of the lazy editor.
    await import('../src/renderer/src/components/settings/ClusterNodeSettingsPane')
    await control({ kind: 'space', regionId: 'source-region' })
    const before = useAppStore.getState(), originalTabs = before.tabs
    await act(async () => useAppStore.setState({ config: { ...before.config!, hosts: [...before.config!.hosts,
      { id: 'second-host', kind: 'ssh', label: 'Other original Host', hostname: 'unprepared.invalid', user: 'fixture' }] } }))
    const result = await control({ kind: 'settings', sectionId: 'hosts', hostId: 'local' })
    expect(result.navigation.state).toBe('applied')
    expect(result.overlays.settingsPage).toMatchObject({ sectionId: 'hosts', visible: true, hostId: 'local' })
    expect(result.input.outcome).toBe('preserved')
    expect(document.activeElement).toBe(outside)
    expect([outside.selectionStart, outside.selectionEnd]).toEqual([2, 5])
    const host = container.querySelector('[data-settings-host="local"]')!
    expect(host.querySelector('[data-host-view]')?.getAttribute('data-host-view')).toBe('overview')
    expect(host.querySelector<HTMLDetailsElement>('.remote-host-section')?.open).toBe(true)
    expect(useAppStore.getState().tabs).toBe(originalTabs)
    expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
    const second = container.querySelector<HTMLButtonElement>('[data-host-disclosure="second-host"] [data-host-panel="overview"]')!
    expect(second).not.toBeNull()
    await act(async () => second.click())
    expect((await readSettings()).overlays.settingsPage).toMatchObject({ hostId: 'second-host' })
    await control({ kind: 'settings', sectionId: null })
  })
  it('CLI-qualified Node navigation selects the actual saved owner, and the local publishing link retains Node publication', async () => {
    await import('../src/renderer/src/components/settings/ClusterNodeSettingsPane')
    const { chooseField } = await import('./helpers/selection-field')
    const { parseAgentMuxCliInvocation } = await import('../../../packages/core/src/agentmux-cli-commands')
    const { rpcControlRequest } = await import('../../../packages/core/src/rpc-business-codec')
    await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts,
      { id: 'remote-node', kind: 'ssh', label: 'Remote Node', hostname: 'private.invalid', runtimeId: 'remote-node-runtime' }] } })))
    const node = (hostId: string) => ({ runtimeId: hostId === 'remote-node' ? 'remote-node-runtime' : 'local-node-runtime', ownerInstanceId: hostId + '-instance', alias: hostId === 'remote-node' ? 'remote-node' : 'local-node' })
    const readPublishedNode = vi.spyOn(api.nodePublishing, 'call').mockImplementation(async (method, params) => {
      if (!('hostId' in params)) throw new Error('Expected a saved Host Node route in this fixture')
      const identity = node(params.hostId)
      return method === 'node.inspect'
        ? { node: identity, policyRevision: 'node-revision', resourcesShared: false, roots: [], landing: null } as never
        : { node: identity, policyRevision: 'node-revision', status: 'withheld' } as never
    })
    const readNode = vi.spyOn(api.nodePublishing, 'owner').mockImplementation(async (target, method) => method === 'settings.node.resources'
      ? { node: node(target.hostId), policyRevision: 'node-revision', status: 'unavailable', code: 'FIXTURE_NO_SAMPLE', message: 'Private fixture does not sample resources.' } as never
      : { node: node(target.hostId), policyRevision: 'node-revision', operation: null, policy: { alias: node(target.hostId).alias, shareResources: false, allowedPaths: [], deniedPaths: [], defaultPath: null } } as never)
    const invocation = await parseAgentMuxCliInvocation(['app', 'focus', '--settings-section', 'network-node', '--host', 'remote-node'])
    const request = rpcControlRequest('app.focus', invocation.params)
    if (request.operation !== 'focus') throw new Error('The original CLI did not produce a focus request')
    const result = await control(request.target)
    expect(result.navigation.state).toBe('applied'); expect(result.overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: 'remote-node', visible: true })
    expect(result.input.outcome).toBe('preserved')
    expect(readNode).toHaveBeenCalledWith({ hostId: 'remote-node', expectedRuntimeId: 'remote-node-runtime' }, 'settings.node.inspect', {}, expect.any(AbortSignal))
    expect(container.querySelector('[data-settings-pane="network-node"] [data-settings-field="incoming"]')).toBeNull()
    await control({ kind: 'settings', sectionId: 'hosts', hostId: 'local' })
    await act(async () => container.querySelector<HTMLButtonElement>('[data-resource-editor="local"] [data-host-panel="connection"]')!.click())
    const open = [...container.querySelectorAll<HTMLButtonElement>('[data-resource-editor="local"] button')].find(button => button.textContent === 'Open Node publishing')!
    expect(open).not.toBeNull(); await act(async () => open.click()); await settle()
    expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: 'local', visible: true })
    expect(container.querySelector('[data-settings-pane="network-node"] [data-settings-field="incoming"]')).toBeNull()
    expect(container.querySelector('[data-settings-pane="network-node"] [data-settings-field="publishing"]')).not.toBeNull()
    await control({ kind: 'settings', sectionId: 'hosts', hostId: 'local' })
    readPublishedNode.mockClear()
    readNode.mockClear()
    const reopened = await control(request.target)
    expect(reopened.navigation.state).toBe('applied')
    expect(reopened.overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: 'remote-node', visible: true })
    expect(readNode).toHaveBeenCalledWith({ hostId: 'remote-node', expectedRuntimeId: 'remote-node-runtime' }, 'settings.node.inspect', {}, expect.any(AbortSignal))
    expect(readPublishedNode.mock.calls.filter(([method, params]) => method === 'node.inspect' && 'hostId' in params && params.hostId === 'local')).toEqual([])
    const picker = container.querySelector<HTMLElement>('[data-settings-pane="network-node"] [aria-label="Node to manage"]')!
    await chooseField(picker, 'local')
    await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts] } })))
    expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', hostId: 'local', visible: true })
    expect(picker.dataset.value).toBe('local')
    await control({ kind: 'settings', sectionId: 'appearance' })
    expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'appearance', hostId: null, visible: true })
    expect(picker.isConnected).toBe(true)
    expect(picker.closest('[hidden], [inert]')).not.toBeNull()
    expect(picker.dataset.value).toBe('local')
    await control({ kind: 'settings', sectionId: null })
  })
  it('Host-qualified Agent focus checks the original Host before navigation and keeps a healthy same-SID workface', async () => {
    await control({ kind: 'space', regionId: 'source-region' })
    const before = useAppStore.getState(), drafts = before.agentComposerDrafts
    const request = { schemaVersion: 5 as const, requestId: crypto.randomUUID(), operation: 'focus' as const,
      target: { kind: 'space' as const, regionId: 'target-region' }, inputPolicy: 'preserve' as const,
      expectedAgentSessionId: target.control.agentSessionId, expectedAgentHostId: 'another-host' }
    let response!: AgentMuxDesktopFocusResult
    await act(async () => { response = await useAppStore.getState().executeControl(parseAgentMuxControlRequest(request)) as AgentMuxDesktopFocusResult })
    expect(response.navigation.state).toBe('rejected')
    expect(response.navigation.expectedAgentHostId).toBe('another-host')
    expect(useAppStore.getState().activeWorkspaceId).toBe(before.activeWorkspaceId)
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(useAppStore.getState().sessions).toEqual(before.sessions)
  })
  async function readSettings() {
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'inspect.client' })
    if (result.operation !== 'inspect.client') throw new Error('Expected original client inspection')
    return desktopWorkbenchObservationSchema.parse(result.observation).desktop
  }
  it('consumes the actual public CLI and Settings owner, observes manual selection and keeps original drafts', async () => {
    await control({ kind: 'space', regionId: 'source-region' })
    const original = useAppStore.getState()
    const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'stop')]
    const first = await readSettings()
    expect(first.overlays.settingsPage).toMatchObject({ sectionId: null, visible: false })
    expect(first.overlays.settingsPage!.sectionIds.length).toBeGreaterThan(10)
    expect(first.overlays.settingsPage!.sectionIds).toEqual(expect.arrayContaining(['overview', 'appearance', 'profile', 'hosts', 'devices']))
    const directory = await mkdtemp(join(tmpdir(), 'settings-navigation-consumer-'))
    const cli = join(directory, 'amux.mjs')
    const require = createRequire(import.meta.url), core = dirname(require.resolve('../../../packages/core/package.json'))
    await symlink(join(core, 'node_modules'), join(directory, 'node_modules'), 'dir')
    await require(join(core, 'node_modules/esbuild')).build({ entryPoints: [join(core, 'src/agentmux.ts')],
      outfile: cli, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' })
    const requests: string[] = []
    const server = new AgentMuxControlServer({ socketPath: join(directory, 'control.sock'), coreClients: () => [], async execute(request) {
      requests.push(request.operation)
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(request); await Promise.resolve() })
      return await pending
    } })
    await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const invoke = async (...args: string[]) => await new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args], { env: objectCliEnvironment(directory), stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''
      const deadline = setTimeout(() => { child.kill(); reject(new Error('Original Settings CLI request exceeded its deadline.')) }, 10000)
      child.stdout.on('data', value => { stdout += value }); child.stderr.on('data', value => { stderr += value })
      child.once('error', error => { clearTimeout(deadline); reject(error) })
      child.once('close', code => { clearTimeout(deadline); try { resolve({ code, stderr, body: JSON.parse(stdout || stderr) }) } catch (error) { reject(error) } })
    })
    try {
      const devices = await invoke('app', 'focus', '--settings-section', 'devices')
      expect(devices.code).toBe(0)
      expect(devices.body).toMatchObject({ ok: true, result: { overlays: { settingsPage: { sectionId: 'devices', visible: true } } } })
      expect(container.querySelector('[data-settings-pane="devices"] [data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
      expect(container.querySelector('[data-cluster-page="mesh"]')).toBeNull()
      const response = await invoke('app', 'focus', '--settings-section', 'appearance')
      expect(response.stderr).toBe('')
      expect(response.body).toMatchObject({ ok: true, operation: 'app.focus', result: {
        navigation: { state: 'applied', requested: { kind: 'settings', sectionId: 'appearance' } },
        presentation: { state: 'covered', blockers: ['settings'] },
        overlays: { settingsPage: { sectionId: 'appearance', visible: true } }, input: { outcome: 'preserved' } } })
      expect(response.code).toBe(0)
      expect(container.querySelector('[data-settings-pane="appearance"]')!.hasAttribute('hidden')).toBe(false)
      const inspect = await invoke('app', 'inspect')
      expect(inspect.code).toBe(0)
      expect(inspect.body.result.observation.desktop.overlays.settingsPage.sectionIds).toEqual(first.overlays.settingsPage!.sectionIds)
      const profile = container.querySelector<HTMLButtonElement>('[data-settings-target="profile"]')!
      expect(profile).not.toBeNull()
      await act(async () => profile.click()); await settle()
      expect((await readSettings()).overlays.settingsPage).toMatchObject({ sectionId: 'profile', visible: true })
      const field = container.querySelector<HTMLInputElement>('#profile-display-name')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Original unsaved profile')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const unknown = await client.call('app.focus', { target: { kind: 'settings', sectionId: 'not-registered' }, inputPolicy: 'preserve' })
      expect(unknown).toMatchObject({ navigation: { state: 'rejected' }, overlays: { settingsPage: { sectionId: 'profile', visible: true } },
        issues: expect.arrayContaining([expect.objectContaining({ code: 'SETTINGS_SECTION_UNKNOWN' })]) })
      expect(container.querySelector('#profile-display-name')).toBe(field)
      expect(field.value).toBe('Original unsaved profile')
      await control({ kind: 'settings', sectionId: 'appearance' })
      await control({ kind: 'settings', sectionId: 'profile' })
      expect(container.querySelector('#profile-display-name')).toBe(field)
      expect(field.value).toBe('Original unsaved profile')
      const current = useAppStore.getState()
      expect(current.mainSurface).toBe(original.mainSurface)
      expect(current.tabs).toBe(original.tabs); expect(current.layouts).toBe(original.layouts)
      expect(current.agentComposerDrafts).toBe(original.agentComposerDrafts)
      expect(current.workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
      expect(document.activeElement).toBe(outside)
      expect([outside.selectionStart, outside.selectionEnd]).toEqual([2, 5])
      const closed = await invoke('app', 'focus', '--close-settings')
      expect(closed.body.result.overlays.settings).toBe(false)
      expect(closed.body.result.overlays.settingsPage.visible).toBe(false)
      expect(field.value).toBe('Original unsaved profile')
      expect(document.activeElement).toBe(outside)
      const mixed = await invoke('app', 'focus', '--settings-section', 'profile', '--surface', 'space')
      expect(mixed.body).toMatchObject({ ok: false, error: { code: 'INVALID_CLI_ARGUMENT' } })
      expect(requests).toEqual(['focus', 'focus', 'inspect.client', 'focus', 'focus'])
      for (const operation of lifecycle) expect(operation).not.toHaveBeenCalled()
    } finally { await client.dispose(); await server.stop(); await rm(directory, { recursive: true }) }
  }, 30_000)
  it('preserves the real Mote caret and composition while hidden main input is reported unavailable', async () => {
    // A human opening first exercises transition from the Panel's normal focus policy.
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Settings"]')!.click()); await settle()
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Search settings"]'))
    const { input } = await arrangePrimaryInputMote()
    expect(input).not.toBeNull()
    input.focus()
    const selection = document.getSelection()!, text = input.firstChild!.firstChild
    expect(text).not.toBeNull()
    const range = document.createRange(); range.setStart(text!, 2); range.setEnd(text!, 5)
    selection.removeAllRanges(); selection.addRange(range)
    const focus = vi.spyOn(input, 'focus'), blur = vi.spyOn(input, 'blur')
    const composition = vi.fn(); input.addEventListener('compositionend', composition)
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '组' }))
    const first = await control({ kind: 'settings', sectionId: 'overview' })
    expect(first.input).toMatchObject({ outcome: 'preserved', after: { scope: 'floating', ownerKind: 'composer' } })
    expect(document.activeElement).toBe(input)
    expect(selection.getRangeAt(0).startContainer).toBe(text); expect(selection.getRangeAt(0).startOffset).toBe(2)
    expect(selection.getRangeAt(0).endOffset).toBe(5)
    expect(focus).not.toHaveBeenCalled(); expect(blur).not.toHaveBeenCalled(); expect(composition).not.toHaveBeenCalled()
    await control({ kind: 'settings', sectionId: 'appearance' })
    expect(document.activeElement).toBe(input)
    expect(focus).not.toHaveBeenCalled(); expect(blur).not.toHaveBeenCalled(); expect(composition).not.toHaveBeenCalled()
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组' }))
    const closed = await control({ kind: 'settings', sectionId: null })
    expect(closed.overlays.settings).toBe(false)
    expect(document.activeElement).toBe(input); expect(focus).not.toHaveBeenCalled()
    await control({ kind: 'space', regionId: 'source-region' }, 'target')
    const mainInput = container.querySelector<HTMLElement>('[data-workbench-region-id="source-region"] .xterm-helper-textarea')!
    expect(document.activeElement).toBe(mainInput)
    const hidden = await control({ kind: 'settings', sectionId: 'overview' })
    expect(hidden.input.outcome).toBe('unavailable')
    expect(hidden.input.after.inert).toBe(true)
    expect(useAppStore.getState().agentComposerDrafts[source.id]).toBe('Unsent original draft')
  })
})


it('source-qualified Goal links distinguish stores on one real semantic Runtime and survive its original process restart', async () => {
  const fixture = await goalLinkOwnerFixture()
  try {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    const first = await fixture.open('original')
    vi.spyOn(api.goals, 'execute').mockImplementation(request => callPublicGoalControl(request, (method, input) => first.client.call(method, input as never)))
    await seedStoredDemand(openDemandStore({ root: first.root }), { id: 'exact', title: 'Original source Goal' })
    const a = { goal: (await first.client.call('goal.inspect', { goalId: 'exact' })).goal! }
    await act(async () => useAppStore.setState({ demands: { exact: { ...publicGoalRecord(a.goal), source: 'default-topic' } } }))
    const second = await fixture.open('other')
    const listProof = JSON.parse(await readFile(join(fixture.native.env.AGENTMUX_STATE_DIRECTORY!, 'goal-list-proof.json'), 'utf8'))
    expect(listProof).toMatchObject({ scope: 'original', items: [{ id: 'exact', title: 'Original source Goal' }] })
    expect(listProof.items[0].address).toBeDefined()
    await seedStoredDemand(openDemandStore({ root: second.root }), { id: 'exact', title: 'Other source Goal' })
    const b = { goal: (await second.client.call('goal.inspect', { goalId: 'exact' })).goal! }
    expect(a.goal.address).toBeDefined(); expect(b.goal.address).toBeDefined()
    const address = a.goal.address!, other = b.goal.address!
    expect(address.runtimeId).toBe(fixture.native.owner.runtimeId)
    expect(address.runtimeId).not.toBe(fixture.native.owner.ownerInstanceId)
    expect(address.namespace).not.toBe(other.namespace)
    expect(other.runtimeId).toBe(address.runtimeId)
    expect(JSON.stringify(address)).not.toContain(first.root)
    const request = parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'original-reading', operation: 'focus',
      target: { kind: 'goal', goalId: 'exact', runtimeId: address.runtimeId, namespace: address.namespace, section: 'plan' }, inputPolicy: 'preserve' })
    if (request.operation !== 'focus') throw Error('Expected the original Goal focus request')
    const before = useAppStore.getState()
    const outcome = await control(request.target).then(result => ({ result }), error => ({ error: String(error) }))
    expect(outcome).not.toHaveProperty('error')
    const rejected = 'result' in outcome ? outcome.result! : undefined
    expect(rejected!.navigation.state).toBe('rejected')
    expect(rejected!.issues.some(issue => issue.code === 'GOAL_SOURCE_UNCONFIRMED')).toBe(true)
    expect(useAppStore.getState().selectedDemandId).toBe(before.selectedDemandId)
    expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    const falseBinding = deriveBoundGoalId(address.runtimeId, address.namespace, 'different-creation')
    await seedStoredDemand(openDemandStore({ root: second.root }), { id: falseBinding, title: 'Stored ID without the original binding' })
    const short = await control({ kind: 'goal', goalId: falseBinding, bound: true })
    expect(short.navigation.state).toBe('rejected')
    expect(short.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'GOAL_SOURCE_UNCONFIRMED' })]))
    expect(useAppStore.getState().selectedDemandId).toBe(before.selectedDemandId)
    const oldOwner = fixture.native.owner
    await fixture.open('original')
    const read = await first.client.call('goal.inspect', { goalId: 'exact' })
    expect(fixture.native.owner.runtimeId).toBe(oldOwner.runtimeId)
    expect(fixture.native.owner.ownerInstanceId).not.toBe(oldOwner.ownerInstanceId)
    expect(read.goal!.address).toEqual(address)
    expect((await control(request.target)).navigation.state).not.toBe('rejected')
    await act(async () => useAppStore.setState({ demands: { exact: { ...publicGoalRecord(b.goal), source: 'default-topic' } } }))
    const bare = await control({ kind: 'goal', goalId: 'exact' })
    expect(bare.navigation.state).toMatch(/applied|unchanged/u)
    await vi.waitFor(() => expect(container.querySelector('[data-goal-detail-id="exact"]')?.textContent).toContain('Other source Goal'))
  } finally { await fixture.close() }
}, 60_000)

it('confirms the private owner Goal short root only after its exact reading position is visible', async () => {
  const owner = await openHostGoalTransport({ config, runtime: () => ({
    ownerIdentity: () => ({ runtimeId: 'private-desktop-short-root' }),
    client: { readAgentInputEpoch: async () => undefined }
  }) as unknown as AgentMuxHeadlessRuntime })
  try {
    const { goal: original } = await owner.rpc.call('goal.create', {
      title: 'The original short-link Goal', operationId: 'desktop-short-root', risk: 'low', confirmation: 'user'
    })
    const address = original.address!
    expect(address.goalUrl).toBe(`amux://goal/${original.id}`)
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    let readingFits = false
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function(this: HTMLElement) {
      const top = !readingFits && this.hasAttribute('data-goal-reading-section') ? 900 : 0
      return { x: 0, y: top, top, left: 0, right: 600, bottom: top + 400, width: 600, height: 400, toJSON: () => ({}) }
    })
    const before = useAppStore.getState()
    const ingress = new SpatialLinkIngress()
    ingress.ready(async (request, signal) => {
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(request, signal) })
      return await pending
    }, vi.fn())
    const target = { goalId: original.id, runtimeId: address.runtimeId, namespace: address.namespace }
    let finished = false
    const opening = ingress.receive(address.goalUrl).then(result => { finished = true; return result })
    const overview = '[data-goal-reading-section="overview"]'
    await vi.waitFor(() => expect(container.querySelector(overview)?.getAttribute('data-goal-reading-id')).toBe(original.id))
    const body = container.querySelector<HTMLElement>(overview)!
    expect(body.dataset.goalReadingRuntime).toBe(address.runtimeId)
    expect(body.dataset.goalReadingNamespace).toBe(address.namespace)
    expect(body.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
    expect(readGoalReadingPresentation(target)).toBeNull()
    await settle()
    const reportedBeforeVisible = finished
    readingFits = true
    expect(readGoalReadingPresentation(target)).toMatchObject(target)
    desktopPresentationCommitted()
    expect(await opening).toBeNull()
    expect(reportedBeforeVisible, 'a successful surface layout alone cannot confirm the original Goal').toBe(false)

    const originalRead = await owner.rpc.call('goal.inspect', { goalId: original.id })
    const { creationOrigin: _origin, ...namesake } = originalRead.goal!
    const otherAddress = formatGoalAddress(original.id, address.runtimeId, 'different-store')
    owner.execute.mockImplementationOnce(request => callPublicGoalControl(request, async () => ({
      ...originalRead, goal: { ...namesake, address: otherAddress, title: 'Unbound namesake' }
    })))
    expect(await ingress.receive(address.goalUrl)).toContain('GOAL_SOURCE_UNCONFIRMED')
    expect(useAppStore.getState().selectedDemandId).toBe(original.id)
    expect(container.querySelector('[data-goal-detail-id]')?.textContent).toContain(original.title)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(useAppStore.getState().tabs).toEqual(before.tabs)
    expect(useAppStore.getState().layouts).toEqual(before.layouts)
  } finally { await owner.dispose() }
})

it('copied Goal plan links, active Ticket links and the real CLI reveal the original graph without creating work or stealing the retained draft', async () => {
  const fixture = await goalLinkOwnerFixture(), owner = await fixture.open('original')
  let server: AgentMuxControlServer | undefined, client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'stop')]
  try {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function(this: HTMLElement) {
      const reading = this.closest<HTMLElement>('[data-goal-reading-section]')
      const base = reading?.dataset.goalReadingSection === 'plan' ? 900 : reading?.dataset.goalReadingSection === 'activity' ? 1800 : 100
      const top = reading ? base - (this.closest<HTMLElement>('.goals-detail')?.scrollTop ?? 0) : 0
      return { x: 0, y: top, top, left: 0, right: 600, bottom: top + 400, width: 600, height: 400, toJSON: () => ({}) }
    })
    vi.spyOn(api.goals, 'execute').mockImplementation(request => callPublicGoalControl(request, (method, input) => owner.client.call(method, input as never)))
    const created = await owner.client.call('goal.create', { title: 'An addressable Goal', risk: 'low', confirmation: 'user' })
    const goalId = created.goal.id, address = created.goal.address!
    expect(address.goalUrl).toBe('amux://goal/' + goalId)
    expect(address.planUrl).toBe(address.goalUrl + '/plan')
    if (process.env.GOAL_LINK_EVIDENCE) await appendFile(process.env.GOAL_LINK_EVIDENCE, JSON.stringify({ phase: 'empty-original-goal', goal: created.goal, config, owner: fixture.native.owner }) + '\n')
    await act(async () => useAppStore.setState({ demands: { [goalId]: { ...publicGoalRecord(created.goal), source: 'default-topic' } }, selectedDemandId: null }))
    const writes = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    const requests: AgentMuxControlRequest[] = []
    const execute = async (request: AgentMuxControlRequest, signal?: AbortSignal) => {
      requests.push(request)
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(request, signal); await Promise.resolve() })
      return pending
    }
    const ingress = new SpatialLinkIngress(), issues = vi.fn()
    ingress.ready(execute, issues)
    // Exercise the cold App entry first, including the lazy surface's pending-to-visible transition.
    await confirmColdPresentation(await control({ kind: 'goal', goalId }), `[data-goal-detail-id="${goalId}"]`)
    const originalGoal = { goalId, runtimeId: address.runtimeId, namespace: address.namespace }
    await vi.waitFor(() => expect(readGoalReadingPresentation(originalGoal)).toEqual({ ...originalGoal, section: 'overview' }))
    await act(async () => useAppStore.getState().setMainSurface('survey'))
    await settle()
    await ingress.receive(address.goalUrl)
    expect(issues).not.toHaveBeenCalled()
    const copy = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Copy plan link')
    expect(copy).toBeDefined(); await act(async () => copy!.click())
    expect(writes).toHaveBeenCalledWith(address.planUrl)
    await act(async () => useAppStore.getState().setMainSurface('survey'))
    await settle()
    outside.focus(); outside.value = 'Original unsent draft'; outside.setSelectionRange(2, 7)
    const original = useAppStore.getState()
    await ingress.receive(writes.mock.calls[0]![0])
    expect(issues).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Execution graph"] [data-goal-plan-origin]')).not.toBeNull()
    expect(container.querySelector<HTMLElement>('.goals-detail')!.scrollTop).toBeGreaterThan(0)
    expect(document.activeElement).toBe(outside); expect(outside.value).toBe('Original unsent draft')
    expect([outside.selectionStart, outside.selectionEnd]).toEqual([2, 7])
    expect(useAppStore.getState().agentFocus).toBe(original.agentFocus)
    const proposal = { summary: 'Read the original plan', criteria: [{ id: 'read', text: 'The original graph is visible' }], openQuestions: [] }
    await owner.client.call('goal.update', { goalId, patch: { alignment: proposal } })
    const published = await owner.client.call('goal.plan.revise', { goalId, revision: { operationId: 'original-plan', expectedRevision: 0, alignmentRevision: 1,
      nodes: [{ id: 'read', title: 'Read original graph', outcome: 'The original graph is visible', criterionIds: ['read'], dependsOn: [], check: 'Inspect the original graph', executor: null }] } })
    const readId = published.plan!.nodes[0]!.id
    const saved = await owner.client.call('goal.inspect', { goalId })
    if (process.env.GOAL_LINK_EVIDENCE) await appendFile(process.env.GOAL_LINK_EVIDENCE, JSON.stringify({ phase: 'saved-original-goal', goal: saved.goal, config, owner: fixture.native.owner }) + '\n')
    await act(async () => useAppStore.setState({ demands: { [goalId]: { ...publicGoalRecord(saved.goal!), source: 'default-topic' } } }))
    const cliDirectory = join(fixture.directory, 'cli'); await mkdir(cliDirectory)
    const cli = join(cliDirectory, 'amux.mjs'), require = createRequire(import.meta.url), core = dirname(require.resolve('../../../packages/core/package.json'))
    await symlink(join(core, 'node_modules'), join(cliDirectory, 'node_modules'), 'dir')
    await require(join(core, 'node_modules/esbuild')).build({ entryPoints: [join(core, 'src/agentmux.ts')], outfile: cli, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent', plugins: [goalLinkBuildPlugin('actual-public-CLI')] })
    server = new AgentMuxControlServer({ socketPath: join(fixture.directory, 'desktop.sock'), coreClients: () => [], execute: (request, _name, context) => execute(request, context?.signal) })
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const receipt = await client.call('goal.focus', { goalId, runtimeId: address.runtimeId, namespace: address.namespace, section: 'plan' })
    expect(receipt.presentation.goal).toEqual({ goalId, runtimeId: address.runtimeId, namespace: address.namespace, section: 'plan' })
    const cliCall = async (args: string[]) => {
      const child = spawn(process.execPath, [cli, '--endpoint', 'unix:' + server!.path, ...args], { env: objectCliEnvironment(fixture.directory), stdio: ['ignore', 'pipe', 'pipe'] })
      return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        let stdout = '', stderr = ''; const deadline = setTimeout(() => { child.kill(); reject(Error('The exact Goal CLI request exceeded its deadline.')) }, 10_000)
        child.stdout.on('data', value => { stdout += value }); child.stderr.on('data', value => { stderr += value }); child.once('error', error => { clearTimeout(deadline); reject(error) })
        child.once('close', code => { clearTimeout(deadline); resolve({ code, stdout, stderr }) })
      })
    }
    const requestsBeforeDiscovery = requests.length
    const help = await cliCall(['goal', 'focus', '--help']), skill = await cliCall(['goal', '--skill']), spaceSkill = await cliCall(['space', '--skill'])
    expect(help.code, help.stderr).toBe(0); expect(help.stdout).toContain('--namespace ID'); expect(help.stdout).toContain('--section plan')
    expect(skill.code, skill.stderr).toBe(0); expect(skill.stdout).toContain('goal.address'); expect(skill.stdout).toContain('presentation.goal')
    expect(skill.stdout).toContain('goal plan verify')
    expect(spaceSkill.code, spaceSkill.stderr).toBe(0); expect(spaceSkill.stdout).toContain('capsule, mote, host and goal'); expect(spaceSkill.stdout).toContain('goal inspect --link URL')
    expect(requests).toHaveLength(requestsBeforeDiscovery)
    const result = await cliCall(['goal', 'focus', '--link', address.planUrl])
    const plan = await owner.client.call('goal.plan', { goalId })
    const [ticketUrl] = plan.ticketLinks ?? []
    expect(ticketUrl, 'the link must preserve the original Ticket ID').toBe(address.goalUrl + '#T-' + readId)
    const namesake = formatGoalAddress(goalId, address.runtimeId, address.namespace)
    expect(namesake.goalUrl).toContain('?runtime=')
    const rejectedTicket = await ingress.receive('amux://goal/' + deriveBoundGoalId(address.runtimeId, address.namespace, 'another-original') + '#T-' + readId)
    expect(rejectedTicket, 'a namesake without the original binding cannot receive a short Ticket link').toContain('GOAL_SOURCE_UNCONFIRMED')
    const preserved = { value: outside.value, start: outside.selectionStart, end: outside.selectionEnd }
    const ticketReply = await cliCall(['goal', 'focus', '--link', ticketUrl!])
    expect(ticketReply.code, 'the original Ticket must be visibly selected and revealed: ' + ticketReply.stderr).toBe(0)
    expect(JSON.parse(ticketReply.stdout).result.presentation.goal).toEqual({
      goalId, runtimeId: address.runtimeId, namespace: address.namespace, section: 'plan', nodeId: readId,
    })
    const ticket = container.querySelector(`[data-goal-plan-node="${readId}"]`)
    expect(ticket?.querySelector('[aria-expanded="true"]')).toBeTruthy()
    expect(container.querySelector(`[data-goal-plan-detail="${readId}"]`)).toBeTruthy()
    expect(document.activeElement).toBe(outside)
    expect({ value: outside.value, start: outside.selectionStart, end: outside.selectionEnd }).toEqual(preserved)
    expect(await ingress.receive(ticketUrl!)).toBeNull()
    const ticketSelector = `[data-active-ticket="${readId}"]`
    const openObject = vi.spyOn(api.ui, 'openObjectLink').mockImplementation(async url => {
      const issue = await ingress.receive(url)
      if (issue) throw Error(issue)
    })
    const readTickets = vi.spyOn(api.demands, 'delegation').mockImplementation(async (method, input) => owner.client.call(method, input))
    let invalidateTickets: (() => void) | undefined
    vi.spyOn(api.demands, 'onChanged').mockImplementation(listener => {
      invalidateTickets = () => listener([goalId], false)
      return () => { invalidateTickets = undefined }
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Back to goals"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-surface-mode="tickets"]')!.click())
    const queue = await owner.client.call('goal.plan.active', { view: 'manage' })
    expect(queue.goals[0]?.nodes.map(node => node.nodeId)).toContain(readId)
    await vi.waitFor(() => expect(container.querySelector(ticketSelector)?.textContent ?? '',
      container.querySelector('[aria-label="Active tickets"]')?.textContent).toContain('Read original graph'))
    expect(readTickets).toHaveBeenCalledWith('goal.plan.active', { view: 'manage' })
    expect(container.querySelector(ticketSelector)?.textContent).toContain(created.goal.title)
    const search = container.querySelector<HTMLInputElement>('[aria-label="Search tickets"]')!
    const changeSearch = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await changeSearch('No matching item')
    expect(container.querySelector(ticketSelector)).toBeNull()
    await changeSearch('Read original graph')
    expect(container.querySelector(ticketSelector)).toBeTruthy()
    readTickets.mockRejectedValueOnce(Error('Active index unavailable'))
    await act(async () => { invalidateTickets!() })
    await vi.waitFor(() => expect(container.textContent).toContain('Active index unavailable'))
    expect(container.querySelector(ticketSelector)).toBeTruthy()
    const refresh = [...container.querySelectorAll('button')].find(button => button.textContent === 'Refresh tickets')!
    await act(async () => refresh.click())
    await vi.waitFor(() => expect(container.textContent).not.toContain('Active index unavailable'))
    await act(async () => container.querySelector<HTMLButtonElement>(ticketSelector)!.click())
    expect(openObject).toHaveBeenCalledWith(namesake.goalUrl + '#T-' + readId)
    await vi.waitFor(() => expect(container.querySelector(`[data-goal-plan-detail="${readId}"]`)).toBeTruthy())
    const originalNode = plan.plan!.nodes[0]!
    const revised = await owner.client.call('goal.plan.revise', { goalId,
      revision: { operationId: 'add-second-ticket', expectedRevision: 1, alignmentRevision: 1, nodes: [
        { ...originalNode, id: 'another', title: 'Another Ticket' }, { ...originalNode, title: 'Renamed original Ticket', cancelled: true },
        { ...originalNode, id: 'third', title: 'A third Ticket' },
      ] },
    })
    const [second, preservedId, first] = revised.plan!.nodes.map(node => node.id)
    expect(preservedId).toBe(readId)
    expect(new Set([second, preservedId, first]).size).toBe(3)
    expect(revised.ticketLinks, 'links must carry the exact issued node ID in any publication order').toEqual([
      address.goalUrl + '#T-' + second, ticketUrl, address.goalUrl + '#T-' + first,
    ])
    const short = await owner.client.call('goal.create', { title: 'An owner-bound Goal', risk: 'low', confirmation: 'user', operationId: 'owner-bound-goal' })
    await owner.client.call('goal.update', { goalId: short.goal.id, patch: { alignment: proposal } })
    const shortPlan = await owner.client.call('goal.plan.revise', { goalId: short.goal.id,
      revision: { operationId: 'compact-ticket', expectedRevision: 0, alignmentRevision: 1, nodes: [originalNode] },
    })
    const shortId = shortPlan.plan!.nodes[0]!.id
    expect(shortPlan.ticketLinks).toEqual(['amux://goal/' + short.goal.id + '#T-' + shortId])
    expect(await ingress.receive(shortPlan.ticketLinks![0]!)).toBeNull()
    expect(container.querySelector(`[data-goal-plan-node="${shortId}"] [aria-expanded="true"]`)).toBeTruthy()
    expect(await ingress.receive(ticketUrl!)).toBeNull()
    const readOwner = vi.mocked(api.goals.execute).getMockImplementation()!
    let releaseTicket!: () => void, reachedTicket!: () => void
    const heldTicket = new Promise<void>(resolve => { releaseTicket = resolve })
    const ticketStarted = new Promise<void>(resolve => { reachedTicket = resolve })
    vi.mocked(api.goals.execute).mockImplementationOnce(async request => {
      const response = await readOwner(request)
      reachedTicket()
      await heldTicket
      return response
    })
    const delayedTicket = ingress.receive(ticketUrl!)
    await ticketStarted
    try {
      await act(async () => container.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${second}"] .goal-plan-node__head`)!.click())
      releaseTicket()
      expect(await delayedTicket, 'a late Ticket link must preserve the later node choice').toContain('NAVIGATION_CHANGED')
      expect(container.querySelector(`[data-goal-plan-node="${second}"] [aria-expanded="true"]`)).toBeTruthy()
    } finally { releaseTicket() }
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result.presentation.goal).toEqual(receipt.presentation.goal)
    expect(container.querySelector(`[data-goal-plan-node="${readId}"]`)).not.toBeNull()
    const editor = container.querySelector<HTMLTextAreaElement>('[aria-label="Goal title"]')!
    const { editGoalDraft } = await import('../src/renderer/src/lib/goal-edit-drafts')
    await act(async () => editGoalDraft(goalId, 'title', 'A retained local edit'))
    await ingress.receive(address.planUrl)
    expect(container.querySelector('[aria-label="Goal title"]')).toBe(editor)
    expect(editor.value).toBe('A retained local edit')
    const invoke = vi.mocked(api.goals.execute).getMockImplementation()!
    for (const choice of ['activity', 'overview'] as const) {
      await chooseGoalSection(container, 'overview')
      const detail = container.querySelector<HTMLElement>('.goals-detail')!, originalScroll = detail.scrollTop
      let release!: () => void, reached!: () => void
      const held = new Promise<void>(resolve => { release = resolve }), reachedSource = new Promise<void>(resolve => { reached = resolve })
      vi.mocked(api.goals.execute).mockImplementationOnce(async request => { const read = await invoke(request); reached(); await held; return read })
      const pending = ingress.receive(address.planUrl)
      await reachedSource; await settle()
      expect(useAppStore.getState().goalReadingEntry?.phase).toBe('pending')
      expect(detail.scrollTop, 'A pending source read cannot reveal the plan before confirmation').toBe(originalScroll)
      await chooseGoalSection(container, choice)
      expect(useAppStore.getState().goalReadingEntry).toBeNull()
      const selectedScroll = detail.scrollTop, draft = useAppStore.getState().goalEditDrafts[goalId]
      try { release(); expect(await pending).toContain('NAVIGATION_CHANGED') } finally { release() }
      expect(detail.scrollTop).toBe(selectedScroll)
      expect(useAppStore.getState().goalEditDrafts[goalId]).toBe(draft)
      expect(container.querySelector('[aria-label="Goal title"]')).toBe(editor)
    }
    let release!: () => void, reached!: () => void
    const held = new Promise<void>(resolve => { release = resolve }), sourceReached = new Promise<void>(resolve => { reached = resolve })
    vi.mocked(api.goals.execute).mockImplementationOnce(async request => { const read = await invoke(request); reached(); await held; return read })
    const delayed = ingress.receive(address.planUrl)
    await sourceReached
    await act(async () => useAppStore.getState().setMainSurface('recall'))
    const later = useAppStore.getState()
    try { release(); expect(await delayed).toContain('NAVIGATION_CHANGED') } finally { release() }
    expect(useAppStore.getState().mainSurface).toBe('recall')
    expect(useAppStore.getState().agentFocus).toBe(later.agentFocus)
    expect(useAppStore.getState().goalEditDrafts[goalId]).toEqual(later.goalEditDrafts[goalId])

    expect(requests.every(request => request.operation === 'focus')).toBe(true)
    expect((await owner.client.call('goal.inspect', { goalId })).goal!.plan).toEqual(revised.plan)
    for (const action of lifecycle) expect(action).not.toHaveBeenCalled()
    await owner.client.call('goal.delete', { goalId, confirmation: 'delete' })
    await expect(owner.client.call('goal.create', {
      goalId, title: 'Namesake after removal', risk: 'low', confirmation: 'user', operationId: 'namesake-create',
    } as never)).rejects.toThrow('allocates Goal IDs')
    if (!address.creationOperationId) throw Error('The original Goal creation operation is required')
    await expect(owner.client.call('goal.create', {
      title: 'An addressable Goal', risk: 'low', confirmation: 'user', operationId: address.creationOperationId,
    })).rejects.toThrow('belongs to a removed Goal')
    expect(await ingress.receive(ticketUrl!)).toContain('GOAL_SOURCE_UNCONFIRMED')
  } finally { await client?.dispose(); await server?.stop(); await fixture.close() }
}, 60_000)


it('malformed optional diagnostics never hide a real owner Goal or its valid original address', async () => {
  const fixture = await goalLinkOwnerFixture()
  try {
    const owner = await fixture.open('original')
    await seedStoredDemand(openDemandStore({ root: owner.root }), { id: 'original', title: 'A real original Goal' })
    const read = await callPublicGoalControl({ schemaVersion: 5, requestId: 'metadata-original', operation: 'demand.show', demandId: 'original' },
      (method, input) => owner.client.call(method, input as never))
    if (read.operation !== 'demand.show' || !read.demand) throw Error('The real original Goal read is required')
    expect(read.demand.address).toBeDefined()
    for (const issue of [7, { message: 'A malformed optional diagnostic' }]) for (const includeAddress of [true, false]) {
      const { address: originalAddress, ...body } = read.demand
      let parsed: ReturnType<typeof parseAgentMuxControlReceipt> | undefined, failure: unknown
      try { parsed = parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'metadata-reading', operation: 'demand.show', ok: true,
        result: { demand: { ...body, ...(includeAddress ? { address: originalAddress } : {}), addressIssue: issue }, goalContinuations: [] } }) } catch (error) { failure = error }
      expect(failure, 'An optional address diagnostic cannot hide the original Goal').toBeUndefined()
      expect(parsed?.ok).toBe(true)
      if (parsed?.ok && parsed.operation === 'demand.show') {
        expect(parsed.result.demand).toMatchObject({ id: read.demand.id, title: read.demand.title })
        if (includeAddress) expect(parsed.result.demand?.address).toEqual(originalAddress)
        else { expect(parsed.result.demand?.address).toBeUndefined(); expect(parsed.result.demand?.addressIssue).toContain('unconfirmed') }
      }
    }
  } finally { await fixture.close() }
}, 60_000)

it('an actual Goal focus receipt rejects another presented Goal while preserving the legacy bare receipt', async () => {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
  const { operation, ...body } = await control({ kind: 'goal', goalId: 'exact' })
  expect(body.navigation.state).toMatch(/applied|unchanged/u)
  expect(body.presentation.goal?.goalId).toBe('exact')
  const frame = { schemaVersion: 5, requestId: 'original-goal-reading', operation, ok: true, result: body }
  expect(() => parseAgentMuxControlReceipt(frame)).not.toThrow()
  const other = { ...body, presentation: { ...body.presentation, goal: { ...body.presentation.goal, goalId: 'another-goal' } } }
  expect(() => parseAgentMuxControlReceipt({ ...frame, result: other })).toThrow('Goal receipt target is mismatched')
  const { goal: _reading, ...legacy } = body.presentation
  expect(() => parseAgentMuxControlReceipt({ ...frame, result: { ...body, presentation: legacy } })).not.toThrow()
})

it('a literal self Goal keeps its original identity through copied links and the real focus CLI', async () => {
  const { parseAmuxObjectLink } = await import('@agentmux/core/sharing')
  const fixture = await goalLinkOwnerFixture(), owner = await fixture.open('original')
  let server: AgentMuxControlServer | undefined
  const lifecycle = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'stop')]
  try {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function(this: HTMLElement) {
      const reading = this.closest<HTMLElement>('[data-goal-reading-section]')
      const top = reading?.dataset.goalReadingSection === 'plan' ? 900 - (this.closest<HTMLElement>('.goals-detail')?.scrollTop ?? 0) : 0
      return { x: 0, y: top, top, left: 0, right: 600, bottom: top + 400, width: 600, height: 400, toJSON: () => ({}) }
    })
    vi.spyOn(api.goals, 'execute').mockImplementation(request => callPublicGoalControl(request, (method, input) => owner.client.call(method, input as never)))
    await seedStoredDemand(openDemandStore({ root: owner.root }), { id: 'self', title: 'A literal record identity' })
    const created = { goal: (await owner.client.call('goal.inspect', { goalId: 'self' })).goal! }
    expect(created.goal.id).toBe('self')
    const address = created.goal.address!
    expect(parseAmuxObjectLink(address.planUrl)).toMatchObject({ kind: 'goal', goalId: 'self' })
    await act(async () => useAppStore.setState({ demands: { self: { ...publicGoalRecord(created.goal), source: 'default-topic' } } }))
    const requests: AgentMuxControlRequest[] = []
    const execute = async (request: AgentMuxControlRequest, signal?: AbortSignal) => {
      requests.push(request)
      let pending!: Promise<AgentMuxControlResult>
      await act(async () => { pending = useAppStore.getState().executeControl(request, signal); await Promise.resolve() })
      return pending
    }
    const ingress = new SpatialLinkIngress(), issues = vi.fn(), writes = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    ingress.ready(execute, issues)
    await ingress.receive(address.goalUrl)
    expect(issues, 'A literal Goal ID cannot be rejected as a spatial self selector').not.toHaveBeenCalled()
    const copy = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Copy plan link')
    expect(copy).toBeDefined(); await act(async () => copy!.click())
    expect(writes).toHaveBeenCalledWith(address.planUrl)
    await ingress.receive(writes.mock.calls[0]![0])
    expect(issues).not.toHaveBeenCalled()
    expect(container.querySelector('[data-goal-detail-id="self"]')).not.toBeNull()
    expect(container.querySelector('[data-goal-plan-origin]')).not.toBeNull()
    server = new AgentMuxControlServer({ socketPath: join(fixture.directory, 'desktop.sock'), coreClients: () => [], execute: (request, _name, context) => execute(request, context?.signal) })
    await server.start()
    const cliDirectory = join(fixture.directory, 'cli'); await mkdir(cliDirectory)
    const cli = join(cliDirectory, 'amux.mjs'), require = createRequire(import.meta.url), core = dirname(require.resolve('../../../packages/core/package.json'))
    await symlink(join(core, 'node_modules'), join(cliDirectory, 'node_modules'), 'dir')
    await require(join(core, 'node_modules/esbuild')).build({ entryPoints: [join(core, 'src/agentmux.ts')], outfile: cli, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent', plugins: [goalLinkBuildPlugin('actual-public-CLI')] })
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, '--endpoint', 'unix:' + server!.path, 'goal', 'focus', '--goal', 'self', '--runtime', address.runtimeId, '--namespace', address.namespace, '--section', 'plan'], { env: objectCliEnvironment(fixture.directory), stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''; const deadline = setTimeout(() => { child.kill(); reject(Error('The literal Goal CLI request exceeded its deadline.')) }, 10_000)
      child.stdout.on('data', value => { stdout += value }); child.stderr.on('data', value => { stderr += value }); child.once('error', error => { clearTimeout(deadline); reject(error) })
      child.once('close', code => { clearTimeout(deadline); resolve({ code, stdout, stderr }) })
    })
    expect(result.code, result.stderr).toBe(0)
    const receipt = JSON.parse(result.stdout)
    expect(receipt).toMatchObject({ ok: true, operation: 'goal.focus', result: { navigation: { requested: { goalId: 'self' }, selection: { goalId: 'self' } } } })
    expect(receipt.result.presentation.goal).toEqual({ goalId: 'self', runtimeId: address.runtimeId, namespace: address.namespace, section: 'plan' })
    expect(() => parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'spatial-reading', operation: 'focus', target: { kind: 'space', regionId: 'self' } })).toThrow('requires an exact ID')
    expect((await owner.client.call('goal.inspect', { goalId: 'self' })).goal!.plan).toBeUndefined()
    expect(requests.every(request => request.operation === 'focus')).toBe(true)
    for (const action of lifecycle) expect(action).not.toHaveBeenCalled()
  } finally { await server?.stop(); await fixture.close() }
}, 60_000)
