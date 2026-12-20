import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { waitForConversation as waitForCommit } from './helpers/wait-for-conversation'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { createWorkspaceLayout } from '@agentmux/layout'
import { afterEach, expect, it, vi } from 'vitest'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { composerConfig } from './helpers/composer-dom-fixture'
import { UNCLASSIFIED_TOPIC_CATEGORY_ID } from '@agentmux/host/topic-categories'
import { topicCategory } from './fixtures/topics-navigation-quality'
import { directoryIdentity, originalTopicAddress } from '../src/shared/space-addresses'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { sessionPresentationsAtPath } from '../src/renderer/src/lib/session-presentation'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import type { ScratchTopicSnapshot, SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { useWindowSidebarLayout, WindowSidebarLayoutContext } from '../src/renderer/src/components/TopRowChrome'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import * as activityModule from '../src/renderer/src/components/ProjectActivity'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
const initial = useAppStore.getState()
const scratch: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: _hygiene_fixturePath("topics"), kind: 'folder' }
const alpha: WorkspaceRecord = { id: 'alpha', name: 'Alpha', hostId: 'local', path: _hygiene_fixturePath("work/alpha"), kind: 'folder' }
const child: WorkspaceRecord = { id: 'child', name: 'Child', hostId: 'local', path: _hygiene_fixturePath("work/alpha/child"), kind: 'folder' }
let root: Root | undefined
let container: HTMLDivElement
function topic(id: string, title: string, mote = false): ScratchTopicSnapshot {
  const path = scratchTopicDirectoryName(id)
  return { id, title, summary: 'Shared knowledge', directoryPath: path, topicPath: `${path}/topic.md`, collaborators: [],
    ...(mote ? { soul: { path: `${path}/SOUL.md`, content: 'Identity', version: '1' } } : {}) }
}
function agent(id: string, path: string, state: SessionSnapshot['status']['state'], hostId = 'local'): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { id, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId, workspacePath: path,
    label: id, createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state, source: 'native-hook', observedAt: Date.now() },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId, agentSessionId: id, run: { runId: `run-${id}` } } }
}
function membership(topics: ScratchTopicSnapshot[]) {
  return Object.fromEntries(topics.filter(item => !item.soul).map(item => [originalTopicAddress(scratch, item, {})!.zoneId,
    { spaceId: topicCategory.spaceId, topicId: item.id, workspaceId: scratch.id, contentKind: 'topic' as const,
      relations: { [topicCategory.spaceId]: true } }]))
}
function Navigation() {
  const selected = useAppStore(state => state.activeWorkspaceId === scratch.id)
  return <><WorkspaceSidebar />{selected && <TopicFilesTool workspace={scratch} isScratch visible actions={null} />}</>
}
function CompactNavigation() {
  const sidebars = useWindowSidebarLayout(true)
  const selected = useAppStore(state => state.activeWorkspaceId === scratch.id)
  return <WindowSidebarLayoutContext.Provider value={sidebars}>
    <button aria-label="Choose projects" onClick={sidebars.toggleProjectRail}>Choose projects</button>
    {sidebars.projectRailOpen && <WorkspaceSidebar />}
    {selected && <TopicFilesTool workspace={scratch} isScratch visible={sidebars.toolsOpen} actions={null} />}
  </WindowSidebarLayoutContext.Provider>
}
function projectEntry() {
  const entry = [...container.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]')]
    .find(node => node.dataset.projectEntrySpace === topicCategory.spaceId)
  expect(entry, topicCategory.spaceId).toBeDefined()
  return entry!
}
async function openProject() {
  await act(async () => projectEntry().click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: topicCategory.spaceId, topicId: null, zoneId: null })
  expect(container.querySelector('.workspace-topic-list')?.getAttribute('data-category-space-id')).toBe(topicCategory.spaceId)
}
async function mount(topics: ScratchTopicSnapshot[], sessions: SessionSnapshot[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  const list = vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch, alpha, child] },
    topicCategories: [topicCategory], spaceZoneBindings: membership(topics), scratchTopicSnapshots: {},
    sessions, tabs: {}, layouts: {}, activeWorkspaceId: 'alpha', mainSurface: 'workbench', pinnedItems: {},
    scratchTopicOrder: [], collapsedProjectGroups: {}, workspaceFileRevisions: {}, timelines: {}, agentNames: {}, providerCatalog: [] })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root!.render(<Navigation />))
  return list
}
function button(selector: string): HTMLButtonElement {
  const node = container.querySelector<HTMLButtonElement>(selector)
  expect(node, selector).not.toBeNull()
  return node!
}
async function openSpaceCreateMenu(): Promise<void> {
  const trigger = button('[aria-label="Add Space"]')
  trigger.focus()
  await act(async () => trigger
    .dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
}
async function selectMenuItem(item: HTMLElement): Promise<void> {
  await act(async () => {
    item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    item.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
  })
}
function heat(selector: string) { return button(selector).closest('.project-rail-entry')!.querySelector<HTMLButtonElement>('.project-activity') }
function topicRow(id: string) {
  const row = container.querySelector<HTMLElement>(`.workspace-topic-entry[data-topic-id="${id}"]`)
  expect(row, id).not.toBeNull()
  return row!
}
async function choosePin(row: HTMLElement, name: string) {
  await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === name)
  expect(action, name).toBeDefined()
  await selectMenuItem(action!)
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined; container?.remove(); vi.restoreAllMocks(); useAppStore.setState(initial, true)
})

