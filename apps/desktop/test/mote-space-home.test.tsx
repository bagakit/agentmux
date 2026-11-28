// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { ContinuousProgressLoop, FileReadParams, FileReadResult } from '@agentmux/core'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import type { DesktopContinuityOperation } from '../src/shared/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteApp, moteClick, moteType, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, neighborAgent, neighborTab, customTab, customAgent, customMoteId, executionAgent, quietMoteId, moteTopics, moteDirectoryListing, scratchWorkspace } from './fixtures/mote-workface'
import type { MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { desktopWorkbenchObservationSchema } from '../src/shared/client-observation'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicIdentityPath, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { createWorkbenchTab, documentKey, fileTabId } from '../src/renderer/src/lib/workbench-tabs'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'

vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: ({ value, path }: { value: string; path: string }) =>
  createElement('textarea', { 'data-source-model': path, value, readOnly: true }) }))

let app: MoteAppFixture
const rootPath = scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)
const revision = 'sha256:' + 'b'.repeat(64)
const node = <T extends HTMLElement>(selector: string): T => {
  const found = app.container.querySelector<T>(selector)
  expect(found, selector).not.toBeNull(); return found!
}
const button = (label: string) => {
  const found = [...app.container.querySelectorAll<HTMLButtonElement>('.mote-space-frame__header button, [data-mote-details] button')]
    .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)
  expect(found, label).toBeDefined(); return found!
}
function material(params: FileReadParams, directory = rootPath): FileReadResult {
  const path = directory + '/' + params.path
  return { resource: { ...params.expectedResource, zoneId: params.zoneId, zonePath: scratchWorkspace.path + '/' + directory, path },
    result: { status: 'read', document: { path, revision,
      content: params.path === 'MEMORY.md' ? '# Our working notes\nGive me a concrete next step.' : '# Saved original source\nKeep the source and its decisions.' } } }
}
async function type(selector: string, value: string) {
  const input = node<HTMLTextAreaElement>(selector)
  const disclosure = input.closest<HTMLDetailsElement>('.mote-new-discussion')
  if (disclosure && !disclosure.open) await moteClick(disclosure.querySelector<HTMLElement>('summary')!)
  await typeField(input, value)
}
async function typeField(input: HTMLTextAreaElement, value: string) {
  await act(async () => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }); await settleMoteApp()
}
beforeEach(() => {
  app = createMoteApp()
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState({ toolsOpen: true, explorerCollapsed: { [SCRATCH_WORKSPACE_ID]: false } })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([{ path: rootPath + '/experiment.md', name: 'experiment.md', isDirectory: false, isSymlink: false, ignored: false, mtimeMs: 2 }])
  vi.spyOn(api.files, 'readPublic').mockImplementation(async params => material(params))
  vi.spyOn(api.files, 'observe').mockResolvedValue()
  vi.spyOn(api.files, 'unobserve').mockResolvedValue()
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.continuousProgress, 'goals').mockResolvedValue([])
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})
afterEach(async () => { await app.dispose() })

async function editPersona(topicId: string, floating = false) {
  const row = floating ? app.panel().querySelector<HTMLElement>('[data-mote-topic-id="' + topicId + '"]')! : node<HTMLElement>('[data-space-nav="topic:' + topicId + '"]')
  expect(row).not.toBeNull()
  await act(async () => {
    row.focus()
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  }); await settleMoteApp()
  const menu = document.querySelector('[role="menu"]')
  expect(menu).not.toBeNull()
  const edit = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === (floating ? '编辑自我设定' : 'Edit persona'))
  expect(edit).toBeDefined(); await moteClick(edit!)
  expect(document.querySelector('[role="menu"]')).toBeNull()
}

async function expectPersonaRegion(regionId: string) {
  await vi.waitFor(() => {
    const region = app.container.querySelector<HTMLElement>('.workspace-main-surface [data-workbench-region-id="' + regionId + '"]')
    expect(region).not.toBeNull()
    expect(region!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  })
}

async function waitForMoteApp(assertion: () => void) {
  await vi.waitFor(async () => {
    await settleMoteApp()
    assertion()
  }, { timeout: 4000, interval: 1 })
}

async function expectOriginalEditor(tabId: string, regionId: string, path: string, content: string) {
  await waitForMoteApp(() => {
    const region = app.container.querySelector<HTMLElement>(`[data-workbench-tab-id="${tabId}"] [data-workbench-region-id="${regionId}"]`)
    const editor = region?.querySelector<HTMLTextAreaElement>('[data-source-model]') ?? null
    expect(editor, region?.textContent ?? `Missing workbench region ${tabId}/${regionId}`).not.toBeNull()
    expect(editor!.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
    const [, originalRegion, documentIdentity] = new URL(editor!.dataset.sourceModel!).pathname.split('/').map(decodeURIComponent)
    expect(originalRegion).toBe(regionId)
    expect(documentIdentity).toContain(path)
    expect(editor!.value).toBe(content)
  })
}

function emptyPersonaOwner(customDirectory = false, topicId = customMoteId) {
  const original = moteTopics.find(topic => topic.id === topicId)!
  const physicalDirectoryPath = scratchWorkspace.path + '/retained-persona'
  const topic = customDirectory ? { ...original, physicalDirectoryPath, identityDirectoryPath: physicalDirectoryPath,
    confirmedDirectoryPaths: [physicalDirectoryPath] } : original
  const topics = moteTopics.map(item => item.id === topic.id ? topic : item)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(item => item.id === id) ?? null)
  useAppStore.setState(state => ({ projectRailOpen: true,
    tabs: Object.fromEntries(Object.entries(state.tabs).filter(([, tab]) => tab.topicId !== topic.id)),
    layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: { ...state.layouts[SCRATCH_WORKSPACE_ID]!,
      groups: state.layouts[SCRATCH_WORKSPACE_ID]!.groups.map(group => ({ ...group,
        tabOrder: group.tabOrder.filter(id => state.tabs[id]?.topicId !== topic.id),
        recentTabIds: group.recentTabIds.filter(id => state.tabs[id]?.topicId !== topic.id),
        activeTabId: group.activeTabId && state.tabs[group.activeTabId]?.topicId === topic.id ? defaultTab.id : group.activeTabId })) } },
    scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics } }
  }))
  const spaceId = directoryIdentity(scratchWorkspace.hostId, scratchTopicIdentityPath(scratchWorkspace, topic))
  return { topic, path: scratchTopicLogicalPath(scratchWorkspace, topic)! + '/SOUL.md', space: { spaceId, zoneId: homeZoneId(spaceId) } }
}

