// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { RuntimeEvent } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useAppStore } from '../src/renderer/src/store'
import { createMoteApp, moteClick, moteType, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, moteDirectoryListing, moteTopics, neighborAgent, neighborTab, scratchWorkspace } from './fixtures/mote-workface'

const rootPath = scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)
const revision = 'sha256:' + 'a'.repeat(64)
const main = { hostId: scratchWorkspace.hostId, sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id,
  groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
const originalNote = { path: `${rootPath}/experiment.md`, name: 'experiment.md', isDirectory: false, isSymlink: false, ignored: false, mtimeMs: 2 }
const workTools = '[data-surface-tools-toggle], [aria-label="Space tool selection"], [data-space-tool], .workspace-tool-context--explorer, .file-explorer, .workspace-tools-resize-handle, [aria-label="Resize surface tools"], [data-agent-list-workspace]'
const composerSelector = '.workbench-context-frame [aria-label="Message Agent"][contenteditable="true"]'

let app: MoteAppFixture
let launcherState: ReturnType<typeof useLauncherState.getState>

function visibleNodes<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = app.container) {
  return [...root.querySelectorAll<T>(selector)].filter(node => !node.closest('[hidden], [inert], [aria-hidden="true"]'))
}

function visibleNode<T extends HTMLElement = HTMLElement>(selector: string) {
  const nodes = visibleNodes<T>(selector)
  expect(nodes, selector).toHaveLength(1)
  return nodes[0]!
}

async function selectPage(page: string) {
  const tab = visibleNode<HTMLButtonElement>(`[aria-label="Mote pages"] [data-surface-mode="${page}"]`)
  await moteClick(tab)
  expect(tab.getAttribute('aria-selected')).toBe('true')
  expect(visibleNode('[data-mote-space]').dataset.motePage).toBe(page)
  expect(visibleNode('[aria-label="Space: show terminal and file workbench"]').getAttribute('aria-current')).toBe('page')
}

async function input(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settleMoteApp()
}

function expectNoWorkTools() {
  expect(visibleNodes(workTools)).toHaveLength(0)
}

function expectNoAgentActions() {
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
  expect(app.enqueue).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
}

beforeEach(() => {
  app = createMoteApp()
  launcherState = useLauncherState.getState()
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState(state => ({ toolsOpen: true, workspaceTool: 'files-branches', toolDockWidth: 310,
    explorerCollapsed: { [scratchWorkspace.id]: false }, viewModes: { [defaultAgent.id]: 'activity', [neighborAgent.id]: 'activity' },
    agentComposerDrafts: { ...state.agentComposerDrafts, [neighborAgent.id]: 'An unsent member question.' } }))
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({
    main: { target, identity: { hostId: main.hostId, moteId: PMO_TEAMS_TOPIC_ID }, status: 'ready', resource: null,
      documentRevision: revision, roleRevision: 'original-main', current: main, issue: null },
    links: [], incarnation: 'original-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
  }))
  vi.spyOn(api.files, 'readDirectory').mockImplementation(async (workspaceId, path) =>
    workspaceId === scratchWorkspace.id && path === rootPath ? [originalNote] : [])
  vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, rootPath, [originalNote]))
  vi.spyOn(api.files, 'readPublic').mockImplementation(async params => ({
    resource: { ...params.expectedResource, zoneId: params.zoneId, zonePath: `${scratchWorkspace.path}/${rootPath}`, path: `${rootPath}/${params.path}` },
    result: { status: 'read', document: { path: `${rootPath}/${params.path}`, content: '# Keep the original evidence.', revision } }
  }))
  vi.spyOn(api.files, 'observe').mockResolvedValue()
  vi.spyOn(api.files, 'unobserve').mockResolvedValue()
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.continuousProgress, 'goals').mockResolvedValue([])
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})

afterEach(async () => {
  try { await app.dispose() }
  finally { useLauncherState.setState(launcherState, true) }
})

