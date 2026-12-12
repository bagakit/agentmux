const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout, splitWorkbenchRegion } from '@agentmux/layout'
import type { AppState } from '../src/renderer/src/store.js'
import type { AppConfig, ScratchTopicSnapshot, SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts.js'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots.js'
import { directoryIdentity, originalTopicAddress } from '../src/shared/space-addresses.js'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

type OverviewConfig = Pick<AppConfig, 'workspaces' | 'hosts' | 'executors'> & {
  appearance: Pick<AppConfig['appearance'], 'agentAvatars'>
}

const fixture = vi.hoisted(() => ({
  snapshots: [] as ScratchTopicSnapshot[],
  failure: null as Error | null,
  state: {
    layouts: {} as Record<string, unknown>, tabs: {} as AppState['tabs'],
    workbenchSpaceSelection: null as AppState['workbenchSpaceSelection'],
    workspaceFileRevisions: {} as Record<string, number>, sessions: [] as SessionSnapshot[],
      capsuleQuestionEditors: {},
      scratchTopicSnapshots: {} as Record<string, unknown>,
      topicCategories: [] as Array<{ categoryId: string; hostId: string; spaceId: string; directoryPath: string; title: string; revision: string }>,
      spaceZoneBindings: {},
      spacePathStyles: new Map(),
    agentNames: {} as Record<string, string>, timelines: {}, config: null as OverviewConfig | null,
    scratchTopicOrder: [] as string[], pinnedItems: {} as Record<string, string[]>, spaceObjectIcons: {},
    collapsedProjectGroups: {}, activeWorkspaceId: '__scratch__',
    toolsOpen: false, workspaceTool: 'agents',
    selectWorkspace: vi.fn(async () => {}), setWorkspaceTool: vi.fn(), toggleTools: vi.fn(),
    toggleProjectGroup: vi.fn(), openScratchTopic: vi.fn(async (_topicId: string) => {}),
    pendingTopicCreations: new Map(),
    createScratchTopic: vi.fn(), renameScratchTopic: vi.fn(), setScratchTopicOrder: vi.fn(),
    selectSession: vi.fn(), openFile: vi.fn(), reportError: vi.fn(),
    activateTab: vi.fn(), togglePinnedItem: vi.fn(), refreshScratchTopics: vi.fn(async () => {})
  }
}))

vi.mock('../src/renderer/src/store.js', () => ({
  compareAndSwapCapsuleQuestionEditor: vi.fn(() => false),
  flushCapsuleQuestionEditors: vi.fn(async () => {}),
  currentCoreSpatialGraph: vi.fn(() => null),
  agentRegionExecution: vi.fn(({ tabId, regionId, agentSessionId }: { tabId: string; regionId: string; agentSessionId: string }) => {
    const surface = fixture.state.tabs[tabId]?.regions?.[regionId]
    return surface?.kind === 'agent' && surface.sessionId === agentSessionId ? { hostId: 'local' } : null
  }),
  useAppStore: Object.assign(
    (selector: (state: typeof fixture.state) => unknown) => selector(fixture.state),
    {
      getState: () => fixture.state,
      subscribe: vi.fn(() => () => {}),
      setState: (update: Partial<typeof fixture.state> | ((state: typeof fixture.state) => Partial<typeof fixture.state>)) =>
        Object.assign(fixture.state, typeof update === 'function' ? update(fixture.state) : update)
    }
  )
}))
vi.mock('../src/renderer/src/lib/api.js', () => ({
  api: {
    scratch: {
      listTopics: vi.fn(async () => {
        if (fixture.failure) throw fixture.failure
        return fixture.snapshots
      }),
      setWikiEnabled: vi.fn(async () => {}), resetWiki: vi.fn(async () => {}),
      refreshScratchTopics: vi.fn(async () => {})
    },
    spaceObjects: { appearance: vi.fn(async () => ({ local: true, icon: null })) }
  }
}))
import { SpaceTopicsTree } from '../src/renderer/src/components/SpaceTopicsTree.js'
import { WorkspaceTopicsPanel } from '../src/renderer/src/components/WorkspaceTopicsPanel.js'
import { api } from '../src/renderer/src/lib/api.js'

const workspace: WorkspaceRecord = {
  id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Scratch', path: _hygiene_fixturePath("scratch"), kind: 'folder'
}
function topic(id: string, title: string, summary: string): ScratchTopicSnapshot {
  const directoryPath = (_hygiene_fixturePath("scratch/topic--") + (id.replace(':', '--')) + "")
  return { id, title, summary, directoryPath, topicPath: `${directoryPath}/topic.md`, collaborators: [] }
}
let container: HTMLDivElement
let root: Root
const reveal = vi.fn()
async function render(): Promise<void> {
  prepareTopicSnapshot()
  await act(async () => root.render(createElement(Fragment, null,
    createElement(SpaceTopicsTree, { workspace, icons: {}, onChangeIcon: () => {} }),
    createElement(WorkspaceTopicsPanel, { workspace, onRevealDirectory: reveal })
  )))
}
function prepareTopicSnapshot(): void {
  const category = fixture.state.topicCategories[0]
  fixture.state.spaceZoneBindings = Object.fromEntries(fixture.snapshots.map(topic => {
    const address = originalTopicAddress(workspace, topic, {})
    const mote = topic.id === PMO_TEAMS_TOPIC_ID || 'soul' in topic
    return address ? [address.zoneId, {
      spaceId: address.spaceId, workspaceId: workspace.id, topicId: topic.id, contentKind: mote ? 'mote' : 'topic',
      relations: !mote && category ? { [category.spaceId]: true } : {}
    }] : []
  }))
  const previousSnapshot = fixture.state.scratchTopicSnapshots[workspace.id] as { topics?: readonly ScratchTopicSnapshot[] | null } | undefined
  const previousTopics = previousSnapshot?.topics ?? null
  fixture.state.scratchTopicSnapshots = {
    [workspace.id]: {
      scope: scratchTopicsScope(workspace),
      revision: fixture.state.workspaceFileRevisions[workspace.id] ?? 0,
      topics: fixture.failure ? previousTopics : fixture.snapshots,
      discoveryError: fixture.failure?.message ?? null,
      error: fixture.failure?.message ?? null,
      reading: false
    }
  }
}
async function renderPanel(): Promise<void> {
  prepareTopicSnapshot()
  await act(async () => root.render(createElement(WorkspaceTopicsPanel, { workspace, onRevealDirectory: reveal })))
}
function treeTitles(): string[] {
  return [...container.querySelectorAll('.space-topic-row strong')].map((node) => node.textContent ?? '')
}
function overviewTitles(): string[] {
  return [...container.querySelectorAll('.workspace-topic-entry .selector-row__identity strong')]
    .map((node) => node.textContent ?? '')
}
function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const result = container.querySelector<T>(selector)
  expect(result, `Missing product control: ${selector}`).not.toBeNull()
  return result!
}
async function renameInput(title: string): Promise<HTMLInputElement> {
  const selector = `[aria-label="Rename ${title}"]`
  await vi.waitFor(() => expect(container.querySelector(selector)).not.toBeNull())
  return element<HTMLInputElement>(selector)
}
async function selectMenuItem(item: HTMLElement): Promise<void> {
  await act(async () => {
    item.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}
async function openTopicActionsMenu(title: string): Promise<void> {
  const trigger = element<HTMLButtonElement>(`[aria-label="Actions for ${title}"]`)
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(new PointerEvent('pointerover', {
      bubbles: true, pointerType: 'mouse', buttons: 0
    }))
    if (!document.querySelector('[role="menu"]')) trigger.click()
  })
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  fixture.snapshots = []
  fixture.failure = null
  fixture.state.layouts = {}
  fixture.state.tabs = {}
  fixture.state.sessions = []
  fixture.state.config = { workspaces: [workspace], hosts: [], executors: {}, appearance: { agentAvatars: {} } }
  fixture.state.topicCategories = [{
    categoryId: 'fixture-category', hostId: workspace.hostId, spaceId: 'fixture-category-space',
    directoryPath: _hygiene_fixturePath('scratch-category'), title: 'Fixture Topics', revision: 'one'
  }]
  fixture.state.spaceZoneBindings = {}
  fixture.state.workspaceFileRevisions = {}
  fixture.state.scratchTopicOrder = []
  fixture.state.pinnedItems = {}
  fixture.state.activeWorkspaceId = SCRATCH_WORKSPACE_ID
  fixture.state.toolsOpen = false
  vi.clearAllMocks()
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.replaceChildren()
})