it.each([true, false])('keeps Space tool buttons in Discussion and the original sidebar reachable across Mote pages (sidebar open=%s)', async sidebarOpen => {
  useAppStore.setState({ projectRailOpen: sidebarOpen, toolsOpen: sidebarOpen })
  await app.mount()
  const tools = node('[aria-label="Space tool selection"]'), header = tools.closest<HTMLElement>('header')!
  const files = tools.querySelector('[data-space-tool="files-branches"]'), agents = tools.querySelector('[data-space-tool="agents"]')
  expect(files).not.toBeNull(); expect(agents).not.toBeNull(); expect(header.hidden).toBe(false)
  const before = useAppStore.getState()
  for (const page of ['Profile', 'Ideas', 'Calendar']) {
    await moteClick(button(page))
    expect(node('[aria-label="Space tool selection"]')).toBe(tools)
    expect(header.hidden).toBe(true)
    if (!sidebarOpen) {
      const sidebar = node<HTMLElement>('.mote-space-frame__header [data-project-rail-toggle]')
      expect(sidebar.closest('[hidden]')).toBeNull()
      expect(sidebar.getAttribute('aria-label')).toBe('Show projects sidebar')
    }
  }
  await moteClick(button('Discussion'))
  expect(header.hidden).toBe(false)
  if (!sidebarOpen) expect(node('.mote-space-frame').querySelectorAll('[aria-label="Window sidebars"]')).toHaveLength(1)
  expect(tools.querySelector('[data-space-tool="files-branches"]')).toBe(files)
  expect(tools.querySelector('[data-space-tool="agents"]')).toBe(agents)
  if (!sidebarOpen) {
    await moteClick(button('Profile'))
    await moteClick(node<HTMLElement>('.mote-space-frame__header [data-project-rail-toggle]'))
    expect(useAppStore.getState().projectRailOpen).toBe(true)
    expect(homeExpanded()).not.toBeNull()
  }
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it.each([false, true])('the real persona menu opens its empty Mote owner while another Topic remains in the original layout (custom physical directory=%s)', async customDirectory => {
  const owner = emptyPersonaOwner(customDirectory)
  const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, content: '# Original persona', revision } }))
  await app.mount()
  const before = useAppStore.getState()
  expect(before.layouts[SCRATCH_WORKSPACE_ID]!.groups[0]!.activeTabId).toBe(defaultTab.id)
  await editPersona(owner.topic.id)
  expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, owner.path)
  const state = useAppStore.getState(), selected = state.workbenchSpaceSelection!, tab = state.tabs[selected.tabId!]!
  expect(selected).toMatchObject({ ...owner.space, topicId: owner.topic.id, workspaceId: SCRATCH_WORKSPACE_ID })
  expect(tab.topicId).toBe(owner.topic.id); expect(tab.space).toEqual(owner.space)
  expect(tab.regions[selected.regionId!]).toMatchObject({ kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, path: owner.path })
  await expectPersonaRegion(selected.regionId!)
  expect(homeExpanded()).toBeNull()
  expect(state.tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id]); expect(state.tabs[neighborTab.id]).toBe(before.tabs[neighborTab.id])
  expect(state.sessions).toBe(before.sessions); expect(state.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.ensureMote).not.toHaveBeenCalled(); expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it.each([false, true])('the persona menu retains a foreign same-path dirty File and displays the original Mote in its own context (stored space=%s)', async storedSpace => {
  const owner = emptyPersonaOwner(), id = fileTabId(SCRATCH_WORKSPACE_ID, owner.path), key = documentKey(SCRATCH_WORKSPACE_ID, owner.path)
  const foreignSpaceId = directoryIdentity(scratchWorkspace.hostId, scratchTopicIdentityPath(scratchWorkspace, moteTopics[0]!))
  const foreign = { ...createWorkbenchTab(id, { kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'retained-foreign-file', path: owner.path }),
    topicId: PMO_TEAMS_TOPIC_ID, ...(storedSpace ? { space: { spaceId: foreignSpaceId, zoneId: homeZoneId(foreignSpaceId) } } : {}) }
  const document = { path: owner.path, content: '# Original unsaved persona\nKeep this user edit.', revision }
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [foreign.id]: foreign },
    layouts: { ...state.layouts, [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', [defaultTab.id, neighborTab.id, foreign.id]) },
    documents: { ...state.documents, [key]: document }, dirtyDocuments: { ...state.dirtyDocuments, [key]: true } }))
  const read = vi.spyOn(api.files, 'read')
  await app.mount(); const before = useAppStore.getState()
  await editPersona(owner.topic.id)
  const state = useAppStore.getState(), selected = state.workbenchSpaceSelection!, shown = state.tabs[selected.tabId!]!
  expect(selected).toMatchObject({ ...owner.space, topicId: owner.topic.id })
  expect(shown.id).not.toBe(foreign.id); expect(shown.topicId).toBe(owner.topic.id); expect(shown.space).toEqual(owner.space)
  expect(shown.regions[selected.regionId!]).toMatchObject({ kind: 'file', path: owner.path, workspaceId: SCRATCH_WORKSPACE_ID })
  await expectPersonaRegion(selected.regionId!)
  expect(state.tabs[foreign.id]).toBe(foreign)
  expect(state.layouts[SCRATCH_WORKSPACE_ID]!.groups[0]!.tabOrder).toContain(foreign.id)
  expect(state.documents[key]).toBe(document); expect(state.dirtyDocuments[key]).toBe(true); expect(read).not.toHaveBeenCalled()
  expect(state.tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id]); expect(state.sessions).toBe(before.sessions)
  expect(state.agentComposerDrafts).toBe(before.agentComposerDrafts); expect(homeExpanded()).toBeNull()
})

it.each(['the same Topic', 'another Topic'] as const)('a delayed persona read retains the later Profile editor and unsaved text while editing %s', async later => {
  const owner = emptyPersonaOwner()
  const topicId = later === 'another Topic' ? PMO_TEAMS_TOPIC_ID : owner.topic.id
  const ownerDirectory = scratchTopicLogicalPath(scratchWorkspace, owner.topic)!
  const profilePath = (topicId === owner.topic.id ? ownerDirectory : rootPath) + '/topic.md'
  const text = 'Keep these later working notes unsaved.'
  let finish!: () => void
  const read = vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => new Promise(resolve => {
    finish = () => resolve({ status: 'read', document: { path, content: '# Original delayed persona', revision } })
  }))
  vi.mocked(api.files.readPublic).mockImplementation(async params => material(params, params.zoneId === owner.space.zoneId ? ownerDirectory : rootPath))
  const write = vi.spyOn(api.files, 'write')
  await app.mount()
  await moteClick(node<HTMLElement>('[data-space-nav="topic:' + owner.topic.id + '"]'))
  await editPersona(owner.topic.id)
  expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, owner.path)
  if (later === 'another Topic') await moteClick(node<HTMLElement>('[data-space-nav="topic:' + topicId + '"]'))
  await moteClick(button('Profile'))
  const profile = node<HTMLElement>(`[data-mote-details="${topicId}"][data-section="profile"]`)
  const edit = [...profile.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Edit profile')
  expect(edit).toBeDefined()
  await moteClick(edit!)
  const dialog = document.querySelector<HTMLElement>('.mote-profile-dialog')!
  const input = dialog.querySelector<HTMLTextAreaElement>('[aria-label="Mote profile and working notes"]')!
  await vi.waitFor(() => expect(input.disabled).toBe(false))
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const before = useAppStore.getState(), home = homeExpanded(), drafts = useLauncherState.getState().drafts
  expect(home).not.toBeNull(); expect(document.activeElement).toBe(input)
  expect(before.workbenchSpaceSelection?.topicId).toBe(topicId)
  expect(Object.values(drafts).map(draft => draft.moteProfile)).toContainEqual(expect.objectContaining({ body: text, source: expect.objectContaining({ path: profilePath }) }))
  await act(async () => finish()); await settleMoteApp()
  const after = useAppStore.getState()
  expect(homeExpanded()).toBe(home); expect(after.workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(document.querySelector('.mote-profile-dialog')).toBe(dialog)
  expect(document.activeElement).toBe(input); expect(input.value).toBe(text)
  expect(useLauncherState.getState().drafts).toBe(drafts)
  for (const [id, tab] of Object.entries(before.tabs)) expect(after.tabs[id]).toBe(tab)
  const finishedTabs = Object.values(after.tabs).filter(tab => !before.tabs[tab.id])
  expect(finishedTabs).toHaveLength(1)
  const finished = finishedTabs[0]!
  expect(finished).toMatchObject({ topicId: owner.topic.id, space: owner.space })
  expect(finished.regions[finished.layout.activeRegionId]).toMatchObject({ kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, path: owner.path })
  expect(after.workbenchSpaceSelection?.tabId).not.toBe(finished.id)
  expect(after.sessions).toBe(before.sessions)
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(after.documents[documentKey(SCRATCH_WORKSPACE_ID, owner.path)]?.content).toBe('# Original delayed persona')
  expect(write).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.enqueue).not.toHaveBeenCalled()
})