it('reveals each explicit overview in a compact window after choosing projects and keeps the original workface', async () => {
  const notes = topic('view:notes', 'Notes')
  const session = agent('owned', `${scratch.path}/${notes.directoryPath}`, 'working')
  await mount([notes], [session])
  const tab = { ...createWorkbenchTab('owned-tab', { kind: 'agent', phase: 'attached',
    workspaceId: scratch.id, sessionId: session.id, regionId: 'owned-region' }), topicId: notes.id }
  const selectWorkspace = vi.fn(async () => {})
  await act(async () => {
    useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { [scratch.id]: createWorkspaceLayout('owned-group', [tab.id]) },
      selectWorkspace, toolsOpen: true })
    root!.render(<CompactNavigation />)
  })
  const original = useAppStore.getState()
  async function chooseProjects() {
    await act(async () => button('[aria-label="Choose projects"]').click())
    expect(container.querySelector('[data-topics-visible]')).toBeNull()
  }
  await chooseProjects()
  await openProject()
  expect(container.querySelector('[data-topics-visible]')).not.toBeNull()
  await act(async () => button('[aria-label="Show Knowledge"]').click())
  expect(container.querySelector('.topic-navigation-panel__knowledge:not([hidden])')).not.toBeNull()
  await chooseProjects()
  await openProject()
  expect(container.querySelector('[data-topics-visible]')).not.toBeNull()
  await chooseProjects()
  await act(async () => button('[aria-label="All Topics overview"]').click())
  expect(container.querySelector('[data-topics-visible]')).not.toBeNull()
  const current = useAppStore.getState()
  expect(current.workbenchSpaceSelection?.spaceId).toBe(directoryIdentity(scratch.hostId, scratch.path))
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(current.sessions).toBe(original.sessions)
  expect(current.tabs).toBe(original.tabs)
  expect(current.layouts).toBe(original.layouts)
  expect(current.spaceZoneBindings).toBe(original.spaceZoneBindings)
})