describe('Mote page ownership', () => {
  it('gives Threads, Profile, Ideas and Calendar their content and restores the original Discussion workface', async () => {
    await app.mount()
    const frame = visibleNode('[data-mote-space]')
    const tabs = visibleNode('[aria-label="Mote pages"]')
    expect(visibleNodes('[role="tab"]', tabs).map(tab => tab.dataset.surfaceMode).sort())
      .toEqual(['calendar', 'discussion', 'ideas', 'profile', 'threads'])
    expect(frame.dataset.motePage).toBe('discussion')
    expect(visibleNodes('[data-space-tool]').map(button => button.dataset.spaceTool)).toEqual(['files-branches', 'agents'])
    visibleNode('[data-surface-tool-dock]')
    const width = visibleNode('[aria-label="Resize surface tools"]').getAttribute('aria-valuenow')
    expect(width).not.toBeNull()
    const tree = visibleNode(`.file-explorer[data-file-root="${rootPath}"]`)
    expect(visibleNode('[aria-label="Hide file tree"]').getAttribute('aria-expanded')).toBe('true')
    const search = visibleNode<HTMLInputElement>('.file-explorer input[placeholder="Find loaded files"]')
    const body = visibleNode(`[data-activity-session="${defaultAgent.id}"]`)
    const composer = visibleNode(composerSelector)
    await input(search, 'experiment')
    await moteType(composer, 'Keep this original main question.')
    const before = useAppStore.getState()

    await selectPage('threads')
    expect(visibleNodes('[data-surface-tool-dock]')).toHaveLength(0)
    expect(visibleNodes('[data-activity-session]')).toHaveLength(0)
    expect(visibleNodes(composerSelector)).toHaveLength(0)
    expectNoWorkTools()
    const directory = visibleNode('[aria-label="Thread 分类"]')
    expect(visibleNodes('[data-thread-category]', directory).map(button => button.dataset.threadCategory))
      .toEqual(['members', 'promotion', 'rotation', 'initiated', 'group', 'handson', 'external-group', 'external-direct', 'work'])
    await moteClick(visibleNode('[data-thread-category="work"]'))
    expect(visibleNode('[data-thread-category="work"]').getAttribute('aria-current')).toBe('page')
    expectNoWorkTools()

    const projects = visibleNode('[data-project-rail-toggle]')
    await moteClick(projects)
    expect(useAppStore.getState().projectRailOpen).toBe(true)
    expect(visibleNode('[aria-label="Thread 分类"]')).toBe(directory)
    expectNoWorkTools()
    await moteClick(visibleNode('[data-project-rail-toggle]'))
    expect(useAppStore.getState().projectRailOpen).toBe(false)

    for (const page of ['profile', 'ideas', 'calendar']) {
      await selectPage(page)
      expect(visibleNode(`[role="tabpanel"][aria-label="Mote ${page}"]`)).toBeDefined()
      expectNoWorkTools()
    }
    await selectPage('threads')
    expect(visibleNode('[data-thread-category="work"]').getAttribute('aria-current')).toBe('page')
    expectNoWorkTools()

    await selectPage('discussion')
    expect(visibleNode('[data-mote-space]')).toBe(frame)
    expect(visibleNode('[aria-label="Mote pages"]')).toBe(tabs)
    visibleNode('[data-surface-tool-dock]')
    expect(visibleNode('[aria-label="Resize surface tools"]').getAttribute('aria-valuenow')).toBe(width)
    expect(visibleNode('.file-explorer')).toBe(tree)
    expect(visibleNode('.file-explorer input[placeholder="Find loaded files"]')).toBe(search)
    expect(search.value).toBe('experiment')
    expect(visibleNode('[aria-label="Hide file tree"]').getAttribute('aria-expanded')).toBe('true')
    expect(visibleNode(`[data-activity-session="${defaultAgent.id}"]`)).toBe(body)
    expect(visibleNode(composerSelector)).toBe(composer)
    expect(composer.textContent).toBe('Keep this original main question.')
    const after = useAppStore.getState()
    expect(after.workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
    expect(after.tabs).toBe(before.tabs)
    expect(after.layouts).toBe(before.layouts)
    expect(after.sessions).toBe(before.sessions)
    expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
    expectNoAgentActions()
  })

  it('pauses original Files observations in Threads and resumes them when Discussion returns', async () => {
    const read = vi.mocked(api.files.readDirectory)
    const originalReads = () => read.mock.calls.filter(([workspaceId, path]) => workspaceId === scratchWorkspace.id && path === rootPath).length
    async function focusWindow() {
      await act(async () => window.dispatchEvent(new Event('focus')))
      await settleMoteApp()
    }

    await app.mount()
    await vi.waitFor(() => expect(originalReads()).toBeGreaterThan(0))
    const first = originalReads()
    await focusWindow()
    expect(originalReads()).toBe(first + 1)

    await selectPage('threads')
    await focusWindow()
    expect(originalReads()).toBe(first + 1)
    await moteClick(visibleNode('[data-thread-category="work"]'))
    await focusWindow()
    expect(originalReads()).toBe(first + 1)
    for (const page of ['profile', 'ideas', 'calendar']) {
      await selectPage(page)
      await focusWindow()
      expect(originalReads()).toBe(first + 1)
    }

    await selectPage('discussion')
    const restored = originalReads()
    await focusWindow()
    expect(originalReads()).toBe(restored + 1)
  })

  it('opens the exact original member in Threads without bringing along the Discussion tools', async () => {
    await app.mount()
    const original = useAppStore.getState()
    const mainBody = visibleNode(`[data-activity-session="${defaultAgent.id}"]`)
    await moteClick(visibleNode('[data-mote-conversation-switcher] button'))
    const members = visibleNodes<HTMLButtonElement>(`[data-mote-switcher-dialog] [data-mote-member="${neighborAgent.id}"] button`, document)
    expect(members).toHaveLength(1)
    await moteClick(members[0]!)
    expect(visibleNode('[data-mote-space]').dataset.motePage).toBe('threads')
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
      topicId: PMO_TEAMS_TOPIC_ID, tabId: neighborTab.id, groupId: main.groupId, regionId: neighborTab.layout.activeRegionId
    })
    const memberBody = visibleNode(`[data-activity-session="${neighborAgent.id}"]`)
    expect(memberBody.closest<HTMLElement>('[data-workbench-region-id]')?.dataset.workbenchRegionId).toBe(neighborTab.layout.activeRegionId)
    expect(visibleNode(composerSelector).textContent).toContain('An unsent member question.')
    expect(visibleNodes('[data-surface-tool-dock]')).toHaveLength(0)
    expectNoWorkTools()

    await selectPage('discussion')
    expect(visibleNode(`[data-activity-session="${defaultAgent.id}"]`)).toBe(mainBody)
    expect(visibleNode('[data-space-tool="files-branches"]').getAttribute('aria-pressed')).toBe('true')
    expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
    expect(useAppStore.getState().sessions).toBe(original.sessions)
    expectNoAgentActions()
  })

  it('suspends Agents observations while another page owns the body and restores the chosen tool and open state', async () => {
    const listeners = new Set<(event: RuntimeEvent) => void>()
    vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    })
    const history = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    const broadReads = () => history.mock.calls.filter(([request]) => request?.observation === true && !request.hostId).length
    async function publishRetirements(prefix: string, count: number) {
      await act(async () => {
        for (let index = 0; index < count; index++) {
          const agentSessionId = `${prefix}-${index}`
          const event: RuntimeEvent = { type: 'core', hostId: 'local', event: { type: 'run-removed', agentSessionId,
            run: { runId: `fixture-run-${agentSessionId}` }, evidence: { source: 'run-process', observedAt: 1 } } }
          for (const listener of [...listeners]) listener(event)
        }
      })
      await settleMoteApp()
    }

    await app.mount()
    await moteClick(visibleNode('[data-space-tool="agents"]'))
    expect(visibleNode('[data-agent-list-workspace]').dataset.agentListWorkspace).toBe(scratchWorkspace.id)
    await vi.waitFor(() => expect(broadReads()).toBeGreaterThan(0))
    const active = broadReads()
    await publishRetirements('observed', 1)
    expect(broadReads()).toBe(active + 1)

    await selectPage('threads')
    await publishRetirements('hidden-single', 1)
    expect(broadReads()).toBe(active + 1)
    await publishRetirements('hidden-many', 40)
    expect(broadReads()).toBe(active + 1)
    for (const page of ['profile', 'ideas', 'calendar']) {
      await selectPage(page)
      expect(useAppStore.getState().workspaceTool).toBe('agents')
      expectNoWorkTools()
      await publishRetirements(`hidden-${page}`, 1)
      expect(broadReads()).toBe(active + 1)
    }
    await selectPage('discussion')
    expect(visibleNode('[data-space-tool="agents"]').getAttribute('aria-pressed')).toBe('true')
    expect(visibleNode('[data-agent-list-workspace]').dataset.agentListWorkspace).toBe(scratchWorkspace.id)
    const restored = broadReads()
    await publishRetirements('restored', 1)
    expect(broadReads()).toBe(restored + 1)

    await moteClick(visibleNode('[data-surface-tools-toggle]'))
    expect(useAppStore.getState().toolsOpen).toBe(false)
    await selectPage('threads')
    expectNoWorkTools()
    await selectPage('discussion')
    expect(visibleNode('[data-surface-tools-toggle]').getAttribute('aria-pressed')).toBe('false')
    expect(visibleNodes('[data-surface-tool-dock]')).toHaveLength(0)
    await moteClick(visibleNode('[data-surface-tools-toggle]'))
    expect(visibleNode('[data-space-tool="agents"]').getAttribute('aria-pressed')).toBe('true')

    await selectPage('threads')
    await moteClick(visibleNode('[data-project-rail-toggle]'))
    await moteClick(visibleNode('button[data-space-nav][data-workspace-id="project"]'))
    expect(useAppStore.getState().activeWorkspaceId).toBe('project')
    expect(visibleNodes('[data-mote-space]')).toHaveLength(0)
    expect(visibleNodes('[data-space-tool]').map(button => button.dataset.spaceTool)).toEqual(['files-branches', 'agents', 'git'])
    expect(visibleNode('[data-agent-list-workspace]').dataset.agentListWorkspace).toBe('project')
    expectNoAgentActions()
  })

  it('opens the original Files creation input from Ideas and keeps it across a Threads visit', async () => {
    useAppStore.setState({ toolsOpen: false, workspaceTool: 'agents', explorerCollapsed: { [scratchWorkspace.id]: true } })
    const create = vi.spyOn(useAppStore.getState(), 'createPath')
    await app.mount()
    await selectPage('ideas')
    expectNoWorkTools()
    const add = visibleNodes<HTMLButtonElement>('[role="tabpanel"][aria-label="Mote ideas"] button').find(button => button.textContent?.trim() === 'New note')
    expect(add).toBeDefined()
    await moteClick(add!)
    expect(visibleNode('[data-mote-space]').dataset.motePage).toBe('discussion')
    const field = visibleNode<HTMLInputElement>('[aria-label="New file name"]')
    expect(field.closest<HTMLElement>('.file-explorer')?.dataset.fileRoot).toBe(rootPath)
    await input(field, 'retained-experiment.md')
    await selectPage('threads')
    expectNoWorkTools()
    await selectPage('discussion')
    expect(visibleNode('[aria-label="New file name"]')).toBe(field)
    expect(field.value).toBe('retained-experiment.md')
    expect(create).not.toHaveBeenCalled()
    expectNoAgentActions()
  })

  it('opens original materials from the narrow Threads project menu and respects later navigation', async () => {
    const previousWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')!
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 })
    useAppStore.setState({ projectRailOpen: false, toolsOpen: true })
    const moteRow = `button[data-space-nav="topic:${PMO_TEAMS_TOPIC_ID}"]`
    async function openMaterials() {
      const row = visibleNode<HTMLButtonElement>(moteRow)
      await act(async () => {
        row.focus()
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
      })
      await settleMoteApp()
      const materials = visibleNodes<HTMLElement>('[role="menuitem"]', document).find(item => item.textContent?.trim() === 'Open materials')
      expect(materials).toBeDefined()
      await moteClick(materials!)
    }
    try {
      await app.mount()
      const tree = visibleNode(`.file-explorer[data-file-root="${rootPath}"]`)
      const discussion = visibleNode(`[data-activity-session="${defaultAgent.id}"]`)
      const original = useAppStore.getState()
      await selectPage('threads')
      await moteClick(visibleNode('[data-project-rail-toggle]'))
      visibleNode('.project-rail-shell')
      expectNoWorkTools()
      await openMaterials()

      expect(visibleNode('[data-mote-space]').dataset.motePage).toBe('discussion')
      expect(visibleNode(`.file-explorer[data-file-root="${rootPath}"]`)).toBe(tree)
      expect(visibleNode(`[data-activity-session="${defaultAgent.id}"]`)).toBe(discussion)
      expect(visibleNodes('.project-rail-shell')).toHaveLength(0)
      expect(useAppStore.getState().workbenchSpaceSelection).toEqual(original.workbenchSpaceSelection)

      await selectPage('threads')
      await moteClick(visibleNode('[data-project-rail-toggle]'))
      let receiveTopic: ((topic: typeof moteTopics[number]) => void) | undefined
      vi.mocked(api.scratch.readTopic).mockImplementationOnce(() => new Promise(resolve => { receiveTopic = resolve }))
      await openMaterials()
      expect(receiveTopic).toBeDefined()
      expect(visibleNode('[data-mote-space]').dataset.motePage).toBe('discussion')
      await selectPage('threads')
      expectNoWorkTools()
      await act(async () => receiveTopic!(moteTopics.find(topic => topic.id === PMO_TEAMS_TOPIC_ID)!))
      await settleMoteApp()

      expect(visibleNode('[data-mote-space]').dataset.motePage).toBe('threads')
      visibleNode('.project-rail-shell')
      expectNoWorkTools()
      expect(useAppStore.getState().workbenchSpaceSelection).toEqual(original.workbenchSpaceSelection)
      expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
      expect(useAppStore.getState().sessions).toBe(original.sessions)
      expectNoAgentActions()
    } finally {
      Object.defineProperty(window, 'innerWidth', previousWidth)
    }
  })
})
