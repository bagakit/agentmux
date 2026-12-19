// @vitest-environment happy-dom
import { warmCandidates } from './helpers/reusable-shell-candidates'
import { fixturePath as _hygiene_fixturePath } from '../scripts/lib/fixture-values.mjs'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { deferred } from './helpers/deferred'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { sessionStopReceipt } from './helpers/session-stop-receipt'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { desktopUserDocument } from '../src/renderer/src/lib/desktop-user-state'
import { act, createElement } from 'react'
import { WorkbenchCloseRequests } from '../src/renderer/src/hooks/useWorkbenchTabsClose'
import { createClientUiRoot } from './helpers/client-ui-render'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'

vi.hoisted(async () => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  await import('../src/renderer/src/lib/api.js')
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
})

import type {
  AppConfig,
  BrowserSnapshot,
  SessionRecoveryResult,
  SessionSnapshot
} from '../src/shared/contracts.js'
import { api } from '../src/renderer/src/lib/api.js'
import { uniqueSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { terminalExecutionKey } from '../src/renderer/src/lib/session-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import {
  addWorkbenchRegion,
  createWorkbenchTab as createTab,
  initialWorkbenchRegionId,
  replaceWorkbenchRegion,
  titleWorkbenchSurface,
  workbenchSurfaces,
  type WorkbenchTab
} from '../src/renderer/src/lib/workbench-tabs.js'
import { checkpointSpatialWorkbench, useAppStore } from '../src/renderer/src/store.js'

import { warmLauncherId } from '../src/renderer/src/lib/warm-terminal-preview.js'

const initialState = useAppStore.getState()
const warmOwner = warmLauncherId({ tabGroupId: 'pane', regionId: initialWorkbenchRegionId('launcher-tab') })

const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [{ id: 'workspace', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}

function createWorkbenchTab(id: string, surface: Parameters<typeof createTab>[1]): WorkbenchTab {
  const spaceId = directoryIdentity('local', _hygiene_fixturePath('repo'))
  return { ...createTab(id, surface), space: { spaceId, zoneId: workspaceZoneId(spaceId, surface.workspaceId) } }
}

function launcherFixture(): WorkbenchTab {
  const tabId = 'launcher-tab'
  const launcher = createWorkbenchTab(tabId, {
    regionId: initialWorkbenchRegionId(tabId),
    kind: 'launcher',
    workspaceId: 'workspace'
  })
  useAppStore.setState({
    config,
    activeWorkspaceId: 'workspace',
    tabs: { [launcher.id]: launcher },
    layouts: { workspace: createWorkspaceLayout('pane', [launcher.id]) }
  })
  return launcher
}

function terminalSession(id: string): Extract<SessionSnapshot, { kind: 'terminal' }> {
  return {
    id,
    kind: 'terminal',
    providerId: null,
    hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"),
    label: 'Terminal',
    createdAt: fixtureEpoch(1),
    updatedAt: fixtureEpoch(1),
    processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: fixtureEpoch(1) },
    latestOutputBytes: 0,
    control: {
      kind: 'terminal',
      hostId: 'local',
      runId: id,
      run: { runId: id }
    }
  }
}

function agentSession(id: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    ...terminalSession(id),
    kind: 'agent',
    agentSessionUpdatedAt: fixtureEpoch(1),
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    providerId: 'codex',
    executorId: 'codex',
    label: 'Codex',
    control: {
      kind: 'agent',
      hostId: 'local',
      agentSessionId: id,
      run: { runId: id }
    }
  }
}

function browserSurface(regionId: string, browserId = `browser:${regionId}`) {
  return {
    id: browserId,
    navigationId: `${browserId}:navigation`,
    regionId,
    kind: 'browser' as const,
    mode: 'normal' as const,
    agent: null,
    workspaceId: 'workspace',
    browserId,
    url: 'about:blank',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    viewport: 'responsive' as const,
    profileId: 'default',
    driving: false,
    appLinkPrompt: null,
    error: null
  }
}

type TerminalPort = NonNullable<Parameters<typeof connectWorkbenchCloseApiOwner>[0]>
type TerminalStop = Parameters<TerminalPort['stop']>[0]
const runtime = { runtimeId: 'original-runtime', instanceId: 'original-native', buildIdentity: 'fixture-build', protocolVersion: 1 }
function terminalReceipt(request: TerminalStop): Awaited<ReturnType<TerminalPort['stop']>> {
  return { ...request, runtime, actor: { kind: 'user', id: 'private-ui-person' }, nativeOperationId: request.operationId,
    phase: 'settled', outcome: 'applied', diskDurability: 'confirmed',
    acknowledgement: { kind: 'stop', runId: request.target.run.runId, disposition: 'graceful', state: 'exited' } }
}
const stopTerminal = vi.fn<TerminalPort['stop']>(async request => terminalReceipt(request))
const releases: Array<() => void> = []
function holdEffect() {
  const started = deferred<void>()
  const pending = deferred<void>()
  releases.push(pending.resolve)
  return {
    started: started.promise,
    wait() {
      started.resolve()
      return pending.promise
    },
    resolve: pending.resolve
  }
}
function holdTerminalStop() {
  const pending = holdEffect()
  stopTerminal.mockImplementationOnce(async request => {
    await pending.wait()
    return terminalReceipt(request)
  })
  return pending
}
function removeTerminal(session: ReturnType<typeof terminalSession>) {
  useAppStore.getState().applyEvent({
    type: 'core',
    hostId: session.hostId,
    event: {
      type: 'run-removed',
      run: session.control.run,
      evidence: { source: 'user', observedAt: fixtureEpoch(1), run: session.control.run }
    }
  })
}
function prepareTabClose(tab: WorkbenchTab) {
  return useAppStore.getState().prepareWorkbenchClose({
    target: { kind: 'tab-occurrence', displayWorkspaceId: 'workspace', groupId: 'pane', tabId: tab.id },
    keepAgentSessions: false
  })
}
function expectNoStop() {
  expect(stopTerminal).not.toHaveBeenCalled()
  expect(api.sessions.stop).not.toHaveBeenCalled()
}
function expectTerminalStop(session: ReturnType<typeof terminalSession>) {
  expect(stopTerminal).toHaveBeenCalledExactlyOnceWith({
    action: 'terminal-stop', operationId: expect.stringMatching(/\S/), ownerInstanceId: runtime.instanceId,
    target: { hostId: session.hostId, runtimeId: runtime.runtimeId, run: session.control.run }
  })
  expect(api.sessions.stop).not.toHaveBeenCalled()
}

let userDirectory: string
let user: WorkbenchUserStateStore
let spatialDirectory: string
let spatial: AgentMuxSpatialStateStore
let closeOwner: Awaited<ReturnType<typeof connectWorkbenchCloseApiOwner>> | undefined
let disposeStore: (() => void) | undefined
async function initialize() {
  disposeStore = await useAppStore.getState().initialize()
  expect(useAppStore.getState().loading).toBe(false)
  expect(useAppStore.getState().error).toBeNull()
}
async function initializeClosing() {
  closeOwner = await connectWorkbenchCloseApiOwner({
    prepare: async ({ control }, operationId) => {
      if (control.kind !== 'terminal') throw new Error('Expected a raw Terminal')
      return { action: 'terminal-stop', operationId, ownerInstanceId: runtime.instanceId,
        target: { hostId: control.hostId, runtimeId: runtime.runtimeId, run: control.run } }
    },
    stop: stopTerminal
  })
  await initialize()
  expect(useAppStore.getState().workbenchSaveWarning).toBeNull()
}
async function withCloseRequests(run: () => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(createElement(WorkbenchCloseRequests)))
    await run()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
}
async function saveAgentView(tab: WorkbenchTab, session: ReturnType<typeof agentSession>) {
  const tabs = { [tab.id]: tab }
  const layouts = { workspace: createWorkspaceLayout('pane', [tab.id]) }
  await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ ...initialState, config, tabs, layouts, sessions: [session] }, []) })
  useAppStore.setState({ config, loading: true, activeWorkspaceId: 'workspace', restoredWorkbench: { tabs, layouts } })
}
beforeAll(async () => {
  userDirectory = await mkdtemp(join(tmpdir(), 'agentmux-lifecycle-user-'))
  user = new WorkbenchUserStateStore(join(userDirectory, 'user.json'))
})
afterAll(async () => {
  await rm(userDirectory, { recursive: true, force: true })
  vi.unstubAllGlobals()
})
beforeEach(async () => {
  // initialize reads Core durable positions before Renderer seed state. Each case owns its
  // original store; a previous case's saved Session must never become this case's missing fact.
  spatialDirectory = await mkdtemp(join(tmpdir(), 'agentmux-lifecycle-spatial-'))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  spatial = new AgentMuxSpatialStateStore(join(spatialDirectory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => spatial.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => spatial.retainDisplayLabels(input))
  await useAppStore.persist.rehydrate()
  expect(useAppStore.persist.hasHydrated()).toBe(true)
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ observedHostIds: ['local'], sessions: [], recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'timelineObservations').mockImplementation(async sources => sources.map(source => ({
    source, timeline: { agentSessionId: source.agentSessionId, revision: 0, items: [] }
  })))
  vi.spyOn(api.sessions, 'stop').mockImplementation(async (control, operationId) => {
    if (control.kind !== 'agent' || !operationId) throw new Error('Expected an approved Agent Stop operation')
    return sessionStopReceipt(control, operationId)
  })
  stopTerminal.mockReset()
})
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await closeOwner?.dispose()
  closeOwner = undefined
  if (disposeStore) await checkpointSpatialWorkbench()
  disposeStore?.()
  disposeStore = undefined
  useAppStore.setState(initialState, true)
  await desktopUserDocument.persistent.flush()
  vi.restoreAllMocks()
  await rm(spatialDirectory, { recursive: true, force: true })
})