it('creates each category through its existing owner without toggling or selecting another Space', async () => {
  await mount([topic('view:a', 'A'), topic('view:mote', 'Researcher', true)])
  const create = vi.fn(async () => topic('view:new', 'New'))
  const openFolder = vi.fn(async () => {})
  const select = vi.fn(async () => {})
  await act(async () => useAppStore.setState({ createScratchTopic: create, openProjectFolder: openFolder, selectWorkspace: select }))
  expect([...container.querySelectorAll('.space-section-label')].map((node) => node.textContent)).toEqual(['Motes2', 'All Topics1', 'This Mac~3'])
  expect(projectEntry().getAttribute('aria-label')).toBe(`${topicCategory.title} overview · 1 Topic`)
  await act(async () => button('[aria-label="Create Mote"]').click())
  await act(async () => button('[aria-label="Open Folder"]').click())
  await openSpaceCreateMenu()
  const createTopic = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.trim() === 'New Topic in Inbox')
  expect(createTopic).not.toBeUndefined()
  await selectMenuItem(createTopic!)
  expect(create.mock.calls).toEqual([['mote'], []])
  expect(openFolder).toHaveBeenCalledOnce()
  expect(select).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorkspaceId).toBe(alpha.id)
  expect(useAppStore.getState().collapsedProjectGroups).toEqual({})
  expect(container.querySelector('.sidebar__section-heading')).toBeNull()
  expect(container.querySelector('.space-tree-search [aria-label="Use compact project spacing"]')).not.toBeNull()
})

it('keeps project creation in the global Space menu without a duplicate Topics action', async () => {
  await mount([topic('view:a', 'A')])
  expect(container.querySelector('[aria-label="Create project"]')).toBeNull()

  await openSpaceCreateMenu()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.trim() === 'Create project')
  expect(item).not.toBeUndefined()
  await act(async () => useAppStore.setState({ topicCategories: [topicCategory, {
    ...topicCategory, categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID,
    spaceId: 'space:inbox', title: 'Inbox', directoryPath: _hygiene_fixturePath('projects/inbox')
  }] }))
  const items = () => [...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)
  expect(items()).toContain('New Topic in Inbox')
  await act(async () => useAppStore.setState(state => ({ topicCategories: [
    { ...topicCategory, title: 'Inbox' }, state.topicCategories[1]!
  ] })))
  expect(items()).toContain('New Topic in Inbox (default)')
})

