const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { connectTopicOwner } from './helpers/topic-owner'

vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})

import type { AppConfig, SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts.js'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { api } from '../src/renderer/src/lib/api.js'
import { revealFileExplorerPath } from '../src/renderer/src/lib/file-explorer-selection.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import {
  createWorkbenchTab,
  initialWorkbenchRegionId,
  titleWorkbenchSurface
} from '../src/renderer/src/lib/workbench-tabs.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'

const initialState = useAppStore.getState()

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initialState, true)
})

describe('selected worktree workspace context', () => {
  it('opens a visible Browser Tab when New Browser targets a focused non-launcher pane', async () => {
    const workspace: WorkspaceRecord = {
      id: 'browser-workspace',
      name: 'repo',
      hostId: 'local',
      path: _hygiene_fixturePath("repo"),
      kind: 'folder'
    }
    const existingTab = createWorkbenchTab('existing-file', {
      regionId: 'existing-region',
      kind: 'file',
      workspaceId: workspace.id,
      path: 'README.md'
    })
    const config: AppConfig = {
      version: 9,
      hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
      executors: {},
      workspaces: [workspace],
      appearance: { terminalTheme: 'graphite' },
      browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
    }
    useAppStore.setState({
      config,
      sessions: [],
      activeWorkspaceId: workspace.id,
      tabs: { [existingTab.id]: existingTab },
      layouts: { [workspace.id]: createWorkspaceLayout('focused-pane', [existingTab.id]) },
      mainSurface: 'workbench',
      error: null
    })
    const create = vi.spyOn(api.browser, 'create')

    await useAppStore.getState().createBrowser('focused-pane', undefined)

    const state = useAppStore.getState()
    const browserTab = Object.values(state.tabs).find((tab) => tab.id !== existingTab.id)
    expect(browserTab).toBeDefined()
    expect(state.tabs[existingTab.id]).toEqual(existingTab)
    expect(browserTab && titleWorkbenchSurface(browserTab)).toMatchObject({
      kind: 'browser',
      workspaceId: workspace.id,
      browserId: create.mock.calls[0]?.[0],
      url: 'about:blank'
    })
    expect(state.layouts[workspace.id]?.groups[0]?.tabOrder).toEqual([existingTab.id, browserTab?.id])
    expect(state.layouts[workspace.id]?.groups[0]?.activeTabId).toBe(browserTab?.id)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('preserves each Explorer view across a Workspace A to B to A revisit', async () => {
    const workspaceA = 'workspace-a'
    const workspaceB = 'workspace-b'
    const viewA = {
      selection: {
        activePath: 'src/a.ts',
        anchorPath: 'src/a.ts',
        selectedPaths: new Set(['src/a.ts', 'src/application.ts'])
      },
      expandedPaths: new Set(['src'])
    }
    const viewB = {
      selection: {
        activePath: 'lib/b.ts',
        anchorPath: 'lib/b.ts',
        selectedPaths: new Set(['lib/b.ts'])
      },
      expandedPaths: new Set(['lib'])
    }
    useAppStore.setState({
      activeWorkspaceId: workspaceA,
      layouts: {
        [workspaceA]: createWorkspaceLayout('pane-a'),
        [workspaceB]: createWorkspaceLayout('pane-b')
      },
      lastActiveFileByWorkspace: {
        [workspaceA]: 'src/a.ts',
        [workspaceB]: 'lib/b.ts'
      },
      fileExplorerStates: { [workspaceA]: viewA, [workspaceB]: viewB }
    })
    let explorerProjectionWrites = 0
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.fileExplorerStates !== previous.fileExplorerStates) explorerProjectionWrites += 1
    })

    await useAppStore.getState().selectWorkspace(workspaceB)
    await useAppStore.getState().selectWorkspace(workspaceA)
    unsubscribe()

    const revisited = useAppStore.getState().fileExplorerStates[workspaceA]!
    expect(revisited).toBe(viewA)
    expect(revealFileExplorerPath(revisited, 'src/a.ts')).toBe(revisited)
    expect(revisited.selection.selectedPaths).toEqual(new Set(['src/a.ts', 'src/application.ts']))
    expect(revisited.expandedPaths).toEqual(new Set(['src']))
    expect(explorerProjectionWrites).toBe(0)
  })

  it('collapses the project rail without changing Workspace or surface-tool owners', () => {
    const tabs = useAppStore.getState().tabs
    const layouts = useAppStore.getState().layouts
    const sessions = useAppStore.getState().sessions
    useAppStore.setState({ projectRailOpen: true, toolsOpen: true, toolDockWidth: 236 })

    useAppStore.getState().toggleProjectRail()

    expect(useAppStore.getState()).toMatchObject({
      projectRailOpen: false,
      toolsOpen: true,
      toolDockWidth: 236
    })
    expect(useAppStore.getState().tabs).toBe(tabs)
    expect(useAppStore.getState().layouts).toBe(layouts)
    expect(useAppStore.getState().sessions).toBe(sessions)

    useAppStore.getState().toggleProjectRail()
    expect(useAppStore.getState()).toMatchObject({ projectRailOpen: true, toolDockWidth: 236 })
  })

  it('keeps existing tabs bound while new tabs use the selected worktree', () => {
    const main: WorkspaceRecord = {
      id: 'main-workspace',
      name: 'repo',
      hostId: 'local',
      path: _hygiene_fixturePath("repo"),
      kind: 'folder'
    }
    const feature: WorkspaceRecord = {
      id: 'feature-workspace',
      name: 'feature/worktree-context',
      hostId: 'local',
      path: _hygiene_fixturePath("repo.worktrees/feature-worktree-context"),
      kind: 'worktree',
      repoPath: _hygiene_fixturePath("repo"),
      branch: 'feature/worktree-context'
    }
    const oldTabId = 'file:main-workspace:README.md'
    const oldTab = createWorkbenchTab(oldTabId, {
      regionId: initialWorkbenchRegionId(oldTabId),
      kind: 'file',
      workspaceId: main.id,
      path: 'README.md'
    })
    const oldLayout = createWorkspaceLayout('main-pane', [oldTab.id])
    const initialConfig: AppConfig = {
      version: 9,
      hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
      executors: {},
      workspaces: [main],
      appearance: { terminalTheme: 'graphite' },
      browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
    }
    const selectedConfig: AppConfig = {
      ...initialConfig,
      workspaces: [main, feature]
    }

    useAppStore.setState({
      config: initialConfig,
      sessions: [],
      activeWorkspaceId: main.id,
      tabs: { [oldTab.id]: oldTab },
      layouts: { [main.id]: oldLayout },
      mainSurface: 'board',
      error: 'stale error'
    })

    useAppStore.getState().activateWorkspaceSelection({
      config: selectedConfig,
      workspace: feature
    })

    const selected = useAppStore.getState()
    expect(selected.config).toBe(selectedConfig)
    expect(selected.activeWorkspaceId).toBe(feature.id)
    expect(selected.mainSurface).toBe('workbench')
    expect(selected.error).toBeNull()
    expect(selected.tabs[oldTab.id]).toEqual(oldTab)
    expect(selected.layouts[main.id]).toBe(oldLayout)
    expect(selected.layouts[feature.id]?.groups[0]?.tabOrder).toEqual([])

    selected.openLauncher({ workspaceId: feature.id, reveal: true })

    const withLauncher = useAppStore.getState()
    const launcher = Object.values(withLauncher.tabs).find(
      (tab) => titleWorkbenchSurface(tab).kind === 'launcher' && tab.workspaceId === feature.id
    )
    expect(launcher).toBeDefined()
    expect(withLauncher.layouts[feature.id]?.groups[0]?.activeTabId).toBe(launcher?.id)
    expect(withLauncher.tabs[oldTab.id]?.workspaceId).toBe(main.id)
    expect(withLauncher.layouts[main.id]).toBe(oldLayout)
  })

  it('shares tool dock open and width while Workspace keeps its own tool selection', () => {
    useAppStore.setState({
      toolsOpen: true,
      workspaceTool: 'files-branches',
      toolDockWidth: 300,
      mainSurface: 'workbench'
    })

    const store = useAppStore.getState()
    store.setWorkspaceTool('agents')
    store.setToolDockWidth(378)
    store.setMainSurface('board')

    expect(useAppStore.getState()).toMatchObject({
      toolsOpen: true,
      workspaceTool: 'agents',
      toolDockWidth: 378,
      mainSurface: 'board'
    })

    useAppStore.getState().setMainSurface('workbench')
    expect(useAppStore.getState()).toMatchObject({
      toolsOpen: true,
      workspaceTool: 'agents',
      toolDockWidth: 378,
      mainSurface: 'workbench'
    })

    useAppStore.getState().toggleTools()
    expect(useAppStore.getState().toolsOpen).toBe(false)
  })

  it('reopens an existing background Agent after its Tab View closes', async () => {
    const workspace: WorkspaceRecord = {
      id: 'workspace', name: 'repo', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder'
    }
    const session: SessionSnapshot = {
      id: 'agent-session',
      kind: 'agent',
      providerId: 'codex',
      executorId: 'codex',
      hostId: 'local',
      workspacePath: workspace.path,
      label: 'Background review',
      capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
      agentSessionUpdatedAt: 2,
      promptSubmissionPredecessor: null,
      createdAt: 1,
      updatedAt: 2,
      processState: 'running',
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      latestOutputBytes: 0,
      control: {
        kind: 'agent',
        hostId: 'local',
        agentSessionId: 'agent-session',
        run: { runId: 'agent-run' }
      }
    }
    useAppStore.setState({
      config: {
        version: 9,
        hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
        executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
        workspaces: [workspace],
        appearance: { terminalTheme: 'graphite' },
        browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
      },
      sessions: [session],
      activeWorkspaceId: workspace.id,
      tabs: {},
      layouts: { [workspace.id]: createWorkspaceLayout('pane') }
    })

    useAppStore.getState().selectSession(session.id, 'pane')
    const firstTab = Object.values(useAppStore.getState().tabs).find(
      (tab) => titleWorkbenchSurface(tab).kind === 'agent'
    )!
    expect(titleWorkbenchSurface(firstTab)).toMatchObject({ sessionId: session.id })

    await useAppStore.getState().closeTab(workspace.id, 'pane', firstTab.id, {
      keepAgentSessions: true
    })
    expect(useAppStore.getState().sessions).toEqual([session])
    expect(useAppStore.getState().tabs[firstTab.id]).toBeUndefined()

    useAppStore.getState().selectSession(session.id, 'pane')
    expect(titleWorkbenchSurface(useAppStore.getState().tabs[firstTab.id]!)).toMatchObject({
      kind: 'agent',
      sessionId: session.id
    })
  })
})