describe('Session and Launcher lifecycle ownership', () => {
  it('fails initialization closed when the required Control contract is missing', async () => {
    const mutableApi: Partial<typeof api> = api
    const control = mutableApi.control
    const subscribeSessions = vi.spyOn(api.sessions, 'onEvent')
    const subscribeBrowsers = vi.spyOn(api.browser, 'onEvent')
    delete mutableApi.control

    try {
      await expect(useAppStore.getState().initialize()).rejects.toThrow('AgentMux Control API is unavailable')
    } finally {
      mutableApi.control = control!
    }

    expect(subscribeSessions).not.toHaveBeenCalled()
    expect(subscribeBrowsers).not.toHaveBeenCalled()
  })

  it('reattaches a running Agent Session and restores its View without recovery overlay across app restart', async () => {
    const running = agentSession('running-agent')
    const tab = createWorkbenchTab('running-view', {
      regionId: 'running-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: running.id
    })
    await saveAgentView(tab, running)
    const snapshot = vi.mocked(api.sessions.snapshot).mockResolvedValue({
      sessions: [running], observedHostIds: ['local'], recoveryCandidates: []
    })
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'reattachable', session: running })
    const launch = vi.spyOn(api.sessions, 'launchAgent')
    const input = vi.spyOn(api.sessions, 'write')

    await initialize()

    expect(recover).toHaveBeenCalledExactlyOnceWith(running.control, running.workspacePath, expect.stringMatching(/\S/), { trigger: 'startup' })
    expect(launch).not.toHaveBeenCalled()
    expect(input).not.toHaveBeenCalled()
    expect(api.sessions.stop).not.toHaveBeenCalled()
    expect(snapshot).toHaveBeenCalledOnce()
    const storedSession = useAppStore.getState().sessions.find((item) => item.id === running.id)
    expect(storedSession).toMatchObject({
      id: running.id,
      processState: 'running',
      status: { state: 'running' },
      control: {
        kind: 'agent',
        agentSessionId: running.id,
        run: { runId: running.id }
      }
    })
    expect(storedSession?.status.continuity).toBeUndefined()
    expect(useAppStore.getState().tabs[tab.id]?.regions['running-region']).toMatchObject({
      kind: 'agent',
      sessionId: running.id
    })
  })

  it('recovers a persisted Agent View whose exact Run disappeared before Desktop startup', async () => {
    const stale = agentSession('persisted-agent')
    const resumed = {
      ...stale,
      control: { ...stale.control, run: { runId: 'resumed-run' } }
    }
    const tab = createWorkbenchTab('persisted-view', {
      regionId: 'persisted-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: stale.id
    })
    await saveAgentView(tab, stale)
    const observedAt = fixtureEpoch(1)
    const snapshot = vi.mocked(api.sessions.snapshot)
      .mockResolvedValue({
        sessions: [],
        observedHostIds: ['local'],
        recoveryCandidates: [{
          agentSessionId: stale.id,
          hostId: stale.hostId,
          workspacePath: stale.workspacePath,
          providerId: 'codex',
          executorId: 'codex',
          capabilities: {
            terminal: true,
            timeline: 'streaming',
            permission: 'observe',
            providerResume: true,
            replyCorrelation: 'none'
          },
          label: stale.label,
          createdAt: stale.createdAt,
          updatedAt: stale.updatedAt,
          run: { ...stale.control.run },
          semanticStatus: { state: 'done', source: 'native-hook', observedAt, stateEnteredAt: observedAt }
        }]
      })
    const pending = deferred<SessionRecoveryResult>()
    const recover = vi.spyOn(api.sessions, 'recover').mockReturnValue(pending.promise)
    await initialize()
    expect(recover).toHaveBeenCalledExactlyOnceWith(stale.control, stale.workspacePath, expect.stringMatching(/\S/), { trigger: 'startup' })
    expect(useAppStore.getState().sessions).toMatchObject([{ control: stale.control, runUnobserved: true }])
    pending.resolve({ kind: 'resumed', session: resumed })
    await vi.waitFor(() => expect(useAppStore.getState().sessions).toEqual([resumed]))
    expect(snapshot).toHaveBeenCalledOnce()
    expect(useAppStore.getState().recoveryCandidates).toEqual([])
    expect(useAppStore.getState().tabs[tab.id]?.regions['persisted-region']).toMatchObject({
      kind: 'agent',
      sessionId: stale.id
    })
  })
})

