// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FocusProjectLauncherButton, useFocusProjectLauncher } from '../src/renderer/src/components/FocusProjectLauncher'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial, desktopSpatialGraph, desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { earlierTopicInputId, focusLauncherId, focusLauncherTargets } from '../src/renderer/src/lib/focus-project-launcher'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { restoredPendingAgentLaunches } from '../src/renderer/src/lib/session-state'
import { hydratePersistedTab } from '../src/renderer/src/lib/workbench-persistence'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { useAppStore } from '../src/renderer/src/store'
import { workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { deferred } from './helpers/deferred'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })
const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!, spaceId = workspaceProjectId(workspace)
const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId), groupId = 'project-pane'
const prompt = 'Keep the first request'

async function projectFixture() {
  const root = await mkdtemp(join(tmpdir(), 'amux-focus-retry-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const file = join(root, 'spatial.json')
  const owner = new AgentMuxSpatialStateStore(file)
  useAppStore.setState({ config: composerConfig, sessions: [], loading: false, tabs: {}, activeWorkspaceId: workspace.id,
    layouts: { [workspace.id]: createWorkspaceLayout(groupId, []) }, spaceZoneBindings: {},
    detectExecutors: vi.fn(), pendingAgentLaunches: {}, agentComposerDrafts: {} })
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(), []), {
    spaceId, sourceZoneId: workspaceZoneId(spaceId, workspace.id), topicId, title: 'First topic', expectedRevision: 1
  })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, composerConfig) })
  await owner.commit({ expectedRevision: 0, graph })
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => owner.retainDisplayLabels(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  await initializeSpatialControlFixture()
  const spaceIds = [spaceId]
  const target = focusLauncherTargets({ name: workspace.name, spaceIds }).find(item => item.zoneId === zoneId)!
  const key = focusLauncherId(target)
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {} })
  useLauncherState.getState().setDraft(key, 'prompt', prompt)
  return { file, key, target, spaceIds }
}

function Heading() {
  const launcher = useFocusProjectLauncher(() => true)
  return <><FocusProjectLauncherButton project={{ name: workspace.name, spaceIds: [spaceId] }} onOpen={launcher.open} />{launcher.panel}</>
}

it('rechecks a manually chosen location without falling back to the root or replacing current edits', async () => {
  const { key } = await projectFixture()
  await dom.render(<Heading />)
  await dom.click('.focus-project-launcher-button')
  await dom.click('[aria-label="New tab location"]')
  const topic = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes('First topic'))!
  await act(async () => topic.click())
  expect(dom.editorText()).toBe(prompt)
  const original = useAppStore.getState().spaceZoneBindings
  const refresh = vi.fn(async () => {})
  await act(async () => useAppStore.setState({ refreshSpatialState: refresh, spaceZoneBindings: {
    ...original, [zoneId]: { ...original[zoneId]!, relations: {} }
  } }))
  const button = () => [...dom.container.querySelectorAll('button')].find(item => item.textContent === 'Check project locations')
  const launch = () => dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')!
  expect(launch().disabled).toBe(true)
  expect(dom.editor().getAttribute('contenteditable')).toBe('true')
  const edited = 'Edited while the original location is unavailable'
  await act(async () => { useLauncherState.getState().setDraft(key, 'prompt', edited) })
  await act(async () => button()!.click())
  expect(refresh).toHaveBeenCalledOnce()
  expect(dom.editorText()).toBe(edited)
  expect(launch().disabled).toBe(true)
  refresh.mockImplementationOnce(async () => { useAppStore.setState({ spaceZoneBindings: original }) })
  await act(async () => button()!.click())
  expect(launch().disabled).toBe(false)
  expect(button()).toBeUndefined()
  expect(dom.editorText()).toBe(edited)
  expect(useAppStore.getState().tabs).toEqual({})
})