it('the floating persona menu opens an empty original Mote File without borrowing the background Agent', async () => {
  const control = vi.spyOn(useAppStore.getState(), 'executeControl')
  const owner = emptyPersonaOwner(false, quietMoteId)
  const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, content: '# Quiet original persona', revision } }))
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id })); await settleMoteApp()
  const before = useAppStore.getState()
  expect(before.workbenchSpaceSelection?.topicId).toBe(PMO_TEAMS_TOPIC_ID)
  await editPersona(owner.topic.id, true)
  expect(control).toHaveBeenCalledOnce()
  await act(async () => { await control.mock.results[0]!.value }); await settleMoteApp()
  expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, owner.path)
  const state = useAppStore.getState(), selected = state.workbenchSpaceSelection!, tab = state.tabs[selected.tabId!]!
  expect(selected).toMatchObject({ ...owner.space, topicId: owner.topic.id, tabId: expect.any(String), regionId: expect.any(String) })
  expect(tab?.regions[selected.regionId!]).toMatchObject({ kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, path: owner.path })
  await expectPersonaRegion(selected.regionId!)
  await expectOriginalEditor(selected.tabId!, selected.regionId!, owner.path, '# Quiet original persona')
  expect(readPmoTeamsTopicFloatingState()?.open).toBe(false)
  expect(state.tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id]); expect(state.tabs[neighborTab.id]).toBe(before.tabs[neighborTab.id])
  expect(state.sessions).toBe(before.sessions); expect(state.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

async function openOriginalFloatingProfileFile(label: string) {
  const trigger = app.panel().querySelector<HTMLButtonElement>('[aria-label="Show Mote profile"]')
  expect(trigger).not.toBeNull()
  await moteClick(trigger!)
  const profile = document.querySelector<HTMLElement>('.mote-profile-popover')
  expect(profile).not.toBeNull()
  const files = profile!.querySelector<HTMLDetailsElement>('.mote-details__soul')
  expect(files).not.toBeNull()
  await moteClick(files!.querySelector('summary')!)
  expect(files!.open).toBe(true)
  const action = [...files!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
  expect(action, label).toBeDefined()
  await moteClick(action!)
}

it.each([['SOUL.md', 'Open original SOUL'], ['topic.md', 'Open original context']])(
  'empty floating Profile opens original %s in its own Space and reuses its exact File Region', async (name, label) => {
    const owner = emptyPersonaOwner(false, quietMoteId)
    const path = scratchTopicLogicalPath(scratchWorkspace, owner.topic)! + '/' + name
    const content = '# Original quiet Mote file\n\nKeep the saved words.'
    const control = vi.spyOn(useAppStore.getState(), 'executeControl')
    const focusRequests = () => control.mock.calls.map(([request]) => request).filter(request => request.operation === 'focus')
    const openFile = vi.spyOn(useAppStore.getState(), 'openFile')
    const openLauncher = vi.spyOn(useAppStore.getState(), 'openLauncher')
    const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, requested) => ({
      status: 'read', document: { path: requested, content, revision }
    }))
    await app.mount()
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id })); await settleMoteApp()
    const before = useAppStore.getState()
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, targetTopicId: owner.topic.id, targetTabId: null })
    expect(before.workbenchSpaceSelection?.topicId).toBe(PMO_TEAMS_TOPIC_ID)
    expect(Object.values(before.tabs).filter(tab => tab.topicId === owner.topic.id)).toEqual([])

    await openOriginalFloatingProfileFile(label)
    await waitForMoteApp(() => expect(focusRequests()).toHaveLength(1))
    expect(focusRequests()[0]).toMatchObject({ operation: 'focus', inputPolicy: 'preserve',
      target: { kind: 'space', spaceId: owner.space.spaceId, zoneId: owner.space.zoneId } })
    await waitForMoteApp(() => expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
      ...owner.space, topicId: owner.topic.id, workspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-group', tabId: expect.any(String), regionId: expect.any(String)
    }))
    const current = useAppStore.getState(), choice = current.workbenchSpaceSelection!
    const tab = current.tabs[choice.tabId!]!, region = tab.regions[choice.regionId!]!
    expect(tab.space).toEqual(owner.space)
    expect(region).toMatchObject({ kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, path })
    expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, path)
    await expectOriginalEditor(tab.id, region.regionId, path, content)
    expect(current.tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id])
    expect(current.tabs[neighborTab.id]).toBe(before.tabs[neighborTab.id])

    const reference = { displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: choice.groupId!, tabId: tab.id, regionId: region.regionId }
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id, targetTabId: tab.id, reference })); await settleMoteApp()
    await openOriginalFloatingProfileFile(label)
    await waitForMoteApp(() => expect(openFile).toHaveBeenCalledTimes(2))
    expect(openFile.mock.calls[1]![0]).toBe(path)
    expect(openFile.mock.calls[1]![5]).toMatchObject({ reference, space: owner.space })
    await waitForMoteApp(() => expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, targetTopicId: owner.topic.id, targetTabId: tab.id, reference }))
    const after = useAppStore.getState()
    expect(focusRequests()).toHaveLength(1)
    expect(Object.values(after.tabs).filter(candidate => candidate.topicId === owner.topic.id).map(candidate => candidate.id)).toEqual([tab.id])
    expect(after.tabs[tab.id]?.regions[region.regionId]).toMatchObject({ kind: 'file', path })
    expect(after.workbenchSpaceSelection).toBe(choice)
    expect(after.sessions).toBe(before.sessions)
    expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(openLauncher).not.toHaveBeenCalled(); expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
  }
)