it('opens, saves and returns focus from the global Create project entry', async () => {
  await mount([topic('view:a', 'A')])
  const category = {
    categoryId: 'category:new-project',
    hostId: 'local',
    spaceId: 'space:new-project',
    directoryPath: _hygiene_fixturePath('projects/new-project'),
    title: 'New project',
    revision: 'one'
  }
  vi.spyOn(api.topics, 'call').mockImplementation((async (method) => {
    if (method === 'topic.category.create') return { category }
    throw new Error(`Unexpected topic method ${method}`)
  }) as typeof api.topics.call)
  const refreshSpatialState = vi.fn(async () => {
    useAppStore.setState({ topicCategories: [category] })
  })
  await act(async () => useAppStore.setState({ topicCategories: [], refreshSpatialState }))

  const trigger = button('[aria-label="Add Space"]')
  await openSpaceCreateMenu()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.trim() === 'Create project')
  expect(item).not.toBeUndefined()
  await selectMenuItem(item!)

  const dialog = document.querySelector('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog!.textContent).toContain('New project')
  const input = dialog!.querySelector<HTMLInputElement>('input')
  expect(input).not.toBeNull()
  expect(document.activeElement).toBe(input)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Research project')
  await act(async () => input!.dispatchEvent(new Event('input', { bubbles: true })))
  await act(async () => [...dialog!.querySelectorAll<HTMLButtonElement>('button')]
    .find(node => node.textContent?.trim() === 'Save project')!.click())

  expect(api.topics.call).toHaveBeenCalledWith('topic.category.create', expect.objectContaining({ title: 'Research project' }))
  expect(refreshSpatialState).toHaveBeenCalledOnce()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

it('projects relative Topic directories onto exact same-host absolute Session paths and keeps order independent of heat', async () => {
  const a = topic('view:a', 'Alpha notes'), b = topic('view:b', 'Beta notes')
  const path = `${scratch.path}/${a.directoryPath}`
  const sessions = [agent('waiting', path, 'waiting'), agent('error', path, 'error'), agent('working', path, 'working'),
    agent('different-host', path, 'waiting', 'studio'), agent('nearby', `${path}-neighbor`, 'waiting'),
    agent('mote', `${scratch.path}/${scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)}`, 'working')]
  await mount([b, a], sessions)
  await openProject()
  const labels = () => [...container.querySelectorAll('.workspace-topic-entry .selector-row__identity strong')].map(node => node.textContent)
  const agents = () => [...topicRow(a.id).querySelectorAll('.agent-avatar')].map(node => node.getAttribute('aria-label')).sort()
  expect(labels()).toEqual(['Beta notes', 'Alpha notes'])
  expect(topicRow(b.id).querySelector('.selector-presence')).toBeNull()
  expect(agents()).toEqual(['error · error', 'waiting · waiting', 'working · working'])
  expect(topicRow(a.id).querySelectorAll('[data-attention="needs-you"]')).toHaveLength(1)
  expect(topicRow(a.id).querySelectorAll('[data-attention="error"]')).toHaveLength(1)
  expect(heat('.space-mote-row')!.getAttribute('aria-label')).toContain('1 Working')
  await act(async () => useAppStore.setState({ sessions: sessions.map((session) => ({ ...session, status: { ...session.status, state: 'working' } })) }))
  expect(labels()).toEqual(['Beta notes', 'Alpha notes'])
  expect(agents()).toEqual(['error · working', 'waiting · working', 'working · working'])
  expect(topicRow(a.id).querySelectorAll('[data-attention]')).toHaveLength(0)
  await act(async () => button('[aria-label="Collapse Motes"]').click())
  expect(container.querySelectorAll('.space-mote-row')).toHaveLength(0)
  expect(container.querySelector('.space-motes-section .project-activity')!.getAttribute('aria-label')).toBe('1 Working. Agent activity')
  expect(labels()).toEqual(['Beta notes', 'Alpha notes'])
})

it('pins and unpins Topics and Motes with the same durable owner used by the overview', async () => {
  await mount([topic('view:a', 'Alpha notes'), topic('view:mote', 'Researcher', true)])
  await openProject()
  const original = useAppStore.getState()
  const pinnedSelector = '[data-space-nav="topic:view:a"]'
  expect(container.querySelector(pinnedSelector)).toBeNull()
  await choosePin(topicRow('view:a'), 'Pin Topic')
  await act(async () => button('[aria-label="Pin Researcher"]').click())
  expect(useAppStore.getState().pinnedItems[SCRATCH_WORKSPACE_ID]).toEqual(['view:a', 'view:mote'])
  expect(topicRow('view:a').querySelector('.workspace-topic-entry__pin')).not.toBeNull()
  expect(button(pinnedSelector).getAttribute('aria-label')).toBe('Open pinned Topic · Alpha notes')
  expect(button('[aria-label="Unpin Researcher"]').classList.contains('space-pin--pinned')).toBe(true)
  await choosePin(button(pinnedSelector), 'Unpin Topic')
  await vi.waitFor(() => expect(document.activeElement).toBe(projectEntry()))
  expect(useAppStore.getState().pinnedItems[SCRATCH_WORKSPACE_ID]).toEqual(['view:mote'])
  expect(container.querySelector(pinnedSelector)).toBeNull()
  expect(topicRow('view:a').querySelector('.workspace-topic-entry__pin')).toBeNull()
  await act(async () => button('[aria-label="Unpin Researcher"]').click())
  expect(button('[aria-label="Pin Researcher"]').getAttribute('aria-pressed')).toBe('false')
  expect(useAppStore.getState().pinnedItems).toEqual({})
  expect(useAppStore.getState().sessions).toBe(original.sessions)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(original.workbenchSpaceSelection)
})

it('rolls hidden descendant attention into the real collapsed Folder without duplicate Sessions', async () => {
  const sessions = [agent('parent', alpha.path, 'working'), agent('child-waiting', child.path, 'waiting'), agent('child-error', child.path, 'error')]
  await mount([], sessions)
  expect(heat('[data-workspace-id="alpha"]')!.getAttribute('aria-label')).toContain('1 Working')
  expect(heat('[data-workspace-id="child"]')!.getAttribute('aria-label')).toContain('1 Needs you · 1 Error')
  await act(async () => button('[aria-label="Collapse Alpha"]').click())
  expect(container.querySelector('[data-workspace-id="child"]')).toBeNull()
  expect(heat('[data-workspace-id="alpha"]')!.getAttribute('aria-label')).toContain('1 Needs you · 1 Error · 1 Working')
  await act(async () => button('[aria-label="Collapse This Mac"]').click())
  expect(container.querySelector('[data-workspace-id="alpha"]')).toBeNull()
  const rollup = container.querySelector('[data-folder-host="local"] .project-activity')!
  expect(rollup.getAttribute('aria-label')).toBe('1 Needs you · 1 Error · 1 Working. Agent activity')
  expect([...rollup.querySelectorAll('.project-activity__metric')].map(node => node.textContent)).toEqual(['1', '1'])
  expect(useAppStore.getState().sessions).toEqual(sessions)
})

it('does not rescan unrelated Sessions as the number of Topic consumers grows', async () => {
  const activityConsumers = vi.spyOn(activityModule, 'ProjectActivity')
  let reads = 0
  const unrelated = Array.from({ length: 120 }, (_, index) => {
    const session = agent(`elsewhere-${index}`, _hygiene_fixturePath("elsewhere"), 'working')
    // Exclude store persistence serialization from this renderer consumer work probe.
    Object.defineProperty(session, 'workspacePath', { enumerable: false, get: () => { reads += 1; return _hygiene_fixturePath("elsewhere") } })
    return session
  })
  // A cold mount may build one shared location index. Measure its cost independently.
  sessionPresentationsAtPath([...unrelated], scratch.hostId, alpha.path)
  const indexReads = reads
  expect(indexReads).toBeGreaterThanOrEqual(unrelated.length)
  reads = 0
  const list = await mount([topic('view:a', 'A')], unrelated)
  await openProject()
  expect(unrelated).toHaveLength(120)
  expect(container.querySelectorAll('.workspace-topic-entry')).toHaveLength(1)
  expect(reads).toBe(indexReads)
  expect(container.querySelectorAll('.project-activity')).toHaveLength(0)
  expect(activityConsumers).not.toHaveBeenCalled()
  const expanded = Array.from({ length: 80 }, (_, index) => topic(`view:t${index}`, `Topic ${index}`))
  list.mockResolvedValue(expanded)
  await act(async () => {
    useAppStore.setState({ spaceZoneBindings: membership(expanded), workspaceFileRevisions: { [SCRATCH_WORKSPACE_ID]: 1 } })
    await useAppStore.getState().invalidateScratchTopicPaths(scratch.id, [expanded[0]!.directoryPath], true)
  })
  expect(list).toHaveBeenCalledTimes(2)
  expect(container.querySelectorAll('.workspace-topic-entry')).toHaveLength(80)
  expect(reads).toBe(indexReads)
  expect(container.querySelectorAll('.selector-presence')).toHaveLength(0)
  expect(container.querySelectorAll('.project-activity')).toHaveLength(0)
  expect(activityConsumers).not.toHaveBeenCalled() // Empty rows mount no fact consumers.
})

it('a real Topic activity consumer ignores unrelated timelines but updates from its own Session facts', async () => {
  const a = topic('view:a', 'Alpha notes')
  const owned = agent('owned', `${scratch.path}/${a.directoryPath}`, 'working')
  let statusReads = 0
  const status = owned.status
  Object.defineProperty(owned, 'status', { enumerable: false, get: () => { statusReads += 1; return status } })
  await mount([a], [owned])
  const tab = { ...createWorkbenchTab('owned-tab', { kind: 'agent', phase: 'attached',
    workspaceId: scratch.id, sessionId: owned.id, regionId: 'owned-region' }), topicId: a.id }
  await act(async () => useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { [scratch.id]: createWorkspaceLayout('owned-group', [tab.id]) } }))
  await openProject()
  const chip = button('[data-topic-tab-id="owned-tab"]')
  expect(chip.querySelector('.agent-avatar')?.getAttribute('aria-label')).toBe('owned · working')
  await act(async () => chip.focus())
  const activity = document.querySelector<HTMLElement>('[role="tooltip"] [data-region-id="owned-region"]')!
  expect(activity).not.toBeNull()
  expect(activity.title).toContain('No recent activity')
  expect(topicRow(a.id).querySelectorAll('.agent-avatar')).toHaveLength(1)
  const originalTitle = activity.title
  statusReads = 0
  await act(async () => useAppStore.setState({ timelines: {
    elsewhere: { agentSessionId: 'elsewhere', revision: 1, items: [] }
  } }))
  expect(statusReads).toBe(0)
  expect(activity.title).toBe(originalTitle)
  await act(async () => useAppStore.setState({ timelines: {
    ...useAppStore.getState().timelines,
    owned: { agentSessionId: 'owned', revision: 1, items: [{ id: 'step', agentSessionId: owned.id, source: 'native-hook', kind: 'tool_call', title: 'Review Space navigation',
      status: 'streaming', createdAt: 1, updatedAt: 1 }] }
  } }))
  expect(statusReads).toBeGreaterThan(0)
  expect(activity.title).toContain('Review Space navigation')
  expect(useAppStore.getState().sessions).toEqual([owned])
})