it('rechecks the clicked stale option even when the project root remains usable', async () => {
  await projectFixture()
  await dom.render(<Heading />)
  await dom.click('.focus-project-launcher-button')
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes('First topic'))!
  const original = useAppStore.getState().spaceZoneBindings
  const refresh = vi.fn(async () => {})
  await act(async () => useAppStore.setState({ refreshSpatialState: refresh, spaceZoneBindings: {
    ...original, [zoneId]: { ...original[zoneId]!, relations: {} }
  } }))
  await act(async () => option.click())
  const check = () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Check project locations')!
  await act(async () => check().click())
  expect(refresh).toHaveBeenCalledOnce()
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  refresh.mockImplementationOnce(async () => { useAppStore.setState({ spaceZoneBindings: original }) })
  await act(async () => check().click())
  expect(dom.editorText()).toBe(prompt)
  expect(useAppStore.getState().tabs).toEqual({})
})

async function failedCreation(replaceShortcut = false) {
  const { file, key, target, spaceIds } = await projectFixture()
  const rejected = Object.assign(new Error('Not applied'), { controlFailure: { disposition: 'not_applied' } })
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(rejected)
  if (replaceShortcut) launch.mockImplementationOnce(async () => {
    const tabId = useAppStore.getState().openLauncher({ workspaceId: workspace.id, tabGroupId: groupId,
      targetSpaceId: spaceId, zoneId, reveal: false })!
    const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
    useLauncherState.getState().setFocusProject(key, { placement: { displayWorkspaceId: workspace.id, groupId, tabId, regionId } })
    throw rejected
  })
  const start = vi.spyOn(useAppStore.getState(), 'launchAgent')
  await dom.render(<NewTabSurface tabGroupId={groupId} focusProject={{ spaceIds, target,
    current: () => true, valid: () => true, checkLocations: null, onMaterialized: vi.fn() }} />)
  await dom.click('.launcher-launch-button')
  await act(async () => { await expect(start.mock.results[0]!.value).rejects.toThrow('Not applied') })
  await dom.render(null)
  const placement = { ...launch.mock.calls[0]![0].launcher!, displayWorkspaceId: workspace.id, groupId }
  const { tabId, regionId } = placement
  expect(launch).toHaveBeenCalledOnce()
  launch.mockClear()
  // Read the durable graph through a fresh owner. The original in-memory
  // Launcher must not furnish any of the identity checks below.
  const stored = await new AgentMuxSpatialStateStore(file).readForLayout()
  const workbench = desktopWorkbenchFromSpatial(stored!.graph)
  const tab = hydratePersistedTab(workbench.tabs[tabId]!)
  useAppStore.setState({ tabs: { [tabId]: tab }, layouts: workbench.layouts })
  const retry = () => useAppStore.getState().launchAgent('codex', prompt, groupId, { tabId, regionId })
  return { placement, tab, key, target, launch, report, retry }
}

function observePendingRequest(launch: Awaited<ReturnType<typeof failedCreation>>['launch']) {
  let original: ReturnType<typeof restoredPendingAgentLaunches>[string]['request']
  launch.mockImplementationOnce(async input => {
    const bytes = localStorage.getItem(WORKBENCH_USER_STATE_KEY)
    const saved = bytes ? JSON.parse(bytes).state : undefined
    original = restoredPendingAgentLaunches(saved?.pendingAgentLaunches)[input.agentSessionId!]?.request
    throw Error('Lost reply')
  })
  return () => original
}

it('retains the exact original retry before dispatch even after another task takes the project shortcut', async () => {
  const { placement, key, launch, report, retry } = await failedCreation(true)
  const newer = useLauncherState.getState().drafts[key]!.focusProject!.placement!
  expect(newer.regionId).not.toBe(placement.regionId)
  const failureAt = (regionId: string) => expect.objectContaining({ lifecycle: expect.objectContaining({ regionId }) })
  expect(report).toHaveBeenCalledWith(expect.any(Error), failureAt(placement.regionId))
  expect(report).not.toHaveBeenCalledWith(expect.any(Error), failureAt(newer.regionId))
  let scans = 0
  const unrelated = Object.fromEntries(Array.from({ length: 128 }, (_, index) =>
    ['other-' + index, { note: '', browser: '', prompt: 'Other input' }]))
  useLauncherState.setState({ drafts: new Proxy({ ...useLauncherState.getState().drafts, ...unrelated }, {
    ownKeys(drafts) { scans++; return Reflect.ownKeys(drafts) }
  }) })
  scans = 0
  const set = localStorage.setItem.bind(localStorage)
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
    if (name === WORKBENCH_USER_STATE_KEY && Object.keys(JSON.parse(value).state.pendingAgentLaunches).length)
      throw Error('Cannot save pending request')
    set(name, value)
  })
  await expect(retry()).rejects.toThrow('Cannot save pending request')
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(placement.regionId)).toBe(prompt)
  expect(useAppStore.getState().tabs[placement.tabId]?.regions[placement.regionId]?.kind).toBe('launcher')
  expect(scans).toBe(0)
  write.mockRestore()
  const observed = observePendingRequest(launch)
  await expect(retry()).rejects.toThrow('Lost reply')
  expect(launch).toHaveBeenCalledOnce()
  expect(observed()).toMatchObject({ createOperationId: launch.mock.calls[0]![0].createOperationId,
    prompt, launcher: { tabId: placement.tabId, regionId: placement.regionId } })
  expect(useLauncherState.getState().drafts[key]?.focusProject?.placement).toEqual(newer)
})