function prepareUniversalTab(): { workspace: WorkspaceRecord; tabId: string } {
  const workspace: WorkspaceRecord = {
    id: `workspace-${crypto.randomUUID()}`,
    name: 'repo',
    hostId: 'local',
    path: _hygiene_fixturePath("repo"),
    kind: 'folder'
  }
  const config: AppConfig = {
    version: 9,
    hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
    executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
    workspaces: [workspace],
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
  }
  useAppStore.setState({
    config,
    sessions: [],
    timelines: {},
    activeWorkspaceId: workspace.id,
    tabs: {},
    layouts: { [workspace.id]: createWorkspaceLayout('pane') },
    error: null
  })
  useAppStore.getState().openLauncher({ workspaceId: workspace.id, tabGroupId: 'pane', reveal: true })
  const tabId = useAppStore.getState().layouts[workspace.id]!.groups[0]!.activeTabId!
  expect(titleWorkbenchSurface(useAppStore.getState().tabs[tabId]!).kind).toBe('launcher')
  return { workspace, tabId }
}

describe('universal new tab transitions', () => {
  it('opens a launcher surface in the focused pane', () => {
    const { workspace } = prepareUniversalTab()

    const state = useAppStore.getState()
    const tabId = state.layouts[workspace.id]!.groups[0]!.activeTabId!
    expect(titleWorkbenchSurface(state.tabs[tabId]!)).toMatchObject({
      kind: 'launcher', workspaceId: workspace.id
    })
  })

  it('replaces the same tab with a raw terminal session', async () => {
    const { workspace, tabId } = prepareUniversalTab()

    const launcher = useAppStore.getState().tabs[tabId]!
    await useAppStore.getState().launchTerminal('pane', {
      tabId,
      regionId: launcher.layout.activeRegionId
    })

    const state = useAppStore.getState()
    expect(state.layouts[workspace.id]?.groups[0]?.activeTabId).toBe(tabId)
    const terminalSurface = titleWorkbenchSurface(state.tabs[tabId]!)
    expect(terminalSurface).toMatchObject({ kind: 'terminal', workspaceId: workspace.id })
    const session = terminalSurface.kind === 'terminal'
      ? state.sessions.find((item) => item.id === terminalSurface.sessionId)
      : null
    expect(session).toMatchObject({ kind: 'terminal', providerId: null, workspacePath: workspace.path })
  })

  it('replaces the same tab with an agent session', async () => {
    const { workspace, tabId } = prepareUniversalTab()

    const launcher = useAppStore.getState().tabs[tabId]!
    await useAppStore.getState().launchAgent('codex', 'ship it', 'pane', {
      tabId,
      regionId: launcher.layout.activeRegionId
    })

    const state = useAppStore.getState()
    expect(state.layouts[workspace.id]?.groups[0]?.activeTabId).toBe(tabId)
    const agentSurface = titleWorkbenchSurface(state.tabs[tabId]!)
    expect(agentSurface).toMatchObject({ kind: 'agent', workspaceId: workspace.id })
    const session = agentSurface.kind === 'agent'
      ? state.sessions.find((item) => item.id === agentSurface.sessionId)
      : null
    expect(session).toMatchObject({ kind: 'agent', providerId: 'codex', workspacePath: workspace.path })
  })

  it('replaces and closes the same tab with a Main-owned browser resource', async () => {
    const { workspace, tabId } = prepareUniversalTab()

    const launcher = useAppStore.getState().tabs[tabId]!
    const regionId = launcher.layout.activeRegionId
    await useAppStore.getState().createBrowser('pane', { tabId, regionId })

    const opened = useAppStore.getState()
    expect(opened.layouts[workspace.id]?.groups[0]?.activeTabId).toBe(tabId)
    expect(titleWorkbenchSurface(opened.tabs[tabId]!)).toMatchObject({
      browserId: regionId,
      kind: 'browser',
      url: 'about:blank'
    })

    const owner = await connectWorkbenchCloseApiOwner()
    const close = vi.spyOn(api.browser, 'close')
    try {
      await opened.closeTab(workspace.id, 'pane', tabId)
      expect(close).toHaveBeenCalledExactlyOnceWith(regionId)
    } finally { await owner.dispose() }

    expect(useAppStore.getState().tabs[tabId]).toBeUndefined()
    expect(useAppStore.getState().layouts[workspace.id]?.groups[0]?.tabOrder).toEqual([])
  })
})