it('edits a directory group icon without selecting a project or changing the same path on another Host', async () => {
  await mount([topic('view:a', 'A')])
  const path = _hygiene_fixturePath('private/categories')
  const key = directoryIdentity('local', path)
  const other = directoryIdentity('remote', path)
  const siblingPath = path + '/archive'
  const sibling = { ...topicCategory, categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID, title: 'Archive',
    directoryPath: siblingPath, spaceId: directoryIdentity('local', siblingPath) }
  const config = useAppStore.getState().config!
  const { owner, disk } = await configOwnerFixture({
    ...config, appearance: { ...config.appearance, spaceObjectIcons: { [other]: 'brain' } }
  })
  await act(async () => {
    useAppStore.getState().setConfig(owner.current)
    useAppStore.setState({ topicCategories: [topicCategory, sibling] })
  })
  vi.spyOn(api.config, 'save').mockImplementation((next, before) => owner.edit(before, next))
  const header = () => button('.project-rail-group__header')
  const change = async (selector: string) => {
    await act(async () => header().focus())
    await act(async () => header().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ContextMenu' })))
    const actions = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(actions.map(node => node.textContent)).toEqual(['Change icon…', 'Directory settings…', 'Copy Path'])
    await selectMenuItem(actions[0]!)
    // Radix releases the menu focus scope before handing off to the picker.
    await act(async () => new Promise<void>(resolve => setTimeout(resolve, 0)))
    const choice = document.querySelector<HTMLButtonElement>(selector)
    expect(choice).not.toBeNull()
    await act(async () => choice!.click())
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Save icon"]')!.click()
      await vi.mocked(api.config.save).mock.results.at(-1)?.value
    })
  }
  expect(header().textContent).toBe('categories')
  await change('[aria-label="Book icon"]')
  expect((await disk()).appearance.spaceObjectIcons).toEqual({ [key]: 'book', [other]: 'brain' })
  await act(async () => header().click())
  expect(header().getAttribute('aria-expanded')).toBe('false')
  expect(header().querySelector('[data-space-icon="book"]')).not.toBeNull()
  await change('.space-icon-picker__automatic')
  expect((await disk()).appearance.spaceObjectIcons).toEqual({ [other]: 'brain' })
  expect(header().querySelector('[aria-label="Automatic path group"]')).not.toBeNull()
  expect(header().getAttribute('aria-expanded')).toBe('false')
  expect(useAppStore.getState().activeWorkspaceId).toBe('alpha')
})