it('refuses a different owner during the input handshake without losing the restored draft', async () => {
  const { placement, launch, retry } = await failedCreation()
  const original = useAppStore.getState().spaceZoneBindings
  vi.spyOn(api.sessions, 'readInputEpoch').mockImplementationOnce(async () => {
    useAppStore.setState({ spaceZoneBindings: { ...original, [zoneId]: { ...original[zoneId]!, spaceId: 'another-project' } } })
    return null
  })
  await expect(retry()).rejects.toThrow('original Topic directory')
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(placement.regionId)).toBe(prompt)
  useAppStore.setState({ spaceZoneBindings: original })
  await expect(retry()).rejects.toThrow('Not applied')
  expect(launch).toHaveBeenCalledOnce()
})

it.each(['unchanged', 'newer', 'retyped'])('settles only the %s Focus input after a pre-dispatch failure and Region retry', async edit => {
  const { key, target, spaceIds } = await projectFixture()
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
    const session = composerSession(input.agentSessionId!)
    const { continuity: _private, continuityOperations: _operations, ...created } = agentCreationFixture(session)
    return { session, created, projectionFailures: [], timeline: { agentSessionId: session.id, revision: 1, items: [] } }
  })
  vi.spyOn(api.sessions, 'readInputEpoch').mockRejectedValueOnce(new Error('Input unavailable'))
  const start = vi.spyOn(useAppStore.getState(), 'launchAgent')
  const owner = useLauncherState.getState()
  owner.setDraft(key, 'note', 'Private note')
  await dom.render(<NewTabSurface tabGroupId={groupId} focusProject={{ spaceIds, target,
    current: () => true, valid: () => true, checkLocations: null, onMaterialized: vi.fn() }} />)
  await dom.click('.launcher-launch-button')
  await expect(start.mock.results[0]!.value).rejects.toThrow('Input unavailable')
  expect(launch).not.toHaveBeenCalled()
  const placed = useLauncherState.getState().drafts[key]!
  expect(placed.prompt).toBe(prompt)
  const position = placed.focusProject!.placement!
  await dom.render(<NewTabSurface tabGroupId={groupId} tabId={position.tabId} regionId={position.regionId} />)
  expect(dom.editorText()).toBe(prompt)
  if (edit !== 'unchanged') owner.setDraft(key, 'prompt', 'Another task')
  if (edit === 'retyped') owner.setDraft(key, 'prompt', prompt)
  await dom.click('.launcher-launch-button')
  await act(async () => { await start.mock.results[1]!.value })
  expect(launch).toHaveBeenCalledOnce()
  expect(launch.mock.calls[0]![0].prompt).toBe(prompt)
  expect(useAppStore.getState().tabs[position.tabId]?.regions[position.regionId]).toMatchObject({ kind: 'agent', phase: 'attached' })
  const remaining = useLauncherState.getState().drafts[key]!
  expect(remaining.focusProject?.placement).toBeUndefined()
  expect(remaining.prompt).toBe(edit === 'unchanged' ? undefined : edit === 'newer' ? 'Another task' : prompt)
  expect(remaining.note).toBe('Private note')
})