describe('Workbench close ownership', () => {
  beforeEach(initializeClosing)

  it('keeps a late successful launch discoverable without recreating its closed Tab', async () => {
    const launcher = launcherFixture()
    const pending = deferred<SessionSnapshot>()
    vi.spyOn(api.sessions, 'launchTerminal').mockImplementation(async () => await pending.promise)
    const launch = useAppStore.getState().launchTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })
    const launchingTab = useAppStore.getState().tabs[launcher.id]
    const launchingSurface = launchingTab ? titleWorkbenchSurface(launchingTab) : null
    expect(launchingSurface).toMatchObject({ kind: 'terminal', phase: 'launching' })
    const sessionId = launchingSurface && (
      launchingSurface.kind === 'terminal' || launchingSurface.kind === 'agent'
    )
      ? launchingSurface.sessionId
      : ''

    await expect(useAppStore.getState().closeTab('workspace', 'pane', launcher.id)).resolves.toBe(true)
    const resolved = terminalSession(sessionId)
    pending.resolve(resolved)
    await launch

    expectNoStop()
    expect(useAppStore.getState().sessions).toContainEqual(resolved)
    expect(useAppStore.getState().tabs[launcher.id]).toBeUndefined()
  })

  it('does not restore Launcher after a closed launch fails', async () => {
    const launcher = launcherFixture()
    const pending = deferred<SessionSnapshot>()
    vi.spyOn(api.sessions, 'launchTerminal').mockImplementation(async () => await pending.promise)

    const launch = useAppStore.getState().launchTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', launcher.id)).resolves.toBe(true)
    pending.reject(new Error('launch failed'))

    await expect(launch).resolves.toBeUndefined()
    expect(useAppStore.getState().tabs[launcher.id]).toBeUndefined()
    expect(useAppStore.getState().error).toBeNull()
  })

  it('closes one View without stopping a Run shared by another View', async () => {
    const session = terminalSession('shared-run')
    const firstViewId = 'terminal-view-left'
    const firstView = createWorkbenchTab(firstViewId, {
      regionId: initialWorkbenchRegionId(firstViewId),
      kind: 'terminal' as const,
      phase: 'attached' as const,
      workspaceId: 'workspace',
      sessionId: session.id
    })
    const secondViewId = 'terminal-view-right'
    const secondView = createWorkbenchTab(secondViewId, {
      regionId: initialWorkbenchRegionId(secondViewId),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [firstView.id]: firstView, [secondView.id]: secondView },
      layouts: { workspace: createWorkspaceLayout('pane', [firstView.id, secondView.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', firstView.id)).resolves.toBe(true)

    const state = useAppStore.getState()
    expectNoStop()
    expect(state.sessions).toEqual([session])
    expect(state.tabs[firstView.id]).toBeUndefined()
    expect(state.tabs[secondView.id]).toEqual(secondView)
    expect(state.layouts.workspace?.groups[0]?.tabOrder).toEqual([secondView.id])
  })

  it('serializes concurrent closes so the final shared Terminal View stops its Run', async () => {
    const session = terminalSession('shared-run')
    const first = createWorkbenchTab('first-view', {
      regionId: 'first-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    const second = createWorkbenchTab('second-view', {
      regionId: 'second-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [first.id]: first, [second.id]: second },
      layouts: { workspace: createWorkspaceLayout('pane', [first.id, second.id]) }
    })
    const firstSave = holdEffect()
    const write = vi.mocked(api.ui.writeWorkbenchState).mockImplementationOnce(async value => {
      await firstSave.wait()
      return user.write(value)
    })
    await withCloseRequests(async () => {
      await act(async () => useAppStore.getState().requestCloseTab('workspace', 'pane', first.id))
      await act(async () => vi.waitFor(() => {
        expect(write).toHaveBeenCalled()
        expect(useAppStore.getState().closingWorkbenchViews[first.id]).toBeDefined()
      }))
      await act(async () => useAppStore.getState().requestCloseTab('workspace', 'pane', second.id))
      expect(useAppStore.getState().closeTabRequest?.tabId).toBe(second.id)
      expectNoStop()
      await act(async () => { firstSave.resolve(); await closeOwner!.settle() })
      await act(async () => closeOwner!.settle())
    })
    expect(useAppStore.getState().error).toBeNull()
    expect(useAppStore.getState().tabs).toEqual({})
    expectTerminalStop(session)
    expect(useAppStore.getState().layouts.workspace?.groups[0]?.tabOrder).toEqual([])
  })

  it('closes an exited Terminal View without issuing an invalid stop', async () => {
    const session = { ...terminalSession('exited-terminal'), processState: 'exited' as const }
    const tab = createWorkbenchTab('exited-view', {
      regionId: 'exited-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)

    expectNoStop()
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('releases a Terminal nested under a file-titled Tab', async () => {
    const session = terminalSession('nested-terminal')
    const tabId = 'file-view'
    const fileRegionId = 'file-region'
    const tab = addWorkbenchRegion(createWorkbenchTab(tabId, {
      regionId: fileRegionId,
      kind: 'file',
      workspaceId: 'workspace',
      path: 'README.md'
    }), fileRegionId, 'right', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)

    expectTerminalStop(session)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('stops a Terminal Run when its last Tab View closes', async () => {
    const session = terminalSession('terminal-run')
    const tabId = 'terminal-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)

    expectTerminalStop(session)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('does not resurrect a Tab when the stop event removes its Session projection first', async () => {
    const session = terminalSession('terminal-run')
    const tabId = 'terminal-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    const approved = await prepareTabClose(tab)
    const pendingStop = holdTerminalStop()
    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id, { approved })
    await Promise.race([pendingStop.started, close])
    expectTerminalStop(session)
    removeTerminal(session)
    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    pendingStop.resolve()

    await expect(close).resolves.toBe(false)
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: approved.operationId })
    expect(operation).toMatchObject({
      outcome: 'unknown',
      resources: [{ outcome: 'acknowledged', operationId: approved.plan.children[0]!.operationId }],
      clientProjection: { applied: false, removedRegions: [tab.layout.activeRegionId], retainedRegions: [] }
    })
    expect(useAppStore.getState().error).toContain('Original close is unknown')
    expect(useAppStore.getState().error).toContain(approved.operationId)

    expectTerminalStop(session)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(useAppStore.getState().layouts.workspace?.groups[0]?.tabOrder).toEqual([])
  })

  it('does not close a new Region added while its original Run is stopping', async () => {
    const session = terminalSession('terminal-run')
    const tabId = 'terminal-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingStop = holdTerminalStop()

    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
    await Promise.race([pendingStop.started, close])
    expectTerminalStop(session)
    useAppStore.setState((state) => ({
      tabs: {
        ...state.tabs,
        [tab.id]: addWorkbenchRegion(
          state.tabs[tab.id]!,
          tab.layout.activeRegionId,
          'right',
          {
            regionId: 'late-region',
            kind: 'launcher',
            workspaceId: 'workspace'
          }
        )
      }
    }))
    pendingStop.resolve()

    await expect(close).resolves.toBe(true)
    expectTerminalStop(session)
    expect(workbenchSurfaces(useAppStore.getState().tabs[tab.id]!)).toEqual([
      expect.objectContaining({ kind: 'launcher', regionId: 'late-region' })
    ])
    expect(useAppStore.getState().layouts.workspace?.groups[0]?.tabOrder).toEqual([tab.id])
    expect(useAppStore.getState().error).toBeNull()
  })

  it('waits for every mixed-resource cleanup after one cleanup fails', async () => {
    const session = terminalSession('mixed-terminal')
    const tabId = 'mixed-view'
    const terminalRegionId = 'terminal-region'
    const tab = addWorkbenchRegion(createWorkbenchTab(tabId, {
      regionId: terminalRegionId,
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), terminalRegionId, 'right', browserSurface('browser-region'))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingStop = holdEffect()
    const closeBrowser = vi.spyOn(api.browser, 'close').mockRejectedValue(new Error('browser close failed'))
    stopTerminal.mockImplementationOnce(async request => {
      await pendingStop.wait()
      removeTerminal(session)
      return terminalReceipt(request)
    })
    let settled = false

    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
      .finally(() => { settled = true })
    await vi.waitFor(() => {
      expectTerminalStop(session)
      expect(closeBrowser).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    })
    await expect(closeBrowser.mock.results[0]!.value).rejects.toThrow('browser close failed')
    expect(useAppStore.getState().closingWorkbenchViews[tab.id]).toBeDefined()
    expect(settled).toBe(false)
    pendingStop.resolve()
    await expect(close).resolves.toBe(false)
    expect(workbenchSurfaces(useAppStore.getState().tabs[tab.id]!)).toEqual([
      expect.objectContaining({ kind: 'browser', browserId: 'browser:browser-region' })
    ])
    expect(useAppStore.getState().error).toContain('Original close is partial')
    expect(useAppStore.getState().error).toContain('browser close failed')
  })

  it('keeps a same-id Region that attaches while its View cleanup is pending', async () => {
    const terminal = terminalSession('terminal-run')
    const agent = agentSession('pending-agent')
    const tabId = 'launching-view'
    const terminalRegionId = 'terminal-region'
    const launchingRegionId = 'launching-region'
    let tab = addWorkbenchRegion(createWorkbenchTab(tabId, {
      regionId: terminalRegionId,
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: terminal.id
    }), terminalRegionId, 'right', {
      regionId: launchingRegionId,
      kind: 'agent',
      phase: 'launching',
      workspaceId: 'workspace',
      sessionId: agent.id
    })
    tab = addWorkbenchRegion(tab, launchingRegionId, 'down', browserSurface('browser-region'))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [terminal],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingBrowserClose = holdEffect()
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(pendingBrowserClose.wait)

    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
    await Promise.race([pendingBrowserClose.started, close])
    expect(browserClose, useAppStore.getState().error ?? undefined).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    useAppStore.setState((state) => ({
      sessions: [...state.sessions, agent],
      tabs: {
        ...state.tabs,
        [tab.id]: replaceWorkbenchRegion(state.tabs[tab.id]!, launchingRegionId, {
          regionId: launchingRegionId,
          kind: 'agent',
          phase: 'attached',
          workspaceId: 'workspace',
          sessionId: agent.id
        })
      }
    }))
    pendingBrowserClose.resolve()

    await expect(close).resolves.toBe(false)
    expectTerminalStop(terminal)
    expect(useAppStore.getState().tabs[tab.id]?.regions[launchingRegionId]).toMatchObject({
      phase: 'attached',
      sessionId: agent.id
    })
  })

  it('fails closed when another View bypasses admission as the close plan is reserved', async () => {
    const session = terminalSession('shared-run')
    const firstTabId = 'closing-view'
    const terminalRegionId = 'closing-terminal'
    const firstTab = addWorkbenchRegion(createWorkbenchTab(firstTabId, {
      regionId: terminalRegionId,
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), terminalRegionId, 'right', browserSurface('browser-region'))
    const secondTabId = 'attaching-view'
    const secondRegionId = 'attaching-terminal'
    const secondTab = createWorkbenchTab(secondTabId, {
      regionId: secondRegionId,
      kind: 'terminal',
      phase: 'launching',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [firstTab.id]: firstTab, [secondTab.id]: secondTab },
      layouts: { workspace: createWorkspaceLayout('pane', [firstTab.id, secondTab.id]) }
    })
    vi.spyOn(api.browser, 'close').mockResolvedValue()
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (
        previous.closingWorkbenchViews[firstTab.id] ||
        !state.closingWorkbenchViews[firstTab.id]
      ) return
      unsubscribe()
      const surface = secondTab.regions[secondRegionId]
      if (surface?.kind !== 'terminal') throw new Error('Expected the reserved Terminal fixture')
      useAppStore.setState((current) => ({
        tabs: {
          ...current.tabs,
          [secondTab.id]: replaceWorkbenchRegion(current.tabs[secondTab.id]!, secondRegionId, {
            ...surface,
            phase: 'attached'
          })
        }
      }))
    })

    const close = useAppStore.getState().closeTab('workspace', 'pane', firstTab.id)

    await expect(close).resolves.toBe(false)
    expectNoStop()
    expect(useAppStore.getState().tabs[firstTab.id]?.regions[terminalRegionId]).toMatchObject({
      kind: 'terminal',
      phase: 'attached',
      sessionId: session.id
    })
    expect(useAppStore.getState().tabs[secondTab.id]?.regions[secondRegionId]).toMatchObject({
      phase: 'attached',
      sessionId: session.id
    })
    expect(useAppStore.getState().error).toContain('The original close target, Run, last View or draft changed')
  })

  it('dispatches Session Stop without waiting for Browser cleanup to settle', async () => {
    const session = terminalSession('mixed-terminal')
    const tab = addWorkbenchRegion(createWorkbenchTab('mixed-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), 'terminal-region', 'right', browserSurface('browser-region'))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingBrowserClose = holdEffect()
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(async () => {
      await pendingBrowserClose.wait()
      throw new Error('browser close failed')
    })

    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
    await vi.waitFor(() => {
      expect(browserClose).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
      expectTerminalStop(session)
    })
    expect(useAppStore.getState().closingWorkbenchViews[tab.id]).toBeDefined()
    pendingBrowserClose.resolve()

    await expect(close).resolves.toBe(false)
    expect(workbenchSurfaces(useAppStore.getState().tabs[tab.id]!)).toEqual([
      expect.objectContaining({ kind: 'browser' })
    ])
  })

  it('rejects a concurrent close of the same View without duplicating cleanup', async () => {
    const session = terminalSession('terminal-run')
    const tab = addWorkbenchRegion(createWorkbenchTab('closing-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), 'terminal-region', 'right', browserSurface('browser-region'))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    const pendingBrowserClose = holdEffect()
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(pendingBrowserClose.wait)
    const pendingStop = holdTerminalStop()
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({
      kind: 'terminal-reattached',
      session
    })
    const refresh = vi.spyOn(api.sessions, 'refresh').mockResolvedValue(session)

    const firstClose = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
    await Promise.race([Promise.all([pendingBrowserClose.started, pendingStop.started]), firstClose])
    expect(browserClose).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    expectTerminalStop(session)
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(false)
    expectTerminalStop(session)
    expect(browserClose).toHaveBeenCalledOnce()
    expect(recover).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(useAppStore.getState().closingWorkbenchViews[tab.id]).toBeDefined()
    try {
      expect(useAppStore.getState().sessions).toEqual([session])
      await useAppStore.getState().recoverSession(session.id)
      await useAppStore.getState().refreshSession(session.id)
      const concurrentStop = await useAppStore.getState().stopSession(session.id)
      expect(recover).not.toHaveBeenCalled()
      expect(refresh).not.toHaveBeenCalled()
      expect(concurrentStop).toMatchObject({ status: 'not-sent', reason: 'view-closing' })
      expect(api.sessions.stop).not.toHaveBeenCalled()
      expect(useAppStore.getState().sessions).toEqual([session])
      expect(browserClose).toHaveBeenCalledOnce()
      expectTerminalStop(session)
    } finally {
      pendingBrowserClose.resolve()
      pendingStop.resolve()
      await expect(firstClose).resolves.toBe(true)
    }

    expectTerminalStop(session)
    expect(browserClose).toHaveBeenCalledOnce()
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('a stop that never answers still frees the View so it can be closed again', async () => {
    // 「经常出现 session 关不掉」的端到端判据。
    //
    // 缺陷不是"停止失败了"，是停止**永远不返回**：整条链路没有客户端超时，daemon 收下停止帧却不回执时
    // 这个 await 永不结束。而重入租约在 `finally` 里释放——于是租约永久扣住，之后每一次点关闭都在入口被
    // 静默挡掉。用户看到的是「点了没反应，而且这个 Tab 现在连反应都没有了」。
    //
    // 上限本身由 session-stop-timeout.test.ts 逐条守；这里守的是它接上之后**整条关闭路的结局**：
    // 拒绝 → 保留投影 → 释放租约 → 还能再关一次。这三件事缺任何一件，用户仍然被卡住。
    const session = terminalSession('wedged-run')
    const tab = createWorkbenchTab('wedged-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    stopTerminal.mockRejectedValueOnce(Object.assign(new Error('no response from the Runtime'), {
      code: 'SESSION_STOP_TIMEOUT'
    }))

    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(false)
    expect(
      useAppStore.getState().tabs[tab.id],
      '没等到回音就把 Tab 删了——那是在拿用户的 Agent 撒谎，Session 可能还活着'
    ).toBeDefined()
    expect(
      useAppStore.getState().closingWorkbenchViews[tab.id],
      '租约没释放——之后每一次点关闭都会被静默挡掉，这正是「连反应都没有了」'
    ).toBeUndefined()
    expect(useAppStore.getState().error).toContain('no response from the Runtime')
    expectTerminalStop(session)

    // 再关一次：这一次必须真的走到 stop，而不是被上一次的租约挡在门外。
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)
    expect(stopTerminal).toHaveBeenCalledTimes(2)
    expect(stopTerminal.mock.calls[1]![0].target).toEqual(stopTerminal.mock.calls[0]![0].target)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('retries only the failed owner after a partial close', async () => {
    const session = terminalSession('terminal-run')
    const tab = addWorkbenchRegion(createWorkbenchTab('closing-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), 'terminal-region', 'right', browserSurface('browser-region'))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const browserClose = vi.spyOn(api.browser, 'close').mockResolvedValue()
    stopTerminal.mockRejectedValueOnce(new Error('stop failed'))

    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(false)
    expectTerminalStop(session)
    expect(useAppStore.getState().error).toContain('stop failed')
    expect(workbenchSurfaces(useAppStore.getState().tabs[tab.id]!)).toEqual([
      expect.objectContaining({ kind: 'terminal' })
    ])
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)

    expect(browserClose).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    expect(stopTerminal).toHaveBeenCalledTimes(2)
    expect(stopTerminal.mock.calls[1]![0].target).toEqual(stopTerminal.mock.calls[0]![0].target)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('keeps a canonical recovered Agent visible when the frozen old Run closes', async () => {
    const session = agentSession('agent-run')
    const recovered = {
      ...session,
      updatedAt: fixtureEpoch(2),
      agentSessionUpdatedAt: fixtureEpoch(2),
      control: { ...session.control, run: { runId: 'recovered-run' } }
    }
    const tab = createWorkbenchTab('agent-view', {
      regionId: 'agent-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    const neighbor = agentSession('neighbor-agent')
    const neighborTab = createWorkbenchTab('neighbor-view', { regionId: 'neighbor-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: neighbor.id })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session, neighbor],
      tabs: { [tab.id]: tab, [neighborTab.id]: neighborTab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id, neighborTab.id]) },
      error: null
    })
    const pendingRecover = deferred<SessionRecoveryResult>()
    vi.spyOn(api.sessions, 'recover').mockImplementation(async () => await pendingRecover.promise)
    const pendingOldStop = holdEffect()
    const stop = vi.mocked(api.sessions.stop).mockImplementation(async (control, operationId) => {
      if (control.kind !== 'agent' || control.run.runId !== session.control.run.runId || !operationId)
        throw new Error('Expected the approved original Agent Run')
      await pendingOldStop.wait()
      return sessionStopReceipt(control, operationId)
    })

    const approved = await prepareTabClose(tab)
    const recover = useAppStore.getState().recoverSession(session.id)
    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id, { approved })
    await Promise.race([pendingOldStop.started, close])
    expect(stop).toHaveBeenCalledExactlyOnceWith(session.control, approved.plan.children[0]!.operationId)
    try {
      pendingRecover.resolve({ kind: 'resumed', session: recovered })
      await recover
      useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
        type: 'agent-session', session: {
          kind: 'agent', agentSessionId: session.id, providerId: 'codex', executorId: 'codex',
          hostId: session.hostId, workspacePath: session.workspacePath, createdAt: session.createdAt, updatedAt: recovered.updatedAt,
          run: recovered.control.run, retiredRuns: [session.control.run]
        }
      } })
      expect(useAppStore.getState().sessions.find(item => item.id === session.id)?.control).toEqual(recovered.control)
    } finally { pendingOldStop.resolve(); await close }

    await expect(close).resolves.toBe(false)
    expect(stop.mock.calls.map(([control]) => control)).toEqual([session.control])
    expect(useAppStore.getState().tabs[tab.id]).toEqual(tab)
    expect(useAppStore.getState().sessions).toHaveLength(2)
    expect(useAppStore.getState().sessions.find(item => item.id === session.id)?.control).toEqual(recovered.control)
    expect(useAppStore.getState().tabs[neighborTab.id]).toBe(neighborTab)
    expect(useAppStore.getState().sessions.find(item => item.id === neighbor.id)).toBe(neighbor)
    expect(useAppStore.getState().error).toContain('Original close is partial')
    expect(useAppStore.getState().error).toContain('retained Regions: agent-region')
    expect(useAppStore.getState().closingWorkbenchViews).toEqual({})
  })

  it('projects Core continuity unavailability without replacing or stopping the Session', async () => {
    const session = agentSession('agent-run')
    const tab = createWorkbenchTab('agent-view', {
      regionId: 'agent-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    vi.spyOn(api.sessions, 'recover').mockResolvedValue({
      kind: 'unavailable',
      agentSessionId: session.id,
      previousRun: session.control.run,
      reason: 'native-handle-unavailable',
      evidence: { kind: 'run-missing', observedAt: fixtureEpoch(2) }
    })
    await useAppStore.getState().recoverSession(session.id)

    expect(useAppStore.getState().sessions).toEqual([
      expect.objectContaining({
        id: session.id,
        control: session.control,
        status: expect.objectContaining({
          state: 'error',
          continuity: 'unavailable',
          detail: expect.stringContaining('verified Provider handle')
        })
      })
    ])
    expectNoStop()
  })

  it('removes the Session and its View when Core reports persisted retirement', async () => {
    const session = agentSession('agent-run')
    const tab = createWorkbenchTab('agent-view', {
      regionId: 'agent-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      timelines: {
        [session.id]: { agentSessionId: session.id, revision: 0, items: [] }
      },
      error: null
    })
    vi.spyOn(api.sessions, 'recover').mockResolvedValue({
      kind: 'retired',
      agentSessionId: session.id,
      previousRun: session.control.run,
      evidence: { kind: 'user-retired', observedAt: fixtureEpoch(2) }
    })
    await useAppStore.getState().recoverSession(session.id)

    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().tabs).toEqual({})
    expect(useAppStore.getState().timelines).toEqual({})
    expectNoStop()
  })

  it('accepts an authoritative recovered Run that arrives before its recover receipt', async () => {
    const session = agentSession('agent-run')
    const recovered = {
      ...session,
      updatedAt: fixtureEpoch(2),
      agentSessionUpdatedAt: fixtureEpoch(2),
      control: { ...session.control, run: { runId: 'recovered-run' } }
    }
    const tab = createWorkbenchTab('agent-view', {
      regionId: 'agent-region',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    const pendingRecover = deferred<SessionRecoveryResult>()
    vi.spyOn(api.sessions, 'recover').mockImplementation(async () => await pendingRecover.promise)
    const recover = useAppStore.getState().recoverSession(session.id)
    useAppStore.getState().applyEvent({
      type: 'core',
      hostId: session.hostId,
      event: {
        type: 'agent-session',
        session: {
          kind: 'agent',
          agentSessionId: session.id,
          providerId: session.providerId,
          executorId: session.executorId,
          hostId: session.hostId,
          workspacePath: session.workspacePath,
          run: recovered.control.run,
          retiredRuns: [session.control.run],

          createdAt: recovered.createdAt,
          updatedAt: recovered.updatedAt
        }
      }
    })
    pendingRecover.resolve({ kind: 'resumed', session: recovered })
    await recover

    expectNoStop()
    expect(useAppStore.getState().sessions[0]?.control.run).toEqual(recovered.control.run)
    expect(useAppStore.getState().tabs[tab.id]).toEqual(tab)
  })

  it('closes a shared semantic Session View across a legal Run change', async () => {
    const session = agentSession('agent-run')
    const recovered = {
      ...session,
      updatedAt: fixtureEpoch(2),
      agentSessionUpdatedAt: fixtureEpoch(2),
      control: { ...session.control, run: { runId: 'recovered-run' } }
    }
    const first = addWorkbenchRegion(createWorkbenchTab('first-view', {
      regionId: 'first-agent',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), 'first-agent', 'right', browserSurface('browser-region'))
    const second = createWorkbenchTab('second-view', {
      regionId: 'second-agent',
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [first.id]: first, [second.id]: second },
      layouts: { workspace: createWorkspaceLayout('pane', [first.id, second.id]) }
    })
    const pendingBrowserClose = holdEffect()
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(pendingBrowserClose.wait)

    const close = useAppStore.getState().closeTab('workspace', 'pane', first.id)
    await Promise.race([pendingBrowserClose.started, close])
    expect(browserClose).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    useAppStore.setState({ sessions: [recovered] })
    pendingBrowserClose.resolve()

    await expect(close).resolves.toBe(true)
    expectNoStop()
    expect(useAppStore.getState().tabs[first.id]).toBeUndefined()
    expect(useAppStore.getState().tabs[second.id]).toEqual(second)
    expect(useAppStore.getState().sessions).toEqual([recovered])
  })

  it.each([undefined, 'recovery-operation'])('leaves a late recovered Terminal in Core without stopping or projecting it after close (operation %s)', async operationId => {
    const session = terminalSession('terminal-run')
    const recovered = terminalSession('recovered-run')
    const tab = createWorkbenchTab('terminal-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingRecover = deferred<SessionRecoveryResult>()
    const recovery = vi.spyOn(api.sessions, 'recover').mockReturnValue(pendingRecover.promise)
    const recover = useAppStore.getState().recoverSession(session.id, operationId)
    expect(recovery).toHaveBeenCalledExactlyOnceWith(session.control, session.workspacePath,
      operationId ?? expect.stringMatching(/\S/), { trigger: 'manual' })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)
    expectTerminalStop(session)
    removeTerminal(session)
    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().tabs).toEqual({})
    pendingRecover.resolve({ kind: 'terminal-restarted', session: recovered })
    await expect(recover).resolves.toBeUndefined()
    expect(useAppStore.getState().tabs).toEqual({})
    expectTerminalStop(session)
    expect(useAppStore.getState().sessions).toEqual([])
    const neighbor = agentSession('neighbor-agent')
    const snapshot = vi.mocked(api.sessions.snapshot).mockClear().mockResolvedValue({
      observedHostIds: [session.hostId], sessions: [recovered, neighbor], recoveryCandidates: []
    })
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' },
      evidence: { source: 'agentmux', observedAt: fixtureEpoch(2) }
    } })
    await vi.waitFor(() => expect(useAppStore.getState().sessions).toMatchObject([{ id: neighbor.id, control: neighbor.control }]))
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(session.hostId)
    expect(useAppStore.getState().sessions.some(item => item.id === recovered.id)).toBe(false)
    expectTerminalStop(session)
    expect(recovery).toHaveBeenCalledOnce()
    expect(useAppStore.getState().tabs).toEqual({})
    expect(useAppStore.getState().layouts.workspace?.groups[0]?.tabOrder).toEqual([])
    expect(useAppStore.getState().error).toBeNull()
  })

  it('does not resurrect a Session from a refresh that resolves after owner removal', async () => {
    const session = terminalSession('terminal-run')
    const tab = createWorkbenchTab('terminal-view', {
      regionId: 'terminal-region',
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    const pendingRefresh = deferred<SessionSnapshot>()
    const read = vi.spyOn(api.sessions, 'refresh').mockReturnValue(pendingRefresh.promise)

    const refresh = useAppStore.getState().refreshSession(session.id)
    expect(read).toHaveBeenCalledExactlyOnceWith(session.control)
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(true)
    expectTerminalStop(session)
    removeTerminal(session)
    expect(useAppStore.getState().sessions).toEqual([])
    pendingRefresh.resolve(session)
    await refresh

    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('rejects View topology mutations while its close plan is active', async () => {
    const session = terminalSession('terminal-run')
    const terminalRegionId = 'terminal-region'
    const launcherRegionId = 'launcher-region'
    const tab = addWorkbenchRegion(createWorkbenchTab('closing-view', {
      regionId: terminalRegionId,
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), terminalRegionId, 'right', {
      regionId: launcherRegionId,
      kind: 'launcher',
      workspaceId: 'workspace'
    })
    const neighbor = createWorkbenchTab('neighbor-view', {
      regionId: 'neighbor-region',
      kind: 'launcher',
      workspaceId: 'workspace'
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab, [neighbor.id]: neighbor },
      layouts: {
        workspace: {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', groupId: 'left' },
            second: { type: 'leaf', groupId: 'right' }
          },
          groups: [
            { id: 'left', tabOrder: [tab.id], activeTabId: tab.id, recentTabIds: [tab.id] },
            {
              id: 'right',
              tabOrder: [neighbor.id],
              activeTabId: neighbor.id,
              recentTabIds: [neighbor.id]
            }
          ],
          activeGroupId: 'left'
        }
      }
    })
    const pendingStop = holdTerminalStop()

    const close = useAppStore.getState().closeTab('workspace', 'left', tab.id)
    await Promise.race([pendingStop.started, close])
    expectTerminalStop(session)
    const before = useAppStore.getState()
    useAppStore.getState().splitRegion('workspace', tab.id, terminalRegionId, 'down')
    await useAppStore.getState().closeRegion('workspace', tab.id, launcherRegionId)
    useAppStore.getState().moveTab('workspace', tab.id, 'left', 'right', 0)
    useAppStore.getState().moveTabToNewGroup('workspace', tab.id, 'left', 'right', 'down')

    expect(useAppStore.getState().tabs[tab.id]).toBe(before.tabs[tab.id])
    expect(useAppStore.getState().layouts.workspace).toBe(before.layouts.workspace)
    pendingStop.resolve()
    await expect(close).resolves.toBe(true)
    expectTerminalStop(session)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(useAppStore.getState().layouts.workspace?.groups.flatMap((group) => group.tabOrder))
      .toEqual([neighbor.id])
  })

  it('queues the Tab close behind an in-flight Region close without closing its Browser twice', async () => {
    const session = terminalSession('terminal-run')
    const terminalRegionId = 'terminal-region'
    const browserRegionId = 'browser-region'
    const tab = addWorkbenchRegion(createWorkbenchTab('closing-view', {
      regionId: terminalRegionId,
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    }), terminalRegionId, 'right', browserSurface(browserRegionId))
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    const pendingBrowser = holdEffect()
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(pendingBrowser.wait)
    const pendingStop = holdTerminalStop()
    await withCloseRequests(async () => {
      await act(async () => useAppStore.getState().requestCloseRegion('workspace', tab.id, browserRegionId, 'pane'))
      await act(async () => vi.waitFor(() => {
        expect(browserClose).toHaveBeenCalledExactlyOnceWith(`browser:${browserRegionId}`)
        expect(useAppStore.getState().closingWorkbenchViews[tab.id]?.regionId).toBe(browserRegionId)
      }))
      await act(async () => {
        useAppStore.getState().requestCloseTab('workspace', 'pane', tab.id)
        useAppStore.getState().focusRegion('workspace', tab.id, terminalRegionId)
      })
      expect(useAppStore.getState().closeTabRequest?.tabId).toBe(tab.id)
      expectNoStop()
      await act(async () => {
        pendingBrowser.resolve()
        await closeOwner!.settle()
      })
      await act(async () => vi.waitFor(() => expectTerminalStop(session)))
      expect(useAppStore.getState().tabs[tab.id]?.regions[browserRegionId]).toBeUndefined()
      expect(useAppStore.getState().tabs[tab.id]?.regions[terminalRegionId]).toEqual(tab.regions[terminalRegionId])
      await act(async () => {
        pendingStop.resolve()
        await closeOwner!.settle()
      })
    })
    expect(browserClose).toHaveBeenCalledOnce()
    expectTerminalStop(session)
    expect(useAppStore.getState().closeTabRequest).toBeNull()
    expect(useAppStore.getState().closingWorkbenchViews).toEqual({})
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(useAppStore.getState().error).toBeNull()
  })

  it('keeps the Terminal View open when stopping its Run fails', async () => {
    const session = terminalSession('terminal-run')
    const tabId = 'terminal-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) },
      error: null
    })
    stopTerminal.mockRejectedValueOnce(new Error('stop failed'))

    const closed = await useAppStore.getState().closeTab('workspace', 'pane', tab.id)

    expect(closed).toBe(false)
    expectTerminalStop(session)
    expect(useAppStore.getState().tabs[tab.id]).toEqual(tab)
    expect(useAppStore.getState().sessions).toEqual([session])
    expect(useAppStore.getState().error).toContain('Original close is partial')
    expect(useAppStore.getState().error).toContain('stop failed')
  })

  it('stops the last Agent View only after approval of its exact Run', async () => {
    const session = agentSession('agent-run')
    const tabId = 'agent-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id)).resolves.toBe(false)
    expectNoStop()
    expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
    expect(useAppStore.getState().error).toContain('Review the original prepared close plan')
    const approved = await prepareTabClose(tab)
    expect(approved.plan.projection.resources).toMatchObject([{ kind: 'session', control: session.control }])
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id, { approved })).resolves.toBe(true)
    expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(session.control, approved.plan.children[0]!.operationId)
    expect(stopTerminal).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('keeps an Agent Session running only when the close action explicitly requests it', async () => {
    const session = agentSession('background-agent')
    const tabId = 'agent-view'
    const tab = createWorkbenchTab(tabId, {
      regionId: initialWorkbenchRegionId(tabId),
      kind: 'agent',
      phase: 'attached',
      workspaceId: 'workspace',
      sessionId: session.id
    })
    useAppStore.setState({
      config,
      activeWorkspaceId: 'workspace',
      sessions: [session],
      tabs: { [tab.id]: tab },
      layouts: { workspace: createWorkspaceLayout('pane', [tab.id]) }
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', tab.id, {
      keepAgentSessions: true
    })).resolves.toBe(true)

    expectNoStop()
    expect(useAppStore.getState().sessions).toEqual([session])
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
  })

  it('closes a Browser created after its owning Launcher Tab disappeared', async () => {
    const launcher = launcherFixture()
    const pending = deferred<BrowserSnapshot>()
    vi.spyOn(api.browser, 'create').mockImplementation(async () => await pending.promise)
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue()

    const create = useAppStore.getState().createBrowser('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })
    await useAppStore.getState().closeTab('workspace', 'pane', launcher.id)
    pending.resolve({
      id: launcher.layout.activeRegionId,
      navigationId: `${launcher.layout.activeRegionId}:navigation`,
      mode: 'normal',
      url: 'about:blank',
      title: 'New Tab',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      viewport: 'responsive' as const,
      profileId: 'default',
      driving: false,
      appLinkPrompt: null,
      error: null
    })
    await create

    expect(close).toHaveBeenCalledWith(launcher.layout.activeRegionId)
    expect(useAppStore.getState().tabs[launcher.id]).toBeUndefined()
  })

  async function expectRetainedRefusal(text: string, failure: Error, reason: string) {
    const session = { ...agentSession('agent-run'), promptSubmissionPredecessor: null }
    const notify = vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue(undefined)
    vi.spyOn(api.sessions, 'refresh').mockResolvedValue(session)
    useAppStore.setState({ sessions: [session] })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(failure)
    const rejected = vi.fn<(error: unknown) => void>()

    expect(useAppStore.getState().send(session.id, text, rejected)).toBe(true)
    const operationId = useAppStore.getState().agentSteerQueues[session.id]?.[0]?.operationId
    expect(operationId).toMatch(/\S/)
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledOnce())
    expect(notify).toHaveBeenCalledWith(session.control)
    expect(submit).toHaveBeenCalledOnce()
    expect(submit.mock.calls[0]?.slice(0, 3)).toEqual([session.control, text, operationId])
    const queue = useAppStore.getState().agentSteerQueues[session.id]
    expect(queue).toEqual([expect.objectContaining({
      operationId, text, status: 'deferred', awaitingExplicitSend: true, error: reason, logId: expect.stringMatching(/\S/)
    })])
    const logId = queue![0]!.logId
    expect(rejected.mock.calls[0]![0]).toMatchObject({ message: `${reason}\nlogid: ${logId}`, logId })
    expect(useAppStore.getState().error).toBeNull()
  }

  it('accepts queue ownership and retains delivery refusal on that entry', async () => {
    const reason = 'agent input is not ready'
    await expectRetainedRefusal('keep this message', new Error(reason), reason)
  })

  it('strips Electron IPC transport framing from the retained delivery reason', async () => {
    const reason = 'The prompt was not sent because this Run has no consumable composer readiness yet. ' +
      'The Agent Run is still running; wait for the Stop/screen readiness observation to finish, then send again. ' +
      'If it stays not ready, check the Provider readiness marker or Hook ingress. ' +
      'Diagnostic: runId=run-1 readinessId=readiness-1 readinessSource=native-stop readyThroughByte=pending reason=observation-pending'
    const failure = new Error(`Error invoking remote method 'sessions:submitPrompt': AgentMuxError: ${reason}`)
    await expectRetainedRefusal('steer mid-turn', failure, reason)
  })
})

describe('Warm terminal pool', () => {
  it('promotes a prewarmed terminal into the Launcher without a second spawn', async () => {
    const launcher = launcherFixture()
    const warm = terminalSession('warm-run')
    const launchTerminal = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(warm)
    vi.spyOn(api.sessions, 'refresh').mockResolvedValue(warm)

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    expect(launchTerminal).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().sessions).toEqual([])

    await useAppStore.getState().promoteWarmTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })

    const state = useAppStore.getState()
    const surface = titleWorkbenchSurface(state.tabs[launcher.id]!)
    expect(surface).toMatchObject({ kind: 'terminal', phase: 'attached', sessionId: 'warm-run' })
    expect(state.sessions).toEqual([warm])
    expect(state.unclaimedTerminalSessionIds).toEqual([])
    expect(launchTerminal).toHaveBeenCalledTimes(1)
  })

  it('reuses the same warm terminal when the workspace and cwd are unchanged', () => {
    launcherFixture()
    const launchTerminal = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(terminalSession('warm'))

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    useAppStore.getState().prewarmTerminal('workspace', warmOwner)

    expect(launchTerminal).toHaveBeenCalledTimes(1)
  })

  it('keeps another workspace shell and its late result when the target changes', async () => {
    launcherFixture()
    const first = deferred<SessionSnapshot>()
    const firstSession = terminalSession('first-workspace-run')
    const secondSession = {
      ...terminalSession('second-workspace-run'),
      workspacePath: _hygiene_fixturePath("other")
    }
    useAppStore.setState({
      config: {
        ...config,
        workspaces: [
          ...config.workspaces,
          { id: 'other', name: 'Other', hostId: 'local', path: _hygiene_fixturePath("other"), kind: 'folder' }
        ]
      }
    })
    vi.spyOn(api.sessions, 'launchTerminal').mockImplementation(async (input) => (
      input.workspacePath === _hygiene_fixturePath("repo") ? await first.promise : secondSession
    ))
    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    useAppStore.getState().prewarmTerminal('other', warmOwner)
    first.resolve(firstSession)

    await vi.waitFor(() => {
      expect(warmCandidates(_hygiene_fixturePath("repo"))[0]?.session).toEqual(firstSession)
      expect(warmCandidates(_hygiene_fixturePath("other"))[0]?.session).toEqual(secondSession)
      expect(useAppStore.getState().unclaimedTerminalSessionIds).toEqual(expect.arrayContaining([
        terminalExecutionKey(firstSession.hostId, firstSession.id), terminalExecutionKey(secondSession.hostId, secondSession.id)
      ]))
    })
    expectNoStop()
    expect(api.sessions.launchTerminal).toHaveBeenCalledTimes(2)
  })

  it('tracks a resolved inline terminal until the user claims it', async () => {
    launcherFixture()
    const warm = terminalSession('warm-run')
    vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(warm)

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    expect(warmCandidates(_hygiene_fixturePath("repo"))[0]?.session).toBeNull()

    await warmCandidates(_hygiene_fixturePath("repo"))[0]?.ready
    await Promise.resolve()

    expect(warmCandidates(_hygiene_fixturePath("repo"))[0]?.session).toEqual(warm)
    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().unclaimedTerminalSessionIds).toEqual([terminalExecutionKey('local', 'warm-run')])
  })

  it('falls back to a fresh launch when nothing was prewarmed', async () => {
    const launcher = launcherFixture()
    const fresh = terminalSession('fresh-run')
    const launchTerminal = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(fresh)

    await useAppStore.getState().promoteWarmTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })

    const surface = titleWorkbenchSurface(useAppStore.getState().tabs[launcher.id]!)
    expect(surface).toMatchObject({ kind: 'terminal', sessionId: 'fresh-run' })
    expect(launchTerminal).toHaveBeenCalledTimes(1)
  })

  it('explicitly confirms the same request when the prewarm creation failed', async () => {
    const launcher = launcherFixture()
    const fresh = terminalSession('fresh-run')
    let call = 0
    const launchTerminal = vi.spyOn(api.sessions, 'launchTerminal').mockImplementation(async () => {
      call += 1
      if (call === 1) throw new Error('warm spawn failed')
      return fresh
    })

    vi.spyOn(api.sessions, 'refresh').mockResolvedValue(fresh)

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    await warmCandidates(_hygiene_fixturePath("repo"))[0]?.ready
    await useAppStore.getState().retryWarmTerminal('workspace', warmOwner)
    await useAppStore.getState().promoteWarmTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })

    const surface = titleWorkbenchSurface(useAppStore.getState().tabs[launcher.id]!)
    expect(surface).toMatchObject({ kind: 'terminal', sessionId: 'fresh-run' })
    expect(useAppStore.getState().sessions).toEqual([fresh])
    expect(launchTerminal).toHaveBeenCalledTimes(2)
    expect(launchTerminal.mock.calls[1]![0]).toEqual(launchTerminal.mock.calls[0]![0])
    expect(useAppStore.getState().error).toBeNull()
  })

  it('keeps the promoted PTY reusable if the Launcher Region vanished mid-warm', async () => {
    await initializeClosing()
    const launcher = launcherFixture()
    const pending = deferred<SessionSnapshot>()
    const launch = vi.spyOn(api.sessions, 'launchTerminal').mockReturnValue(pending.promise)
    const refresh = vi.spyOn(api.sessions, 'refresh')

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    const promote = useAppStore.getState().promoteWarmTerminal('pane', {
      tabId: launcher.id,
      regionId: launcher.layout.activeRegionId
    })
    await expect(useAppStore.getState().closeTab('workspace', 'pane', launcher.id)).resolves.toBe(true)
    const warm = terminalSession('warm-run')
    pending.resolve(warm)
    await promote

    expectNoStop()
    expect(launch).toHaveBeenCalledOnce()
    expect(refresh).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[launcher.id]).toBeUndefined()
    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().unclaimedTerminalSessionIds).toEqual([terminalExecutionKey(warm.hostId, warm.id)])
    expect(warmCandidates(_hygiene_fixturePath("repo"))[0]).toMatchObject({ session: warm, ownerLauncherId: null })
  })

  it('keeps a warm Terminal that resolves while its Launcher View is closing', async () => {
    await initializeClosing()
    const launcher = launcherFixture()
    const tab = addWorkbenchRegion(
      launcher,
      launcher.layout.activeRegionId,
      'right',
      browserSurface('browser-region')
    )
    useAppStore.setState({ tabs: { [tab.id]: tab } })
    const pendingWarm = deferred<SessionSnapshot>()
    const pendingBrowserClose = holdEffect()
    const launch = vi.spyOn(api.sessions, 'launchTerminal').mockReturnValue(pendingWarm.promise)
    const browserClose = vi.spyOn(api.browser, 'close').mockImplementation(pendingBrowserClose.wait)
    const refresh = vi.spyOn(api.sessions, 'refresh')

    useAppStore.getState().prewarmTerminal('workspace', warmOwner)
    const promote = useAppStore.getState().promoteWarmTerminal('pane', {
      tabId: tab.id,
      regionId: launcher.layout.activeRegionId
    })
    const close = useAppStore.getState().closeTab('workspace', 'pane', tab.id)
    await Promise.race([pendingBrowserClose.started, close])
    expect(browserClose).toHaveBeenCalledExactlyOnceWith('browser:browser-region')
    expect(useAppStore.getState().closingWorkbenchViews[tab.id]).toBeDefined()
    const warm = terminalSession('warm-run')
    pendingWarm.resolve(warm)
    await promote

    try {
      expectNoStop()
      expect(useAppStore.getState().tabs[tab.id]?.regions[launcher.layout.activeRegionId])
        .toMatchObject({ kind: 'terminal', phase: 'launching' })
    } finally { pendingBrowserClose.resolve(); await close }
    await expect(close).resolves.toBe(true)
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(useAppStore.getState().closingWorkbenchViews).toEqual({})
    expect(warmCandidates(_hygiene_fixturePath("repo"))[0]?.session).toEqual(warm)
    expect(useAppStore.getState().unclaimedTerminalSessionIds).toEqual([terminalExecutionKey(warm.hostId, warm.id)])
    expectNoStop()
    expect(launch).toHaveBeenCalledOnce()
    expect(refresh).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions).toEqual([])
    expect(useAppStore.getState().layouts.workspace!.groups.flatMap(group => group.tabOrder)).not.toContain(tab.id)
  })

  async function restoreUnclaimedTerminal() {
    const warm = terminalSession('warm-run')
    const visible = agentSession('visible-run')
    useAppStore.setState({
      loading: true,
      restoredWorkbench: null,
      unclaimedTerminalSessionIds: [terminalExecutionKey(warm.hostId, warm.id)]
    })
    const originalFocus = useAppStore.getState().agentFocus
    const snapshot = vi.mocked(api.sessions.snapshot).mockResolvedValue({
      observedHostIds: [warm.hostId], sessions: [warm, visible, terminalSession('unrelated-run')], recoveryCandidates: []
    })
    const launch = vi.spyOn(api.sessions, 'launchTerminal')
    const recover = vi.spyOn(api.sessions, 'recover')
    await initialize()
    await vi.waitFor(() => expect(useAppStore.getState().sessions).toContainEqual(visible))

    const state = useAppStore.getState()
    expect(snapshot).toHaveBeenCalledOnce()
    expectNoStop()
    expect(launch).not.toHaveBeenCalled()
    expect(recover).not.toHaveBeenCalled()
    expect(uniqueSessionPresentation(state.sessions, warm.id)).toEqual(warm)
    expect(state.sessions.filter(session => session.id !== warm.id)).toEqual([visible])
    expect(state.unclaimedTerminalSessionIds).toEqual([terminalExecutionKey(warm.hostId, warm.id)])
    expect(state.tabs['session:warm-run']).toBeUndefined()
    expect(state.tabs['session:visible-run']).toBeUndefined()
    expect(Object.values(state.tabs).flatMap(workbenchSurfaces).filter(surface => surface.kind === 'agent' || surface.kind === 'terminal')).toEqual([])
    expect(state.agentFocus).toEqual(originalFocus)
    expect(state.recoveryCandidates).toEqual([])
    expect(state.error).toBeNull()
    return { warm, launch, recover }
  }

  it('keeps the unclaimed Terminal discoverable and reattaches its original Run only on explicit selection', async () => {
    const { warm, launch, recover } = await restoreUnclaimedTerminal()
    expect(useAppStore.getState().warmTerminals).toEqual({})
    const reattached = { ...warm, updatedAt: fixtureEpoch(2), latestOutputBytes: 42 }
    recover.mockResolvedValue({ kind: 'terminal-reattached', session: reattached })

    expect(useAppStore.getState().selectSession(warm.id)).toBe(true)
    const recovered = await useAppStore.getState().recoverSession(warm.id)

    expect(recover).toHaveBeenCalledExactlyOnceWith(warm.control, warm.workspacePath, expect.stringMatching(/\S/), { trigger: 'manual' })
    expect(recovered).toEqual(reattached)
    const state = useAppStore.getState()
    expect(uniqueSessionPresentation(state.sessions, warm.id)).toEqual(reattached)
    expect(state.unclaimedTerminalSessionIds).toEqual([])
    const selection = state.workbenchSpaceSelection
    if (!selection?.tabId || !selection.regionId) throw new Error('Expected the selected Terminal Region')
    expect(selection.workspaceId).toBe('workspace')
    expect(state.tabs[selection.tabId]?.regions[selection.regionId]).toMatchObject({
      kind: 'terminal', phase: 'attached', sessionId: warm.id
    })
    await checkpointSpatialWorkbench()
    expect((await spatial.read())?.graph.regions.find(region => region.regionId === selection.regionId))
      .toMatchObject({ tabId: selection.tabId, runId: warm.control.run.runId })
    expect(launch).not.toHaveBeenCalled()
    expectNoStop()
    expect(state.error).toBeNull()
  })

  it('does not retry a previous warm-terminal cleanup during startup', async () => {
    vi.mocked(api.sessions.stop).mockRejectedValue(new Error('owner unavailable'))
    await restoreUnclaimedTerminal()
  })

  it('waits for the original Host when a foreign terminal with the same Run ID arrives first', async () => {
    const original = terminalSession('same-run')
    const foreign = { ...original, hostId: 'peer', control: { ...original.control, hostId: 'peer' } }
    const neighbor = agentSession('observed-neighbor')
    const visible = { ...neighbor, hostId: 'peer', control: { ...neighbor.control, hostId: 'peer' } }
    const marker = terminalExecutionKey(original.hostId, original.id)
    useAppStore.setState({ loading: true, restoredWorkbench: null, unclaimedTerminalSessionIds: [marker] })
    vi.mocked(api.config.get).mockResolvedValue({ ...config, hosts: [...config.hosts,
      { id: 'peer', kind: 'ssh', label: 'Peer', hostname: 'peer.invalid', runtimeId: 'peer-runtime' }] })
    const local = deferred<void>()
    const snapshot = vi.mocked(api.sessions.snapshot).mockImplementation(async hostId => {
      if (hostId === 'peer') return { observedHostIds: ['peer'], sessions: [foreign, visible], recoveryCandidates: [] }
      expect(hostId).toBe('local')
      await local.promise
      return { observedHostIds: ['local'], sessions: [original], recoveryCandidates: [] }
    })
    await initialize()
    try {
      await vi.waitFor(() => expect(useAppStore.getState().sessions).toContainEqual(visible))
      expect(snapshot).toHaveBeenCalledWith('peer')
      expect(snapshot).toHaveBeenCalledWith('local')
      expect(uniqueSessionPresentation(useAppStore.getState().sessions, original.id)).toBeUndefined()
    } finally { local.resolve() }
    await vi.waitFor(() => expect(uniqueSessionPresentation(useAppStore.getState().sessions, original.id)).toEqual(original))
    expect(useAppStore.getState().unclaimedTerminalSessionIds).toEqual([marker])
    expectNoStop()
  })
})