const categoriesPath = _hygiene_fixturePath('private/categories')
const archive = { ...topicCategory, categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID, title: 'Archive',
  directoryPath: categoriesPath + '/archive', spaceId: directoryIdentity('local', categoriesPath + '/archive') }

it('keeps the current project and distinct original agents visible through a collapsed directory', async () => {
  const item = topic('view:a', 'Shared')
  const path = `${scratch.path}/${item.directoryPath}`
  const owned = agent('owned', path, 'waiting')
  const others = [agent('remote', path, 'waiting', 'remote'), agent('nearby', path + '-other', 'error')]
  await mount([item], [owned, ...others])
  const bindings = membership([item])
  for (const binding of Object.values(bindings)) binding.relations[archive.spaceId] = true
  await act(async () => useAppStore.setState({ topicCategories: [topicCategory, archive], spaceZoneBindings: bindings }))
  await openProject()
  const header = button('.project-rail-group__header')
  await act(async () => header.click())
  expect(header.getAttribute('data-contains-current')).toBe('true')
  expect(header.getAttribute('aria-label')).toContain('1 Agent needs you')
  expect(header.getAttribute('aria-label')).not.toContain('error')
  expect(header.closest('.project-rail-entry')?.querySelector('[data-category="needs-you"]')).toBeTruthy()
  await act(async () => useAppStore.setState({ sessions: [agent(owned.id, path, 'working'), ...others] }))
  expect(header.getAttribute('aria-label')).toContain('1 Agent is working')
  expect(header.closest('.project-rail-entry')?.querySelector('[data-category="needs-you"]')).toBeNull()
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(topicCategory.spaceId)
})