it('empty floating Profile keeps an unconfirmed saved location without using the background Project', async () => {
  const owner = emptyPersonaOwner(false, quietMoteId)
  const unknown = { ...owner.topic, quickMode: { status: 'unconfirmed' as const, message: 'The saved original Main placement is unreadable.' } }
  const topics = moteTopics.map(topic => topic.id === owner.topic.id ? unknown : topic)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  const projectTab = createWorkbenchTab('retained-project-work', { kind: 'agent', phase: 'attached', workspaceId: 'project',
    regionId: 'retained-project-region', sessionId: executionAgent.id }, 'Original project work')
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [projectTab.id]: projectTab },
    layouts: { ...state.layouts, project: createWorkspaceLayout('project-group', [projectTab.id]) },
    scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics } } }))
  useAppStore.getState().activateTab('project', 'project-group', projectTab.id)
  const control = vi.spyOn(useAppStore.getState(), 'executeControl')
  const openFile = vi.spyOn(useAppStore.getState(), 'openFile')
  const openLauncher = vi.spyOn(useAppStore.getState(), 'openLauncher')
  const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, content: '# Original SOUL', revision } }))
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id })); await settleMoteApp()
  const before = useAppStore.getState(), floating = readPmoTeamsTopicFloatingState()
  expect(before.workbenchSpaceSelection).toMatchObject({ workspaceId: 'project', tabId: projectTab.id, regionId: projectTab.layout.activeRegionId })
  expect(before.agentComposerDrafts[executionAgent.id]).toBe('Execution unsent')
  expect(floating).toMatchObject({ open: true, targetTopicId: owner.topic.id, targetTabId: null, reference: null })
  expect(Object.values(before.tabs).filter(tab => tab.topicId === owner.topic.id)).toEqual([])

  await openOriginalFloatingProfileFile('Open original SOUL')
  const status = () => app.panel().querySelector<HTMLElement>('.mote-context-status')
  await waitForMoteApp(() => {
    expect(control.mock.calls.filter(([request]) => request.operation === 'focus')).toHaveLength(0)
    expect(status()?.querySelector('[role="status"]')?.textContent ?? '').toContain('Space 打开待重试')
  })
  const cause = status()?.querySelector('.mote-context-status__cause')
  expect(cause?.textContent).toContain('may still have a saved discussion location')

  const after = useAppStore.getState()
  expect(readPmoTeamsTopicFloatingState()).toEqual(floating)
  expect(after.workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(after.tabs).toBe(before.tabs)
  expect(after.layouts).toBe(before.layouts)
  expect(after.sessions).toBe(before.sessions)
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(control.mock.calls.filter(([request]) => request.operation === 'focus')).toHaveLength(0)
  expect(read).not.toHaveBeenCalled(); expect(openFile).not.toHaveBeenCalled(); expect(openLauncher).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it('empty floating Profile keeps a later Mote choice and draft when the original File read returns', async () => {
  const owner = emptyPersonaOwner(false, quietMoteId)
  const control = vi.spyOn(useAppStore.getState(), 'executeControl')
  const openLauncher = vi.spyOn(useAppStore.getState(), 'openLauncher')
  const content = '# Original quiet file arriving later'
  let finish!: () => void
  const read = vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => new Promise(resolve => {
    finish = () => resolve({ status: 'read', document: { path, content, revision } })
  }))
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id })); await settleMoteApp()
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, targetTopicId: owner.topic.id, targetTabId: null })
  expect(Object.values(useAppStore.getState().tabs).filter(tab => tab.topicId === owner.topic.id)).toEqual([])
  await openOriginalFloatingProfileFile('Open original SOUL')
  await waitForMoteApp(() => expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, owner.path))
  expect(control.mock.calls.map(([request]) => request).filter(request => request.operation === 'focus')).toHaveLength(1)

  await moteClick(app.panel().querySelector<HTMLElement>(`[data-mote-topic-id="${customMoteId}"]`)!)
  const manage = app.panel().querySelector<HTMLButtonElement>('[data-mote-main-agent-trigger]')
  expect(manage).not.toBeNull()
  await moteClick(manage!)
  const menu = document.querySelector<HTMLElement>('[data-mote-main-agent-dialog]')
  expect(menu).not.toBeNull()
  const { question } = await revealDiscussionQuestion(menu!)
  await typeField(question, 'Keep this later Mote question unsent.')
  const before = useAppStore.getState(), newer = readPmoTeamsTopicFloatingState()
  expect(newer).toMatchObject({ open: true, targetTopicId: customMoteId })

  await act(async () => finish()); await settleMoteApp()
  const after = useAppStore.getState()
  expect(readPmoTeamsTopicFloatingState()).toEqual(newer)
  expect(after.workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(after.documents[documentKey(SCRATCH_WORKSPACE_ID, owner.path)]?.content).toBe(content)
  expect(document.activeElement).toBe(question)
  expect(question.value).toBe('Keep this later Mote question unsent.')
  expect(after.sessions).toBe(before.sessions)
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(openLauncher).not.toHaveBeenCalled(); expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it('a delayed floating persona read retains later Mote A to B to A choices and newer input', async () => {
  const control = vi.spyOn(useAppStore.getState(), 'executeControl')
  const owner = emptyPersonaOwner(false, quietMoteId)
  let finish!: () => void
  const read = vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => new Promise(resolve => {
    finish = () => resolve({ status: 'read', document: { path, content: '# Retained delayed quiet persona', revision } })
  }))
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: owner.topic.id })); await settleMoteApp()
  await editPersona(owner.topic.id, true)
  expect(control).toHaveBeenCalledOnce()
  await act(async () => { await control.mock.results[0]!.value }); await settleMoteApp()
  expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, owner.path)
  for (const id of [customMoteId, owner.topic.id]) await moteClick(app.panel().querySelector<HTMLElement>('[data-mote-topic-id="' + id + '"]')!)
  const manage = app.panel().querySelector<HTMLButtonElement>('[data-mote-main-agent-trigger]')
  expect(manage).not.toBeNull(); await moteClick(manage!)
  const menu = document.querySelector<HTMLElement>('[data-mote-main-agent-dialog]')
  expect(menu).not.toBeNull()
  const { question: input } = await revealDiscussionQuestion(menu!)
  await typeField(input, 'Keep this later quiet question.')
  const before = useAppStore.getState(), floating = readPmoTeamsTopicFloatingState(), home = homeExpanded()
  expect(floating?.open).toBe(true); expect(floating?.targetTopicId).toBe(owner.topic.id)
  await act(async () => finish()); await settleMoteApp()
  expect(readPmoTeamsTopicFloatingState()).toEqual(floating)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(homeExpanded()).toBe(home); expect(document.activeElement).toBe(input); expect(input.value).toBe('Keep this later quiet question.')
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().documents[documentKey(SCRATCH_WORKSPACE_ID, owner.path)]?.content).toBe('# Retained delayed quiet persona')
  const retainedFile = Object.values(useAppStore.getState().tabs).find(tab => tab.topicId === owner.topic.id &&
    Object.values(tab.regions).some(region => region.kind === 'file' && region.path === owner.path))!
  expect(retainedFile).toBeDefined()
  await moteClick(menu!.querySelector<HTMLElement>('[aria-label="关闭主 Agent 菜单"]')!)
  read.mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, content: '# Retained delayed quiet persona', revision } }))
  await editPersona(owner.topic.id, true)
  expect(control).toHaveBeenCalledTimes(2)
  await act(async () => { await control.mock.results[1]!.value }); await settleMoteApp()
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ ...owner.space, topicId: owner.topic.id,
    workspaceId: SCRATCH_WORKSPACE_ID, tabId: retainedFile.id, regionId: retainedFile.layout.activeRegionId })
  if (readPmoTeamsTopicFloatingState()?.open) await moteClick(app.panel().querySelector<HTMLButtonElement>('[aria-label="Close Mote"]')!)
  await expectOriginalEditor(retainedFile.id, retainedFile.layout.activeRegionId, owner.path, '# Retained delayed quiet persona')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it('keeps the same original file tree only in Discussion while other Mote pages use its space', async () => {
  await app.mount()
  const tree = node('.file-explorer'), frame = tree.closest<HTMLElement>('.workspace-tool-explorer')!
  const search = node<HTMLInputElement>('.file-explorer input[placeholder="Find loaded files"]')
  const panel = tree.closest<HTMLElement>('[data-panel]')!, header = frame.querySelector<HTMLElement>('.workspace-tool-context')!
  const before = useAppStore.getState()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'experiment')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  for (const page of ['Profile', 'Ideas', 'Calendar']) {
    await moteClick(button(page))
    expect(node('.file-explorer')).toBe(tree)
    expect(header.hidden).toBe(true)
    expect(panel.style.display).toBe('none')
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(frame.classList.contains('workspace-tool-explorer--content-only')).toBe(true)
    expect(frame.querySelector('.workspace-tools-resize-handle')).toBeNull()
  }
  await moteClick(button('Discussion'))
  expect(node('.file-explorer')).toBe(tree)
  expect(node('.file-explorer input')).toBe(search)
  expect(search.value).toBe('experiment')
  expect(header.hidden).toBe(false)
  expect(panel.style.display).not.toBe('none')
  expect(frame.querySelector('.workspace-tools-resize-handle')).not.toBeNull()
  expect(useAppStore.getState().explorerCollapsed).toBe(before.explorerCollapsed)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('reveals the original New note input in Discussion even when its file dock was closed', async () => {
  useAppStore.setState({ toolsOpen: false, explorerCollapsed: { [SCRATCH_WORKSPACE_ID]: true } })
  const create = vi.spyOn(useAppStore.getState(), 'createPath')
  await app.mount(); await moteClick(button('Ideas'))
  const before = useAppStore.getState()
  await moteClick(button('New note'))
  expect(homeExpanded()).toBeNull()
  expect(useAppStore.getState().toolsOpen).toBe(true)
  const input = node<HTMLInputElement>('.file-explorer input[placeholder="file name"]')
  const panel = input.closest<HTMLElement>('[data-panel]')!
  expect(panel.style.display).not.toBe('none')
  expect(input.closest('.file-explorer')?.getAttribute('data-file-root')).toBe(rootPath)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'keep-this-draft.md')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await moteClick(button('Profile')); await moteClick(button('Discussion'))
  expect(node('.file-explorer input[placeholder="file name"]')).toBe(input)
  expect(input.value).toBe('keep-this-draft.md')
  expect(create).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('opens the exact original profile file in the Discussion Editor after hiding its tree', async () => {
  const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, revision, content: '# Original profile' } }))
  await app.mount(); await moteClick(button('Profile'))
  const before = useAppStore.getState()
  expect(app.container.querySelector('.mote-details__introduction')).toBeNull()
  await moteClick(node('.mote-details__soul > summary'))
  await moteClick(button('Open original context'))
  expect(homeExpanded()).toBeNull()
  expect(button('Discussion').getAttribute('aria-selected')).toBe('true')
  expect(read).toHaveBeenCalledWith(SCRATCH_WORKSPACE_ID, rootPath + '/topic.md')
  const files = Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions).filter(region => region.kind === 'file'))
  expect(files).toContainEqual(expect.objectContaining({ kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, path: rootPath + '/topic.md' }))
  const selection = useAppStore.getState().workbenchSpaceSelection!
  await expectOriginalEditor(selection.tabId!, selection.regionId!, rootPath + '/topic.md', '# Original profile')
  expect(useAppStore.getState().tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id])
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('finishes the original pending note creation without taking back a later Profile page', async () => {
  let complete!: () => void
  const create = vi.spyOn(useAppStore.getState(), 'createPath').mockImplementation(() => new Promise<string>(resolve => { complete = () => resolve(SCRATCH_WORKSPACE_ID) }))
  const read = vi.spyOn(api.files, 'read').mockImplementation(async (_workspace, path) => ({ status: 'read', document: { path, revision, content: '' } }))
  await app.mount(); await moteClick(button('Ideas')); await moteClick(button('New note'))
  const input = node<HTMLInputElement>('[aria-label="New file name"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'original-note.md')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: rootPath + '/original-note.md', kind: 'file' }, SCRATCH_WORKSPACE_ID, rootPath)
  await moteClick(button('Profile'))
  const before = useAppStore.getState()
  await act(async () => complete()); await settleMoteApp()
  expect(homeExpanded()).not.toBeNull()
  expect(node('[data-mote-details]').getAttribute('data-section')).toBe('profile')
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  await moteClick(button('Discussion'))
  expect(app.container.querySelector('[aria-label="New file name"]')).toBeNull()
  expect(useAppStore.getState().fileExplorerStates[SCRATCH_WORKSPACE_ID]?.selection.activePath).toBe(rootPath + '/original-note.md')
  expect(create).toHaveBeenCalledTimes(1)
})

it('makes original memory a first-class home entry while keeping its exact source lazy and editable', async () => {
  await app.mount(); await moteClick(button('Profile'))
  const memory = node<HTMLDetailsElement>('[data-mote-memory]')
  expect(memory.closest('.mote-profile__preferences')).toBeNull()
  expect(memory.open).toBe(false)
  expect(vi.mocked(api.files.readPublic).mock.calls.filter(([params]) => params.path === 'MEMORY.md')).toEqual([])
  const before = useAppStore.getState()
  await act(async () => { memory.open = true; memory.dispatchEvent(new Event('toggle')) }); await settleMoteApp()
  const reads = vi.mocked(api.files.readPublic).mock.calls.filter(([params]) => params.path === 'MEMORY.md')
  expect(reads).toHaveLength(1)
  expect(reads[0]![0]).toMatchObject({ path: 'MEMORY.md', expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: SCRATCH_WORKSPACE_ID, workspacePath: scratchWorkspace.path } })
  expect(memory.textContent).toContain('Give me a concrete next step.')
  expect(memory.querySelector('[data-memory-revision]')?.textContent).toBe(revision)
  expect(memory.querySelector('[aria-label="Correct or remove a memory detail in editor"]')).not.toBeNull()
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('returns to each original home and Ideas reading position with its unsent inputs intact', async () => {
  vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, rootPath, [
    { path: rootPath + '/experiment.md', name: 'experiment.md', isDirectory: false, isSymlink: false, ignored: false, mtimeMs: 2 }
  ]))
  readMainRole(savePrimaryLocation())
  await app.mount()
  const draft = await revealDiscussionQuestion(await openConversationSwitcher())
  await typeField(draft.question, 'Keep our question beside the original work.')
  await closeConversationSwitcher()
  await moteClick(button('Profile'))
  const profile = node<HTMLElement>('[aria-label="Mote profile"]')
  await act(async () => { profile.scrollTop = 144; profile.dispatchEvent(new Event('scroll')) })
  await moteClick(button('Ideas'))
  const ideas = node<HTMLElement>('[aria-label="Mote ideas"]')
  expect(ideas.scrollTop).toBe(0)
  await moteClick(node('.mote-details__ideas .mote-details__note'))
  await type('[aria-label="Idea direction"]', 'Compare one exact source.')
  await type('[aria-label="Idea feedback comment"]', 'Retain the unsent source feedback.')
  await act(async () => { ideas.scrollTop = 312; ideas.dispatchEvent(new Event('scroll')) })
  await moteClick(button('Profile'))
  expect(node<HTMLElement>('[aria-label="Mote profile"]').scrollTop).toBe(144)
  await moteClick(button('Calendar')); await moteClick(button('Ideas'))
  expect(node<HTMLElement>('[aria-label="Mote ideas"]').scrollTop).toBe(312)
  expect(node<HTMLTextAreaElement>('[aria-label="Idea direction"]').value).toBe('Compare one exact source.')
  expect(node<HTMLTextAreaElement>('[aria-label="Idea feedback comment"]').value).toBe('Retain the unsent source feedback.')
  expect(node('.mote-details__preview').textContent).toContain('Keep the source and its decisions.')
  await moteClick(button('Discussion'))
  expect((await revealDiscussionQuestion(await openConversationSwitcher())).question.value).toBe('Keep our question beside the original work.')
  expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('keeps the original private-chat draft and manual question through Ideas and Calendar navigation', async () => {
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue({ hostId: 'local', runtimeId: 'original-chat-host' })
  const chatRead = vi.spyOn(api.moteChat, 'call').mockImplementation(async method => {
    if (method === 'space.mote.chat.inspect') return { configuration: null, operation: null }
    throw new Error('Chat activity observation is outside this navigation fixture. Original input stays available.')
  })
  await app.mount()
  const { question } = await revealDiscussionQuestion(await openConversationSwitcher())
  await typeField(question, 'Keep this new-discussion question unsent.')
  await closeConversationSwitcher()
  await moteClick(button('Profile')); await settleMoteApp()
  const preferences = node<HTMLDetailsElement>('.mote-profile__preferences')
  expect(preferences.open).toBe(false)
  await moteClick(preferences.querySelector('summary')!); await settleMoteApp()
  const chat = node('[data-mote-private-chat]'), interval = node<HTMLInputElement>('[aria-label="Guest conversation inactivity in minutes"]')
  expect(chat.closest('.mote-profile__preferences')).toBe(preferences)
  expect(preferences.open).toBe(true)
  await vi.waitFor(() => expect(chatRead).toHaveBeenCalledWith('space.mote.chat.inspect', expect.anything(), { hostId: 'local', runtimeId: 'original-chat-host' }))
  const target = chatRead.mock.calls.find(([method]) => method === 'space.mote.chat.inspect')![1]
  const before = useAppStore.getState()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(interval, '47')
    interval.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await moteClick(button('Ideas')); await moteClick(button('Calendar')); await moteClick(button('Profile'))
  expect(node('[data-mote-private-chat]')).toBe(chat)
  expect(node<HTMLInputElement>('[aria-label="Guest conversation inactivity in minutes"]')).toBe(interval)
  expect(interval.value).toBe('47')
  expect(preferences.open).toBe(true)
  await moteClick(button('Discussion'))
  expect((await revealDiscussionQuestion(await openConversationSwitcher())).question.value).toBe('Keep this new-discussion question unsent.')
  expect(chatRead.mock.calls.length).toBeGreaterThan(0)
  for (const [method, input, owner] of chatRead.mock.calls) {
    expect(['space.mote.chat.inspect', 'space.mote.chat.diagnose']).toContain(method)
    expect(input).toEqual(target); expect(owner).toEqual({ hostId: 'local', runtimeId: 'original-chat-host' })
  }
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().moteChatIntents).toEqual(before.moteChatIntents)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('reads a changed original idea once when returning from Profile and retains it on ordinary mode switches', async () => {
  vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, rootPath, [
    { path: rootPath + '/experiment.md', name: 'experiment.md', isDirectory: false, isSymlink: false, mtimeMs: 2 }
  ]))
  await app.mount(); await moteClick(button('Ideas'))
  await moteClick(node('.mote-details__ideas .mote-details__note'))
  const ideaReads = () => vi.mocked(api.files.readPublic).mock.calls.filter(([params]) => params.path === 'experiment.md').length
  const before = ideaReads()
  expect(node('.mote-details__preview').textContent).toContain('Keep the source and its decisions.')
  await moteClick(button('Profile'))
  vi.mocked(api.files.readPublic).mockImplementation(async params => {
    const result = material(params)
    if (params.path === 'experiment.md' && result.result.status === 'read') result.result.document.content = 'The original source has a new decision.'
    return result
  })
  await act(async () => useAppStore.setState(state => ({ workspaceFileRevisions: {
    ...state.workspaceFileRevisions, [SCRATCH_WORKSPACE_ID]: (state.workspaceFileRevisions[SCRATCH_WORKSPACE_ID] ?? 0) + 1
  } })))
  expect(ideaReads()).toBe(before)
  await moteClick(button('Ideas'))
  expect(ideaReads()).toBe(before + 1)
  expect(node('.mote-details__preview').textContent).toContain('The original source has a new decision.')
  await moteClick(button('Profile')); await moteClick(button('Ideas'))
  expect(ideaReads()).toBe(before + 1)
})

const homeExpanded = () => app.container.querySelector('[data-surface-tool-dock][data-content-expanded="true"]')
const originalComposer = () => node<HTMLElement>('.workspace-workbench-slot[data-workspace-id="' + SCRATCH_WORKSPACE_ID + '"] .workbench-tab-slot[data-workbench-tab-id="' + defaultTab.id + '"] [aria-label="Message Agent"]')
async function openHome() {
  await moteClick(node<HTMLButtonElement>('[data-space-nav="topic:' + PMO_TEAMS_TOPIC_ID + '"]'))
  expect(homeExpanded()).toBeNull()
  await moteClick(button('Profile'))
  expect(homeExpanded()).not.toBeNull()
}

it('opens the original discussion from the directory, then explicitly opens Profile and returns to the same Composer', async () => {
  useAppStore.setState({ projectRailOpen: true })
  await app.mount()
  const input = originalComposer()
  await moteType(input, 'Keep this exact original conversation draft.')
  const before = useAppStore.getState()
  await openHome()
  const workface = input.closest<HTMLElement>('.workspace-main-surface')!
  expect(workface).not.toBeNull()
  expect(workface.hasAttribute('inert')).toBe(true)
  expect(workface.getAttribute('aria-hidden')).toBe('true')
  expect(originalComposer()).toBe(input)
  const covered = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'companion-covered-observation', operation: 'inspect.client' })
  expect(covered.operation).toBe('inspect.client')
  if (covered.operation !== 'inspect.client') throw new Error('Wrong original observation')
  expect(desktopWorkbenchObservationSchema.parse(covered.observation).desktop.presentation).toMatchObject({ state: 'covered', blockers: [] })
  await moteClick(button('Discussion'))
  expect(homeExpanded()).toBeNull()
  const revealed = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'companion-revealed-observation', operation: 'inspect.client' })
  expect(revealed.operation).toBe('inspect.client')
  if (revealed.operation !== 'inspect.client') throw new Error('Wrong original observation')
  expect(desktopWorkbenchObservationSchema.parse(revealed.observation).desktop.presentation.state).not.toBe('covered')
  expect(workface.hasAttribute('inert')).toBe(false)
  expect(originalComposer()).toBe(input)
  expect(input.textContent).toContain('Keep this exact original conversation draft.')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: defaultTab.id, regionId: 'default-region' })
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('lets an explicit public focus of the same original address reveal the existing workface', async () => {
  useAppStore.setState({ projectRailOpen: true })
  await app.mount(); const input = originalComposer()
  await openHome()
  const choice = useAppStore.getState().workbenchSpaceSelection!
  expect(choice.tabId).toBe(defaultTab.id)
  let result: unknown
  await act(async () => { result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'companion-same-original-focus', operation: 'focus',
    target: { kind: 'space', spaceId: choice.spaceId!, zoneId: choice.zoneId!, tabId: choice.tabId!, regionId: choice.regionId!, displayWorkspaceId: choice.workspaceId, groupId: choice.groupId! }, inputPolicy: 'preserve' }) })
  await settleMoteApp()
  expect(result).toBeDefined()
  expect(homeExpanded()).toBeNull()
  expect(originalComposer()).toBe(input)
  expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it.each(['Profile', 'Ideas', 'Calendar'])('returns from %s to prepare one original Launcher in the conversation switcher without submitting or replacing work', async page => {
  readMainRole(savePrimaryLocation())
  useAppStore.setState({ projectRailOpen: true })
  await app.mount(); await openHome(); await moteClick(button(page))
  expect(button(page).getAttribute('aria-selected')).toBe('true')
  await moteClick(button('Discussion'))
  expect(button('Discussion').getAttribute('aria-selected')).toBe('true')
  const picker = await openConversationSwitcher()
  const disclosure = picker.querySelector<HTMLDetailsElement>('[data-mote-conversation-actions] .mote-new-discussion')!
  expect(disclosure.querySelector('summary')?.textContent).toBe('新建独立讨论')
  await moteClick(disclosure.querySelector('summary')!)
  expect(disclosure.open).toBe(true)
  const input = disclosure.querySelector<HTMLTextAreaElement>('[aria-label="想讨论的问题"]')!
  const prepare = disclosure.querySelector<HTMLButtonElement>('[aria-label="准备独立讨论草稿"]')!
  const question = 'Prepare our next decision with the original source.'
  expect(input.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  expect(prepare.textContent).toBe('打开草稿'); expect(prepare.disabled).toBe(true)
  const before = useAppStore.getState()
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, question)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input.value).toBe(question); expect(prepare.disabled).toBe(false)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.enqueue).not.toHaveBeenCalled()
  await moteClick(prepare)
  const current = useAppStore.getState(), created = Object.values(current.tabs).filter(tab => !before.tabs[tab.id])
  expect(created).toHaveLength(1)
  const launcher = created[0]!
  expect(launcher.topicId).toBe(PMO_TEAMS_TOPIC_ID)
  const spaceId = directoryIdentity(scratchWorkspace.hostId, scratchTopicIdentityPath(scratchWorkspace, moteTopics[0]!))
  expect(launcher.space).toEqual({ spaceId, zoneId: homeZoneId(spaceId) })
  expect(Object.values(launcher.regions).map(region => region.kind)).toEqual(['launcher'])
  expect(current.agentComposerDrafts[launcher.layout.activeRegionId]).toBe(question)
  expect(current.agentComposerNotes[launcher.layout.activeRegionId]).toContain(revision)
  expect(current.workbenchSpaceSelection).toMatchObject({ workspaceId: SCRATCH_WORKSPACE_ID, topicId: PMO_TEAMS_TOPIC_ID,
    spaceId, zoneId: homeZoneId(spaceId), groupId: 'mote-group', tabId: launcher.id, regionId: launcher.layout.activeRegionId })
  expect(picker.isConnected).toBe(false)
  expect(button('Discussion').getAttribute('aria-selected')).toBe('true')
  expect(homeExpanded()).toBeNull()
  await expectPersonaRegion(launcher.layout.activeRegionId)
  expect(current.sessions).toBe(before.sessions)
  for (const [id, tab] of Object.entries(before.tabs)) expect(current.tabs[id]).toBe(tab)
  expect(current.agentComposerDrafts).toEqual({ ...before.agentComposerDrafts, [launcher.layout.activeRegionId]: question })
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(app.enqueue).not.toHaveBeenCalled()
})