it.each(['retyped', 'replaced'])('preserves a %s identical prompt while the first Focus launch is preparing', async change => {
  const { key, target, spaceIds } = await projectFixture()
  const start = vi.spyOn(useAppStore.getState(), 'launchAgent')
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(Error('Lost reply'))
  const handshake = vi.spyOn(api.sessions, 'readInputEpoch').mockImplementationOnce(async () => {
    const drafts = useLauncherState.getState()
    if (change === 'retyped') {
      drafts.setDraft(key, 'prompt', '')
      drafts.setDraft(key, 'prompt', prompt)
    } else {
      const tabId = useAppStore.getState().openLauncher({ workspaceId: workspace.id, zoneId, tabGroupId: groupId, reveal: false })!
      const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
      drafts.setFocusProject(key, { placement: { displayWorkspaceId: workspace.id, groupId, tabId, regionId } })
    }
    return null
  })
  await dom.render(<NewTabSurface tabGroupId={groupId} focusProject={{ spaceIds, target,
    current: () => true, valid: () => true, checkLocations: null, onMaterialized: vi.fn() }} />)
  await dom.click('.launcher-launch-button')
  await act(async () => { await expect(start.mock.results[0]!.value).rejects.toThrow('Lost reply') })
  expect(handshake).toHaveBeenCalledOnce()
  expect(launch).toHaveBeenCalledOnce()
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(prompt)
})

it.each(['retyped', 'unchanged', 'neighbor', 'retry'])('settles only the submitted Region edit across a held spatial save (%s)', async scenario => {
  await projectFixture()
  const state = useAppStore.getState()
  await state.refreshSpatialState()
  const tabId = state.openLauncher({ workspaceId: workspace.id, zoneId, tabGroupId: groupId, reveal: true })!
  const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
  state.setAgentComposerDraft(regionId, prompt)
  const commit = vi.mocked(api.spatial.commit), save = commit.getMockImplementation()!
  const resume = deferred<void>()
  commit.mockClear().mockImplementationOnce(async input => {
    await resume.promise
    return save(input)
  })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
    const session = composerSession(input.agentSessionId!)
    const { continuity: _private, continuityOperations: _operations, ...created } = agentCreationFixture(session)
    return { session, created, projectionFailures: [], timeline: { agentSessionId: session.id, revision: 1, items: [] } }
  })
  const start = vi.spyOn(useAppStore.getState(), 'launchAgent')
  await dom.render(<NewTabSurface tabId={tabId} regionId={regionId} tabGroupId={groupId} />)
  const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
  await dom.click('.launcher-launch-button')
  try {
    await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce())
    expect(commit.mock.calls[0]![0].graph.regions).toContainEqual(expect.objectContaining({ tabId, regionId, kind: 'launcher' }))
    expect(launch).not.toHaveBeenCalled()
    if (scenario === 'retyped' || scenario === 'retry') {
      expect(editor.isEditable).toBe(true)
      await act(async () => { editor.commands.setContent('Second edit') })
      expect(dom.draft(regionId)).toBe('Second edit')
      await act(async () => { editor.commands.setContent(prompt) })
    } else if (scenario === 'neighbor') {
      await act(async () => state.setAgentComposerDraft('another-region', 'Neighbor input'))
    }
    expect(dom.draft(regionId)).toBe(prompt)
  } finally {
    if (scenario === 'retry') resume.reject(Error('Original spatial save failed'))
    else resume.resolve()
  }
  if (scenario === 'retry') {
    await act(async () => { await expect(start.mock.results[0]!.value).rejects.toThrow('Original spatial save failed') })
    expect(launch).not.toHaveBeenCalled()
    expect(dom.draft(regionId)).toBe(prompt)
    expect(useAppStore.getState().tabs[tabId]?.regions[regionId]?.kind).toBe('launcher')
    await dom.click('.launcher-launch-button')
  }
  await act(async () => { await start.mock.results.at(-1)!.value })
  expect(launch).toHaveBeenCalledOnce()
  const dispatched = launch.mock.calls[0]![0]
  expect(dispatched).toMatchObject({ prompt, launcher: { tabId, regionId } })
  expect(useAppStore.getState().tabs[tabId]?.regions[regionId]).toMatchObject({
    kind: 'agent', phase: 'attached', sessionId: dispatched.agentSessionId
  })
  expect(dom.draft(regionId)).toBe(scenario === 'retyped' ? prompt : undefined)
  if (scenario === 'neighbor') expect(dom.draft('another-region')).toBe('Neighbor input')
})