it('persists a directory name and pin through failure, single membership, search and reset', async () => {
  await mount([topic('view:a', 'Shared')])
  const key = directoryIdentity('local', categoriesPath)
  const other = directoryIdentity('remote', categoriesPath)
  const config = useAppStore.getState().config!
  const remote = { [other]: { label: 'Remote' } }
  const { owner, disk } = await configOwnerFixture({ ...config,
    appearance: { ...config.appearance, projectDirectories: remote } })
  await act(async () => {
    useAppStore.getState().setConfig(owner.current)
    useAppStore.setState({ topicCategories: [topicCategory, archive] })
  })
  const original = useAppStore.getState()
  vi.spyOn(api.config, 'get').mockImplementation(async () => owner.current)
  const save = vi.spyOn(api.config, 'save').mockImplementation((next, before) => owner.edit(before, next))
  save.mockRejectedValueOnce(new Error('Could not write preferences'))
  const header = () => button('.project-rail-group__header')
  async function edit() {
    await choosePin(header(), 'Directory settings…')
    await waitForCommit(() => expect(document.querySelector('.rail-directory-dialog')).toBeTruthy())
  }
  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('.rail-directory-dialog button[type=submit]')!.click())
  await edit()
  const field = document.querySelector<HTMLInputElement>('.rail-directory-dialog .confirmation-dialog__field input')!
  await type(field, 'Knowledge')
  await act(async () => document.querySelector<HTMLInputElement>('.rail-directory-pin input')!.click())
  await submit()
  expect(document.querySelector('.rail-directory-dialog [role=alert]')?.textContent).toContain('Could not write')
  expect(field.value).toBe('Knowledge')
  expect((await disk()).appearance.projectDirectories).toEqual(remote)
  await submit()
  await waitForCommit(() => expect(document.querySelector('.rail-directory-dialog')).toBeNull())
  expect((await disk()).appearance.projectDirectories).toEqual({ ...remote, [key]: { label: 'Knowledge', topLevel: true } })
  await act(async () => useAppStore.setState({ topicCategories: [topicCategory] }))
  expect(header().textContent).toContain('Knowledge')
  const search = container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  for (const query of ['Knowledge', categoriesPath, '']) {
    await type(search, query)
    expect(projectEntry().textContent).toContain(topicCategory.title)
  }
  await edit()
  const reset = [...document.querySelectorAll<HTMLButtonElement>('.rail-directory-dialog button')].find(item => item.textContent === 'Reset')!
  await act(async () => reset.click())
  await submit()
  await waitForCommit(() => expect(document.querySelector('.rail-directory-dialog')).toBeNull())
  expect((await disk()).appearance.projectDirectories).toEqual(remote)
  expect(container.querySelector('.project-rail-group__header')).toBeNull()
  expect(useAppStore.getState().activeWorkspaceId).toBe(original.activeWorkspaceId)
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().layouts).toBe(original.layouts)
})