it('reveals retained unplaced original members without inventing a selected Agent or physical Group', async () => {
  useAppStore.setState({ projectRailOpen: true, activeWorkspaceId: 'project', workbenchSpaceSelection: null,
    retainedSpatialFocus: null, spaceZoneBindings: {}, layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', [customTab.id]), project: createWorkspaceLayout('project-group') } })
  const before = useAppStore.getState()
  await app.mount(); await openHome()
  expect(app.container.querySelector('[data-mote-details] [aria-label="Continue discussion"]')).toBeNull()
  await moteClick(button('Discussion'))
  expect(homeExpanded()).toBeNull()
  const main = node<HTMLElement>('.workspace-workbench-slot[data-workspace-id="' + SCRATCH_WORKSPACE_ID + '"]')
  expect(main.querySelector('button[data-workbench-tab-id="' + defaultTab.id + '"]')).not.toBeNull()
  expect(main.querySelector('button[data-workbench-tab-id="' + neighborTab.id + '"]')).not.toBeNull()
  expect(main.textContent).not.toContain('This original item has no confirmed place to show here')
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

function confirmOriginalHome() {
  const topics = moteTopics.map(topic => topic.id === PMO_TEAMS_TOPIC_ID ? { ...topic, physicalDirectoryPath: topic.directoryPath, confirmedDirectoryPaths: [topic.directoryPath] } : topic)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
    [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics } } }))
}
const arrangement = (id: string, offset: number, status: ContinuousProgressLoop['status'] = 'active'): ContinuousProgressLoop => ({
  hostId: defaultAgent.hostId, providerId: defaultAgent.providerId, agentSessionId: defaultAgent.control.agentSessionId,
  workspacePath: defaultAgent.workspacePath, loopId: id, status, revision: 1, creationOperationId: 'saved-' + id,
  futureIntentId: 'intent-' + id, afterMs: 60000, intervalMs: 1000, nextCheckAt: Date.now() + offset,
  prompt: 'Original arrangement ' + id
})
const arrangementSpaceId = directoryIdentity(scratchWorkspace.hostId, defaultAgent.workspacePath)
const arrangementQuery = { mote: { spaceId: arrangementSpaceId, zoneId: homeZoneId(arrangementSpaceId),
  expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path } } }