describe('Topics tree and polished overview share filesystem and workface facts', () => {
  it('keeps identical ordered Topics, summary, count, pin, create, reveal and current selection', async () => {
    const first = topic('view:first', 'First Topic', 'A durable goal')
    const second = topic('view:second', 'Second Topic', 'Pinned goal')
    const mote = { ...topic('view:mote', 'Personal Mote', 'Global coordination'),
      soul: { path: _hygiene_fixturePath("scratch/topic--view--mote/SOUL.md"), content: '# Identity', version: 'one' } }
    fixture.snapshots = [first, second, topic(PMO_TEAMS_TOPIC_ID, 'Coordinator', ''), mote]
    fixture.state.pinnedItems = { [SCRATCH_WORKSPACE_ID]: [second.id] }
    const tab = { ...createWorkbenchTab('topic-tab', {
      regionId: 'topic-region', kind: 'launcher', workspaceId: workspace.id
    }), topicId: first.id }
    fixture.state.tabs = { [tab.id]: tab }
    fixture.state.layouts = { [workspace.id]: createWorkspaceLayout('main', [tab.id]) }
    await render()

    expect(treeTitles()).toEqual([])
    expect(overviewTitles()).toEqual(['Second Topic', 'First Topic'])
    expect(element('[aria-label="All Topics overview"] small').textContent).toBe('2')
    expect(element('.workspace-topic-index-header').textContent).toBe('All Topics2')
    expect(element('[data-topic-id="view:first"] .selector-row__identity').textContent).toContain('A durable goal')
    expect(element('[data-topic-id="view:second"] .workspace-topic-entry__pin')).toBeDefined()
    expect(element('[data-topic-id="view:second"] .workspace-topic-entry__pin')).toBeDefined()
    expect(element('[data-topic-id="view:first"]').getAttribute('data-current')).toBe('true')
    expect(element('[aria-label="All Topics overview"]').classList.contains('project-rail-row--active')).toBe(false)
    expect(element('[data-topic-id="view:first"]').dataset.current).toBe('true')
    await openTopicActionsMenu('Second Topic')
    const pinnedMenu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(pinnedMenu.map(item => item.textContent)).toContain('Unpin Topic')
    await selectMenuItem(pinnedMenu.find(item => item.textContent === 'Unpin Topic')!)
    expect(fixture.state.togglePinnedItem).toHaveBeenCalledWith(SCRATCH_WORKSPACE_ID, second.id)
    await act(async () => element<HTMLButtonElement>('[aria-label="Create new Topic"]').click())
    expect(fixture.state.createScratchTopic).toHaveBeenCalledOnce()
    await openTopicActionsMenu('First Topic')
    const firstTopicMenu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(firstTopicMenu.find(item => item.textContent === 'Reveal in Files')!)
    expect(reveal).toHaveBeenCalledWith(scratchTopicLogicalPath(workspace, first))
    await act(async () => element('[data-topic-id="view:second"]').click())
    await act(async () => element('[data-topic-id="view:second"]').click())
    expect(fixture.state.openScratchTopic.mock.calls).toEqual([
      [second.id, workspace.id], [second.id, workspace.id]
    ])
  })

  it('reads topic.md changes through one revision and retains both projections when refresh fails', async () => {
    const first = topic('view:durable', 'Original title', 'Original goal')
    fixture.snapshots = [first]
    await render()
    expect(treeTitles()).toEqual([])
    expect(overviewTitles()).toEqual(['Original title'])

    fixture.snapshots = [{ ...first, title: 'Edited title', summary: 'Edited goal' }]
    fixture.state.workspaceFileRevisions[workspace.id] = 1
    await render()
    expect(treeTitles()).toEqual([])
    expect(overviewTitles()).toEqual(['Edited title'])
    expect(element('[data-topic-id="view:durable"]').textContent).toContain('Edited goal')

    fixture.failure = new Error('Directory read unavailable')
    fixture.state.workspaceFileRevisions[workspace.id] = 2
    await render()
    expect(treeTitles()).toEqual([])
    expect(overviewTitles()).toEqual(['Edited title'])
    expect(element('.workspace-topic-index-header').textContent).toBe('All Topics')
    expect([...container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent))
      .toEqual([
        'Topics could not be refreshed: Directory read unavailable. Existing work surfaces remain available. Retry Topics'
      ])

  })

  it('opens the existing Topics overview even after another workspace tool was selected', async () => {
    fixture.snapshots = [topic('view:topic', 'A Topic', '')]
    fixture.state.activeWorkspaceId = 'another-project'
    await render()
    await act(async () => element<HTMLButtonElement>('[aria-label="All Topics overview"]').click())
    expect(fixture.state.selectWorkspace).not.toHaveBeenCalled()
    expect(fixture.state).toMatchObject({
      activeWorkspaceId: workspace.id,
      workbenchSpaceSelection: { spaceId: directoryIdentity(workspace.hostId, workspace.path), workspaceId: workspace.id, topicId: null },
      topicDirectoryViewRequest: { workspaceId: workspace.id, view: 'topics' }
    })
    expect(fixture.state.workspaceTool).toBe('files-branches')
    expect(fixture.state.toolsOpen).toBe(true)
    expect(overviewTitles()).toEqual(['A Topic'])
  })

  it('invalidates the shared filesystem revision after a Wiki action instead of updating only the overview', async () => {
    const shared = topic('view:wiki', 'Wiki Topic', 'Wiki goal')
    shared.wiki = { path: `${shared.directoryPath}/.bagakit/topic-wiki.md`, content: '# Guide',
      version: 'one', source: 'user', enabled: true, updatedAt: null }
    fixture.snapshots = [shared]
    await render()
    await act(async () => element('.workspace-topic-item')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(menu.map((item) => item.textContent)).toEqual([
      'Promote to Mote…', 'Move to project…', 'Change avatar…', 'Pin Topic', 'Rename Topic',
      'Copy Topic link', 'Reveal in Files', 'Copy Topic Path', 'Edit Topic Wiki',
      'Disable Topic Wiki', 'Restore default Topic Wiki'
    ])
    fixture.snapshots = [{ ...shared, title: 'Refreshed Wiki Topic', wiki: { ...shared.wiki, enabled: false } }]
    await act(async () => menu.find((item) => item.textContent === 'Disable Topic Wiki')!.click())
    expect(api.scratch.setWikiEnabled).toHaveBeenCalledWith(workspace.id, shared.id, false)
    expect(fixture.state.workspaceFileRevisions[workspace.id]).toBe(1)
    await render()
    expect(treeTitles()).toEqual([])
    expect(overviewTitles()).toEqual(['Refreshed Wiki Topic'])
    expect(element('.workspace-topic-entry__wiki').textContent).toContain('Wiki off')
  })

  it('keeps other Topic navigation and tab order available during a Topic rename', async () => {
    const first = topic('view:rename-first', 'Rename first', '')
    const second = topic('view:rename-second', 'Rename second', '')
    fixture.snapshots = [first, second]
    let release!: () => void
    const saving = new Promise<void>(resolve => { release = resolve })
    fixture.state.renameScratchTopic.mockReturnValue(saving)
    await render()

    await act(async () => element('[data-topic-id="view:rename-first"].workspace-topic-entry')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const input = await renameInput('Rename first')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed first')
    await act(async () => {
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(fixture.state.renameScratchTopic).toHaveBeenCalledWith('view:rename-first', 'Renamed first', workspace.id)
    expect(await renameInput('Rename first')).toBeDefined()
    expect(element('[data-topic-id="view:rename-second"].workspace-topic-entry').tabIndex).toBe(0)

    await act(async () => element('[data-topic-id="view:rename-second"].workspace-topic-entry').click())
    expect(fixture.state.openScratchTopic).toHaveBeenCalledWith(second.id, workspace.id)
    await act(async () => release())
  })

  it('keeps a newer Topic draft when an older rename succeeds later', async () => {
    const first = topic('view:rename-success-first', 'Rename success first', '')
    const second = topic('view:rename-success-second', 'Rename success second', '')
    fixture.snapshots = [first, second]
    let resolveFirst!: () => void
    const firstSave = new Promise<void>(resolve => { resolveFirst = resolve })
    fixture.state.renameScratchTopic.mockImplementation(async topicId => {
      if (topicId === first.id) await firstSave
    })
    await renderPanel()

    await openTopicActionsMenu(first.title)
    let menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const firstInput = await renameInput(first.title)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(firstInput, 'Saved first')
    await act(async () => {
      firstInput.dispatchEvent(new Event('input', { bubbles: true }))
      firstInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    await openTopicActionsMenu(second.title)
    menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const secondInput = await renameInput(second.title)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(secondInput, 'Keep second draft')
    await act(async () => secondInput.dispatchEvent(new Event('input', { bubbles: true })))

    await act(async () => resolveFirst())
    expect(element<HTMLInputElement>(`[aria-label="Rename ${second.title}"]`).value).toBe('Keep second draft')
  })

  it('keeps a newer Topic draft and shows an older rename failure on its own row', async () => {
    const first = topic('view:rename-failure-first', 'Rename failure first', '')
    const second = topic('view:rename-failure-second', 'Rename failure second', '')
    fixture.snapshots = [first, second]
    let rejectFirst!: (cause: Error) => void
    const firstSave = new Promise<void>((resolve, reject) => { rejectFirst = reject })
    fixture.state.renameScratchTopic.mockImplementation(async topicId => {
      if (topicId === first.id) await firstSave
    })
    await renderPanel()

    await openTopicActionsMenu(first.title)
    let menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const firstInput = await renameInput(first.title)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(firstInput, 'Failed first')
    await act(async () => {
      firstInput.dispatchEvent(new Event('input', { bubbles: true }))
      firstInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    await openTopicActionsMenu(second.title)
    menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const secondInput = await renameInput(second.title)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(secondInput, 'Keep second draft')
    await act(async () => secondInput.dispatchEvent(new Event('input', { bubbles: true })))

    await act(async () => {
      rejectFirst(new Error('first rename failed'))
      await firstSave.catch(() => undefined)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(element<HTMLInputElement>(`[aria-label="Rename ${second.title}"]`).value).toBe('Keep second draft')
    expect(element('[data-topic-operation="rename:view:rename-failure-first"]').textContent)
      .toContain('first rename failed')
  })

  it('keeps other Topic navigation and tab order available during a Topic Wiki save', async () => {
    const first = topic('view:wiki-first', 'Wiki first', '')
    first.wiki = { path: `${first.directoryPath}/.bagakit/topic-wiki.md`, content: '# Guide',
      version: 'one', source: 'user', enabled: true, updatedAt: null }
    const second = topic('view:wiki-second', 'Wiki second', '')
    fixture.snapshots = [first, second]
    let release!: (result: ScratchTopicSnapshot) => void
    const saving = new Promise<ScratchTopicSnapshot>(resolve => { release = resolve })
    vi.mocked(api.scratch.setWikiEnabled).mockReturnValue(saving)
    await render()

    await act(async () => element('[data-topic-id="view:wiki-first"].workspace-topic-entry')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await act(async () => menu.find(item => item.textContent === 'Disable Topic Wiki')!.click())
    expect(api.scratch.setWikiEnabled).toHaveBeenCalledWith(workspace.id, first.id, false)
    expect(element('[data-topic-id="view:wiki-first"].workspace-topic-entry').tabIndex).toBe(0)
    expect(element('[data-topic-id="view:wiki-second"].workspace-topic-entry').tabIndex).toBe(0)

    await act(async () => element('[data-topic-id="view:wiki-second"].workspace-topic-entry').click())
    expect(fixture.state.openScratchTopic).toHaveBeenCalledWith(second.id, workspace.id)
    await act(async () => release(first))
  })

  it('keeps create, open, rename and Wiki failures beside their owning Topic or action', async () => {
    const first = topic('view:isolated-first', 'Isolated first', '')
    first.wiki = { path: `${first.directoryPath}/.bagakit/topic-wiki.md`, content: '# Guide',
      version: 'one', source: 'user', enabled: true, updatedAt: null }
    const second = topic('view:isolated-second', 'Isolated second', '')
    second.wiki = { path: `${second.directoryPath}/.bagakit/topic-wiki.md`, content: '# Guide',
      version: 'one', source: 'user', enabled: true, updatedAt: null }
    fixture.snapshots = [first, second]
    fixture.state.createScratchTopic.mockRejectedValue(new Error('create failed'))
    fixture.state.openScratchTopic.mockImplementation(async topicId => {
      throw new Error(topicId === first.id ? 'open first failed' : 'open second failed')
    })
    fixture.state.renameScratchTopic.mockRejectedValue(new Error('rename failed'))
    vi.mocked(api.scratch.setWikiEnabled).mockRejectedValue(new Error('Wiki failed'))
    await renderPanel()

    await act(async () => element<HTMLButtonElement>('[aria-label="Create new Topic"]').click())
    expect(element('[data-topic-operation="create"]').textContent).toContain('create failed')

    await act(async () => {
      element('[data-topic-id="view:isolated-first"].workspace-topic-entry').click()
      element('[data-topic-id="view:isolated-second"].workspace-topic-entry').click()
    })
    expect(element('[data-topic-operation="open:view:isolated-first"]').textContent).toContain('open first failed')
    expect(element('[data-topic-operation="open:view:isolated-second"]').textContent).toContain('open second failed')
    expect(element('[data-topic-operation="create"]').textContent).toContain('create failed')

    await openTopicActionsMenu('Isolated first')
    let menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Rename Topic')!)
    const input = await renameInput('Isolated first')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed first')
    await act(async () => {
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(element('.inline-rename-field__error').textContent).toContain('rename failed')

    await openTopicActionsMenu('Isolated second')
    menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    await selectMenuItem(menu.find(item => item.textContent === 'Disable Topic Wiki')!)
    expect(element('[data-topic-operation="wiki:view:isolated-second"]').textContent).toContain('Wiki failed')
    expect(element('.inline-rename-field__error').textContent).toContain('rename failed')
    expect(element('[data-topic-operation="create"]').textContent).toContain('create failed')
  })

  it('preserves Agent plaques and Tab/Region topology after durable projection reload', async () => {
    const shared = topic('view:shared', 'Split work', 'A shared goal')
    fixture.snapshots = [shared]
    fixture.state.sessions = [{
      id: 'existing-agent', kind: 'agent', providerId: 'codex', executorId: 'codex',
      capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
      hostId: 'local', workspacePath: shared.directoryPath, label: 'Existing Agent',
      createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, processState: 'running', latestOutputBytes: 0,
      status: { state: 'working', source: 'run-process', observedAt: 1 },
      control: { kind: 'agent', hostId: 'local', agentSessionId: 'existing-agent', run: { runId: 'existing-run' } }
    }]
    const tab = { ...createWorkbenchTab('existing-tab', {
      regionId: 'agent-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: 'existing-agent'
    }), topicId: shared.id }
    tab.layout = splitWorkbenchRegion(tab.layout, 'agent-region', 'right', 'file-region')
    tab.regions['file-region'] = { regionId: 'file-region', kind: 'file', workspaceId: workspace.id, path: `${shared.directoryPath}/topic.md` }
    fixture.state.tabs = { [tab.id]: tab }
    fixture.state.layouts = { [workspace.id]: createWorkspaceLayout('main', [tab.id]) }
    await render()
    expect([...container.querySelectorAll('[data-region-kind]')].map((region) => region.getAttribute('data-region-kind')))
      .toEqual(['agent', 'file'])
    expect([...container.querySelectorAll('.agent-avatar')].map((avatar) => avatar.getAttribute('aria-label')))
      .toEqual(['Existing Agent · working'])
    await act(async () => {
      element<HTMLButtonElement>('[data-topic-tab-id="existing-tab"]').click()
      fixture.state.workbenchSpaceSelection = {
        spaceId: 'fixture-space', zoneId: 'fixture-zone', workspaceId: workspace.id, topicId: shared.id,
        tabId: 'existing-tab', groupId: 'main', regionId: 'agent-region'
      }
    })
    expect(fixture.state.openScratchTopic).toHaveBeenCalledWith(
      shared.id, workspace.id, { tabId: 'existing-tab', groupId: 'main' }
    )

    fixture.state.tabs = JSON.parse(JSON.stringify(fixture.state.tabs))
    fixture.state.layouts = JSON.parse(JSON.stringify(fixture.state.layouts))
    await render()
    expect([...container.querySelectorAll('[data-region-kind]')].map((region) => region.getAttribute('data-region-kind')))
      .toEqual(['agent', 'file'])
    expect(element('[data-topic-tab-id="existing-tab"]')).toBeDefined()
    expect(element('[data-topic-id="view:shared"]').getAttribute('data-current')).toBe('true')
  })
})