it('checkpoints the original Space Launcher request and its editable input before dispatch', async () => {
  const { file } = await projectFixture()
  const state = useAppStore.getState()
  const tabId = state.openLauncher({ workspaceId: workspace.id, zoneId, tabGroupId: groupId, reveal: true })!
  const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
  state.setAgentComposerDraft(regionId, prompt)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const observed = observePendingRequest(launch)
  await expect(state.launchAgent('codex', prompt, groupId, { tabId, regionId })).rejects.toThrow('Lost reply')
  expect(launch).toHaveBeenCalledOnce()
  expect(observed()).toMatchObject({ createOperationId: launch.mock.calls[0]![0].createOperationId, prompt, launcher: { tabId, regionId } })
  const stored = await new AgentMuxSpatialStateStore(file).readForLayout()
  expect(desktopWorkbenchFromSpatial(stored!.graph).tabs[tabId]?.regions[regionId]?.kind).toBe('launcher')
  expect(dom.draft(regionId)).toBe(prompt)
})

it('retains the Space draft when the directory Topic changes owner during the input handshake', async () => {
  await projectFixture()
  const state = useAppStore.getState()
  const tabId = state.openLauncher({ workspaceId: workspace.id, zoneId, tabGroupId: groupId, reveal: true })!
  const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
  state.setAgentComposerDraft(regionId, prompt)
  const original = state.spaceZoneBindings
  const handshake = vi.spyOn(api.sessions, 'readInputEpoch').mockImplementationOnce(async () => {
    useAppStore.setState({ spaceZoneBindings: { ...original, [zoneId]: { ...original[zoneId]!, spaceId: 'different-owner' } } })
    return null
  })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(Error('Unexpected dispatch'))
  await expect(state.launchAgent('codex', prompt, groupId, { tabId, regionId })).rejects.toThrow('original Topic directory')
  expect(handshake).toHaveBeenCalledOnce()
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(regionId)).toBe(prompt)
  expect(useAppStore.getState().tabs[tabId]?.regions[regionId]?.kind).toBe('launcher')
})

it('does not send a Space request while its original request checkpoint is unconfirmed', async () => {
  await projectFixture()
  const state = useAppStore.getState()
  const tabId = state.openLauncher({ workspaceId: workspace.id, zoneId, tabGroupId: groupId, reveal: true })!
  const regionId = useAppStore.getState().tabs[tabId]!.layout.activeRegionId
  state.setAgentComposerDraft(regionId, prompt)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const save = localStorage.setItem.bind(localStorage)
  let failed = false
  const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
    if (name === WORKBENCH_USER_STATE_KEY && Object.keys(JSON.parse(value).state.pendingAgentLaunches).length) {
      failed = true
      throw Error('Space checkpoint unconfirmed')
    }
    save(name, value)
  })
  await expect(state.launchAgent('codex', prompt, groupId, { tabId, regionId })).rejects.toThrow('Space checkpoint unconfirmed')
  expect(failed).toBe(true)
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tabId]?.regions[regionId]?.kind).toBe('launcher')
  expect(dom.draft(regionId)).toBe(prompt)
  storage.mockRestore()
  const observed = observePendingRequest(launch)
  await expect(state.launchAgent('codex', prompt, groupId, { tabId, regionId })).rejects.toThrow('Lost reply')
  expect(launch).toHaveBeenCalledOnce()
  expect(observed()?.launcher).toEqual({ tabId, regionId })
})

it('keeps a pre-upgrade address-only shortcut eligible for a checkpoint without consuming its private input', async () => {
  const { placement, tab, target, launch, retry } = await failedCreation()
  const surface = tab.regions[placement.regionId]
  if (surface?.kind !== 'launcher') throw Error('Expected original Launcher')
  const { focusOrigin: _oldVersion, ...old } = surface
  useAppStore.setState({ tabs: { [tab.id]: { ...tab, regions: { [placement.regionId]: old } } } })
  const legacy = earlierTopicInputId(target)!
  useLauncherState.setState({ drafts: { [legacy]: { browser: '', note: '', prompt: 'Earlier private input', focusProject: { placement } } } })
  const observed = observePendingRequest(launch)
  await expect(retry()).rejects.toThrow('Lost reply')
  expect(observed()?.prompt).toBe(prompt)
  expect(useLauncherState.getState().drafts[legacy]?.prompt).toBe('Earlier private input')
})