const moteScheduleReads = () => vi.mocked(api.schedule.list).mock.calls.flatMap(([params]) => params.mote ? [params] : [])
const arrangementPage = (schedules: ContinuousProgressLoop[]) => ({ schedules, executionScope: 'connected-host' as const,
  moteScope: { status: 'confirmed' as const, moteId: PMO_TEAMS_TOPIC_ID, directoryPaths: [defaultAgent.workspacePath] } })

it('shows a bounded reading of original arrangements and opens the selected row in the existing Calendar', async () => {
  confirmOriginalHome()
  const saved = [arrangement('later', 40000), arrangement('ended', 1, 'stopped'), arrangement('next', 20000), arrangement('first', 10000), arrangement('third', 30000)]
  vi.mocked(api.schedule.list).mockImplementation(async params => params.mote
    ? arrangementPage(saved) : { schedules: [], executionScope: 'connected-host' })
  const intervals = vi.spyOn(window, 'setInterval'), cleared = vi.spyOn(window, 'clearInterval')
  const activeReaders = () => intervals.mock.calls.filter(([, delay], index) => delay === 5000 &&
    intervals.mock.results[index]?.type === 'return' && !cleared.mock.calls.some(([timer]) => timer === intervals.mock.results[index]?.value)).length
  await app.mount(); await moteClick(button('Profile'))
  expect(moteScheduleReads()).toEqual([arrangementQuery])
  const upcoming = node('[aria-label="Next arrangements"]')
  expect([...upcoming.querySelectorAll('[data-upcoming-id]')].map(row => row.getAttribute('data-upcoming-id'))).toEqual(['first', 'next', 'third'])
  const visibleConsumers = activeReaders()
  expect(visibleConsumers).toBeGreaterThan(0)
  const drafts = useAppStore.getState().agentComposerDrafts
  await moteClick(button('Ideas'))
  expect(activeReaders()).toBe(visibleConsumers - 1)
  const reads = moteScheduleReads().length
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, updatedAt: session.updatedAt + 1 })) })))
  await settleMoteApp(); expect(moteScheduleReads()).toHaveLength(reads)
  await moteClick(button('Profile'))
  expect(activeReaders()).toBe(visibleConsumers)
  await moteClick(node('[data-upcoming-id="next"]'))
  expect(button('Calendar').getAttribute('aria-selected')).toBe('true')
  await vi.waitFor(() => expect(node<HTMLDetailsElement>('.mote-calendar [data-schedule-id="next"] details').open).toBe(true))
  await moteClick(button('Profile'))
  await moteClick(node('[data-upcoming-id="third"]'))
  expect(node<HTMLDetailsElement>('.mote-calendar [data-schedule-id="third"] details').open).toBe(true)
  expect(document.activeElement).toBe(node('.mote-calendar [data-schedule-id="third"] summary'))
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('keeps confirmed upcoming rows and independent work available when the original read fails, then recovers on the same scope', async () => {
  confirmOriginalHome()
  readMainRole(savePrimaryLocation())
  const saved = [arrangement('retained', 10000)]
  let unavailable = false
  vi.mocked(api.schedule.list).mockImplementation(async params => {
    if (!params.mote) return { schedules: [], executionScope: 'connected-host' }
    if (unavailable) throw new Error('Original arrangement observation unavailable.')
    return arrangementPage(saved)
  })
  await app.mount(); await moteClick(button('Profile'))
  const original = node('[data-upcoming-id="retained"]')
  await moteClick(button('Ideas'))
  unavailable = true
  await moteClick(button('Profile'))
  expect(node('[aria-label="Next arrangements"]').textContent).toContain('Original arrangement observation unavailable.')
  expect(node('[data-upcoming-id="retained"]')).toBe(original)
  await moteClick(button('Discussion'))
  const { question } = await revealDiscussionQuestion(await openConversationSwitcher())
  expect(question.disabled).toBe(false)
  await typeField(question, 'Work continues while arrangements recover.')
  await closeConversationSwitcher()
  await moteClick(button('Profile'))
  expect(node('[aria-label="Next arrangements"]').textContent).toContain('Original arrangement observation unavailable.')
  unavailable = false
  await moteClick(button('Retry arrangements'))
  expect(node('[aria-label="Next arrangements"]').textContent).not.toContain('Original arrangement observation unavailable.')
  expect(node('[data-upcoming-id="retained"]')).toBe(original)
  expect(moteScheduleReads()).toEqual(Array.from({ length: 4 }, () => arrangementQuery))
  await moteClick(button('Discussion'))
  expect((await revealDiscussionQuestion(await openConversationSwitcher())).question.value).toBe('Work continues while arrangements recover.')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('keeps the original on-open recovery eligible while its companion home covers the retained conversation', async () => {
  const reference = { hostId: customAgent.hostId, sessionId: customAgent.id, displayWorkspaceId: SCRATCH_WORKSPACE_ID,
    groupId: 'mote-group', tabId: customTab.id, regionId: 'custom-region' }
  const topics = moteTopics.map(topic => topic.id === customMoteId ? { ...topic,
    quickMode: { status: 'saved' as const, version: 'confirmed-original', defaults: { conversation: reference, recovery: 'on-open' as const } } } : topic)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  readMainRole(reference, customMoteId)
  useAppStore.setState(state => ({ projectRailOpen: true, sessions: state.sessions.map(session => session.id === customAgent.id ? { ...customAgent, processState: 'exited' as const } : session),
    scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics } } }))
  let operation: DesktopContinuityOperation | null = null
  const inspect = vi.spyOn(api.moteDialogue, 'inspectRecovery').mockImplementation(async () => ({ operation }))
  const ensure = vi.spyOn(api.moteDialogue, 'ensureRecovery').mockImplementation(async request => {
    operation = { operationId: request.operationId, agentSessionId: reference.sessionId, trigger: 'manual', previousRun: request.expectedRun,
      policy: DEFAULT_AGENT_CONTINUITY_POLICY, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'pending', reason: 'operation-unconfirmed',
      evidence: { kind: 'run-unknown', observedAt: 1, message: 'Waiting for the original recovery receipt.' },
      moteMainEntry: { target: request.target, expectedRoleRevision: request.expectedRoleRevision, reference: request.reference } }
    return { operation }
  })
  const before = useAppStore.getState()
  await app.mount()
  expect(inspect).not.toHaveBeenCalled(); expect(ensure).not.toHaveBeenCalled()
  await moteClick(node<HTMLButtonElement>('[data-space-nav="topic:' + customMoteId + '"]'))
  expect(homeExpanded()).toBeNull()
  await vi.waitFor(() => expect(ensure).toHaveBeenCalledOnce())
  const request = ensure.mock.calls[0]![0]
  expect(request).toMatchObject({ reference, expectedRun: customAgent.control.run, expectedRoleRevision: 'saved-main' })
  expect(request.operationId).toMatch(/^mote-entry-[a-f0-9]{64}$/u)
  expect(inspect).toHaveBeenCalledExactlyOnceWith(request)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session =>
    session.kind === 'agent' && session.id === customAgent.id ? { ...session, continuity: operation! } : session) })))
  await moteClick(button('Profile'))
  expect(homeExpanded()).not.toBeNull()
  expect(inspect).toHaveBeenCalledTimes(1); expect(ensure).toHaveBeenCalledOnce()
  await moteClick(button('Discussion'))
  expect(homeExpanded()).toBeNull()
  await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2))
  expect(inspect).toHaveBeenLastCalledWith(request)
  expect(ensure).toHaveBeenCalledOnce()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().sessions.find(session => session.id === customAgent.id)?.control).toEqual(customAgent.control)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('does not let a late original file opening collapse a subsequently reopened companion home', async () => {
  useAppStore.setState({ projectRailOpen: true })
  vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, rootPath, [
    { path: rootPath + '/experiment.md', name: 'experiment.md', isDirectory: false, isSymlink: false, mtimeMs: 2 }
  ]))
  let finish!: () => void
  const read = vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => new Promise(resolve => {
    finish = () => resolve({ status: 'read', document: { path, content: '# Original file retained', revision } })
  }))
  await app.mount(); await openHome()
  await moteClick(button('Ideas')); await moteClick(node('.mote-details__ideas .mote-details__note'))
  await moteClick(button('Open file'))
  expect(read).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, rootPath + '/experiment.md')
  expect(finish).toBeTypeOf('function')
  await openHome()
  const reopened = homeExpanded(), drafts = useAppStore.getState().agentComposerDrafts
  await act(async () => finish()); await settleMoteApp()
  expect(homeExpanded()).toBe(reopened)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it.each([false, true])('reveals a newly saved home arrangement after the existing Calendar refreshes, unless later input owns focus (%s)', async cancelReveal => {
  confirmOriginalHome()
  const previous = arrangement('previous', 20000), added = arrangement('newly-saved', 10000)
  let records = [previous], finish!: () => void, holdScope = false
  vi.mocked(api.schedule.list).mockImplementation(params => {
    if (!params.mote) return Promise.resolve({ schedules: [], executionScope: 'connected-host' })
    if (holdScope) return new Promise(resolve => { finish = () => resolve(arrangementPage(records)) })
    return Promise.resolve(arrangementPage(records))
  })
  await app.mount(); await moteClick(button('Calendar'))
  await moteClick(button('Upcoming'))
  expect(node('.mote-calendar [data-schedule-id="previous"]')).not.toBeNull()
  await moteClick(button('New arrangement'))
  expect(node('.mote-calendar [role="dialog"][aria-label="New arrangement"]')).not.toBeNull()
  records = [added, previous]
  await moteClick(button('Profile'))
  expect(node('[data-upcoming-id="newly-saved"]')).not.toBeNull()
  holdScope = true
  await moteClick(node('[data-upcoming-id="newly-saved"]'))
  expect(finish).toBeTypeOf('function')
  expect(moteScheduleReads().at(-1)).toEqual(arrangementQuery)
  expect(app.container.querySelector('.mote-calendar [data-schedule-id="newly-saved"]')).toBeNull()
  let input: HTMLTextAreaElement | undefined
  if (cancelReveal) {
    await moteClick(button('New arrangement'))
    input = node<HTMLTextAreaElement>('.mote-calendar [aria-label="Arranged message"]')
    await typeField(input, 'Keep this later arrangement thought.')
  }
  await act(async () => finish()); await settleMoteApp()
  const row = node<HTMLDetailsElement>('.mote-calendar [data-schedule-id="newly-saved"] details')
  expect(row.open).toBe(!cancelReveal)
  expect(document.activeElement).toBe(input ?? row.querySelector('summary'))
  if (input) expect(input.value).toBe('Keep this later arrangement thought.')
  expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})