describe('Scratch Topic workbench binding', () => {
  function prepareScratch(path = _hygiene_fixturePath("scratch")) {
    const workspace: WorkspaceRecord = {
      id: SCRATCH_WORKSPACE_ID,
      name: 'Scratch',
      hostId: 'local',
      path,
      kind: 'folder'
    }
    useAppStore.setState({
      config: {
        version: 9,
        hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
        executors: {
          codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true }
        },
        workspaces: [workspace],
        appearance: { terminalTheme: 'graphite' },
        browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
      },
      sessions: [],
      timelines: {},
      activeWorkspaceId: workspace.id,
      tabs: {},
      layouts: { [workspace.id]: createWorkspaceLayout('scratch-pane') },
      workspaceFileRevisions: {},
      error: null
    })
    return workspace
  }

  async function prepareTopics() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'workspace-topics-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const workspace = prepareScratch(join(root, '.agentmux/scratch'))
    await mkdir(workspace.path, { recursive: true })
    const owner = new ScratchTopics()
    const { files, create } = connectTopicOwner(root, workspace, owner)
    vi.spyOn(api.scratch, 'ensureMote').mockImplementation((_workspace, topicId) => owner.ensureMote(workspace, topicId))
    vi.spyOn(api.scratch, 'readTopic').mockImplementation((_workspace, topicId) => owner.read(workspace, topicId))
    vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => owner.list(workspace))
    vi.spyOn(api.scratch, 'renameTitle').mockImplementation((_workspace, topicId, title) => owner.renameTitle(workspace, topicId, title))
    vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => files.read(workspace, path))
    vi.spyOn(api.files, 'write').mockImplementation((_workspace, input) => files.write(workspace, input))
    return { workspace, create }
  }

  it('creates a real Topic and a durable owner View from the empty panel action', async () => {
    const { workspace, create } = await prepareTopics()

    const topic = await useAppStore.getState().createScratchTopic()

    const state = useAppStore.getState()
    const activeTabId = state.layouts[workspace.id]!.groups[0]!.activeTabId!
    expect(activeTabId).not.toBe(topic.id)
    expect(state.tabs[activeTabId]).toMatchObject({ id: activeTabId, workspaceId: workspace.id, topicId: topic.id })
    expect(titleWorkbenchSurface(state.tabs[activeTabId]!)).toMatchObject({
      kind: 'terminal', phase: 'attached', workspaceId: workspace.id
    })
    expect(state.layouts[workspace.id]!.activeGroupId).toBe('scratch-pane')
    expect(state.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([activeTabId])
    expect(create).toHaveBeenCalledExactlyOnceWith('topic.create', { topicId: topic.id, title: 'New Topic' })
    expect(state.workspaceFileRevisions[workspace.id]).toBe(1)

    const nextTopic = await useAppStore.getState().createScratchTopic()
    const nextState = useAppStore.getState()
    const nextTabId = nextState.layouts[workspace.id]!.groups[0]!.activeTabId!
    expect(nextTopic.id).not.toBe(topic.id)
    expect(nextTabId).not.toBe(nextTopic.id)
    expect(nextState.tabs[activeTabId]).toBe(state.tabs[activeTabId])
    expect(nextState.tabs[nextTabId]).toMatchObject({ id: nextTabId, workspaceId: workspace.id, topicId: nextTopic.id })
    expect(titleWorkbenchSurface(nextState.tabs[nextTabId]!)).toMatchObject({
      kind: 'terminal', phase: 'attached', workspaceId: workspace.id
    })
    expect(nextState.layouts[workspace.id]!.activeGroupId).toBe('scratch-pane')
    expect(nextState.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([activeTabId, nextTabId])
    expect(nextState.layouts[workspace.id]!.groups[0]!.activeTabId).toBe(nextTabId)
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenNthCalledWith(2, 'topic.create', { topicId: nextTopic.id, title: 'New Topic' })
  })

  it('focuses the bound View or selects the original empty Topic without starting a Terminal', async () => {
    const { workspace, create } = await prepareTopics()
    const firstTopic = await useAppStore.getState().createScratchTopic()
    const firstState = useAppStore.getState()
    const firstTabId = firstState.layouts[workspace.id]!.groups[0]!.activeTabId!
    const firstTab = firstState.tabs[firstTabId]!
    const secondTopic = await useAppStore.getState().createScratchTopic()
    const secondState = useAppStore.getState()
    const secondTabId = secondState.layouts[workspace.id]!.groups[0]!.activeTabId!
    expect(firstTabId).not.toBe(firstTopic.id)
    expect(secondTabId).not.toBe(secondTopic.id)
    expect(secondState.tabs[firstTabId]).toBe(firstTab)
    expect(secondState.tabs[secondTabId]?.topicId).toBe(secondTopic.id)
    expect(secondState.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([firstTabId, secondTabId])
    expect(secondState.layouts[workspace.id]!.groups[0]!.activeTabId).toBe(secondTabId)
    expect(create.mock.calls).toEqual([firstTopic, secondTopic].map(topic => ['topic.create', { topicId: topic.id, title: 'New Topic' }]))

    await useAppStore.getState().openScratchTopic(firstTopic.id)

    let state = useAppStore.getState()
    const activeTabId = state.layouts[workspace.id]!.groups[0]!.activeTabId!
    expect(activeTabId).toBe(firstTabId)
    expect(state.tabs[activeTabId]).toBe(firstTab)
    expect(state.tabs[activeTabId]?.topicId).toBe(firstTopic.id)
    expect(state.layouts[workspace.id]!.activeGroupId).toBe('scratch-pane')
    expect(state.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([firstTabId, secondTabId])

    const terminalTab = createWorkbenchTab('session:plain-terminal', {
      regionId: initialWorkbenchRegionId('session:plain-terminal'),
      kind: 'terminal',
      phase: 'attached',
      workspaceId: workspace.id,
      sessionId: 'plain-terminal'
    })
    useAppStore.setState({
      tabs: { [terminalTab.id]: terminalTab },
      layouts: { [workspace.id]: createWorkspaceLayout('scratch-pane', [terminalTab.id]) }
    })
    const terminal = vi.spyOn(api.sessions, 'launchTerminal')
    expect(await useAppStore.getState().openScratchTopic(secondTopic.id)).toBe(true)

    state = useAppStore.getState()
    expect(state.workbenchSpaceSelection).toMatchObject({
      workspaceId: workspace.id, topicId: secondTopic.id, zoneId: secondState.tabs[secondTabId]?.space?.zoneId,
      groupId: null, tabId: null, regionId: null
    })
    expect(terminal).not.toHaveBeenCalled()
    expect(state.tabs[terminalTab.id]).toBe(terminalTab)
    expect(state.tabs[terminalTab.id]?.topicId).toBeUndefined()
    expect(state.layouts[workspace.id]!.activeGroupId).toBe('scratch-pane')
    expect(state.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([terminalTab.id])
    expect(state.layouts[workspace.id]!.groups[0]!.activeTabId).toBe(terminalTab.id)
  })

  it('renames a Topic title without changing its View binding and invalidates the filesystem snapshot', async () => {
    const { workspace } = await prepareTopics()
    const topic = await useAppStore.getState().createScratchTopic()
    const activeTabId = useAppStore.getState().layouts[workspace.id]!.groups[0]!.activeTabId!

    const renamed = await useAppStore.getState().renameScratchTopic(topic.id, 'Shared outcome')

    const state = useAppStore.getState()
    expect(api.scratch.renameTitle).toHaveBeenCalledWith(workspace.id, topic.id, 'Shared outcome')
    expect(renamed).toMatchObject({ id: topic.id, directoryPath: topic.directoryPath, title: 'Shared outcome' })
    expect(state.tabs[activeTabId]?.topicId).toBe(topic.id)
    expect(state.workspaceFileRevisions[workspace.id]).toBe(2)
  })

  it('invalidates Topic snapshots when the built-in editor saves a direct topic.md', async () => {
    const { workspace } = await prepareTopics()
    const topic = await useAppStore.getState().createScratchTopic()
    const opened = await useAppStore.getState().openFile(topic.topicPath, 'scratch-pane')
    expect(opened, useAppStore.getState().error ?? '').toBe(true)
    const matches = Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)
      .filter(region => region.kind === 'file' && region.workspaceId === workspace.id && region.path === topic.topicPath)
      .map(region => ({ tabId: tab.id, regionId: region.regionId })))
    expect(matches).toHaveLength(1)
    const { tabId, regionId } = matches[0]!
    useAppStore.getState().updateDocument(tabId, '# Edited in the file editor\n\nKeep the body.\n', regionId)

    await useAppStore.getState().saveDocument(tabId, regionId)

    expect(api.files.write).toHaveBeenCalledWith(workspace.id, expect.objectContaining({
      path: topic.topicPath,
      content: '# Edited in the file editor\n\nKeep the body.\n'
    }))
    expect(useAppStore.getState().workspaceFileRevisions[workspace.id]).toBe(2)
    await expect(api.scratch.readTopic(workspace.id, topic.id)).resolves.toMatchObject({
      id: topic.id,
      title: 'Edited in the file editor'
    })
  })

  it('carries the View’s bound Topic into the launch without changing ordinary launch inputs', async () => {
    const { workspace } = await prepareTopics()
    // Public Mote creation retains a real bound launcher. Ordinary Topic creation
    // promotes it to an attached Terminal, which is not a legal launch target.
    const ensureTopic = vi.spyOn(api.scratch, 'ensureTopic')
    const terminal = vi.spyOn(api.sessions, 'launchTerminal')
    const topic = await useAppStore.getState().createScratchTopic('mote')
    const state = useAppStore.getState()
    const tabId = state.layouts[workspace.id]!.groups[0]!.activeTabId!
    const launcher = state.tabs[tabId]!
    const regionId = launcher.layout.activeRegionId
    expect(tabId).not.toBe(topic.id)
    expect(topic.soul).toBeDefined()
    expect(api.scratch.ensureMote).toHaveBeenCalledExactlyOnceWith(workspace.id, topic.id, undefined)
    expect(ensureTopic).not.toHaveBeenCalled()
    expect(topic.physicalDirectoryPath).toBeTruthy()
    expect(terminal).not.toHaveBeenCalled()
    expect(launcher.topicId).toBe(topic.id)
    expect(titleWorkbenchSurface(launcher)).toEqual({ kind: 'launcher', regionId, workspaceId: workspace.id })
    expect(state.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([tabId])
    const launch = vi.spyOn(api.sessions, 'launchAgent')

    await useAppStore.getState().launchAgent('codex', 'work together', 'scratch-pane', {
      tabId,
      regionId
    })

    expect(launch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      executorId: 'codex', hostId: workspace.hostId, workspacePath: workspace.path,
      prompt: 'work together', scratchTopicId: topic.id, expectedTopicPath: topic.physicalDirectoryPath,
      agentSessionId: expect.any(String), createOperationId: expect.any(String)
    }), undefined)
    const launched = await launch.mock.results[0]!.value
    const attached = useAppStore.getState()
    expect(attached.tabs[tabId]?.topicId).toBe(topic.id)
    expect(titleWorkbenchSurface(attached.tabs[tabId]!)).toMatchObject({
      kind: 'agent', phase: 'attached', regionId, workspaceId: workspace.id, sessionId: launched.session.id
    })
    expect(attached.layouts[workspace.id]!.activeGroupId).toBe('scratch-pane')
    expect(attached.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([tabId])
    expect(attached.layouts[workspace.id]!.groups[0]!.activeTabId).toBe(tabId)
    expect(attached.workspaceFileRevisions[workspace.id]).toBe(state.workspaceFileRevisions[workspace.id]! + 1)
  })

  it('launches with no Topic from an unbound View instead of minting one from the Tab id', async () => {
    const workspace = prepareScratch()
    useAppStore.getState().openLauncher({ workspaceId: workspace.id, tabGroupId: 'scratch-pane', reveal: true })
    const state = useAppStore.getState()
    const tabId = state.layouts[workspace.id]!.groups[0]!.activeTabId!
    const launcher = state.tabs[tabId]!
    const launch = vi.spyOn(api.sessions, 'launchAgent')

    await useAppStore.getState().launchAgent('codex', 'work alone', 'scratch-pane', {
      tabId,
      regionId: launcher.layout.activeRegionId
    })

    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch.mock.calls[0]![0]).not.toHaveProperty('scratchTopicId')
    expect(useAppStore.getState().tabs[tabId]?.topicId).toBeUndefined()
  })
})