it('keeps one shared navigation and original new-discussion draft across the five Mote pages without replacing the original workface', async () => {
  readMainRole(savePrimaryLocation())
  useAppStore.setState({ projectRailOpen: true })
  await app.mount(); await openHome()
  await moteClick(button('Discussion'))
  const navigation = node('[aria-label="Mote pages"]')
  const mainComposer = () => node<HTMLElement>('.workbench-context-frame .mote-composer-surface [aria-label="Message Agent"]')
  const composer = mainComposer()
  const { question } = await revealDiscussionQuestion(await openConversationSwitcher())
  await typeField(question, 'A new question, kept separately from the current discussion.')
  await closeConversationSwitcher()
  const before = useAppStore.getState()
  const reads = vi.mocked(api.files.readPublic).mock.calls.length
  for (const mode of ['Threads', 'Profile', 'Ideas', 'Calendar', 'Profile', 'Discussion']) {
    await moteClick(button(mode))
    expect(node('[aria-label="Mote pages"]')).toBe(navigation)
    expect(document.querySelector('[data-mote-switcher-dialog]')).toBeNull()
    expect(button(mode).getAttribute('aria-selected')).toBe('true')
    expect(mainComposer()).toBe(composer)
  }
  expect(vi.mocked(api.files.readPublic).mock.calls).toHaveLength(reads)
  const picker = await openConversationSwitcher()
  expect(picker.querySelector('.mote-new-discussion > summary')?.textContent).toContain('继续独立讨论草稿')
  const restored = (await revealDiscussionQuestion(picker)).question
  expect(restored.disabled).toBe(false)
  expect(restored.value).toBe('A new question, kept separately from the current discussion.')
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('retains the original pending question after a page switch and prepares it once on explicit retry', async () => {
  readMainRole(savePrimaryLocation())
  useAppStore.setState({ projectRailOpen: true })
  await app.mount(); await openHome()
  await moteClick(button('Discussion'))
  const { question, prepare } = await revealDiscussionQuestion(await openConversationSwitcher())
  await typeField(question, 'Hold this one original preparation.')
  const replies: (() => void)[] = []
  vi.mocked(api.files.readPublic).mockImplementation(params => params.path === 'SOUL.md' || params.path === 'BEHAVIOR.md'
    ? new Promise(resolve => replies.push(() => resolve(material(params)))) : Promise.resolve(material(params)))
  const before = useAppStore.getState()
  await moteClick(prepare)
  expect(replies).toHaveLength(2)
  expect(prepare.disabled).toBe(true)
  await act(async () => question.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })))
  expect(replies).toHaveLength(2)
  await moteClick(button('Ideas')); await moteClick(button('Calendar')); await moteClick(button('Profile'))
  expect(document.querySelector('[data-mote-switcher-dialog]')).toBeNull()
  vi.mocked(api.files.readPublic).mockImplementation(async params => material(params))
  await act(async () => replies.forEach(reply => reply())); await settleMoteApp()
  expect(button('Profile').getAttribute('aria-selected')).toBe('true')
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  await moteClick(button('Discussion'))
  const retry = await revealDiscussionQuestion(await openConversationSwitcher())
  expect(retry.question.value).toBe('Hold this one original preparation.')
  await moteClick(retry.prepare)
  const created = Object.values(useAppStore.getState().tabs).filter(tab => !before.tabs[tab.id])
  expect(created).toHaveLength(1)
  expect(useAppStore.getState().agentComposerDrafts[created[0]!.layout.activeRegionId]).toBe('Hold this one original preparation.')
  expect(useAppStore.getState().tabs[defaultTab.id]).toBe(before.tabs[defaultTab.id])
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('lists recent original discussions and opens the exact selected Tab without creating another conversation', async () => {
  useAppStore.setState({ projectRailOpen: true })
  await app.mount(); await openHome()
  const recent = node('[aria-label="Recent discussions"]')
  expect(recent.querySelector('[data-mote-discussion="' + defaultTab.id + '"]')).not.toBeNull()
  const chosen = recent.querySelector<HTMLButtonElement>('[data-mote-discussion="' + neighborTab.id + '"]')!
  expect(chosen).not.toBeNull()
  const before = useAppStore.getState()
  await moteClick(chosen)
  expect(button('Threads').getAttribute('aria-selected')).toBe('true')
  const originalMember = node('[data-workbench-region-id="' + neighborTab.layout.activeRegionId + '"]')
  expect(originalMember.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: neighborTab.id, groupId: 'mote-group', regionId: neighborTab.layout.activeRegionId })
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})


function savePrimaryLocation(tabId = defaultTab.id) {
  const current: MoteDefaultConversation = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: SCRATCH_WORKSPACE_ID,
    groupId: 'mote-group', tabId, regionId: defaultTab.layout.activeRegionId }
  const topics = moteTopics.map(topic => topic.id === PMO_TEAMS_TOPIC_ID ? { ...topic, quickMode: {
    status: 'saved' as const, version: revision, defaults: { conversation: current }
  } } : topic)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
    [SCRATCH_WORKSPACE_ID]: { ...state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!, topics } } }))
  return current
}

function readMainRole(current: MoteDefaultConversation | null, moteId = PMO_TEAMS_TOPIC_ID) {
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({
    main: { target, identity: { hostId: 'local', moteId }, status: 'ready', resource: null,
      documentRevision: revision, roleRevision: 'saved-main', current, issue: null },
    links: [], incarnation: 'profile-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
  }))
}

async function openConversationSwitcher() {
  await moteClick(node<HTMLButtonElement>('[data-mote-conversation-switcher] button'))
  const popup = document.querySelector<HTMLElement>('[data-mote-switcher-dialog]')
  expect(popup).not.toBeNull()
  return popup!
}

async function closeConversationSwitcher() {
  const close = document.querySelector<HTMLButtonElement>('[data-mote-switcher-dialog] [aria-label="关闭对话切换"]')
  expect(close).not.toBeNull()
  await moteClick(close!)
}

async function revealDiscussionQuestion(picker: HTMLElement) {
  const disclosure = picker.querySelector<HTMLDetailsElement>('.mote-new-discussion')
  expect(disclosure).not.toBeNull()
  if (!disclosure!.open) await moteClick(disclosure!.querySelector<HTMLElement>('summary')!)
  const question = disclosure!.querySelector<HTMLTextAreaElement>('[aria-label="想讨论的问题"]')
  const prepare = disclosure!.querySelector<HTMLButtonElement>('[aria-label="准备独立讨论草稿"]')
  expect(question).not.toBeNull(); expect(prepare).not.toBeNull()
  return { question: question!, prepare: prepare! }
}

it('returns from a chosen member and Profile to the saved main Agent without replacing either original workface or draft', async () => {
  readMainRole(savePrimaryLocation())
  useAppStore.setState({ projectRailOpen: true })
  await app.mount()
  expect(app.container.querySelector('.mote-space-frame__primary')).toBeNull()
  const visibleMainComposer = () => node<HTMLElement>('.workbench-context-frame .mote-composer-surface:not([hidden]) [aria-label="Message Agent"]')
  const before = useAppStore.getState(), composer = visibleMainComposer()
  await moteClick(button('Profile'))
  await moteClick(node<HTMLElement>('[aria-label="Recent discussions"] [data-mote-discussion="' + neighborTab.id + '"]'))
  expect(useAppStore.getState().workbenchSpaceSelection?.tabId).toBe(neighborTab.id)
  await moteClick(button('Discussion'))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId })
  expect(homeExpanded()).toBeNull()
  expect(app.container.querySelector('.mote-space-frame__primary')).toBeNull()
  await moteClick(button('Profile'))
  await moteClick(button('Open main conversation'))
  expect(homeExpanded()).toBeNull()
  expect(visibleMainComposer()).toBe(composer)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('keeps the member workface usable when the saved main Agent location is unknown and offers its existing settings', async () => {
  readMainRole(savePrimaryLocation('missing-original-primary-tab'))
  await app.mount()
  await moteClick(button('Profile'))
  await moteClick(node<HTMLElement>('[data-mote-discussions="recent"] [data-mote-discussion="' + neighborTab.id + '"]'))
  const before = useAppStore.getState()
  const composer = node<HTMLElement>('[data-workbench-region-id="' + neighborTab.layout.activeRegionId + '"] [aria-label="Message Agent"]')
  expect(composer.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  await moteType(composer, 'Keep this original member input.')
  const popup = await openConversationSwitcher()
  expect(popup.querySelector('[role="status"]')?.textContent).toContain('not confirmed at its original location')
  await moteClick(popup.querySelector<HTMLButtonElement>('[aria-label="关闭对话切换"]')!)
  await moteClick(button('Profile'))
  await moteClick(button('Mote settings'))
  expect(document.querySelector('.mote-quick-mode-dialog')?.textContent).toContain('Mote settings')
  const drafts = useAppStore.getState().agentComposerDrafts
  expect(drafts[neighborTab.layout.activeRegionId] ?? drafts[neighborAgent.id]).toBe('Keep this original member input.')
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('offers explicit main Agent selection when unconfigured without choosing the currently visible member', async () => {
  readMainRole(null)
  await app.mount()
  const before = useAppStore.getState()
  const popup = await openConversationSwitcher()
  expect(popup.querySelector('[data-mote-main-entry]')?.textContent).toContain('发送第一条消息后开始')
  expect(popup.querySelector('[data-mote-main-entry]')?.hasAttribute('aria-current')).toBe(false)
  await moteClick(popup.querySelector<HTMLButtonElement>('[aria-label="关闭对话切换"]')!)
  await moteClick(node<HTMLButtonElement>('.mote-start__settings[aria-label="Mote 设置"]'))
  expect(document.querySelector('.mote-quick-mode-dialog')?.textContent).toContain('Mote settings')
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})


it('returns to the saved main Agent location when its execution observation is unknown while preserving healthy members', async () => {
  readMainRole(savePrimaryLocation())
  await app.mount()
  await moteClick(button('Profile'))
  await moteClick(node<HTMLElement>('[aria-label="Recent discussions"] [data-mote-discussion="' + neighborTab.id + '"]'))
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== defaultAgent.id) })))
  await settleMoteApp()
  const before = useAppStore.getState()
  const popup = await openConversationSwitcher()
  expect(popup.querySelector('[role="status"]')?.textContent).toContain('execution Host is unconfirmed')
  await moteClick(popup.querySelector<HTMLButtonElement>('[data-mote-main-entry]')!)
  const openMain = [...app.container.querySelectorAll<HTMLButtonElement>('.mote-conversation__issue button')]
    .find(item => item.textContent === '打开当前主对话')
  expect(openMain).toBeDefined()
  await moteClick(openMain!)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId })
  expect(homeExpanded()).toBeNull()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})
